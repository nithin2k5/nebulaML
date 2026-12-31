"""Finding objects by name with Grounding DINO."""
import re
from pathlib import Path
from types import SimpleNamespace

import pytest
from PIL import Image

torch = pytest.importorskip("torch")
transformers = pytest.importorskip("transformers")

from app.services import zero_shot  # noqa: E402

LOW, HIGH = -9.0, 4.0


class Processor:
    """One token for each word or period, with [CLS] and [SEP] around them."""

    texts = []

    def tokenizer(self, text, return_offsets_mapping):
        return {"offset_mapping": [(0, 0), *(m.span() for m in re.finditer(r"\w+|\.", text)), (0, 0)]}

    def __call__(self, images, text, return_tensors):
        self.texts.append(text)
        return transformers.BatchFeature({"words": torch.tensor([[len(text)]])})


class Model:
    device = "cpu"
    logits = boxes = None

    def to(self, device):
        return self

    def eval(self):
        return self

    def __call__(self, words):
        return SimpleNamespace(logits=self.logits, pred_boxes=self.boxes)


@pytest.fixture
def model(monkeypatch):
    fake, processor = Model(), Processor()
    processor.texts = []
    monkeypatch.setattr(zero_shot, "_model", fake)
    monkeypatch.setattr(zero_shot, "_processor", processor)
    fake.processor = processor
    return fake


def fits(*rows):
    """Logits of 256 tokens, high at the given places of each row."""
    logits = torch.full((1, len(rows), 256), LOW)
    for i, places in enumerate(rows):
        logits[0, i, list(places)] = HIGH
    return logits


def test_the_installed_transformers_has_the_model_and_runs_no_downloaded_code():
    assert transformers.GroundingDinoForObjectDetection
    assert "trust_remote_code" not in Path(zero_shot.__file__).read_text(encoding="utf-8")


def test_each_box_gets_the_name_it_fits_in_pixels_of_the_photo(model):
    # Tokens: [CLS] hot dog . dog . [SEP]
    model.logits = fits([1, 2], [4], [])
    model.boxes = torch.tensor([[[.5, .5, .5, .5], [.1, .1, .4, .4], [.5, .5, 1, 1]]])
    found = zero_shot.find_by_name(Image.new("RGB", (200, 100)), {"Hot_Dog": "Hot_Dog", "dog": "dog"})
    assert [(box["class_name"], box["bbox"]) for box in found] == [
        ("Hot_Dog", [50, 25, 150, 75]), ("dog", [0, 0, 60, 30])]  # cut at the edge of the photo
    assert model.processor.texts == ["hot dog. dog."]
    assert all(box["confidence"] > .9 for box in found)


def test_a_box_found_twice_is_kept_once_per_name(model):
    model.logits = fits([1], [1], [3])
    model.boxes = torch.tensor([[[.5, .5, .5, .5], [.5, .5, .51, .5], [.5, .5, .5, .5]]])
    found = zero_shot.find_by_name(Image.new("RGB", (100, 100)), {"a": "car", "b": "van"})
    assert sorted(box["class_name"] for box in found) == ["a", "b"]


def test_long_lists_are_asked_in_parts_and_empty_names_not_at_all(model):
    model.logits, model.boxes = fits([1]), torch.tensor([[[.5, .5, .5, .5]]])
    names = {f"thing {i}": f"thing {i}" for i in range(45)} | {"...": "..."}
    found = zero_shot.find_by_name(Image.new("RGB", (100, 100)), names, .1)
    assert [text.count(".") for text in model.processor.texts] == [20, 20, 5]
    assert {box["class_name"] for box in found} == {"thing 0", "thing 20", "thing 40"}


def test_photos_are_read_the_right_way_up(model, tmp_path):
    model.logits, model.boxes = fits([1]), torch.tensor([[[.5, .5, 1, 1]]])
    exif = Image.Exif()
    exif[274] = 6  # turned a quarter, as phones store it
    Image.new("RGB", (200, 100)).save(tmp_path / "phone.jpg", exif=exif)
    [box] = zero_shot.find_by_name(str(tmp_path / "phone.jpg"), {"car": "car"})
    assert box["bbox"] == [0, 0, 100, 200]


def test_a_failed_load_is_retried_and_the_weights_are_pinned(monkeypatch):
    calls = []

    def load(name, revision):
        calls.append(revision)
        if len(calls) == 1:
            raise OSError("no network")
        return Model()

    monkeypatch.setattr(zero_shot, "_model", None)
    monkeypatch.setattr(zero_shot, "_processor", None)
    monkeypatch.setattr(transformers.AutoProcessor, "from_pretrained", lambda name, revision: Processor())
    monkeypatch.setattr(transformers.GroundingDinoForObjectDetection, "from_pretrained", load)
    with pytest.raises(RuntimeError, match="no network"):
        zero_shot._load()
    assert zero_shot._load()[0] and calls == [zero_shot._REVISION] * 2
