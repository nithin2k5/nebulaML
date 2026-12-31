"""Smart select: the outline of an object somebody clicked or boxed, with SAM 2.1.

Reading a photo is the slow part and answering a click is quick, so what the
model read is kept for the photos that were open last.
"""
import logging
import os
import threading
from collections import OrderedDict
from typing import List, Optional, Tuple

import numpy as np
import torch

logger = logging.getLogger(__name__)

MODEL = "sam2.1_b.pt"  # 162 MB, downloaded once by ultralytics
_KEEP = 8  # photos, about 16 MB each

# One model with one open photo, so one request at a time.
_lock = threading.Lock()
_predictor = None
_open_photo = None
_read: "OrderedDict[tuple, dict]" = OrderedDict()


def _device() -> str:
    if torch.cuda.is_available():
        return "0"
    return "mps" if torch.backends.mps.is_available() else "cpu"


def _load():
    from ultralytics.models.sam import SAM2Predictor

    predictor = SAM2Predictor(overrides={
        "model": MODEL, "task": "segment", "mode": "predict", "imgsz": 1024,
        "conf": 0.0, "device": _device(), "save": False, "verbose": False,
    })
    predictor.setup_model(verbose=False)
    logger.info("Smart select loaded %s on %s", MODEL, predictor.device)
    return predictor


def _open(path: str):
    """The model with this photo open. Call it with the lock held."""
    global _predictor, _open_photo
    if _predictor is None:
        _predictor = _load()
    photo = (path, os.stat(path).st_mtime_ns)
    if photo == _open_photo:
        return _predictor
    _open_photo = None  # stays so if reading fails halfway
    if photo in _read:
        _predictor.setup_source(path)
        _predictor.features = _read[photo]
        _read.move_to_end(photo)
    else:
        _predictor.set_image(path)
        _read[photo] = _predictor.features
        while len(_read) > _KEEP:
            _read.popitem(last=False)
    _open_photo = photo
    return _predictor


def prepare(path: str) -> None:
    """Read a photo ahead of the first click on it."""
    with _lock:
        _open(path)


def outline(path: str, box: Optional[List[float]], points: List[List[float]],
            labels: List[int]) -> Optional[Tuple[np.ndarray, float]]:
    """The object's mask, as large as the photo, and how sure the model is of it.

    Everything is in pixels. A label is 1 for a point on the object and 0 for
    one beside it. None means that the model found nothing there.
    """
    with _lock:
        result = _open(path)(
            bboxes=[box] if box else None,
            points=[points] if points else None,
            labels=[labels] if points else None,
        )[0]
        if result.masks is None or not len(result.masks.data):
            return None
        best = int(result.boxes.conf.argmax())
        mask = (result.masks.data[best] > 0.5).cpu().numpy()
        score = float(result.boxes.conf[best])
    return (mask, max(0.0, min(1.0, score))) if mask.any() else None
