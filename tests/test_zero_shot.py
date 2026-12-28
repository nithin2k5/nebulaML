"""Finding objects from a text prompt with Florence-2."""
from pathlib import Path

import pytest
from PIL import Image

torch = pytest.importorskip("torch")
transformers = pytest.importorskip("transformers")

from app.services import zero_shot  # noqa: E402


class Processor:
    def __call__(self, text, images, return_tensors):
        self.text = text
        return transformers.BatchFeature({"input_ids": torch.ones(1, 2), "pixel_values": torch.ones(1, 3, 4, 4)})

    def batch_decode(self, ids, skip_special_tokens):
        return ["raw"]

    def post_process_generation(self, text, task, image_size):
        assert image_size == (40, 20)
        return {task: {"bboxes": [[1.5, 2.25, 11.5, 8.25]], "labels": ["bus"]}}


class Model:
    def to(self, device):
        return self

    def eval(self):
        return self

    def generate(self, **kwargs):
        return torch.ones(1, 2)


@pytest.fixture(autouse=True)
def nothing_loaded(monkeypatch):
    monkeypatch.setattr(zero_shot, "_florence_model", None)
    monkeypatch.setattr(zero_shot, "_florence_processor", None)


def test_the_installed_transformers_has_florence():
    assert transformers.Florence2ForConditionalGeneration
    # Downloaded code broke when transformers moved on, and could do anything.
    assert "trust_remote_code" not in Path(zero_shot.__file__).read_text(encoding="utf-8")


def test_a_failed_load_is_retried_and_boxes_are_in_pixels(monkeypatch):
    calls = []

    def load_model(name, revision):
        calls.append(revision)
        if len(calls) == 1:
            raise OSError("no network")
        return Model()

    processor = Processor()
    monkeypatch.setattr(transformers.AutoProcessor, "from_pretrained", lambda name, revision: processor)
    monkeypatch.setattr(transformers.Florence2ForConditionalGeneration, "from_pretrained", load_model)
    image = Image.new("RGB", (40, 20))
    with pytest.raises(RuntimeError, match="no network"):
        zero_shot.zero_shot_predict(image, "bus")
    found = zero_shot.zero_shot_predict(image, "bus")
    assert found == [{"class_name": "bus", "bbox": [1, 2, 11, 8], "box_width": 10, "box_height": 6}]
    assert processor.text.endswith("bus") and len(calls) == 2
    assert calls[0] == zero_shot._FLORENCE_REVISION
