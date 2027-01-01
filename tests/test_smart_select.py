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

    def set_image(self, pixels):
        self.read.append(int(pixels[0, 0, 0]))
        self.features = {"of": self.read[-1]}

    def setup_source(self, pixels):
        self.features = None

    def __call__(self, **prompts):
        """A whole, nothing, a part of it, and nearly that part again."""
        self.asked.append((self.features["of"], prompts))
        masks = torch.zeros(4, 40, 60)
        masks[0, 5:35, 5:45] = 1
        masks[2, 10:20, 5:25] = 1
        masks[3, 10:20, 5:26] = 1
        return [SimpleNamespace(masks=SimpleNamespace(data=masks), boxes=SimpleNamespace(conf=torch.tensor([.6, .95, .9, .3])))]


@pytest.fixture
def predictor(monkeypatch):
    fake = Predictor()
    monkeypatch.setattr(smart_select, "_predictor", fake)
    monkeypatch.setattr(smart_select, "_open_photo", None)
    monkeypatch.setattr(smart_select, "_read", type(smart_select._read)())
    return fake


@pytest.fixture
def photo(tmp_path):
    def make(name="a.png", shade=1):
        pixels = np.random.default_rng(0).integers(0, 255, (40, 60, 3), np.uint8)  # all grain, so no page
        pixels[0, 0] = shade
        Image.fromarray(pixels).save(tmp_path / name)
        return str(tmp_path / name)
    return make


def test_a_photo_is_read_once_while_it_is_among_the_last_ones(predictor, photo, monkeypatch):
    monkeypatch.setattr(smart_select, "_KEEP", 2)
    a, b, c = photo("a.png", 1), photo("b.png", 2), photo("c.png", 3)
    smart_select.prepare(a)
    for path in (a, a, b, a):
        assert smart_select.outlines(path, None, [[.1, .1]], [1])
    assert predictor.read == [1, 2]
    assert [shade for shade, _ in predictor.asked] == [1, 1, 2, 1]
    smart_select.prepare(c)  # b was used longest ago and makes room
    smart_select.prepare(a)
    smart_select.prepare(b)
    assert predictor.read == [1, 2, 3, 2]


def test_a_photo_that_changed_is_read_again(predictor, photo):
    import os

    path = photo()
    smart_select.prepare(path)
    os.utime(path, (1, 1))
    smart_select.prepare(path)
    assert predictor.read == [1, 1]


def test_a_photo_that_failed_to_read_is_not_taken_for_open(predictor, photo, monkeypatch):
    path = photo()

    def fail(_):
        raise OSError("damaged")

    with monkeypatch.context() as broken, pytest.raises(OSError):
        broken.setattr(predictor, "set_image", fail)
        smart_select.prepare(path)
    smart_select.prepare(path)
    assert predictor.read == [1]


def test_a_file_that_is_no_photo_is_refused(predictor, tmp_path):
    (tmp_path / "a.jpg").write_text("no photo")
    with pytest.raises(ValueError):
        smart_select.prepare(str(tmp_path / "a.jpg"))


def test_one_click_gets_every_different_size_smallest_first(predictor, photo):
    found = smart_select.outlines(photo(), None, [[.5, .25]], [1])
    assert [(int(mask.sum()), round(score, 2)) for mask, score in found] == [(200, .9), (1200, .6)]
    asked = predictor.asked[0][1]
    assert asked == {"bboxes": None, "points": [[[30, 10]]], "labels": [[1]], "multimask_output": True}


def test_a_box_or_a_correction_asks_for_one_answer(predictor, photo):
    smart_select.outlines(photo(), [0, 0, .5, 1], [], [])
    smart_select.outlines(photo(), None, [[0, 0], [1, 1]], [1, 0])
    assert predictor.asked[0][1] == {"bboxes": [[0, 0, 30, 40]], "points": None, "labels": None, "multimask_output": False}
    assert predictor.asked[1][1] == {"bboxes": None, "points": [[[0, 0], [60, 40]]], "labels": [[1, 0]], "multimask_output": False}


@pytest.fixture
def segment(monkeypatch, photo):
    path = photo()
    monkeypatch.setattr(smart.DatasetService, "get_metadata", lambda d: {"id": d, "user_id": 1})
    monkeypatch.setattr(smart.DatasetService, "get_image", lambda d, i: {"id": i, "path": path})

    def call(**sent):
        sent = {key: value if isinstance(value, (str, bool)) else json.dumps(value) for key, value in sent.items()}
        return smart.segment_object(**{"dataset_id": "d", "image_id": "i", "x": .5, "y": .5, "box": None,
                                       "fg_points": None, "bg_points": None, "preview": False, "current_user": {"id": 1}, **sent})
    return call


def test_the_answer_is_an_outline_with_the_models_own_confidence(predictor, segment):
    answer = segment(fg_points=[{"x": .25, "y": .5}])
    assert answer["box"] == {"x": 5, "y": 10, "width": 20, "height": 10}
    assert answer["confidence"] == pytest.approx(.9)
    assert [size["box"]["width"] for size in answer["sizes"]] == [20, 40] and answer["size"] == 0
    assert predictor.asked[0][1]["points"] == [[[15, 20]]]


def test_a_roughly_drawn_box_does_not_cut_the_object_off(predictor, segment):
    assert segment(box={"x1": 0, "y1": 0, "x2": .25, "y2": 1})["box"] == {"x": 5, "y": 10, "width": 20, "height": 10}


def test_finding_nothing_is_said_and_not_covered_up(segment, monkeypatch):
    monkeypatch.setattr(smart_select, "outlines", lambda *a: [])
    monkeypatch.setattr(smart, "_segment_grabcut", lambda *a: np.zeros((40, 60), np.uint8))
    with pytest.raises(HTTPException) as nothing:
        segment(fg_points=[{"x": .5, "y": .5}])
    assert nothing.value.status_code == 422


def test_without_the_model_grabcut_answers_and_claims_no_confidence(segment, monkeypatch):
    def broken(*_):
        raise RuntimeError("no weights")

    mask = np.zeros((40, 60), np.uint8)
    mask[5:30, 5:30] = 255
    monkeypatch.setattr(smart_select, "outlines", broken)
    monkeypatch.setattr(smart, "_segment_grabcut", lambda *a: mask)
    answer = segment(fg_points=[{"x": .5, "y": .5}])
    assert answer["algo_version"] == "grabcut_v5" and answer["confidence"] is None


@pytest.mark.parametrize("model, status", [(lambda *a: [], 422), (lambda *a: 1 / 0, 503)])
def test_a_preview_never_starts_the_slow_fallback(segment, monkeypatch, model, status):
    monkeypatch.setattr(smart_select, "outlines", model)
    monkeypatch.setattr(smart, "_segment_grabcut", lambda *a: pytest.fail("GrabCut ran for a preview"))
    with pytest.raises(HTTPException) as refused:
        segment(fg_points=[{"x": .5, "y": .5}], preview=True)
    assert refused.value.status_code == status


@pytest.mark.parametrize("sent", [{"fg_points": "nonsense"}, {"fg_points": [{"x": 1}]}, {"box": {"x1": "a"}}, {"bg_points": 5}])
def test_unreadable_positions_are_refused(segment, sent):
    with pytest.raises(HTTPException) as refused:
        segment(**sent)
    assert refused.value.status_code == 400
