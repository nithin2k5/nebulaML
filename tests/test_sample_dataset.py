"""The sample project: generated, pre-labelled shapes for trying the whole flow."""

import random

import pytest
from fastapi.testclient import TestClient

from app.api.v1.endpoints.auth import get_current_user
from app.services import sample_dataset
from main import app

client = TestClient(app, raise_server_exceptions=False)


def test_each_image_has_boxes_inside_it_with_known_classes():
    rng = random.Random(1)
    w, h = sample_dataset.IMAGE_SIZE
    for _ in range(40):
        img, boxes = sample_dataset.generate_image(rng)
        assert img.size == (w, h) and img.mode == "RGB"
        assert 1 <= len(boxes) <= 3
        for b in boxes:
            assert b["class_name"] == sample_dataset.SAMPLE_CLASSES[b["class_id"]]
            assert 0 <= b["x"] and 0 <= b["y"]
            assert b["x"] + b["width"] <= w + 0.1 and b["y"] + b["height"] <= h + 0.1
            assert b["width"] >= 20 and b["height"] >= 20


def test_images_are_reproducible():
    a = [boxes for _, boxes in (sample_dataset.generate_image(random.Random(5)) for _ in range(1))]
    b = [boxes for _, boxes in (sample_dataset.generate_image(random.Random(5)) for _ in range(1))]
    assert a == b


def test_yolo_lines_are_normalised_centres():
    boxes = [{"x": 80, "y": 60, "width": 160, "height": 120, "class_id": 2}]
    assert sample_dataset.yolo_lines(boxes, 320, 240) == "2 0.500000 0.500000 0.500000 0.500000\n"
    assert sample_dataset.yolo_lines([], 320, 240) == ""


@pytest.fixture
def stores(monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    state = {"datasets": [], "images": [], "annotations": [], "deleted": []}
    db = sample_dataset.DatasetService
    monkeypatch.setattr(db, "create_dataset", lambda **kw: state["datasets"].append(kw) or True)
    monkeypatch.setattr(db, "add_image", lambda *a: state["images"].append(a) or True)
    monkeypatch.setattr(db, "delete_dataset", lambda did: state["deleted"].append(did) or True)
    monkeypatch.setattr(sample_dataset.AnnotationService, "save_annotation",
                        lambda **kw: state["annotations"].append(kw) or True)
    return state


def test_the_sample_project_is_mostly_labelled(stores, tmp_path):
    dataset_id = sample_dataset.create_sample_dataset(user_id=3, n_images=12, n_unlabelled=3)
    assert stores["datasets"][0]["classes"] == ["circle", "square", "triangle"]
    assert stores["datasets"][0]["user_id"] == 3
    assert len(stores["images"]) == 12 and len(stores["annotations"]) == 9
    root = tmp_path / "datasets" / dataset_id
    assert len(list((root / "images").glob("*.jpg"))) == 12
    assert len(list((root / "labels").glob("*.txt"))) == 9
    assert all(a["boxes"] for a in stores["annotations"])


def test_a_failure_leaves_nothing_behind(stores, monkeypatch, tmp_path):
    calls = {"n": 0}

    def flaky(*a):
        calls["n"] += 1
        return calls["n"] < 4

    monkeypatch.setattr(sample_dataset.DatasetService, "add_image", flaky)
    with pytest.raises(RuntimeError):
        sample_dataset.create_sample_dataset(user_id=3, n_images=6, n_unlabelled=1)
    assert len(stores["deleted"]) == 1
    assert not (tmp_path / "datasets" / stores["deleted"][0]).exists()


def test_the_endpoint_creates_it_for_the_caller(monkeypatch):
    app.dependency_overrides[get_current_user] = lambda: {"id": 9, "role": "user"}
    try:
        seen = {}
        monkeypatch.setattr(sample_dataset, "create_sample_dataset", lambda uid: seen.setdefault("uid", uid) and "ds-1")
        monkeypatch.setattr(sample_dataset.DatasetService, "get_dataset", lambda did: {"id": did, "name": "Sample - Shapes"})
        res = client.post("/api/annotations/datasets/sample")
        assert res.status_code == 200, res.json()
        assert res.json()["dataset_id"] == "ds-1" and seen["uid"] == 9

        def broken(uid):
            raise RuntimeError("disk full")

        monkeypatch.setattr(sample_dataset, "create_sample_dataset", broken)
        res = client.post("/api/annotations/datasets/sample")
        assert res.status_code == 500 and "Try again" in res.json()["detail"]
    finally:
        app.dependency_overrides.clear()
