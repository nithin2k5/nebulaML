"""
Seefold Detect inference: runs a trained detector behind the shared interface.
"""
from pathlib import Path
from typing import Any, Dict, List

import numpy as np
import torch
from PIL import Image

from app.services.base_inference import BaseInference
from app.services.seefold_data import letterbox, read_rgb, to_tensor
from app.services.seefold_model import load_checkpoint, ready_weights, select_boxes
from app.services.seefold_trainer import pick_device

# Bounds device memory; a longer list is run in pieces.
_BATCH = 8


def _to_rgb(image: Any) -> np.ndarray:
    if isinstance(image, (str, Path)):
        return read_rgb(str(image))
    if isinstance(image, np.ndarray):
        image = Image.fromarray(image)
    return np.asarray(image.convert("RGB"))


class SeefoldInference(BaseInference):
    def __init__(self, model_path: str):
        # A catalogue name, such as "seefold-s", means the pretrained detector.
        model_path = ready_weights(str(model_path)) or model_path
        if not Path(model_path).is_file():
            raise FileNotFoundError(
                f"No Seefold Detect weights at '{model_path}'. This server has no pretrained "
                "ones: train it on a project first, then use that run"
            )
        self.device = pick_device()
        self.model, saved = load_checkpoint(str(model_path), self.device)
        self.class_names: List[str] = saved["class_names"]
        self.imgsz: int = saved["imgsz"]

    def predict(
        self,
        image: Any,
        conf_threshold: float = 0.25,
        iou_threshold: float = 0.45,
        agnostic_nms: bool = False,
        augment: bool = False,
    ) -> List[Dict[str, Any]]:
        return self.predict_batch([image], conf_threshold, iou_threshold, agnostic_nms, augment)[0]

    def predict_batch(
        self,
        images: List[Any],
        conf_threshold: float = 0.25,
        iou_threshold: float = 0.45,
        agnostic_nms: bool = False,
        augment: bool = False,
    ) -> List[List[Dict[str, Any]]]:
        results = []
        for start in range(0, len(images), _BATCH):
            arrays = [_to_rgb(image) for image in images[start:start + _BATCH]]
            squares, scales = zip(*(letterbox(array, self.imgsz) for array in arrays))
            batch = torch.stack([to_tensor(square) for square in squares])
            with torch.inference_mode():
                logits, boxes, _, _ = self.model(batch.to(self.device).float() / 255)
            for i, array in enumerate(arrays):
                found = select_boxes(logits[i], boxes[i], conf_threshold, iou_threshold, agnostic_nms)
                results.append(self._format(found, scales[i], array.shape[1], array.shape[0]))
        return results

    def _format(self, found, scales, width: int, height: int) -> List[Dict[str, Any]]:
        detections = []
        limit = np.array([width, height] * 2, dtype=np.float32)
        boxes = (found["boxes"].numpy() / np.array(scales * 2, dtype=np.float32)).clip(0, limit)
        for (x1, y1, x2, y2), score, label in zip(
            boxes.tolist(), found["scores"].tolist(), found["labels"].tolist()
        ):
            if x2 <= x1 or y2 <= y1:
                continue  # entirely in the padding
            detections.append({
                "class_id": label,
                "class_name": self.class_names[label],
                "confidence": round(score, 4),
                "bbox": [round(x1, 1), round(y1, 1), round(x2, 1), round(y2, 1)],
                "bbox_normalized": [
                    round((x1 + x2) / 2 / width, 6), round((y1 + y2) / 2 / height, 6),
                    round((x2 - x1) / width, 6), round((y2 - y1) / height, 6),
                ],
            })
        return detections
