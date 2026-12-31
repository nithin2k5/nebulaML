"""
Seefold Detect: this project's own one-stage, anchor-free object detector.

Written from published papers, not from Ultralytics code, which is AGPL-3.0:
copying from it would put that licence on this model too. The parts:

- Backbone: a torchvision ImageNet classifier (BSD-3-Clause), read at strides
  8, 16 and 32. Starting from ImageNet features is what makes a few hundred
  labelled images enough.
- Neck: a feature pyramid with a second, bottom-up pass (PANet), so large and
  small objects both see fine detail and wide context.
- Head: separate class and box branches per level. Each grid point predicts
  one score per class and its distances to the four sides of the box (FCOS).
- Training targets: every labelled box picks the grid points that currently
  predict it best, judged by class score and overlap together (task-aligned
  assignment, TOOD). The class target is that quality, so at test time a high
  score also means a well-placed box, which is what NMS ranks by.

Images go in as RGB floats in 0..1; normalisation is part of the model, so the
weights carry everything needed to use them.
"""
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import torch
import torch.nn.functional as F
from torch import nn
from torchvision.models import (
    MobileNet_V3_Large_Weights,
    ResNet18_Weights,
    ResNet50_Weights,
    mobilenet_v3_large,
    resnet18,
    resnet50,
)
from torchvision.ops import batched_nms

STRIDES = (8, 16, 32)
MAX_DETECTIONS = 300
# Where scripts/pretrain_seefold.py puts a finished <size>.pt. Training starts
# from it when it is there, and the size can then predict without training.
WEIGHTS_DIR = Path(__file__).resolve().parents[2] / "weights"
# Candidates kept per image before NMS, whose cost grows with their square.
_PRE_NMS = 3000


@dataclass(frozen=True)
class Size:
    backbone: str
    width: int  # channels in the neck and head
    depth: int  # residual units per neck block


SIZES: Dict[str, Size] = {
    "seefold-n": Size("mobilenet_v3_large", 96, 1),
    "seefold-s": Size("resnet18", 128, 1),
    "seefold-m": Size("resnet50", 192, 2),
}


# ── network ──────────────────────────────────────────────────────────────────

class ConvUnit(nn.Sequential):
    def __init__(self, inputs: int, outputs: int, kernel: int = 3, stride: int = 1):
        super().__init__(
            nn.Conv2d(inputs, outputs, kernel, stride, kernel // 2, bias=False),
            nn.BatchNorm2d(outputs),
            nn.SiLU(inplace=True),
        )


class Residual(nn.Module):
    def __init__(self, width: int):
        super().__init__()
        self.body = nn.Sequential(ConvUnit(width, width), ConvUnit(width, width))

    def forward(self, x):
        return x + self.body(x)


class FuseBlock(nn.Module):
    """Merge two maps; half the channels skip the residual units (CSPNet)."""

    def __init__(self, inputs: int, outputs: int, depth: int):
        super().__init__()
        half = outputs // 2
        self.skip = ConvUnit(inputs, half, 1)
        self.main = nn.Sequential(ConvUnit(inputs, half, 1), *[Residual(half) for _ in range(depth)])
        self.out = ConvUnit(half * 2, outputs, 1)

    def forward(self, *maps):
        x = torch.cat(maps, 1)
        return self.out(torch.cat((self.skip(x), self.main(x)), 1))


class ContextPool(nn.Module):
    """Widen the view of the coarsest map by pooling it at growing ranges."""

    def __init__(self, inputs: int, outputs: int):
        super().__init__()
        half = outputs // 2
        self.reduce = ConvUnit(inputs, half, 1)
        self.pool = nn.MaxPool2d(5, 1, 2)
        self.out = ConvUnit(half * 4, outputs, 1)

    def forward(self, x):
        maps = [self.reduce(x)]
        for _ in range(3):
            maps.append(self.pool(maps[-1]))
        return self.out(torch.cat(maps, 1))


class Backbone(nn.Module):
    """A torchvision classifier cut into three stages, at strides 8, 16, 32."""

    def __init__(self, name: str, pretrained: bool):
        super().__init__()
        if name == "mobilenet_v3_large":
            net = mobilenet_v3_large(weights=MobileNet_V3_Large_Weights.DEFAULT if pretrained else None)
            stages = (net.features[:7], net.features[7:13], net.features[13:])
            self.channels = (40, 112, 960)
        elif name in ("resnet18", "resnet50"):
            build, weights = {
                "resnet18": (resnet18, ResNet18_Weights.DEFAULT),
                "resnet50": (resnet50, ResNet50_Weights.DEFAULT),
            }[name]
            net = build(weights=weights if pretrained else None)
            stem = nn.Sequential(net.conv1, net.bn1, net.relu, net.maxpool, net.layer1, net.layer2)
            stages = (stem, net.layer3, net.layer4)
            self.channels = (128, 256, 512) if name == "resnet18" else (512, 1024, 2048)
        else:
            raise ValueError(f"Unknown backbone '{name}'")
        self.stages = nn.ModuleList(stages)
        self.frozen_stats = pretrained

    def train(self, mode: bool = True):
        super().train(mode)
        if self.frozen_stats:
            # Detection batches are far smaller than the ones these statistics
            # were measured on; updating them from 4 to 8 images makes them worse.
            for module in self.modules():
                if isinstance(module, nn.BatchNorm2d):
                    module.eval()
        return self

    def forward(self, x):
        maps = []
        for stage in self.stages:
            x = stage(x)
            maps.append(x)
        return maps


class Head(nn.Module):
    """Class scores and box distances for one pyramid level."""

    def __init__(self, width: int, num_classes: int):
        super().__init__()
        self.classes = nn.Sequential(
            ConvUnit(width, width), ConvUnit(width, width), nn.Conv2d(width, num_classes, 1)
        )
        self.boxes = nn.Sequential(
            ConvUnit(width, width), ConvUnit(width, width), nn.Conv2d(width, 4, 1)
        )
        for branch in (self.classes, self.boxes):
            nn.init.normal_(branch[-1].weight, std=0.01)
        # Start every score near 0.01. Almost all points are background, and a
        # start at 0.5 would spend the first epochs only unlearning that.
        nn.init.constant_(self.classes[-1].bias, -4.6)
        # exp(0.9) is about 2.5 cells to each side, a usable first box.
        nn.init.constant_(self.boxes[-1].bias, 0.9)

    def forward(self, x):
        return self.classes(x), self.boxes(x)


class SeefoldDetector(nn.Module):
    def __init__(self, size: str, num_classes: int, pretrained: bool = False):
        super().__init__()
        if size not in SIZES:
            raise ValueError(f"Unknown Seefold model '{size}'. Known: {', '.join(SIZES)}")
        spec = SIZES[size]
        width, depth = spec.width, spec.depth
        self.size, self.num_classes = size, num_classes
        self.backbone = Backbone(spec.backbone, pretrained)
        c3, c4, c5 = self.backbone.channels

        self.lateral3 = ConvUnit(c3, width, 1)
        self.lateral4 = ConvUnit(c4, width, 1)
        self.context = ContextPool(c5, width)
        self.down_to4 = FuseBlock(width * 2, width, depth)
        self.down_to3 = FuseBlock(width * 2, width, depth)
        self.stride4 = ConvUnit(width, width, 3, 2)
        self.up_to4 = FuseBlock(width * 2, width, depth)
        self.stride5 = ConvUnit(width, width, 3, 2)
        self.up_to5 = FuseBlock(width * 2, width, depth)
        self.heads = nn.ModuleList(Head(width, num_classes) for _ in STRIDES)

        self.register_buffer("mean", torch.tensor([0.485, 0.456, 0.406]).view(1, 3, 1, 1), persistent=False)
        self.register_buffer("std", torch.tensor([0.229, 0.224, 0.225]).view(1, 3, 1, 1), persistent=False)

    def forward(self, images: torch.Tensor) -> Tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        """Raw predictions for a batch whose sides are multiples of 32.

        Returns class logits [B, P, C], xyxy boxes in input pixels [B, P, 4],
        and the centre [P, 2] and stride [P] of each of the P grid points.
        """
        c3, c4, c5 = self.backbone((images - self.mean) / self.std)
        top = self.context(c5)
        mid = self.down_to4(F.interpolate(top, scale_factor=2.0), self.lateral4(c4))
        p3 = self.down_to3(F.interpolate(mid, scale_factor=2.0), self.lateral3(c3))
        p4 = self.up_to4(self.stride4(p3), mid)
        p5 = self.up_to5(self.stride5(p4), top)

        logits, boxes, points, strides = [], [], [], []
        for feature, head, stride in zip((p3, p4, p5), self.heads, STRIDES):
            scores, raw = head(feature)
            height, width = feature.shape[-2:]
            ys = (torch.arange(height, device=feature.device, dtype=torch.float32) + 0.5) * stride
            xs = (torch.arange(width, device=feature.device, dtype=torch.float32) + 0.5) * stride
            centres = torch.stack((xs.repeat(height), ys.repeat_interleave(width)), 1)
            # Full precision: half precision cannot hold exp() of a large box.
            distances = raw.flatten(2).transpose(1, 2).float().clamp(max=6.0).exp() * stride
            logits.append(scores.flatten(2).transpose(1, 2).float())
            boxes.append(torch.cat((centres - distances[..., :2], centres + distances[..., 2:]), -1))
            points.append(centres)
            strides.append(centres.new_full((len(centres),), float(stride)))
        return torch.cat(logits, 1), torch.cat(boxes, 1), torch.cat(points), torch.cat(strides)


# ── training targets and loss ────────────────────────────────────────────────

def pairwise_iou(a: torch.Tensor, b: torch.Tensor) -> torch.Tensor:
    """IoU of every box in a [N, 4] with every box in b [M, 4]."""
    overlap = (torch.minimum(a[:, None, 2:], b[None, :, 2:])
               - torch.maximum(a[:, None, :2], b[None, :, :2])).clamp(min=0).prod(-1)
    area_a = (a[:, 2:] - a[:, :2]).clamp(min=0).prod(-1)
    area_b = (b[:, 2:] - b[:, :2]).clamp(min=0).prod(-1)
    return overlap / (area_a[:, None] + area_b[None] - overlap).clamp(min=1e-7)


def giou(a: torch.Tensor, b: torch.Tensor) -> torch.Tensor:
    """Generalised IoU of matching rows; still has a gradient with no overlap."""
    overlap = (torch.minimum(a[:, 2:], b[:, 2:]) - torch.maximum(a[:, :2], b[:, :2])).clamp(min=0).prod(-1)
    union = ((a[:, 2:] - a[:, :2]).clamp(min=0).prod(-1)
             + (b[:, 2:] - b[:, :2]).clamp(min=0).prod(-1) - overlap).clamp(min=1e-7)
    hull = (torch.maximum(a[:, 2:], b[:, 2:]) - torch.minimum(a[:, :2], b[:, :2])).prod(-1).clamp(min=1e-7)
    return overlap / union - (hull - union) / hull


@torch.no_grad()
def assign(
    scores: torch.Tensor, boxes: torch.Tensor, points: torch.Tensor,
    gt_boxes: torch.Tensor, gt_labels: torch.Tensor, topk: int = 13,
) -> Tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
    """Choose which grid points learn which labelled box, for one image.

    Returns the chosen point indices, the labelled box each one learns, and
    the class score each one should predict.
    """
    if len(gt_boxes) == 0:
        none = torch.zeros(0, dtype=torch.long, device=points.device)
        return none, none, scores.new_zeros(0)

    # A point may learn a box it lies in. A box smaller than the finest grid
    # can fall between points and would never be learned, so the area is at
    # least one cell to each side of the centre.
    centre = (gt_boxes[:, :2] + gt_boxes[:, 2:]) / 2
    reach = ((gt_boxes[:, 2:] - gt_boxes[:, :2]) / 2).clamp(min=float(STRIDES[0]))
    inside = ((points[None] - centre[:, None]).abs() < reach[:, None]).all(-1)

    overlap = pairwise_iou(gt_boxes, boxes)
    quality = scores[:, gt_labels].T * overlap.pow(6)
    ranked = quality.masked_fill(~inside, -1.0)
    best = ranked.topk(min(topk, len(points)), dim=1).indices
    chosen = torch.zeros_like(inside).scatter_(1, best, True) & inside

    # A point inside several boxes learns the one it overlaps most.
    owner = overlap.masked_fill(~chosen, -1.0).argmax(0)
    chosen &= F.one_hot(owner, len(gt_boxes)).T.bool()

    point_index = chosen.any(0).nonzero().squeeze(1)
    gt_index = owner[point_index]
    # Rescale so the best point of each box aims for that box's best overlap.
    quality, overlap = quality * chosen, overlap * chosen
    target = quality / quality.amax(1, keepdim=True).clamp(min=1e-9) * overlap.amax(1, keepdim=True)
    return point_index, gt_index, target[gt_index, point_index]


def detection_loss(predictions, targets: List[Dict[str, torch.Tensor]],
                   box_weight: float = 2.5) -> Dict[str, torch.Tensor]:
    """Class and box loss for a batch.

    targets: per image, "boxes" (xyxy in input pixels) and "labels" (from 0).
    """
    logits, boxes, points, strides = predictions
    wanted = torch.zeros_like(logits)
    box_terms = logits.new_zeros(())
    for i, target in enumerate(targets):
        point_index, gt_index, score = assign(
            logits[i].detach().sigmoid(), boxes[i].detach(), points, target["boxes"], target["labels"]
        )
        if len(point_index) == 0:
            continue
        wanted[i, point_index, target["labels"][gt_index]] = score
        # In grid cells, so the numbers stay in a range the loss handles well.
        scale = strides[point_index, None]
        fit = giou(boxes[i, point_index] / scale, target["boxes"][gt_index] / scale)
        box_terms = box_terms + ((1 - fit) * score).sum()

    # One divisor for the batch: an image with no objects only adds background.
    total = wanted.sum().clamp(min=1.0)
    class_loss = F.binary_cross_entropy_with_logits(logits, wanted, reduction="sum") / total
    box_loss = box_weight * box_terms / total
    return {"loss": class_loss + box_loss, "cls": class_loss.detach(), "box": box_loss.detach()}


# ── predictions ──────────────────────────────────────────────────────────────

@torch.no_grad()
def select_boxes(
    logits: torch.Tensor, boxes: torch.Tensor, conf: float, iou: float,
    agnostic: bool = False, multi_label: bool = False,
) -> Dict[str, torch.Tensor]:
    """Final boxes of one image, best first: threshold, then NMS, on the CPU.

    multi_label keeps every class of a point that passes the threshold. That is
    right for measuring mAP; for a person looking at the result it would draw
    the same object twice.
    """
    scores, boxes = logits.sigmoid().cpu(), boxes.cpu()
    if multi_label:
        index, labels = (scores >= conf).nonzero(as_tuple=True)
        scores = scores[index, labels]
    else:
        scores, labels = scores.max(1)
        index = (scores >= conf).nonzero().squeeze(1)
        scores, labels = scores[index], labels[index]
    boxes = boxes[index]
    if len(scores) > _PRE_NMS:
        scores, top = scores.topk(_PRE_NMS)
        boxes, labels = boxes[top], labels[top]
    groups = torch.zeros_like(labels) if agnostic else labels
    keep = batched_nms(boxes, scores, groups, iou)[:MAX_DETECTIONS]
    return {"boxes": boxes[keep], "scores": scores[keep], "labels": labels[keep]}


def ready_weights(size: str) -> Optional[Path]:
    """The pretrained detector for a size, if this server has one."""
    path = WEIGHTS_DIR / f"{size}.pt"
    return path if size in SIZES and path.is_file() else None


def starting_model(size: str, num_classes: int, pretrained: bool = True) -> SeefoldDetector:
    """A detector to train: from pretrained detector weights if there are any,
    else from an ImageNet backbone, else (pretrained=False) from random weights."""
    ready = ready_weights(size) if pretrained else None
    if ready is None:
        return SeefoldDetector(size, num_classes, pretrained=pretrained)
    model = SeefoldDetector(size, num_classes)
    model.backbone.frozen_stats = True
    source, _ = load_checkpoint(str(ready))
    own = model.state_dict()
    # The class layer has one output per class, so it only fits the same count.
    model.load_state_dict({k: v for k, v in source.state_dict().items() if own[k].shape == v.shape}, strict=False)
    return model


def load_checkpoint(path: str, device="cpu") -> Tuple[SeefoldDetector, dict]:
    """Rebuild a trained detector from its weights file, which is all it needs."""
    saved = torch.load(path, map_location="cpu", weights_only=True)
    if not isinstance(saved, dict) or saved.get("format") != "seefold-detect":
        raise ValueError(f"{path} is not a Seefold Detect checkpoint")
    model = SeefoldDetector(saved["size"], len(saved["class_names"]))
    model.load_state_dict(saved["weights"])
    return model.to(device).eval(), saved
