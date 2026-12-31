"""Finds objects by name, without any training, with Grounding DINO."""
import logging
import re
import threading
from typing import Any, Dict, Iterator, List, Tuple, Union

import torch
from PIL import Image, ImageOps
from torchvision.ops import batched_nms

logger = logging.getLogger(__name__)

BY_NAME = "by-name"  # what auto-label calls this model
DEFAULT_CONFIDENCE = 0.3
MAX_PHRASE = 120

# Apache-2.0. Pinned, so an update cannot change the results.
_MODEL_ID = "IDEA-Research/grounding-dino-tiny"
_REVISION = "a2bb814dd30d776dcf7e30523b00659f4f141c71"

# The model reads at most 256 tokens at once, and does worse with long lists.
_NAMES_AT_ONCE = 20
_LETTERS_AT_ONCE = 400

_lock = threading.Lock()
_model = None
_processor = None


def _device() -> torch.device:
    if torch.cuda.is_available():
        return torch.device("cuda")
    return torch.device("mps" if torch.backends.mps.is_available() else "cpu")


def _load():
    """The model and its processor. Call it with the lock held."""
    global _model, _processor
    if _model is None:
        try:
            from transformers import AutoProcessor, GroundingDinoForObjectDetection

            processor = AutoProcessor.from_pretrained(_MODEL_ID, revision=_REVISION)
            model = GroundingDinoForObjectDetection.from_pretrained(_MODEL_ID, revision=_REVISION)
            # Set together: a half-finished load is tried again next time.
            _processor, _model = processor, model.to(_device()).eval()
            logger.info("Loaded %s", _MODEL_ID)
        except Exception as e:
            logger.error("Could not load %s: %s", _MODEL_ID, e)
            raise RuntimeError(f"The model that finds objects by name did not load: {e}") from e
    return _model, _processor


def as_phrase(name: str) -> str:
    """A class name the way the model reads it: "Hard_Hat" is "hard hat"."""
    # A period separates two names in the prompt, so none may be inside one.
    return " ".join(re.sub(r"[_\-.?!]+", " ", name).lower().split())[:MAX_PHRASE].strip()


def _batches(phrases: List[Tuple[str, str]]) -> Iterator[List[Tuple[str, str]]]:
    batch, letters = [], 0
    for item in phrases:
        if batch and (len(batch) == _NAMES_AT_ONCE or letters + len(item[1]) > _LETTERS_AT_ONCE):
            yield batch
            batch, letters = [], 0
        batch.append(item)
        letters += len(item[1])
    if batch:
        yield batch


def _look(image: Image.Image, batch: List[Tuple[str, str]], confidence: float):
    model, processor = _load()
    text, spans = "", []
    for _, phrase in batch:
        spans.append((len(text), len(text) + len(phrase)))
        text += phrase + ". "
    text = text.strip()
    offsets = processor.tokenizer(text, return_offsets_mapping=True)["offset_mapping"]
    inputs = processor(images=image, text=text, return_tensors="pt").to(model.device)
    with torch.inference_mode():
        output = model(**inputs)
    # How well each box fits each token of the text, then each name in it.
    fits = output.logits[0].sigmoid().float().cpu()
    names = torch.stack([
        fits[:, [i for i, (a, b) in enumerate(offsets) if a >= start and b <= end and b > a]].mean(1)
        for start, end in spans
    ], dim=1)
    scores, which = names.max(1)
    keep = scores >= confidence
    x, y, w, h = output.pred_boxes[0].float().cpu()[keep].unbind(1)
    boxes = torch.stack([x - w / 2, y - h / 2, x + w / 2, y + h / 2], 1).clamp(0, 1)
    return boxes * torch.tensor([image.width, image.height] * 2), scores[keep], which[keep]


def find_by_name(image: Union[str, Image.Image], phrases: Dict[str, str],
                 confidence: float = DEFAULT_CONFIDENCE) -> List[Dict[str, Any]]:
    """Look for several things in one photo, the surest first.

    `phrases` says for each class the words to look for. Boxes are in pixels of
    the photo the right way up, which is how a browser shows it.
    """
    if isinstance(image, str):
        with Image.open(image) as photo:
            image = ImageOps.exif_transpose(photo).convert("RGB")
    asked = [(name, as_phrase(words)) for name, words in phrases.items()]
    asked = [(name, phrase) for name, phrase in asked if phrase]
    found = []
    with _lock:
        for batch in _batches(asked):
            boxes, scores, which = _look(image, batch, confidence)
            for i in batched_nms(boxes, scores, which, 0.6).tolist():
                x1, y1, x2, y2 = (round(v, 1) for v in boxes[i].tolist())
                if x2 > x1 and y2 > y1:
                    found.append({
                        "class_name": batch[int(which[i])][0],
                        "bbox": [x1, y1, x2, y2],
                        "box_width": round(x2 - x1, 1),
                        "box_height": round(y2 - y1, 1),
                        "confidence": round(float(scores[i]), 3),
                    })
        if torch.backends.mps.is_available():
            # A Mac shares this memory with everything else, and it kept 5 GB of it.
            torch.mps.empty_cache()
    return sorted(found, key=lambda box: -box["confidence"])


class NameFinder:
    """The same search behind the interface that auto-label uses."""

    def __init__(self, phrases: Dict[str, str]):
        self.phrases = phrases

    def predict(self, image, conf_threshold: float = DEFAULT_CONFIDENCE) -> List[Dict[str, Any]]:
        return find_by_name(image, self.phrases, conf_threshold)
