"""An "ocr" version: box labels plus a crop-and-text set for a recognizer."""

import contextlib
import json

import cv2
import numpy as np
import pytest
import yaml

from app.services import versioning


def test_text_boxes_are_counted():
    annotations = [{"boxes": [{"text": "A1"}, {"text": "  "}, {}]}, {"boxes": [{"text": "B2"}]}]
    assert versioning.count_text_boxes(annotations) == 2


def test_crops_keep_a_margin_and_skip_slivers():
    image = np.zeros((100, 200, 3), np.uint8)
    crop = versioning.crop_with_margin(image, (0.5, 0.5, 0.5, 0.5))
    assert crop.shape[1] > 100 and crop.shape[0] > 50
    assert versioning.crop_with_margin(image, (0.5, 0.5, 0.001, 0.5)) is None


def test_ocr_versions_never_flip():
    pipeline = versioning.VersioningEngine()._build_augmentation_pipeline(
        {}, {"flipHorizontal": True, "flipVertical": True, "brightness": True}, task="ocr"
    )
    names = [type(t).__name__ for t in pipeline.transforms]
    assert "HorizontalFlip" not in names and "VerticalFlip" not in names
    assert "RandomBrightnessContrast" in names


def test_a_dataset_without_text_is_refused(monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    import datetime

    from app.services import dataset_manifest

    monkeypatch.setattr(dataset_manifest, "compute_manifest", lambda _d: {"manifest_hash": "h"})
    monkeypatch.setattr(
        dataset_manifest.PreflightResultService, "get_latest",
        staticmethod(lambda _d: {"manifest_hash": "h", "computed_at": datetime.datetime.now().isoformat()}),
    )
    monkeypatch.setattr(versioning.DatasetService, "get_dataset",
                        staticmethod(lambda _d: {"images": [{"id": "i", "annotated": True}], "classes": ["h"]}))
    monkeypatch.setattr(versioning.AnnotationService, "get_all_dataset_annotations",
                        staticmethod(lambda _d: [{"boxes": [{"class_id": 0}]}]))
    with pytest.raises(ValueError, match="No box in this dataset has text"):
        versioning.VersioningEngine().generate_version("d", "v", {}, {}, task="ocr")


@pytest.fixture
def built(monkeypatch, tmp_path):
    """Build an OCR version of two images, one train and one val."""
    monkeypatch.chdir(tmp_path)
    images, annotations = [], {}
    for i, split in enumerate(("train", "val")):
        path = tmp_path / f"img{i}.jpg"
        img = np.full((120, 200, 3), 255, np.uint8)
        cv2.putText(img, f"H{i}23", (40, 70), cv2.FONT_HERSHEY_SIMPLEX, 1, (0, 0, 0), 2)
        cv2.imwrite(str(path), img)
        images.append({"id": f"i{i}", "annotated": True, "path": str(path), "split": split})
        annotations[f"i{i}"] = {"width": 200, "height": 120, "boxes": [
            {"x": 30, "y": 35, "width": 120, "height": 50, "class_id": 0, "text": f"H{i}23"},
            {"x": 160, "y": 10, "width": 30, "height": 30, "class_id": 1},  # no text
        ]}
    monkeypatch.setattr(versioning.AnnotationService, "get_annotation",
                        staticmethod(lambda _d, image_id: annotations[image_id]))
    monkeypatch.setattr(versioning.DatasetVersionService, "add_version_image",
                        staticmethod(lambda *a, **k: None))
    from app.db import session

    class Cur:
        def execute(self, *a):
            pass

    monkeypatch.setattr(session, "db_cursor", lambda **k: contextlib.nullcontext(Cur()))
    version_dir = tmp_path / "v"
    versioning.VersioningEngine()._build_version(
        "d", {"images": images, "classes": ["heat_number", "other"]}, "vid", version_dir,
        {}, {"flipHorizontal": True}, "ocr",
    )
    return version_dir


def test_an_ocr_version_writes_crops_with_their_text(built):
    data = yaml.safe_load((built / "data.yaml").read_text())
    assert data["ocr"]["train"] == "ocr/train/labels.jsonl"
    assert data["ocr"]["val"] == "ocr/val/labels.jsonl"
    assert set(data["ocr"]["charset"]) == set("H0123")

    rows = [json.loads(line) for line in (built / "ocr" / "train" / "labels.jsonl").read_text().splitlines()]
    assert [r["text"] for r in rows] == ["H023"]  # the box without text is not a sample
    assert (built / "ocr" / "train" / rows[0]["image"]).exists()


def test_an_ocr_version_keeps_every_box_for_the_detector(built):
    labels = list((built / "train" / "labels").glob("*.txt"))
    assert len(labels) == 1
    assert len(labels[0].read_text().splitlines()) == 2


def test_detectors_and_recognizers_both_train_on_an_ocr_version():
    from app.api.v1.endpoints.training import GenerateVersionRequest, task_trains_on

    assert task_trains_on("detect", "ocr") and task_trains_on("ocr", "ocr")
    assert not task_trains_on("ocr", "detect")
    assert not task_trains_on("segment", "ocr")
    assert GenerateVersionRequest(dataset_id="d", name="v", task="ocr").task == "ocr"
