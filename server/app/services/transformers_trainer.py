"""
Transformers trainer: fine-tunes any Hugging Face object-detection checkpoint.

This started as an RT-DETR-only trainer hard-wired to RTDetrForObjectDetection.
It now loads through AutoModelForObjectDetection / AutoImageProcessor, so every
architecture the installed `transformers` supports for detection (DETR,
Conditional DETR, Deformable DETR, YOLOS, RT-DETR, RT-DETRv2, D-FINE, ...)
trains through the same loop. What differs between them is handled here:

- Input size. RT-DETR-style processors resize to a fixed height x width;
  DETR-style ones resize the shortest edge and cap the longest. `imgsz` is
  mapped onto whichever the checkpoint's processor uses.
- Padding. DETR-style processors produce images of varying size, so a batch is
  padded to its largest image and given a pixel mask. Models whose forward()
  takes no pixel_mask (YOLOS) are not passed one.

Accepts the same parameters as YOLOTrainer so the training endpoint can call
`trainer.train(**train_params)` interchangeably.
"""
import inspect
import json
import logging
from pathlib import Path
from typing import Any, Dict, Optional

import torch
from PIL import Image
from torch.utils.data import DataLoader, Dataset

from app.services.base_trainer import (
    BaseTrainer,
    TrainerState,
    TrainingCancelledException,
    append_results_row,
    set_seed,
)
from app.services.dataset_converter import yolo_yaml_to_coco_json
from app.services.detection_metrics import evaluate_detections

logger = logging.getLogger(__name__)

# DETR's own recipe: shortest edge 800, longest 1333. Keeping the ratio means a
# requested imgsz scales both edges the way the checkpoint was trained.
_DETR_LONG_EDGE_RATIO = 1333 / 800
_BACKBONE_LR_FACTOR = 0.1


def _get_device(requested=None):
    """Auto-detect best device: cuda → mps → cpu."""
    if requested and requested != "auto":
        return torch.device(requested)
    if torch.cuda.is_available():
        return torch.device("cuda")
    if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


def _size_keys(size) -> set:
    """The populated keys of a processor's `size`, which is a dict or a SizeDict."""
    if not size:
        return set()
    if isinstance(size, dict):
        return {k for k, v in size.items() if v is not None}
    return {
        k for k in ("height", "width", "shortest_edge", "longest_edge")
        if getattr(size, k, None) is not None
    }


def processor_size_for(size, imgsz: int) -> Optional[Dict[str, int]]:
    """The `size` override that makes a processor resize to `imgsz`.

    None when the processor uses a scheme this does not recognise, in which
    case its own default is kept rather than guessed at.
    """
    keys = _size_keys(size)
    if {"height", "width"} <= keys:
        return {"height": imgsz, "width": imgsz}
    if "shortest_edge" in keys:
        return {"shortest_edge": imgsz, "longest_edge": int(round(imgsz * _DETR_LONG_EDGE_RATIO))}
    return None


def load_processor(checkpoint: str, imgsz: Optional[int] = None):
    """Load a checkpoint's image processor, resized to `imgsz` when given."""
    from transformers import AutoImageProcessor

    processor = AutoImageProcessor.from_pretrained(checkpoint)
    if imgsz:
        override = processor_size_for(getattr(processor, "size", None), int(imgsz))
        if override:
            processor = AutoImageProcessor.from_pretrained(checkpoint, size=override)
        else:
            logger.info("Processor for %s has no recognised size scheme; keeping its default", checkpoint)
    return processor


def pad_batch(pixel_values: list) -> Dict[str, torch.Tensor]:
    """Stack CHW images, padding to the largest with a 1/0 validity mask.

    Done here rather than with processor.pad(), whose signature has changed
    across transformers releases.
    """
    max_h = max(p.shape[-2] for p in pixel_values)
    max_w = max(p.shape[-1] for p in pixel_values)
    batch = torch.zeros((len(pixel_values), pixel_values[0].shape[0], max_h, max_w),
                        dtype=pixel_values[0].dtype)
    mask = torch.zeros((len(pixel_values), max_h, max_w), dtype=torch.int64)
    for i, p in enumerate(pixel_values):
        h, w = p.shape[-2:]
        batch[i, :, :h, :w] = p
        mask[i, :h, :w] = 1
    return {"pixel_values": batch, "pixel_mask": mask}


def accepts_pixel_mask(model) -> bool:
    return "pixel_mask" in inspect.signature(model.forward).parameters


def _forward_inputs(batch_data: Dict[str, Any], device, use_mask: bool) -> Dict[str, Any]:
    inputs = {"pixel_values": batch_data["pixel_values"].to(device)}
    if use_mask and "pixel_mask" in batch_data:
        inputs["pixel_mask"] = batch_data["pixel_mask"].to(device)
    return inputs


class _COCODataset(Dataset):
    """COCO-format training split, encoded by the checkpoint's processor."""

    def __init__(self, json_path: str, processor):
        with open(json_path, "r") as f:
            self.coco = json.load(f)
        self.processor = processor
        self.images = {img["id"]: img for img in self.coco["images"]}
        self.ann_by_img = {}
        for ann in self.coco["annotations"]:
            self.ann_by_img.setdefault(ann["image_id"], []).append(ann)
        self.image_ids = list(self.images.keys())

    def __len__(self):
        return len(self.image_ids)

    def __getitem__(self, idx):
        img_id = self.image_ids[idx]
        img_info = self.images[img_id]
        image = Image.open(img_info["file_name"]).convert("RGB")

        anns = self.ann_by_img.get(img_id, [])
        target = {
            "image_id": img_id,
            "annotations": [
                {
                    "bbox": ann["bbox"],           # COCO [x,y,w,h]
                    "category_id": ann["category_id"],
                    "area": ann["area"],
                    "iscrowd": 0,
                    "image_id": img_id,
                    "id": ann["id"],
                }
                for ann in anns
            ],
        }

        encoding = self.processor(images=image, annotations=target, return_tensors="pt")
        labels = encoding["labels"]
        return {
            "pixel_values": encoding["pixel_values"].squeeze(0),
            "labels": labels[0] if isinstance(labels, (list, tuple)) else labels,
        }


def _collate(batch):
    out = pad_batch([b["pixel_values"] for b in batch])
    out["labels"] = [b["labels"] for b in batch]
    return out


class _COCOValDataset(Dataset):
    """Validation view of a COCO split.

    Unlike the training dataset this keeps the original image size and absolute
    xyxy ground-truth boxes, which post-processing needs to map predictions back
    into image coordinates.
    """

    def __init__(self, json_path: str, processor):
        with open(json_path, "r") as f:
            coco = json.load(f)
        self.processor = processor
        self.images = {img["id"]: img for img in coco["images"]}
        self.ann_by_img = {}
        for ann in coco["annotations"]:
            self.ann_by_img.setdefault(ann["image_id"], []).append(ann)
        self.image_ids = list(self.images.keys())

    def __len__(self):
        return len(self.image_ids)

    def __getitem__(self, idx):
        img_id = self.image_ids[idx]
        img_info = self.images[img_id]
        image = Image.open(img_info["file_name"]).convert("RGB")

        encoding = self.processor(images=image, return_tensors="pt")

        boxes, labels = [], []
        for ann in self.ann_by_img.get(img_id, []):
            x, y, w, h = ann["bbox"]
            boxes.append([x, y, x + w, y + h])
            labels.append(ann["category_id"])

        return {
            "pixel_values": encoding["pixel_values"].squeeze(0),
            "size": (img_info["height"], img_info["width"]),
            "boxes": torch.tensor(boxes, dtype=torch.float32).reshape(-1, 4),
            "labels": torch.tensor(labels, dtype=torch.int64).reshape(-1),
        }


def _collate_val(batch):
    out = pad_batch([b["pixel_values"] for b in batch])
    out["sizes"] = [b["size"] for b in batch]
    out["targets"] = [{"boxes": b["boxes"], "labels": b["labels"]} for b in batch]
    return out


class TransformersDetectionTrainer(BaseTrainer):
    """Fine-tune a Hugging Face object-detection checkpoint."""

    def __init__(self, checkpoint: str = "PekingU/rtdetr_r50vd"):
        self.checkpoint = checkpoint
        self.device = _get_device()
        self.model = None
        self.processor = None

    @staticmethod
    @torch.no_grad()
    def _evaluate(model, processor, val_loader, device, class_names: Dict[int, str]) -> Dict[str, Any]:
        """Run the model over the validation split and return COCO-style metrics."""
        was_training = model.training
        model.eval()
        use_mask = accepts_pixel_mask(model)

        predictions, targets = [], []
        for batch_data in val_loader:
            outputs = model(**_forward_inputs(batch_data, device, use_mask))
            # A low threshold keeps the tail of the PR curve intact for AP.
            processed = processor.post_process_object_detection(
                outputs,
                threshold=0.001,
                target_sizes=torch.tensor(batch_data["sizes"], device=device),
            )
            for result, target in zip(processed, batch_data["targets"]):
                predictions.append({
                    "boxes": result["boxes"].detach().cpu().numpy(),
                    "scores": result["scores"].detach().cpu().numpy(),
                    "labels": result["labels"].detach().cpu().numpy(),
                })
                targets.append({
                    "boxes": target["boxes"].numpy(),
                    "labels": target["labels"].numpy(),
                })

        if was_training:
            model.train()
        return evaluate_detections(predictions, targets, class_names)

    # ── Accept the same **kwargs that run_training() passes ───────────
    def train(
        self,
        data_yaml: str = "",          # path to YOLO data.yaml
        epochs: int = 50,
        imgsz: int = 640,
        batch: int = 4,
        name: str = "transformers_run",
        project: str = "runs/detect",
        exist_ok: bool = True,
        strict_epochs: bool = False,
        augmentations: Optional[dict] = None,
        **kwargs,
    ) -> Dict[str, Any]:
        """Fine-tune the checkpoint. Converts YOLO YAML → COCO JSON internally."""

        try:
            from transformers import AutoModelForObjectDetection
        except ImportError as e:
            raise RuntimeError(
                "Transformer detectors require the 'transformers' package. "
                "Install with: pip install 'transformers>=4.53'"
            ) from e

        lr = float(kwargs.pop("lr0", None) or 5e-5)
        device_req = kwargs.pop("device", None)
        device = _get_device(device_req) if device_req else self.device

        # Callback support — the endpoint passes these to drive progress and cancellation
        epoch_end_cb = kwargs.pop("on_train_epoch_end", None)
        batch_end_cb = kwargs.pop("on_train_batch_end", None)
        job_info = kwargs.pop("job_info", None)
        if job_info is not None:
            job_info["device_used"] = str(device)

        set_seed(int(kwargs.pop("seed", 0)), bool(kwargs.pop("deterministic", False)))
        workers = int(kwargs.pop("workers", 0) or 0)
        # Strict mode already sets patience to epochs + 1 in the endpoint, so
        # early stopping never fires there.
        patience = kwargs.pop("patience", None)
        patience = int(patience) if patience else None

        if batch < 1:
            # -1 selects ultralytics AutoBatch; these hand-rolled loops need a concrete size.
            batch = 4
            logger.info("Automatic batch sizing is not supported here, using batch=%d", batch)

        logger.info("Transformers training: checkpoint=%s, epochs=%d, lr=%s, imgsz=%s, device=%s",
                    self.checkpoint, epochs, lr, imgsz, device)

        # 1. Convert YOLO dataset to COCO JSON
        coco_paths = yolo_yaml_to_coco_json(data_yaml)
        if "train" not in coco_paths:
            raise FileNotFoundError("COCO conversion produced no training split")
        train_json = coco_paths["train"]

        with open(train_json, "r") as f:
            coco_data = json.load(f)
        categories = sorted(coco_data["categories"], key=lambda c: c["id"])
        id2label = {c["id"]: c["name"] for c in categories}
        label2id = {c["name"]: c["id"] for c in categories}
        num_classes = len(categories)

        # 2. Load processor + model
        processor = load_processor(self.checkpoint, imgsz)
        model = AutoModelForObjectDetection.from_pretrained(
            self.checkpoint,
            num_labels=num_classes,
            id2label=id2label,
            label2id=label2id,
            ignore_mismatched_sizes=True,
        )
        model.to(device)
        self.model = model
        self.processor = processor
        self.device = device
        use_mask = accepts_pixel_mask(model)
        architecture = getattr(model.config, "model_type", "")

        # 3. Dataset + DataLoader
        train_ds = _COCODataset(train_json, processor)
        train_loader = DataLoader(
            train_ds, batch_size=batch, shuffle=True,
            collate_fn=_collate, num_workers=workers,
        )

        class_names = {c["id"]: c["name"] for c in categories}
        val_loader = None
        if "val" in coco_paths:
            val_ds = _COCOValDataset(coco_paths["val"], processor)
            if len(val_ds) > 0:
                val_loader = DataLoader(
                    val_ds, batch_size=batch, shuffle=False,
                    collate_fn=_collate_val, num_workers=workers,
                )
        if val_loader is None:
            logger.warning(
                "No validation split available — checkpoint selection will fall back to "
                "training loss and reported metrics will be empty."
            )

        # 4. Optimizer. The pretrained backbone is tuned at a tenth of the
        # head's rate — the standard DETR fine-tuning recipe; one flat rate
        # either barely moves the new head or wrecks the backbone's features.
        backbone, rest = [], []
        for param_name, param in model.named_parameters():
            if param.requires_grad:
                (backbone if "backbone" in param_name else rest).append(param)
        param_groups = [{"params": rest, "lr": lr}]
        if backbone:
            param_groups.append({"params": backbone, "lr": lr * _BACKBONE_LR_FACTOR})
        optimizer = torch.optim.AdamW(
            param_groups, lr=lr,
            weight_decay=float(kwargs.pop("weight_decay", None) or 1e-4),
        )
        if bool(kwargs.pop("cos_lr", True)):
            lr_scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=epochs)
        else:
            lr_scheduler = torch.optim.lr_scheduler.StepLR(
                optimizer, step_size=max(epochs // 3, 1), gamma=0.1
            )

        use_amp = bool(kwargs.pop("amp", True)) and device.type == "cuda"
        scaler = torch.amp.GradScaler("cuda", enabled=use_amp)

        run_dir = Path(project) / name
        weights_dir = run_dir / "weights"
        weights_dir.mkdir(parents=True, exist_ok=True)
        best_pt = weights_dir / "best.pt"
        results_csv = run_dir / "results.csv"
        if results_csv.exists():
            results_csv.unlink()  # a re-used run directory must not mix two runs' rows

        best_loss = float("inf")
        best_map = -1.0
        best_eval: Dict[str, Any] = {}
        epochs_without_improvement = 0

        def _save_best():
            torch.save(model.state_dict(), best_pt)
            # The HF directory is what inference loads; best.pt is kept so the
            # rest of the app can find "the weights" at the usual path.
            hf_dir = weights_dir / "hf_model"
            model.save_pretrained(hf_dir)
            processor.save_pretrained(hf_dir)

        # 5. Training loop
        model.train()
        epoch = 0
        for epoch in range(1, epochs + 1):
            epoch_loss = 0.0
            for batch_data in train_loader:
                inputs = _forward_inputs(batch_data, device, use_mask)
                labels = [
                    {k: v.to(device) for k, v in t.items()} for t in batch_data["labels"]
                ]
                with torch.amp.autocast("cuda", enabled=use_amp):
                    outputs = model(**inputs, labels=labels)
                    loss = outputs.loss

                if not torch.isfinite(loss):
                    # A single bad batch shouldn't poison every weight in the model.
                    logger.warning("Non-finite loss at epoch %d, skipping batch", epoch)
                    optimizer.zero_grad(set_to_none=True)
                    continue

                optimizer.zero_grad(set_to_none=True)
                scaler.scale(loss).backward()
                scaler.unscale_(optimizer)
                # DETR-family training is unstable without tight gradient clipping.
                torch.nn.utils.clip_grad_norm_(model.parameters(), max_norm=0.1)
                scaler.step(optimizer)
                scaler.update()
                epoch_loss += loss.item()

                # Lets a cancel request take effect mid-epoch rather than waiting
                # for the epoch (and its validation pass) to finish.
                if batch_end_cb:
                    batch_end_cb(TrainerState(epoch=epoch - 1, epochs=epochs))

            lr_scheduler.step()
            avg_loss = epoch_loss / max(len(train_loader), 1)

            epoch_metrics = {"train/loss": avg_loss}
            improved = False
            if val_loader is not None:
                evaluation = self._evaluate(model, processor, val_loader, device, class_names)
                val_metrics = evaluation["metrics"]
                epoch_metrics.update({
                    "metrics/mAP50(B)": val_metrics["map50"],
                    "metrics/mAP50-95(B)": val_metrics["map50-95"],
                    "metrics/precision(B)": val_metrics["precision"],
                    "metrics/recall(B)": val_metrics["recall"],
                })
                # Select on validation mAP so the saved checkpoint is not just the
                # one that overfit the training split hardest.
                if val_metrics["map50-95"] > best_map:
                    best_map = val_metrics["map50-95"]
                    best_eval = evaluation
                    improved = True
            elif avg_loss < best_loss:
                best_loss = avg_loss
                improved = True

            if improved:
                _save_best()
                epochs_without_improvement = 0
            else:
                epochs_without_improvement += 1

            append_results_row(run_dir, {
                "epoch": epoch,
                "train/loss": round(avg_loss, 6),
                "metrics/precision(B)": epoch_metrics.get("metrics/precision(B)", ""),
                "metrics/recall(B)": epoch_metrics.get("metrics/recall(B)", ""),
                "metrics/mAP50(B)": epoch_metrics.get("metrics/mAP50(B)", ""),
                "metrics/mAP50-95(B)": epoch_metrics.get("metrics/mAP50-95(B)", ""),
                "lr/pg0": optimizer.param_groups[0]["lr"],
            })

            # Epoch-end callback (mimics YOLO trainer_obj interface)
            if epoch_end_cb:
                obj = TrainerState(epoch=epoch - 1, epochs=epochs, metrics=epoch_metrics)
                try:
                    epoch_end_cb(obj)
                except TrainingCancelledException:
                    raise
                except Exception as cb_err:
                    logger.error("Epoch callback error: %s", cb_err)
                if obj.stop:
                    logger.info("Training cancelled by user at epoch %d", epoch)
                    break

            logger.info(
                "Epoch %d/%d — loss: %.4f, mAP50-95: %s",
                epoch, epochs, avg_loss,
                f"{epoch_metrics['metrics/mAP50-95(B)']:.4f}" if val_loader is not None else "n/a",
            )

            # patience used to be accepted and ignored here, so a run with a
            # plateaued validation mAP kept going to the last epoch.
            if patience and epochs_without_improvement >= patience:
                logger.info("Early stopping: no improvement for %d epochs", patience)
                break

        meta = {
            "backend": "transformers",
            "architecture": architecture,
            "checkpoint": self.checkpoint,
            "imgsz": imgsz,
            "num_classes": num_classes,
            "class_names": [c["name"] for c in categories],
        }
        with open(run_dir / "model_meta.json", "w") as f:
            json.dump(meta, f)

        return {
            "success": True,
            "epochs_completed": epoch,
            "model_path": str(best_pt),
            "results_dir": str(run_dir),
            "metrics": best_eval.get("metrics", {
                "map50": 0.0,
                "map50-95": 0.0,
                "precision": 0.0,
                "recall": 0.0,
            }),
            "per_class_metrics": best_eval.get("per_class_metrics", []),
            "confusion_matrix_path": None,
        }

    def validate(self, data_yaml: str = "", **kwargs) -> Dict[str, Any]:
        """Evaluate the current model against the val split of a YOLO data.yaml."""
        if self.model is None or self.processor is None:
            raise RuntimeError("No trained model loaded — call train() first")

        coco_paths = yolo_yaml_to_coco_json(data_yaml)
        if "val" not in coco_paths:
            raise FileNotFoundError("Dataset has no validation split to evaluate against")

        with open(coco_paths["val"], "r") as f:
            categories = sorted(json.load(f)["categories"], key=lambda c: c["id"])
        class_names = {c["id"]: c["name"] for c in categories}

        val_loader = DataLoader(
            _COCOValDataset(coco_paths["val"], self.processor),
            batch_size=int(kwargs.get("batch", 4)), shuffle=False,
            collate_fn=_collate_val, num_workers=int(kwargs.get("workers", 0) or 0),
        )
        return self._evaluate(self.model, self.processor, val_loader, self.device, class_names)

    def export(self, format: str = "onnx", **kwargs) -> str:
        return ""


# Earlier name, kept so anything importing it still resolves.
RTDetrTrainer = TransformersDetectionTrainer
