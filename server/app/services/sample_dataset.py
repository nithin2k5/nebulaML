"""
A ready-made sample project, so a newcomer can try the whole flow (label,
version, train, test) before they have images of their own.

The images are generated, not downloaded: coloured circles, squares and
triangles on varied backgrounds. There's nothing to fetch and no
third-party licence to check, the result is the same on every machine,
and a small detector learns the shapes within a few minutes. Most images
come labelled. A handful are left unlabelled so the annotator has
something to practise on.
"""

import logging
import math
import random
import shutil
import uuid
from pathlib import Path
from typing import Dict, List, Tuple

from PIL import Image, ImageDraw, ImageFilter

from app.services.database import AnnotationService, DatasetService

logger = logging.getLogger(__name__)

SAMPLE_NAME = "Sample - Shapes"
SAMPLE_DESCRIPTION = (
    "A practice project with generated pictures of circles, squares and triangles. "
    "Most are labelled; a few are left for you to label. Create a version, train, "
    "then test the model on new pictures."
)
SAMPLE_CLASSES = ["circle", "square", "triangle"]
SAMPLE_IMAGES = 60
SAMPLE_UNLABELLED = 8
IMAGE_SIZE = (320, 240)

_PALETTE = [
    (230, 57, 70), (29, 53, 87), (69, 123, 157), (42, 157, 143), (233, 196, 106),
    (244, 162, 97), (131, 56, 236), (255, 0, 110), (58, 134, 255), (6, 214, 160),
]


def _background(rng: random.Random, size: Tuple[int, int]) -> Image.Image:
    """A soft two-colour gradient with a little noise, different on every image."""
    w, h = size
    top = tuple(rng.randint(150, 255) for _ in range(3))
    bottom = tuple(rng.randint(90, 220) for _ in range(3))
    img = Image.new("RGB", size)
    draw = ImageDraw.Draw(img)
    for y in range(h):
        t = y / max(h - 1, 1)
        draw.line([(0, y), (w, y)], fill=tuple(int(a + (b - a) * t) for a, b in zip(top, bottom)))
    noise = Image.effect_noise(size, rng.randint(8, 20)).convert("RGB")
    return Image.blend(img, noise, 0.08)


def _overlaps(box, placed, slack=4) -> bool:
    x1, y1, x2, y2 = box
    return any(not (x2 + slack < a1 or a2 + slack < x1 or y2 + slack < b1 or b2 + slack < y1)
               for a1, b1, a2, b2 in placed)


def generate_image(rng: random.Random, size: Tuple[int, int] = IMAGE_SIZE) -> Tuple[Image.Image, List[Dict]]:
    """One sample picture and its boxes (annotator format: top-left x/y, width, height)."""
    w, h = size
    img = _background(rng, size)
    draw = ImageDraw.Draw(img)
    boxes, placed = [], []
    for _ in range(rng.randint(1, 3)):
        for _attempt in range(20):
            side = rng.randint(34, 90)
            x1 = rng.randint(4, w - side - 4)
            y1 = rng.randint(4, h - side - 4)
            box = (x1, y1, x1 + side, y1 + side)
            if not _overlaps(box, placed):
                break
        else:
            continue
        placed.append(box)
        class_id = rng.randrange(len(SAMPLE_CLASSES))
        color = rng.choice(_PALETTE)
        x1, y1, x2, y2 = box
        if class_id == 0:
            draw.ellipse(box, fill=color)
        elif class_id == 1:
            # Squares turn a little, so they aren't always axis-aligned.
            cx, cy, r = (x1 + x2) / 2, (y1 + y2) / 2, (x2 - x1) / 2
            angle = math.radians(rng.uniform(-15, 15))
            corners = [(-r, -r), (r, -r), (r, r), (-r, r)]
            pts = [(cx + px * math.cos(angle) - py * math.sin(angle),
                    cy + px * math.sin(angle) + py * math.cos(angle)) for px, py in corners]
            draw.polygon(pts, fill=color)
            xs, ys = [p[0] for p in pts], [p[1] for p in pts]
            x1, y1, x2, y2 = max(0, min(xs)), max(0, min(ys)), min(w, max(xs)), min(h, max(ys))
        else:
            draw.polygon([((x1 + x2) / 2, y1), (x2, y2), (x1, y2)], fill=color)
        boxes.append({
            "x": round(float(x1), 1),
            "y": round(float(y1), 1),
            "width": round(float(x2 - x1), 1),
            "height": round(float(y2 - y1), 1),
            "class_id": class_id,
            "class_name": SAMPLE_CLASSES[class_id],
            "confidence": 1.0,
        })
    if rng.random() < 0.3:
        img = img.filter(ImageFilter.GaussianBlur(rng.uniform(0.4, 1.2)))
    return img, boxes


def yolo_lines(boxes: List[Dict], width: int, height: int) -> str:
    """The YOLO label file for *boxes*, as the annotator's save writes it."""
    out = []
    for b in boxes:
        cx = min(1.0, max(0.0, (b["x"] + b["width"] / 2) / width))
        cy = min(1.0, max(0.0, (b["y"] + b["height"] / 2) / height))
        bw = min(1.0, max(0.0, b["width"] / width))
        bh = min(1.0, max(0.0, b["height"] / height))
        out.append(f"{b['class_id']} {cx:.6f} {cy:.6f} {bw:.6f} {bh:.6f}")
    return "\n".join(out) + ("\n" if out else "")


def create_sample_dataset(user_id: int, n_images: int = SAMPLE_IMAGES,
                          n_unlabelled: int = SAMPLE_UNLABELLED, seed: int = 7) -> str:
    """Create the sample project for *user_id* and return its id."""
    dataset_id = str(uuid.uuid4())
    if not DatasetService.create_dataset(dataset_id=dataset_id, name=SAMPLE_NAME, classes=list(SAMPLE_CLASSES),
                                         description=SAMPLE_DESCRIPTION, user_id=user_id):
        raise RuntimeError("Could not create the sample project")

    root = Path("datasets") / dataset_id
    try:
        _fill(dataset_id, root, n_images, n_unlabelled, seed)
    except Exception:
        # Don't leave a half-built project behind.
        DatasetService.delete_dataset(dataset_id)
        shutil.rmtree(root, ignore_errors=True)
        raise
    logger.info("Created sample project %s for user %s", dataset_id, user_id)
    return dataset_id


def _fill(dataset_id: str, root: Path, n_images: int, n_unlabelled: int, seed: int) -> None:
    images_dir, labels_dir = root / "images", root / "labels"
    images_dir.mkdir(parents=True, exist_ok=True)
    labels_dir.mkdir(parents=True, exist_ok=True)

    rng = random.Random(seed)
    width, height = IMAGE_SIZE
    for i in range(n_images):
        img, boxes = generate_image(rng)
        image_id = str(uuid.uuid4())
        filename = f"{image_id}.jpg"
        path = images_dir / filename
        img.save(path, format="JPEG", quality=90)
        if not DatasetService.add_image(dataset_id, image_id, filename, f"shapes_{i + 1:03d}.jpg", str(path)):
            raise RuntimeError("Could not add a sample image")
        if i >= n_images - n_unlabelled:
            continue  # left for the user to label
        AnnotationService.save_annotation(
            annotation_id=f"{dataset_id}_{image_id}",
            dataset_id=dataset_id,
            image_id=image_id,
            image_name=filename,
            width=width,
            height=height,
            boxes=boxes,
        )
        (labels_dir / f"{image_id}.txt").write_text(yolo_lines(boxes, width, height))
