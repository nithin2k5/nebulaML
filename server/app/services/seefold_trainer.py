"""
Seefold Detect trainer: the training loop for this project's own detector.

Accepts the same parameters as YOLOTrainer so the training endpoint can call
`trainer.train(**train_params)` interchangeably.
"""
import copy
import json
import logging
import math
from pathlib import Path
from typing import Any, Dict, Optional

import torch
from torch.utils.data import DataLoader, RandomSampler

from app.services.base_trainer import (
    BaseTrainer,
    TrainerState,
    TrainingCancelledException,
    append_results_row,
    set_seed,
)
from app.services.dataset_converter import yolo_yaml_to_coco_json
from app.services.detection_metrics import evaluate_detections
from app.services.seefold_data import DEFAULT_AUGMENTATIONS, DetectionData, collate
from app.services.seefold_model import SeefoldDetector, detection_loss, select_boxes, starting_model

logger = logging.getLogger(__name__)

_DEFAULT_BATCH = 8
_BACKBONE_LR_FACTOR = 0.1
_NO_METRICS = {"map50": 0.0, "map50-95": 0.0, "precision": 0.0, "recall": 0.0}


def pick_device(requested=None) -> torch.device:
    if requested and requested != "auto":
        return torch.device(requested)
    if torch.cuda.is_available():
        return torch.device("cuda")
    if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


class AveragedWeights:
    """A running average of the weights, which scores better than any one step.

    The average starts short and lengthens with training, so a run of a few
    hundred steps is not held back by its random start.
    """

    def __init__(self, model: torch.nn.Module):
        self.model = copy.deepcopy(model).eval().requires_grad_(False)
        self.steps = 0

    @torch.no_grad()
    def update(self, model: torch.nn.Module):
        self.steps += 1
        keep = min(0.9998, (1 + self.steps) / (10 + self.steps))
        current = model.state_dict()
        for name, average in self.model.state_dict().items():
            if average.dtype.is_floating_point:
                average.lerp_(current[name], 1 - keep)
            else:
                average.copy_(current[name])


def _optimizer(model: SeefoldDetector, lr: float, backbone_lr: float, weight_decay: float) -> torch.optim.Optimizer:
    """AdamW, with a rate of its own for the backbone."""
    groups: Dict[tuple, list] = {}
    for name, parameter in model.named_parameters():
        # Biases and normalisation scales are not decayed.
        key = (name.startswith("backbone."), parameter.ndim > 1)
        groups.setdefault(key, []).append(parameter)
    return torch.optim.AdamW([
        {"params": parameters, "lr": backbone_lr if backbone else lr,
         "weight_decay": weight_decay if decayed else 0.0}
        for (backbone, decayed), parameters in sorted(groups.items())
    ])


def _schedule(total: int, warmup: int, final: float, cosine: bool):
    """Learning-rate factor for each step: ramp up, then decay to `final`."""
    def factor(step: int) -> float:
        if step < warmup:
            return (step + 1) / (warmup + 1)
        progress = min((step - warmup) / max(total - warmup, 1), 1.0)
        if cosine:
            progress = (1 - math.cos(math.pi * progress)) / 2
        return 1 + (final - 1) * progress
    return factor


@torch.no_grad()
def evaluate(model: SeefoldDetector, loader: DataLoader, device, class_names: Dict[int, str]) -> Dict[str, Any]:
    """COCO-style metrics over a validation split, in original image pixels."""
    predictions, truths = [], []
    for images, targets in loader:
        logits, boxes, _, _ = model(images.to(device).float() / 255)
        for scores, placed, target in zip(logits, boxes, targets):
            # A low threshold keeps the tail of the PR curve intact for AP.
            found = select_boxes(scores, placed, conf=0.001, iou=0.65, multi_label=True)
            predictions.append({
                "boxes": (found["boxes"] / torch.tensor(target["scales"] * 2)).numpy(),
                "scores": found["scores"].numpy(),
                "labels": found["labels"].numpy(),
            })
            truths.append({"boxes": target["boxes"].numpy(), "labels": target["labels"].numpy()})
    return evaluate_detections(predictions, truths, class_names)


def _read_classes(json_path: str) -> list:
    """Class names in id order, after checking every label uses one of them."""
    with open(json_path) as f:
        coco = json.load(f)
    names = [c["name"] for c in sorted(coco["categories"], key=lambda c: c["id"])]
    files = {image["id"]: image["file_name"] for image in coco["images"]}
    for item in coco["annotations"]:
        if not 0 <= item["category_id"] < len(names):
            raise ValueError(
                f"{Path(files[item['image_id']]).name} has a label with class id "
                f"{item['category_id']}, but the dataset has {len(names)} classes"
            )
    return names


class SeefoldTrainer(BaseTrainer):
    """Train Seefold Detect on a YOLO-format dataset."""

    def __init__(self, size: str = "seefold-s", pretrained_backbone: bool = True):
        self.size = size
        self.pretrained_backbone = pretrained_backbone
        self.device = pick_device()
        self.model: Optional[SeefoldDetector] = None
        self.imgsz = 640

    def train(
        self,
        data_yaml: str = "",
        epochs: int = 100,
        imgsz: int = 640,
        batch: int = _DEFAULT_BATCH,
        name: str = "seefold_run",
        project: str = "runs/detect",
        exist_ok: bool = True,
        strict_epochs: bool = False,
        augmentations: Optional[dict] = None,
        splits: Optional[Dict[str, str]] = None,
        epoch_images: Optional[int] = None,
        resumable: bool = False,
        **kwargs,
    ) -> Dict[str, Any]:
        """Train and keep the best epoch.

        The last three named arguments are for pretraining, which runs for days:
        splits: COCO JSON files to use instead of converting data_yaml.
        epoch_images: images per epoch, drawn at random, instead of all of them.
        resumable: save the full state after each epoch, and continue from it
            when the run directory already has one.
        """
        device = pick_device(kwargs.get("device")) if kwargs.get("device") else self.device
        self.device = device
        if kwargs.get("job_info") is not None:
            kwargs["job_info"]["device_used"] = str(device)
        on_epoch_end, on_batch_end = kwargs.get("on_train_epoch_end"), kwargs.get("on_train_batch_end")
        set_seed(int(kwargs.get("seed") or 0), bool(kwargs.get("deterministic")))

        # The network halves the image five times, so its sides must divide by 32.
        self.imgsz = imgsz = max(32, math.ceil(imgsz / 32) * 32)
        if batch < 1:
            batch = _DEFAULT_BATCH
            logger.info("Automatic batch sizing is not supported here, using batch=%d", batch)
        if kwargs.get("optimizer") not in (None, "auto", "AdamW"):
            logger.info("Seefold Detect always trains with AdamW, not %s", kwargs["optimizer"])
        chosen = {k: v for k, v in (augmentations or {}).items() if k in DEFAULT_AUGMENTATIONS and v is not None}
        ignored = sorted(set(augmentations or {}) - set(DEFAULT_AUGMENTATIONS))
        if ignored:
            logger.info("Augmentations not supported by Seefold Detect: %s", ", ".join(ignored))

        # 1. Data
        splits = splits or yolo_yaml_to_coco_json(data_yaml)
        if "train" not in splits:
            raise FileNotFoundError("The dataset has no training split")
        class_names = _read_classes(splits["train"])
        names_by_id = dict(enumerate(class_names))
        workers = int(kwargs.get("workers") or 0)
        train_data = DetectionData(splits["train"], imgsz, chosen, train=True, cache=bool(kwargs.get("cache")))
        if len(train_data) == 0:
            raise ValueError("The training split has no readable images")
        sampler = RandomSampler(train_data, num_samples=min(epoch_images or len(train_data), len(train_data)))
        train_loader = DataLoader(train_data, batch, sampler=sampler, collate_fn=collate, num_workers=workers)
        val_loader = self._val_loader(splits, batch, workers)
        if val_loader is None:
            logger.warning("No validation split: the last epoch is kept and no metrics are reported")

        # 2. Model and schedule
        lr = float(kwargs.get("lr0") or 1e-3)
        decay = kwargs.get("weight_decay")
        model = starting_model(self.size, len(class_names), self.pretrained_backbone).to(device)
        averaged = AveragedWeights(model)
        self.model = averaged.model
        # Pretrained features need only small changes; random ones need to learn
        # as fast as everything else.
        backbone_lr = lr * _BACKBONE_LR_FACTOR if self.pretrained_backbone else lr
        optimizer = _optimizer(model, lr, backbone_lr, 0.05 if decay is None else float(decay))
        total_steps = epochs * len(train_loader)
        warmup = kwargs.get("warmup_epochs")
        warmup_steps = min(round((3.0 if warmup is None else float(warmup)) * len(train_loader)), total_steps // 5)
        scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, _schedule(
            total_steps, warmup_steps, float(kwargs.get("lrf") or 0.01), bool(kwargs.get("cos_lr"))
        ))
        use_amp = bool(kwargs.get("amp", True)) and device.type == "cuda"
        scaler = torch.amp.GradScaler("cuda", enabled=use_amp)
        logger.info("Seefold Detect training: %s, %d classes, %d images, epochs=%d, batch=%d, imgsz=%d, lr=%s, device=%s",
                    self.size, len(class_names), len(train_data), epochs, batch, imgsz, lr, device)

        # 3. Output
        run_dir = Path(project) / name
        best_pt = run_dir / "weights" / "best.pt"
        best_pt.parent.mkdir(parents=True, exist_ok=True)
        last_pt = best_pt.with_name("last.pt")
        parts = {"model": model, "averaged": averaged.model, "optimizer": optimizer,
                 "scheduler": scheduler, "scaler": scaler}
        first_epoch, best_map, best, stale = 1, -1.0, {}, 0
        if resumable and last_pt.is_file():
            state = torch.load(last_pt, map_location=device, weights_only=True)
            for key, part in parts.items():
                part.load_state_dict(state[key])
            averaged.steps, best_map, best, stale = (state[k] for k in ("steps", "best_map", "best", "stale"))
            first_epoch = state["epoch"] + 1
            # Not the images the first epochs already drew.
            set_seed(int(kwargs.get("seed") or 0) + state["epoch"])
            logger.info("Continuing after epoch %d", state["epoch"])
        else:
            # A re-used run directory must not mix two runs' rows.
            (run_dir / "results.csv").unlink(missing_ok=True)

        close_mosaic = int(kwargs.get("close_mosaic") or 0)
        # At most the last third: a short run would otherwise never use mosaic.
        plain_from = epochs - min(close_mosaic, epochs // 3)
        patience = None if strict_epochs else int(kwargs.get("patience") or 0) or None
        epoch = first_epoch - 1

        # 4. Training loop
        for epoch in range(first_epoch, epochs + 1):
            if epoch > plain_from:
                train_data.close_mosaic()
            model.train()
            sums, counted = {"loss": 0.0, "cls": 0.0, "box": 0.0}, 0
            for images, targets in train_loader:
                images = images.to(device).float() / 255
                targets = [{k: v.to(device) for k, v in t.items()} for t in targets]
                with torch.amp.autocast("cuda", enabled=use_amp):
                    predictions = model(images)
                losses = detection_loss(predictions, targets)

                optimizer.zero_grad(set_to_none=True)
                if torch.isfinite(losses["loss"]):
                    scaler.scale(losses["loss"]).backward()
                    scaler.unscale_(optimizer)
                    torch.nn.utils.clip_grad_norm_(model.parameters(), max_norm=10.0)
                    scaler.step(optimizer)
                    scaler.update()
                    averaged.update(model)
                    counted += 1
                    for key in sums:
                        sums[key] += losses[key].item()
                else:
                    # A single bad batch shouldn't poison every weight in the model.
                    logger.warning("Non-finite loss at epoch %d, skipping batch", epoch)
                scheduler.step()
                # Lets a cancel request take effect mid-epoch.
                if on_batch_end:
                    on_batch_end(TrainerState(epoch=epoch - 1, epochs=epochs))
            if counted == 0:
                raise RuntimeError("Training diverged: every batch had a non-finite loss. Lower the learning rate")

            means = {key: value / counted for key, value in sums.items()}
            metrics = {"train/loss": means["loss"], "train/cls_loss": means["cls"], "train/box_loss": means["box"]}
            if val_loader is not None:
                result = evaluate(averaged.model, val_loader, device, names_by_id)
                scores = result["metrics"]
                metrics.update({
                    "metrics/precision(B)": scores["precision"], "metrics/recall(B)": scores["recall"],
                    "metrics/mAP50(B)": scores["map50"], "metrics/mAP50-95(B)": scores["map50-95"],
                })
                improved = scores["map50-95"] > best_map
                if improved:
                    best_map, best = scores["map50-95"], result
            else:
                # Training loss jumps when mosaic turns off, so it cannot pick
                # an epoch. The averaged weights of the last one are the safe choice.
                improved = True
            if improved:
                self._save(averaged.model, best_pt, class_names)
            stale = 0 if improved else stale + 1
            if resumable:
                partial = last_pt.with_suffix(".tmp")
                torch.save({**{key: part.state_dict() for key, part in parts.items()}, "epoch": epoch,
                            "steps": averaged.steps, "best_map": best_map, "best": best, "stale": stale}, partial)
                partial.replace(last_pt)

            append_results_row(run_dir, {
                "epoch": epoch, **{k: round(v, 6) for k, v in metrics.items()},
                "lr/pg0": optimizer.param_groups[-1]["lr"],
            })
            logger.info("Epoch %d/%d: loss %.4f, mAP50-95 %s", epoch, epochs, means["loss"],
                        f"{metrics['metrics/mAP50-95(B)']:.4f}" if val_loader is not None else "n/a")

            if on_epoch_end:
                state = TrainerState(epoch=epoch - 1, epochs=epochs, metrics=metrics)
                try:
                    on_epoch_end(state)
                except TrainingCancelledException:
                    raise
                except Exception as error:
                    logger.error("Epoch callback error: %s", error)
                if state.stop:
                    break
            if patience and stale >= patience:
                logger.info("Early stopping: no improvement for %d epochs", patience)
                break

        return {
            "success": True,
            "epochs_completed": epoch,
            "model_path": str(best_pt),
            "results_dir": str(run_dir),
            "metrics": best.get("metrics", dict(_NO_METRICS)),
            "per_class_metrics": best.get("per_class_metrics", []),
            "confusion_matrix_path": None,
        }

    def _val_loader(self, splits: Dict[str, str], batch: int, workers: int = 0) -> Optional[DataLoader]:
        if "val" not in splits:
            return None
        data = DetectionData(splits["val"], self.imgsz)
        return DataLoader(data, batch, collate_fn=collate, num_workers=workers) if len(data) else None

    def _save(self, model: SeefoldDetector, path: Path, class_names: list):
        """Write weights with what is needed to use them, so one file is enough."""
        partial = path.with_suffix(".tmp")
        torch.save({
            "format": "seefold-detect",
            "size": self.size,
            "imgsz": self.imgsz,
            "class_names": class_names,
            "weights": {k: v.cpu() for k, v in model.state_dict().items()},
        }, partial)
        partial.replace(path)

    def validate(self, data_yaml: str = "", **kwargs) -> Dict[str, Any]:
        """Evaluate the trained model against the val split of a YOLO data.yaml."""
        if self.model is None:
            raise RuntimeError("No trained model loaded. Call train() first")
        splits = yolo_yaml_to_coco_json(data_yaml)
        loader = self._val_loader(splits, int(kwargs.get("batch", _DEFAULT_BATCH)))
        if loader is None:
            raise FileNotFoundError("Dataset has no validation split to evaluate against")
        return evaluate(self.model, loader, self.device, dict(enumerate(_read_classes(splits["val"]))))

    def export(self, format: str = "onnx", **kwargs) -> str:
        return ""
