"""Text recognition inference: reads the text in a crop with a trained OCR run.

`read()` is the native interface: images in, [{"text", "confidence"}] out.
`predict()` wraps it in the detection shape the rest of the app expects (one
"box" covering the whole image, carrying the text), so the Test tab and the
generic predict endpoint can show an OCR run's output without special cases.
"""

import json
import logging
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
import torch
from PIL import Image

from app.services.base_inference import BaseInference
from app.services.ocr_trainer import _get_device, configure_special_tokens, read_batch

logger = logging.getLogger(__name__)


class OCRInference(BaseInference):
    """Reads text with a fine-tuned VisionEncoderDecoder run."""

    def __init__(self, model_path: str):
        from transformers import AutoImageProcessor, AutoTokenizer, VisionEncoderDecoderModel

        path = Path(model_path)
        run_dir = path.parent.parent if path.is_file() else path
        meta_path = run_dir / "model_meta.json"
        if not meta_path.exists():
            raise FileNotFoundError(f"model_meta.json not found at {meta_path}")
        with open(meta_path) as f:
            self.meta = json.load(f)
        hf_dir = run_dir / "weights" / "hf_model"

        self.device = _get_device()
        self.image_processor = AutoImageProcessor.from_pretrained(str(hf_dir))
        self.tokenizer = AutoTokenizer.from_pretrained(str(hf_dir))
        self.model = VisionEncoderDecoderModel.from_pretrained(str(hf_dir))
        configure_special_tokens(self.model, self.tokenizer)
        self.model.to(self.device)
        self.model.eval()

    @property
    def suggested_threshold(self) -> Optional[float]:
        return self.meta.get("suggested_threshold")

    @staticmethod
    def _to_pil(image) -> Image.Image:
        if isinstance(image, Image.Image):
            return image.convert("RGB")
        if isinstance(image, np.ndarray):
            return Image.fromarray(image).convert("RGB")
        if isinstance(image, (str, Path)):
            return Image.open(image).convert("RGB")
        raise TypeError(f"Unsupported image type: {type(image).__name__}")

    def read(self, images: List[Any], batch_size: int = 16) -> List[Dict[str, Any]]:
        """[{"text", "confidence"}] for each image, in order."""
        pil = [self._to_pil(img) for img in images]
        readings: List[Dict[str, Any]] = []
        for start in range(0, len(pil), batch_size):
            readings.extend(read_batch(
                self.model, self.image_processor, self.tokenizer,
                pil[start:start + batch_size], self.device,
            ))
        return readings

    def _as_detection(self, image: Image.Image, reading: Dict[str, Any]) -> List[Dict[str, Any]]:
        if not reading["text"]:
            return []
        w, h = image.size
        return [{
            "class_id": 0,
            "class_name": "text",
            "text": reading["text"],
            "confidence": reading["confidence"],
            "bbox": [0.0, 0.0, float(w), float(h)],
            "bbox_normalized": [0.5, 0.5, 1.0, 1.0],
        }]

    def predict(self, image: Any, conf_threshold: float = 0.0, iou_threshold: float = 0.45,
                agnostic_nms: bool = False, augment: bool = False) -> List[Dict[str, Any]]:
        return self.predict_batch([image], conf_threshold)[0]

    def predict_batch(self, images: List[Any], conf_threshold: float = 0.0, iou_threshold: float = 0.45,
                      agnostic_nms: bool = False, augment: bool = False) -> List[List[Dict[str, Any]]]:
        # conf_threshold is not applied: a low-confidence reading is still
        # shown, so a tester sees what the model thought, not an empty result.
        pil = [self._to_pil(img) for img in images]
        with torch.no_grad():
            readings = self.read(pil)
        return [self._as_detection(img, r) for img, r in zip(pil, readings)]
