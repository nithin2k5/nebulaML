"""Smart select: the outline of an object somebody clicked or boxed, with SAM 2.1.

Reading a photo is the slow part and answering a click is quick, so what the
model read is kept for the photos that were open last.
"""
import logging
import os
import threading
from collections import OrderedDict
from typing import List, Optional, Tuple

import cv2
import numpy as np
import torch

logger = logging.getLogger(__name__)

MODEL = "sam2.1_b.pt"  # 162 MB, downloaded once by ultralytics
_KEEP = 8  # photos, about 16 MB each

# One model with one open photo, so one request at a time.
_lock = threading.Lock()
_predictor = None
_open_photo = None
_open_size = (0, 0)  # its width and height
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
    global _predictor, _open_photo, _open_size
    if _predictor is None:
        _predictor = _load()
    photo = (path, os.stat(path).st_mtime_ns)
    if photo == _open_photo:
        return _predictor
    # The model gets the pixels: from a path it decodes the file again on every click.
    pixels = cv2.imread(path)
    if pixels is None:
        raise ValueError("The photo could not be read")
    _open_photo = None  # stays so if reading fails halfway
    if photo in _read:
        _predictor.setup_source(pixels)
        _predictor.features = _read[photo]
        _read.move_to_end(photo)
    else:
        _predictor.set_image(pixels)
        _read[photo] = _predictor.features
        while len(_read) > _KEEP:
            _read.popitem(last=False)
    _open_photo, _open_size = photo, (pixels.shape[1], pixels.shape[0])
    return _predictor


def prepare(path: str) -> None:
    """Read a photo ahead of the first click on it."""
    with _lock:
        _open(path)


def _different(masks: torch.Tensor, scores: List[float]) -> List[int]:
    """The masks that show something, smallest first. Of two that are nearly the same, the surer one."""
    flat = masks.flatten(1).float()
    shared = (flat @ flat.T).tolist()
    kept: List[int] = []
    for i in sorted(range(len(scores)), key=lambda i: -scores[i]):
        size = shared[i][i]
        if size and all(shared[i][k] < 0.9 * (size + shared[k][k] - shared[i][k]) for k in kept):
            kept.append(i)
    return sorted(kept, key=lambda i: shared[i][i])


def outlines(path: str, box: Optional[List[float]], points: List[List[float]],
             labels: List[int]) -> List[Tuple[np.ndarray, float]]:
    """The object's masks, as large as the photo, each with how sure the model is of it.

    Positions are parts of the photo's width and height, from 0 to 1. A label is
    1 for a point on the object and 0 for one beside it. A single click can mean
    a part or the whole, a wheel or its car, so it gets up to three masks,
    smallest first. An empty list means that the model found nothing there.
    """
    single = box is None and labels == [1]
    with _lock:
        predictor = _open(path)
        width, height = _open_size
        result = predictor(
            bboxes=[[box[0] * width, box[1] * height, box[2] * width, box[3] * height]] if box else None,
            points=[[[x * width, y * height] for x, y in points]] if points else None,
            labels=[labels] if points else None,
            multimask_output=single,
        )[0]
        if result.masks is None or not len(result.masks.data):
            return []
        masks = result.masks.data > 0.5
        scores = [max(0.0, min(1.0, float(score))) for score in result.boxes.conf]
        return [(masks[i].cpu().numpy(), scores[i]) for i in _different(masks, scores)]
