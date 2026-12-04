"""POST /api/inference/read: detector + recognizer, consensus, validation."""

import io

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.api.v1.endpoints import inference
from app.api.v1.endpoints.auth import get_current_user
from main import app

client = TestClient(app, raise_server_exceptions=False)


class FakeRecognizer:
    suggested_threshold = 0.8

    def __init__(self, readings):
        self.readings = list(readings)
        self.crop_sizes = []

    def read(self, images):
        self.crop_sizes.extend(img.size for img in images)
        return [self.readings.pop(0) for _ in images]


class FakeDetector:
    def predict(self, image, conf_threshold=0.25):
        return [
            {"class_name": "bloom", "confidence": 0.99, "bbox": [0, 0, 100, 100],
             "bbox_normalized": [0.5, 0.5, 1.0, 1.0]},
            {"class_name": "heat_number", "confidence": 0.9, "bbox": [25, 25, 75, 50],
             "bbox_normalized": [0.5, 0.375, 0.5, 0.25]},
        ]


@pytest.fixture
def models(monkeypatch):
    app.dependency_overrides[get_current_user] = lambda: {"id": 1, "role": "user"}
    loaded = {}

    def resolve(job_id, model_name, user, dataset_id=None):
        return f"/runs/{job_id}/best.pt", ("ocr" if job_id.startswith("rec") else "yolo"), "1"

    monkeypatch.setattr(inference, "_resolve_model", resolve)
    monkeypatch.setattr(inference, "require_detector_run", lambda job_id: None)
    monkeypatch.setattr(inference, "get_inference_model", lambda path, kind, version: loaded[kind])
    yield loaded
    app.dependency_overrides.clear()


def _frames(n):
    out = []
    for i in range(n):
        buf = io.BytesIO()
        Image.new("RGB", (100, 100), "white").save(buf, format="PNG")
        out.append(("files", (f"f{i}.png", buf.getvalue(), "image/png")))
    return out


def _read(data, n=3):
    return client.post("/api/inference/read", data=data, files=_frames(n))


def test_frames_are_combined_and_matched(models):
    models["ocr"] = FakeRecognizer([
        {"text": "C123", "confidence": 0.95},
        {"text": "C 123", "confidence": 0.9},
        {"text": "C128", "confidence": 0.85},
    ])
    res = _read({"recognizer_job_id": "rec", "expected": "C100\nC123, C124"})
    body = res.json()
    assert res.status_code == 200, body
    assert body["status"] == "match" and body["matched_expected"] == "C123"
    assert body["needs_verification"] is False
    assert body["reading"]["votes"] == 2 and len(body["frames"]) == 3
    assert body["threshold"] == 0.8  # the run's suggestion


def test_a_confident_unexpected_number_is_a_mismatch(models):
    models["ocr"] = FakeRecognizer([{"text": "C999", "confidence": 0.97}])
    body = _read({"recognizer_job_id": "rec", "expected": "C123"}, n=1).json()
    assert body["status"] == "mismatch" and body["needs_verification"] is True


def test_an_uncertain_reading_is_unreadable_not_a_mismatch(models):
    models["ocr"] = FakeRecognizer([{"text": "C999", "confidence": 0.5}])
    body = _read({"recognizer_job_id": "rec", "expected": "C123"}, n=1).json()
    assert body["status"] == "unreadable" and body["needs_verification"] is True


def test_the_detector_finds_the_marking_and_the_class_filter_applies(models):
    rec = FakeRecognizer([{"text": "C123", "confidence": 0.99}])
    models["ocr"], models["yolo"] = rec, FakeDetector()
    body = _read({"recognizer_job_id": "rec", "detector_job_id": "det",
                  "class_name": "heat_number"}, n=1).json()
    region = body["frames"][0]["regions"][0]
    assert region["detector_confidence"] == 0.9 and region["text"] == "C123"
    assert rec.crop_sizes[0][0] < 100  # a crop, not the whole frame
    assert body["status"] is None  # no expected list: read only


def test_the_recognizer_must_be_an_ocr_run(models):
    res = _read({"recognizer_job_id": "det"}, n=1)
    assert res.status_code == 400


def test_too_many_frames_are_refused(models):
    res = _read({"recognizer_job_id": "rec"}, n=inference.MAX_READ_FRAMES + 1)
    assert res.status_code == 400


def test_expected_lists_parse_on_commas_semicolons_and_lines():
    assert inference.parse_expected("A1, B2;C3\nD4\r\n\n") == ["A1", "B2", "C3", "D4"]
    assert inference.parse_expected(None) is None
    assert inference.parse_expected("") == []
