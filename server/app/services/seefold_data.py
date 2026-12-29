"""
Images and labels for Seefold Detect: resizing, augmentation and batching.

Every image ends up as a square of `imgsz` pixels. Validation and inference
resize the whole image to fit and pad the rest (`letterbox`). Training places
images at a random scale and position, and sometimes four at once (mosaic),
so a small dataset shows objects at many sizes and next to new neighbours.
"""
import json
import random
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np
import torch
from PIL import Image
from torch.utils.data import Dataset

FILL = 114  # neutral grey

DEFAULT_AUGMENTATIONS = {
    "mosaic": 0.5, "scale": 0.4, "fliplr": 0.5, "flipud": 0.0,
    "hsv_h": 0.015, "hsv_s": 0.5, "hsv_v": 0.3,
}


def read_rgb(path: str) -> np.ndarray:
    with Image.open(path) as image:
        return np.asarray(image.convert("RGB"))


def _resize(image: np.ndarray, scale: float) -> np.ndarray:
    height, width = image.shape[:2]
    size = (max(1, round(width * scale)), max(1, round(height * scale)))
    if size == (width, height):
        return image
    return cv2.resize(image, size, interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR)


def letterbox(image: np.ndarray, imgsz: int) -> Tuple[np.ndarray, Tuple[float, float]]:
    """Fit the image in the top-left of a square.

    Returns the square and the horizontal and vertical scale, which differ
    slightly after rounding; dividing by them maps boxes back exactly.
    """
    height, width = image.shape[:2]
    small = _resize(image, imgsz / max(height, width))
    canvas = np.full((imgsz, imgsz, 3), FILL, dtype=np.uint8)
    canvas[:small.shape[0], :small.shape[1]] = small[:imgsz, :imgsz]
    return canvas, (small.shape[1] / width, small.shape[0] / height)


def to_tensor(image: np.ndarray) -> torch.Tensor:
    return torch.from_numpy(np.ascontiguousarray(image.transpose(2, 0, 1)))


def _paste(canvas: np.ndarray, region: Tuple[int, int, int, int], image: np.ndarray,
           boxes: np.ndarray, scale: float) -> Tuple[np.ndarray, np.ndarray]:
    """Put a scaled image at a random offset inside a region of the canvas.

    Whatever is larger than the region is cropped. Returns the boxes in canvas
    pixels and which of them are still worth learning.
    """
    left, top, right, bottom = region
    image_h, image_w = image.shape[:2]
    small = _resize(image, scale)
    height, width = small.shape[:2]
    room_x, room_y = (right - left) - width, (bottom - top) - height
    # Room to spare: anywhere inside. Too large: any crop that fills the region.
    dx = random.randint(min(room_x, 0), max(room_x, 0))
    dy = random.randint(min(room_y, 0), max(room_y, 0))
    x1, y1 = max(dx, 0), max(dy, 0)
    x2, y2 = min(dx + width, right - left), min(dy + height, bottom - top)
    canvas[top + y1:top + y2, left + x1:left + x2] = small[y1 - dy:y2 - dy, x1 - dx:x2 - dx]

    if len(boxes) == 0:
        return boxes, np.zeros(0, dtype=bool)
    ratio = np.array([width / image_w, height / image_h] * 2, dtype=np.float32)
    offset = np.array([left + dx, top + dy] * 2, dtype=np.float32)
    moved = boxes * ratio + offset
    clipped = moved.copy()
    clipped[:, 0::2] = clipped[:, 0::2].clip(left + x1, left + x2)
    clipped[:, 1::2] = clipped[:, 1::2].clip(top + y1, top + y2)
    before = (moved[:, 2:] - moved[:, :2]).prod(1)
    sides = clipped[:, 2:] - clipped[:, :2]
    # A sliver of an object is not a fair example of it. A thin object that is
    # still whole is, so the limit on size is only one pixel.
    keep = (sides > 1).all(1) & (sides.clip(0).prod(1) > 0.25 * before)
    return clipped, keep


def _shift_colours(image: np.ndarray, hue: float, saturation: float, value: float) -> np.ndarray:
    if not (hue or saturation or value):
        return image
    gains = 1 + np.random.uniform(-1, 1, 3) * (hue, saturation, value)
    steps = np.arange(256, dtype=np.float32)
    h, s, v = cv2.split(cv2.cvtColor(image, cv2.COLOR_RGB2HSV))
    # OpenCV stores hue as 0..179, and it wraps around.
    h = cv2.LUT(h, ((steps + (gains[0] - 1) * 180) % 180).astype(np.uint8))
    s = cv2.LUT(s, (steps * gains[1]).clip(0, 255).astype(np.uint8))
    v = cv2.LUT(v, (steps * gains[2]).clip(0, 255).astype(np.uint8))
    return cv2.cvtColor(cv2.merge((h, s, v)), cv2.COLOR_HSV2RGB)


class DetectionData(Dataset):
    """One split of a dataset, from the COCO JSON the converter writes."""

    def __init__(self, json_path: str, imgsz: int, augmentations: Optional[dict] = None,
                 train: bool = False, cache: bool = False):
        with open(json_path) as f:
            coco = json.load(f)
        self.imgsz, self.train = imgsz, train
        self.settings = {**DEFAULT_AUGMENTATIONS, **(augmentations or {})}
        self.files = [image["file_name"] for image in coco["images"]]
        position = {image["id"]: i for i, image in enumerate(coco["images"])}
        boxes: List[list] = [[] for _ in self.files]
        labels: List[list] = [[] for _ in self.files]
        for item in coco["annotations"]:
            x, y, w, h = item["bbox"]
            if w > 0 and h > 0:
                boxes[position[item["image_id"]]].append([x, y, x + w, y + h])
                labels[position[item["image_id"]]].append(item["category_id"])
        self.boxes = [np.array(b, dtype=np.float32).reshape(-1, 4) for b in boxes]
        self.labels = [np.array(v, dtype=np.int64) for v in labels]
        self.cache: Optional[Dict[int, np.ndarray]] = {} if cache else None

    def __len__(self):
        return len(self.files)

    def close_mosaic(self):
        self.settings["mosaic"] = 0.0

    def _image(self, index: int) -> np.ndarray:
        if self.cache is None:
            return read_rgb(self.files[index])
        if index not in self.cache:
            self.cache[index] = read_rgb(self.files[index])
        return self.cache[index]

    def __getitem__(self, index):
        return self._augmented(index) if self.train else self._plain(index)

    def _plain(self, index):
        square, scales = letterbox(self._image(index), self.imgsz)
        return to_tensor(square), {
            "boxes": torch.from_numpy(self.boxes[index]),  # in original pixels
            "labels": torch.from_numpy(self.labels[index]),
            "scales": scales,
        }

    def _augmented(self, index):
        size, options = self.imgsz, self.settings
        canvas = np.full((size, size, 3), FILL, dtype=np.uint8)
        if random.random() < options["mosaic"]:
            cx, cy = (int(random.uniform(0.3, 0.7) * size) for _ in range(2))
            regions = [(0, 0, cx, cy), (cx, 0, size, cy), (0, cy, cx, size), (cx, cy, size, size)]
            chosen = [index] + random.choices(range(len(self)), k=3)
            random.shuffle(chosen)
        else:
            regions, chosen = [(0, 0, size, size)], [index]

        boxes, labels = [], []
        spread = min(max(float(options["scale"]), 0.0), 0.9)
        for region, i in zip(regions, chosen):
            image = self._image(i)
            scale = size / max(image.shape[:2]) * random.uniform(1 - spread, 1 + spread)
            placed, keep = _paste(canvas, region, image, self.boxes[i], scale)
            boxes.append(placed[keep])
            labels.append(self.labels[i][keep])
        boxes, labels = np.concatenate(boxes), np.concatenate(labels)

        if random.random() < options["fliplr"]:
            canvas = canvas[:, ::-1]
            boxes[:, [0, 2]] = size - boxes[:, [2, 0]]
        if random.random() < options["flipud"]:
            canvas = canvas[::-1]
            boxes[:, [1, 3]] = size - boxes[:, [3, 1]]
        canvas = _shift_colours(np.ascontiguousarray(canvas),
                                options["hsv_h"], options["hsv_s"], options["hsv_v"])
        return to_tensor(canvas), {"boxes": torch.from_numpy(boxes), "labels": torch.from_numpy(labels)}


def collate(batch):
    images, targets = zip(*batch)
    return torch.stack(images), list(targets)
