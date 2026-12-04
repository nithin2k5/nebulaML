"""The operator check list: readings a person must check are kept, and resolving one records the answer."""

import io

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.api.v1.endpoints import inference
from app.api.v1.endpoints import ocr_reviews as review_routes
from app.api.v1.endpoints.auth import get_current_user
from app.services import ocr_reviews
from main import app

client = TestClient(app, raise_server_exceptions=False)


# ── helpers ──────────────────────────────────────────────────────────────────

def test_the_frame_shown_is_the_most_confident_one_that_agrees():
    frames = [
        {"text": "C128", "confidence": 0.99},
        {"text": "C123", "confidence": 0.7},
        {"text": "C-123", "confidence": 0.9},
    ]
    assert ocr_reviews.pick_review_frame(frames, "C123") == 2


def test_without_agreement_the_most_confident_reading_is_shown():
    frames = [{"text": "", "confidence": 0.0}, {"text": "X1", "confidence": 0.4}, {"text": "X2", "confidence": 0.6}]
    assert ocr_reviews.pick_review_frame(frames, "") == 2
    assert ocr_reviews.pick_review_frame([{"text": "", "confidence": 0.0}] * 2, "") == 0
    assert ocr_reviews.pick_review_frame([], "C1") == 0


def test_keeping_the_reading_is_confirmed_and_changing_it_is_corrected():
    assert ocr_reviews.resolution_for("C 123", "c-123") == ocr_reviews.CONFIRMED
    assert ocr_reviews.resolution_for("C128", "C123") == ocr_reviews.CORRECTED
    assert ocr_reviews.resolution_for("", "C123") == ocr_reviews.CORRECTED


def test_the_added_box_is_the_marking_or_the_whole_crop():
    box = ocr_reviews.annotation_box([25, 30, 75, 50], 100, 80, 1, "heat_number", "C123")
    assert (box["x"], box["y"], box["width"], box["height"]) == (25, 30, 50, 20)
    assert box["text"] == "C123" and box["class_id"] == 1
    whole = ocr_reviews.annotation_box(None, 100, 80, 0, "heat_number", "C1")
    assert (whole["x"], whole["y"], whole["width"], whole["height"]) == (0, 0, 100, 80)
    # Out of the image, or degenerate: clamped, then the whole image.
    clamped = ocr_reviews.annotation_box([-10, -5, 200, 40], 100, 80, 0, "t", "C1")
    assert (clamped["x"], clamped["width"], clamped["height"]) == (0, 100, 40)
    assert ocr_reviews.annotation_box([50, 50, 50, 50], 100, 80, 0, "t", "C1")["width"] == 100


# ── /read keeps what needs checking ──────────────────────────────────────────

class FakeRecognizer:
    suggested_threshold = 0.8

    def __init__(self, readings):
        self.readings = list(readings)

    def read(self, images):
        return [self.readings.pop(0) for _ in images]


@pytest.fixture
def reader(monkeypatch):
    app.dependency_overrides[get_current_user] = lambda: {"id": 1, "role": "user"}
    loaded = {}
    stored = []
    monkeypatch.setattr(inference, "_resolve_model", lambda job_id, name, user, dataset_id=None: ("/r", "ocr", "1"))
    monkeypatch.setattr(inference, "get_inference_model", lambda path, kind, version: loaded["ocr"])
    monkeypatch.setattr(inference, "dataset_role", lambda dataset_id, user_id: "annotator")
    monkeypatch.setattr(ocr_reviews, "create_review", lambda **kw: stored.append(kw) or "rev-1")
    yield loaded, stored
    app.dependency_overrides.clear()


def _frames(n):
    out = []
    for i in range(n):
        buf = io.BytesIO()
        Image.new("RGB", (60, 40), "white").save(buf, format="PNG")
        out.append(("files", (f"f{i}.png", buf.getvalue(), "image/png")))
    return out


def test_a_mismatch_is_kept_for_a_person(reader):
    loaded, stored = reader
    loaded["ocr"] = FakeRecognizer([{"text": "C999", "confidence": 0.5}, {"text": "C999", "confidence": 0.95}])
    res = client.post("/api/inference/read", files=_frames(2),
                      data={"recognizer_job_id": "rec", "expected": "C123", "dataset_id": "ds"})
    body = res.json()
    assert res.status_code == 200, body
    assert body["status"] == "mismatch" and body["review_id"] == "rev-1"
    kept = stored[0]
    assert kept["dataset_id"] == "ds" and kept["read_status"] == "mismatch"
    assert kept["image_name"] == "f1.png"  # the confident frame, not the first
    assert kept["expected"] == ["C123"] and kept["bbox"] is None


def test_a_match_is_not_kept(reader):
    loaded, stored = reader
    loaded["ocr"] = FakeRecognizer([{"text": "C123", "confidence": 0.95}])
    body = client.post("/api/inference/read", files=_frames(1),
                       data={"recognizer_job_id": "rec", "expected": "C123", "dataset_id": "ds"}).json()
    assert body["status"] == "match" and body["review_id"] is None and stored == []


def test_nothing_is_kept_without_a_project_or_access(reader, monkeypatch):
    loaded, stored = reader
    loaded["ocr"] = FakeRecognizer([{"text": "C9", "confidence": 0.2}, {"text": "C9", "confidence": 0.2}])
    body = client.post("/api/inference/read", files=_frames(1), data={"recognizer_job_id": "rec"}).json()
    assert body["review_id"] is None
    monkeypatch.setattr(inference, "dataset_role", lambda dataset_id, user_id: None)
    body = client.post("/api/inference/read", files=_frames(1),
                       data={"recognizer_job_id": "rec", "dataset_id": "someone-elses"}).json()
    assert body["review_id"] is None and stored == []


def test_a_failure_to_keep_it_does_not_lose_the_reading(reader, monkeypatch):
    loaded, _ = reader
    loaded["ocr"] = FakeRecognizer([{"text": "C9", "confidence": 0.2}])

    def broken(**kw):
        raise RuntimeError("disk full")

    monkeypatch.setattr(ocr_reviews, "create_review", broken)
    res = client.post("/api/inference/read", files=_frames(1), data={"recognizer_job_id": "rec", "dataset_id": "ds"})
    assert res.status_code == 200 and res.json()["status"] == "unreadable" and res.json()["review_id"] is None


# ── resolving ────────────────────────────────────────────────────────────────

@pytest.fixture
def review(monkeypatch, tmp_path):
    app.dependency_overrides[get_current_user] = lambda: {"id": 7, "role": "user"}
    monkeypatch.chdir(tmp_path)
    capture = tmp_path / "capture.jpg"
    Image.new("RGB", (100, 80), "white").save(capture)
    state = {
        "review": {
            "id": "rev-1", "dataset_id": "ds", "status": "pending", "reading_text": "C128",
            "bbox": [25, 30, 75, 50], "class_name": "heat_number", "image_name": "cam.jpg",
            "image_path": str(capture),
        },
        "resolved": [], "images": [], "annotations": [],
    }
    monkeypatch.setattr(ocr_reviews, "get_review", lambda rid, with_path=False: dict(state["review"]) if rid == "rev-1" else None)
    monkeypatch.setattr(ocr_reviews, "resolve_review",
                        lambda rid, status, text, user, image_id=None: state["resolved"].append((status, text, user, image_id)) or True)
    monkeypatch.setattr(review_routes.DatasetService, "get_dataset",
                        lambda did: {"id": did, "user_id": 1, "classes": ["bloom", "heat_number"]})
    monkeypatch.setattr(review_routes, "require_role", lambda *a: "annotator")
    monkeypatch.setattr(review_routes.DatasetService, "add_image",
                        lambda *a: state["images"].append(a) or True)
    monkeypatch.setattr(review_routes.AnnotationService, "save_annotation",
                        lambda **kw: state["annotations"].append(kw) or True)
    yield state
    app.dependency_overrides.clear()


def _resolve(body):
    return client.post("/api/inference/reviews/rev-1/resolve", json=body)


def test_keeping_the_reading_confirms_it(review):
    res = _resolve({"text": "c-128"})
    assert res.status_code == 200, res.json()
    assert res.json()["status"] == "confirmed"
    assert review["resolved"] == [("confirmed", "c-128", 7, None)]
    assert review["images"] == []


def test_typing_the_real_number_corrects_it_and_can_feed_training(review, tmp_path):
    res = _resolve({"text": "C123", "add_to_dataset": True})
    body = res.json()
    assert res.status_code == 200, body
    assert body["status"] == "corrected" and body["image_id"]
    image_id = body["image_id"]
    assert (tmp_path / "datasets" / "ds" / "images" / f"{image_id}.jpg").is_file()
    box = review["annotations"][0]["boxes"][0]
    assert box["text"] == "C123" and box["class_name"] == "heat_number" and box["class_id"] == 1
    assert (box["x"], box["y"], box["width"], box["height"]) == (25, 30, 50, 20)
    label = (tmp_path / "datasets" / "ds" / "labels" / f"{image_id}.txt").read_text().split()
    assert label == ["1", "0.500000", "0.500000", "0.500000", "0.250000"]
    assert review["resolved"][0][3] == image_id


def test_dismissing_needs_no_text(review):
    res = _resolve({"action": "dismiss"})
    assert res.status_code == 200 and res.json()["status"] == "dismissed"
    assert review["resolved"] == [("dismissed", None, 7, None)]


@pytest.mark.parametrize("body", [{"text": "  "}, {"text": "C1\nC2"}, {"text": "x" * 65}, {"action": "maybe", "text": "C1"}])
def test_bad_answers_are_refused(review, body):
    assert _resolve(body).status_code == 400
    assert review["resolved"] == []


def test_a_reading_already_checked_is_a_conflict(review):
    review["review"]["status"] = "confirmed"
    assert _resolve({"text": "C1"}).status_code == 409


def test_an_unknown_reading_is_not_found(review):
    assert client.post("/api/inference/reviews/nope/resolve", json={"text": "C1"}).status_code == 404


def test_the_list_rejects_an_unknown_status(review, monkeypatch):
    monkeypatch.setattr(ocr_reviews, "list_reviews", lambda did, status: [])
    monkeypatch.setattr(ocr_reviews, "count_by_status", lambda did: {"pending": 0})
    assert client.get("/api/inference/reviews", params={"dataset_id": "ds", "status": "weird"}).status_code == 400
    res = client.get("/api/inference/reviews", params={"dataset_id": "ds", "status": "all"})
    assert res.status_code == 200 and res.json() == {"reviews": [], "counts": {"pending": 0}}
