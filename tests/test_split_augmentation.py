"""Augmentation is for training images. The images a run is scored on stay as they are."""

import cv2
import numpy as np
import pytest

from app.services import versioning

ALWAYS = {"flipHorizontal": True, "grayscale": True}


@pytest.fixture
def build(monkeypatch, tmp_path):
    """Build a version from one image per split and return the photo and the results."""
    monkeypatch.chdir(tmp_path)

    # The effects run half the time. Make them certain, so a pass is not luck.
    for name in ("HorizontalFlip", "ToGray"):
        effect = getattr(versioning.A, name)
        monkeypatch.setattr(versioning.A, name, lambda p, effect=effect: effect(p=1.0))

    # Red on the left and blue on the right, so a flip or a loss of color shows.
    photo = np.zeros((100, 200, 3), np.uint8)
    photo[:, :100] = (0, 0, 255)
    photo[:, 100:] = (255, 0, 0)
    cv2.imwrite("photo.png", photo)
    box = {"x": 20, "y": 30, "width": 40, "height": 20, "class_id": 0, "text": "H1", "type": "polygon",
           "points": [{"x": 20, "y": 30}, {"x": 60, "y": 30}, {"x": 60, "y": 50}]}
    images = [{"id": split, "annotated": True, "path": "photo.png", "split": split,
               "width": 200, "height": 100, "boxes": [box]} for split in ("train", "val", "test")]

    from contextlib import nullcontext
    from unittest.mock import MagicMock

    from app.db import session
    monkeypatch.setattr(session, "db_cursor", lambda **kw: nullcontext(MagicMock()))

    def run(task="detect", preprocessing=None):
        out = tmp_path / "version"
        versioning.VersioningEngine()._build_version(
            "d", {"images": images, "classes": ["a"]}, "v", out, preprocessing or {}, dict(ALWAYS), task)
        result = {}
        for split in ("train", "val", "test"):
            (image,), (label,) = (out / split / "images").iterdir(), (out / split / "labels").iterdir()
            result[split] = cv2.imread(str(image)), [float(n) for n in label.read_text().split()[1:]]
        return photo, result

    return run


@pytest.mark.parametrize("task", ["detect", "segment"])
def test_only_training_images_are_augmented(build, task):
    photo, result = build(task)
    image, label = result["train"]
    assert abs(image.astype(int) - photo).mean() > 40
    for split in ("val", "test"):
        image, unchanged = result[split]
        assert abs(image.astype(int) - photo).mean() < 5  # JPEG only
        # The box follows the photo: mirrored in training, in place elsewhere.
        assert unchanged[0] == pytest.approx(0.2 if task == "detect" else 0.1)
        assert label[0] != pytest.approx(unchanged[0])


def test_resizing_still_applies_to_every_split(build):
    _, result = build(preprocessing={"resize": {"width": 64, "height": 32}})
    assert {image.shape[:2] for image, _ in result.values()} == {(32, 64)}
