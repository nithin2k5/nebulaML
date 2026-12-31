"""Smart select reads each photo once and never makes up a result."""
import json
from types import SimpleNamespace

import numpy as np
import pytest
from fastapi import HTTPException
from PIL import Image

torch = pytest.importorskip("torch")

from app.api.v1.endpoints import smart_annotation as smart  # noqa: E402
from app.services import smart_select  # noqa: E402


class Predictor:
    device = "cpu"

    def __init__(self):
        self.features, self.read, self.asked = None, [], []

    def set_image(self, path):
        self.read.append(path)
        self.features = {"of": path}

    def setup_source(self, path):
        self.features = None

    def __call__(self, **prompts):
        self.asked.append((self.features["of"], prompts))
        masks = torch.zeros(2, 40, 60)
        masks[1, 10:20, 5:25] = 1
        return [SimpleNamespace(masks=SimpleNamespace(data=masks), boxes=SimpleNamespace(conf=torch.tensor([.2, .9])))]


@pytest.fixture
def predictor(monkeypatch):
    fake = Predictor()
    monkeypatch.setattr(smart_select, "_predictor", fake)
    monkeypatch.setattr(smart_select, "_open_photo", None)
    monkeypatch.setattr(smart_select, "_read", type(smart_select._read)())
    return fake


@pytest.fixture
def photo(tmp_path):
    def make(name="a.png"):
        Image.new("RGB", (60, 40), "white").save(tmp_path / name)
        return str(tmp_path / name)
    return make


def test_a_photo_is_read_once_while_it_is_among_the_last_ones(predictor, photo, monkeypatch):
    monkeypatch.setattr(smart_select, "_KEEP", 2)
    a, b, c = photo("a.png"), photo("b.png"), photo("c.png")
    smart_select.prepare(a)
    for path in (a, a, b, a):
        assert smart_select.outline(path, None, [[1, 1]], [1])
    assert predictor.read == [a, b]
    assert [path for path, _ in predictor.asked] == [a, a, b, a]
    smart_select.prepare(c)  # b was used longest ago and makes room
    smart_select.prepare(a)
    smart_select.prepare(b)
    assert predictor.read == [a, b, c, b]


def test_a_photo_that_changed_is_read_again(predictor, photo):
    import os

    path = photo()
    smart_select.prepare(path)
    os.utime(path, (1, 1))
    smart_select.prepare(path)
    assert predictor.read == [path, path]


def test_a_photo_that_failed_to_read_is_not_taken_for_open(predictor, photo, monkeypatch):
    path = photo()

    def fail(_):
        raise OSError("damaged")

    with monkeypatch.context() as broken, pytest.raises(OSError):
        broken.setattr(predictor, "set_image", fail)
        smart_select.prepare(path)
    smart_select.prepare(path)
    assert predictor.read == [path]


def test_the_surest_mask_wins(predictor, photo):
    mask, score = smart_select.outline(photo(), [1, 2, 30, 30], [[5, 6], [7, 8]], [1, 0])
    assert mask.sum() == 200 and score == pytest.approx(.9)
    assert predictor.asked[0][1] == {"bboxes": [[1, 2, 30, 30]], "points": [[[5, 6], [7, 8]]], "labels": [[1, 0]]}


@pytest.fixture
def segment(monkeypatch, photo):
    path = photo()
    monkeypatch.setattr(smart.DatasetService, "get_metadata", lambda d: {"id": d, "user_id": 1})
    monkeypatch.setattr(smart.DatasetService, "get_image", lambda d, i: {"id": i, "path": path})

    def call(**sent):
        sent = {key: json.dumps(value) if not isinstance(value, str) else value for key, value in sent.items()}
        return smart.segment_object(**{"dataset_id": "d", "image_id": "i", "x": .5, "y": .5, "box": None,
                                       "fg_points": None, "bg_points": None, "current_user": {"id": 1}, **sent})
    return call


def test_the_answer_is_an_outline_with_the_models_own_confidence(predictor, segment):
    answer = segment(fg_points=[{"x": .25, "y": .5}])
    assert answer["box"] == {"x": 5, "y": 10, "width": 20, "height": 10}
    assert answer["confidence"] == pytest.approx(.9)
    assert predictor.asked[0][1]["points"] == [[[15, 20]]]


def test_the_outline_stays_in_the_box_that_was_drawn(predictor, segment):
    assert segment(box={"x1": 0, "y1": 0, "x2": .25, "y2": 1})["box"] == {"x": 5, "y": 10, "width": 10, "height": 10}


def test_finding_nothing_is_said_and_not_covered_up(segment, monkeypatch):
    monkeypatch.setattr(smart_select, "outline", lambda *a: None)
    monkeypatch.setattr(smart, "_segment_grabcut", lambda *a: np.zeros((40, 60), np.uint8))
    with pytest.raises(HTTPException) as nothing:
        segment(fg_points=[{"x": .5, "y": .5}])
    assert nothing.value.status_code == 422


def test_without_the_model_grabcut_answers_and_claims_no_confidence(segment, monkeypatch):
    def broken(*_):
        raise RuntimeError("no weights")

    mask = np.zeros((40, 60), np.uint8)
    mask[5:30, 5:30] = 255
    monkeypatch.setattr(smart_select, "outline", broken)
    monkeypatch.setattr(smart, "_segment_grabcut", lambda *a: mask)
    answer = segment(fg_points=[{"x": .5, "y": .5}])
    assert answer["algo_version"] == "grabcut_v5" and answer["confidence"] is None


@pytest.mark.parametrize("sent", [{"fg_points": "nonsense"}, {"fg_points": [{"x": 1}]}, {"box": {"x1": "a"}}, {"bg_points": 5}])
def test_unreadable_positions_are_refused(segment, sent):
    with pytest.raises(HTTPException) as refused:
        segment(**sent)
    assert refused.value.status_code == 400
