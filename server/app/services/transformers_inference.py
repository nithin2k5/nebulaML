"""
Transformers inference: runs any fine-tuned Hugging Face detection checkpoint.

Loads through the Auto classes, so a run trained from DETR, YOLOS, RT-DETR,
RT-DETRv2, D-FINE or any other supported architecture loads the same way —
including runs saved before this module was generalised, whose hf_model
directories carry their architecture in config.json.

Matches the BaseInference interface so it can be used interchangeably
with YOLOInference.
"""
import json
import logging
from pathlib import Path
from typing import Any, Dict, List

import numpy as np
import torch
from PIL import Image

from app.services.base_inference import BaseInference
from app.services.transformers_trainer import accepts_pixel_mask, pad_batch

logger = logging.getLogger(__name__)


def _get_device():
    if torch.cuda.is_available():
        return torch.device("cuda")
    if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


class TransformersInference(BaseInference):
    """Inference engine for fine-tuned Hugging Face object detectors."""

    def __init__(self, model_path: str):
        from transformers import AutoImageProcessor, AutoModelForObjectDetection

        self.device = _get_device()
        model_path = Path(model_path)

        # Resolve the run directory from the weights path
        if model_path.is_file():
            # e.g. .../job_xxx/weights/best.pt  →  .../job_xxx
            run_dir = model_path.parent.parent
        elif model_path.name == "model_meta.json":
            run_dir = model_path.parent
        else:
            run_dir = model_path

        hf_dir = run_dir / "weights" / "hf_model"
        meta_path = run_dir / "model_meta.json"

        if not meta_path.exists():
            raise FileNotFoundError(f"model_meta.json not found at {meta_path}")

        with open(meta_path, "r") as f:
            self.meta = json.load(f)

        self.class_names = self.meta.get("class_names", [])

        self.processor = AutoImageProcessor.from_pretrained(str(hf_dir))
        self.model = AutoModelForObjectDetection.from_pretrained(str(hf_dir))
        self.model.to(self.device)
        self.model.eval()
        self._use_mask = accepts_pixel_mask(self.model)

    def _to_pil(self, image) -> Image.Image:
        """Convert various image types to PIL Image."""
        if isinstance(image, Image.Image):
            return image.convert("RGB")
        if isinstance(image, np.ndarray):
            return Image.fromarray(image).convert("RGB")
        if isinstance(image, (str, Path)):
            return Image.open(image).convert("RGB")
        return image

    def _detections(self, result, width: int, height: int) -> List[Dict[str, Any]]:
        detections = []
        for score, label_id, box in zip(result["scores"], result["labels"], result["boxes"]):
            x1, y1, x2, y2 = box.tolist()
            cls_id = label_id.item()
            cls_name = self.class_names[cls_id] if cls_id < len(self.class_names) else str(cls_id)

            # Normalized center format
            cx = ((x1 + x2) / 2) / width
            cy = ((y1 + y2) / 2) / height
            bw = (x2 - x1) / width
            bh = (y2 - y1) / height

            detections.append({
                "class_id": cls_id,
                "class_name": cls_name,
                "confidence": round(score.item(), 4),
                "bbox": [round(x1, 1), round(y1, 1), round(x2, 1), round(y2, 1)],
                "bbox_normalized": [round(cx, 6), round(cy, 6), round(bw, 6), round(bh, 6)],
            })
        return detections

    def predict(
        self,
        image: Any,
        conf_threshold: float = 0.25,
        iou_threshold: float = 0.45,
        agnostic_nms: bool = False,
        augment: bool = False,
    ) -> List[Dict[str, Any]]:
        """Run inference on a single image."""
        return self.predict_batch([image], conf_threshold, iou_threshold, agnostic_nms, augment)[0]

    def predict_batch(
        self,
        images: List[Any],
        conf_threshold: float = 0.25,
        iou_threshold: float = 0.45,
        agnostic_nms: bool = False,
        augment: bool = False,
    ) -> List[List[Dict[str, Any]]]:
        """Run inference on several images in one forward pass.

        DETR-style processors return each image at its own size, so the batch
        is padded with a mask rather than stacked.
        """
        if not images:
            return []
        pil_images = [self._to_pil(img) for img in images]
        sizes = [(img.height, img.width) for img in pil_images]

        encoded = [
            self.processor(images=img, return_tensors="pt")["pixel_values"].squeeze(0)
            for img in pil_images
        ]
        batch = pad_batch(encoded)
        inputs = {"pixel_values": batch["pixel_values"].to(self.device)}
        if self._use_mask:
            inputs["pixel_mask"] = batch["pixel_mask"].to(self.device)

        with torch.no_grad():
            outputs = self.model(**inputs)

        results = self.processor.post_process_object_detection(
            outputs,
            target_sizes=torch.tensor(sizes),
            threshold=conf_threshold,
        )
        return [
            self._detections(result, width, height)
            for result, (height, width) in zip(results, sizes)
        ]


# Earlier name, kept so anything importing it still resolves.
RTDetrInference = TransformersInference
