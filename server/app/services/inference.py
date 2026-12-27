from typing import Any, Dict, List

import torch
from ultralytics import YOLO


class YOLOInference:
    """YOLO model inference handler"""

    def __init__(self, model_path: str = "yolov8n.pt"):
        """
        Initialize YOLO model

        Args:
            model_path: Path to YOLO model weights
        """
        self.model = YOLO(model_path)
        if torch.cuda.is_available():
            self.device = 'cuda'
        elif hasattr(torch.backends, 'mps') and torch.backends.mps.is_available():
            self.device = 'mps'
        else:
            self.device = 'cpu'

    def predict(
        self,
        image: Any,
        conf_threshold: float = 0.25,
        iou_threshold: float = 0.45,
        agnostic_nms: bool = False,
        augment: bool = False
    ) -> List[Dict[str, Any]]:
        """
        Run inference on an image

        Args:
            image: Path to input image, PIL Image, or numpy array
            conf_threshold: Confidence threshold for detections
            iou_threshold: IoU threshold for NMS
            agnostic_nms: If True, perform class-agnostic NMS
            augment: If True, perform Test Time Augmentation (TTA)

        Returns:
            List of detection dictionaries
        """
        results = self.model(
            image,
            conf=conf_threshold,
            iou=iou_threshold,
            device=self.device,
            agnostic_nms=agnostic_nms,
            augment=augment
        )

        return [item for result in results for item in self._detections(result)]

    def _detections(self, result):
        # One device transfer for the image, including all classes and scores.
        # Reading individual scalar tensors would synchronize each box.
        if result.boxes is None or not len(result.boxes):
            return []
        boxes = result.boxes.cpu()
        labels = boxes.cls.tolist()
        scores = boxes.conf.tolist()
        coords = boxes.xyxy.tolist()
        normalized = boxes.xywhn.tolist()
        masks = getattr(result, "masks", None)
        polygons = masks.xy if masks is not None else []
        names = self.model.names
        detections = []
        for idx, label in enumerate(labels):
            detection = {
                "class_id": int(label),
                "class_name": names[int(label)],
                "confidence": scores[idx],
                "bbox": coords[idx],
                "bbox_normalized": normalized[idx],
            }
            if idx < len(polygons) and polygons[idx] is not None and len(polygons[idx]):
                detection["polygon"] = polygons[idx].flatten().tolist()
            detections.append(detection)
        return detections

    def predict_batch(
        self,
        images: List[Any],
        conf_threshold: float = 0.25,
        iou_threshold: float = 0.45,
        agnostic_nms: bool = False,
        augment: bool = False
    ) -> List[List[Dict[str, Any]]]:
        """
        Run inference on multiple images in a true batch

        Args:
            images: List of image paths, PIL Images, or numpy arrays
            conf_threshold: Confidence threshold
            iou_threshold: IoU threshold for NMS
            agnostic_nms: If True, perform class-agnostic NMS
            augment: If True, perform Test Time Augmentation (TTA)

        Returns:
            List of detection lists for each image
        """
        from app.core.config import settings

        size = max(1, settings.yolo_batch_size)
        detections = []
        for start in range(0, len(images), size):
            results = self.model(
                images[start:start + size],
                conf=conf_threshold,
                iou=iou_threshold,
                device=self.device,
                agnostic_nms=agnostic_nms,
                augment=augment,
            )
            detections.extend(self._detections(result) for result in results)
            del results
        return detections
