"""Seefold Detect, the project's own detector: network, targets, data, training.

Nothing is downloaded: models here start from random weights instead of the
ImageNet backbone.
"""

import csv
import json
import random
import re
from pathlib import Path

import numpy as np
import pytest
import torch
from PIL import Image, ImageDraw

from app.services import model_registry as reg
from app.services import seefold_data as data
from app.services import seefold_inference, trainer_factory
from app.services import seefold_model as net
from app.services.base_trainer import TrainingCancelledException
from app.services.seefold_trainer import AveragedWeights, SeefoldTrainer

COLOURS = ("red", "blue")


@pytest.fixture(autouse=True)
def isolated(monkeypatch, tmp_path):
    """On the CPU, and blind to pretrained weights this machine may have."""
    monkeypatch.setattr(seefold_inference, "pick_device", lambda: torch.device("cpu"))
    monkeypatch.setattr(net, "WEIGHTS_DIR", tmp_path / "weights")


def _dataset(root, train=8, val=4):
    """One filled rectangle per image; its colour is its class."""
    rng = random.Random(0)
    for split, count in (("train", train), ("val", val)):
        (root / split / "images").mkdir(parents=True)
        (root / split / "labels").mkdir(parents=True)
        for i in range(count):
            w, h = (120, 90) if i % 2 else (90, 120)
            bw, bh = rng.randint(30, 50), rng.randint(30, 50)
            x, y = rng.randint(2, w - bw - 2), rng.randint(2, h - bh - 2)
            image = Image.new("RGB", (w, h), "white")
            ImageDraw.Draw(image).rectangle([x, y, x + bw - 1, y + bh - 1], fill=COLOURS[i % 2])
            image.save(root / split / "images" / f"{i}.png")
            (root / split / "labels" / f"{i}.txt").write_text(
                f"{i % 2} {(x + bw / 2) / w} {(y + bh / 2) / h} {bw / w} {bh / h}\n")
    yaml_path = root / "data.yaml"
    yaml_path.write_text(
        f"path: {root.as_posix()}\ntrain: train/images\nval: val/images\nnames:\n  0: red\n  1: blue\n")
    return yaml_path


class SmallBackbone(torch.nn.Module):
    """Stands in for the ImageNet backbone, so a CPU can train for real here."""

    def __init__(self, name, pretrained):
        super().__init__()
        self.channels = (24, 32, 48)
        unit = net.ConvUnit
        self.stages = torch.nn.ModuleList([
            torch.nn.Sequential(unit(3, 12, 3, 2), unit(12, 24, 3, 2), unit(24, 24, 3, 2)),
            unit(24, 32, 3, 2), unit(32, 48, 3, 2),
        ])

    forward = net.Backbone.forward


def _train(tmp_path, yaml_path, **kwargs):
    options = {"epochs": 2, "imgsz": 96, "batch": 4, "name": "run", "project": str(tmp_path / "runs"),
               "device": "cpu", **kwargs}
    return SeefoldTrainer("seefold-n", pretrained_backbone=False).train(str(yaml_path), **options)


# ── catalogue ────────────────────────────────────────────────────────────────

def test_every_size_is_registered_and_reaches_its_own_trainer():
    models = reg.get_models_by_backend("seefold")
    assert {m.key for m in models} == set(net.SIZES)
    for model in models:
        assert reg.is_permissive(model.key)
        trainer = trainer_factory.create_trainer(model.key)
        assert isinstance(trainer, SeefoldTrainer) and trainer.size == model.key


@pytest.mark.parametrize("size", net.SIZES)
def test_the_catalogue_states_the_real_parameter_count(size):
    count = sum(p.numel() for p in net.SeefoldDetector(size, 80).parameters()) / 1e6
    assert float(reg.MODEL_REGISTRY[size].params.rstrip("M")) == pytest.approx(count, abs=0.06)


def test_no_agpl_code_is_imported():
    # The MIT licence in the catalogue only holds while this stays true.
    services = Path(net.__file__).parent
    for file in services.glob("seefold_*.py"):
        assert not re.search(r"^\s*(from|import)\s+ultralytics", file.read_text(), re.M), file.name


def test_a_model_without_weights_says_to_train_it_first():
    with pytest.raises(FileNotFoundError, match="train it on a project first"):
        trainer_factory.create_inference("seefold-s", "seefold")


# ── training targets ─────────────────────────────────────────────────────────

def _grid(size=96):
    model = net.SeefoldDetector("seefold-n", 2).eval()
    with torch.no_grad():
        return model(torch.zeros(1, 3, size, size))


def test_a_box_that_falls_between_grid_points_is_still_learned():
    logits, boxes, points, _ = _grid()
    tiny = torch.tensor([[39.0, 39.0, 41.0, 41.0]])  # grid points are at 36 and 44
    index, owner, _ = net.assign(logits[0].sigmoid(), boxes[0], points, tiny, torch.tensor([1]))
    assert len(index) > 0 and owner.tolist() == [0] * len(index)
    assert (points[index] - 40).abs().max() < net.STRIDES[0]


def test_a_point_learns_only_one_of_two_overlapping_boxes():
    logits, boxes, points, _ = _grid()
    pair = torch.tensor([[10.0, 10.0, 60.0, 60.0], [20.0, 20.0, 70.0, 70.0]])
    index, owner, score = net.assign(logits[0].sigmoid(), boxes[0], points, pair, torch.tensor([0, 1]))
    assert len(index.unique()) == len(index)
    assert set(owner.tolist()) == {0, 1}
    assert ((score >= 0) & (score <= 1)).all()


def test_an_image_without_objects_still_trains_the_background():
    model = net.SeefoldDetector("seefold-n", 2).train()
    empty = {"boxes": torch.zeros(0, 4), "labels": torch.zeros(0, dtype=torch.long)}
    losses = net.detection_loss(model(torch.rand(2, 3, 64, 64)), [empty, empty])
    assert torch.isfinite(losses["loss"]) and losses["box"] == 0
    losses["loss"].backward()


# ── data ─────────────────────────────────────────────────────────────────────

def test_letterbox_scales_map_boxes_back():
    square, (sx, sy) = data.letterbox(np.zeros((333, 517, 3), np.uint8), 416)
    assert square.shape == (416, 416, 3)
    used = (square == 0).all(-1)
    assert (used.any(0).sum() / sx, used.any(1).sum() / sy) == pytest.approx((517, 333))


@pytest.mark.parametrize("mosaic", [0.0, 1.0])
def test_augmented_boxes_stay_on_their_objects(tmp_path, mosaic):
    from app.services.dataset_converter import yolo_yaml_to_coco_json

    splits = yolo_yaml_to_coco_json(str(_dataset(tmp_path)))
    settings = {"mosaic": mosaic, "flipud": 0.5, "hsv_h": 0, "hsv_s": 0, "hsv_v": 0}
    train = data.DetectionData(splits["train"], 128, settings, train=True)
    random.seed(1)
    seen = 0
    for i in range(40):
        image, target = train[i % len(train)]
        for (x1, y1, x2, y2), label in zip(target["boxes"].tolist(), target["labels"].tolist()):
            assert 0 <= x1 < x2 <= 128 and 0 <= y1 < y2 <= 128
            centre = image[:, int((y1 + y2) / 2), int((x1 + x2) / 2)]
            assert centre.argmax() == (0 if label == 0 else 2)  # red or blue channel
            # Just inside each edge is still the object.
            inside = image[:, int(y1 + 3):int(y2 - 3), int(x1 + 3):int(x2 - 3)]
            assert inside[1].float().mean() < 60  # no green: neither white nor grey
            seen += 1
    assert seen > 30


def test_a_thin_box_survives_augmentation():
    canvas = np.zeros((100, 100, 3), np.uint8)
    thin = np.array([[10, 50, 90, 52]], dtype=np.float32)
    _, keep = data._paste(canvas, (0, 0, 100, 100), np.zeros((100, 100, 3), np.uint8), thin, 1.0)
    assert keep.tolist() == [True]


# ── training ─────────────────────────────────────────────────────────────────

def test_it_learns_to_find_objects_and_serves_them(tmp_path, monkeypatch):
    """The whole path: from random weights to correct boxes on unseen images."""
    monkeypatch.setattr(net, "Backbone", SmallBackbone)
    yaml_path = _dataset(tmp_path / "data", train=48, val=12)
    job, epochs = {}, []
    result = _train(tmp_path, yaml_path, epochs=12, job_info=job, lr0=3e-3,
                    on_train_epoch_end=lambda state: epochs.append(state.epoch))

    assert result["metrics"]["map50"] > 0.9
    assert result["epochs_completed"] == 12 and epochs == list(range(12))
    assert job["device_used"] == "cpu"
    rows = list(csv.DictReader(open(tmp_path / "runs" / "run" / "results.csv")))
    assert len(rows) == 12
    # The names TrainingLive.js draws.
    assert {"train/loss", "train/box_loss", "train/cls_loss", "metrics/mAP50-95(B)"} <= set(rows[0])

    engine = trainer_factory.create_inference(result["model_path"], "seefold")
    images = sorted((tmp_path / "data" / "val" / "images").glob("*.png"))
    batched = engine.predict_batch([str(p) for p in images])
    right = 0
    for path, found in zip(images, batched):
        label, cx, cy, w, h = map(float, (path.parents[1] / "labels" / f"{path.stem}.txt").read_text().split())
        if not found:
            continue
        top = found[0]
        assert set(top) == {"class_id", "class_name", "confidence", "bbox", "bbox_normalized"}
        close = np.abs(np.array(top["bbox_normalized"]) - (cx, cy, w, h)).max() < 0.1
        right += top["class_id"] == label and top["class_name"] == COLOURS[int(label)] and close
    assert right >= 10  # of 12
    # One image at a time gives the same answer as a batch.
    assert engine.predict(Image.open(images[0]))[0]["bbox"] == pytest.approx(batched[0][0]["bbox"], abs=0.5)


def test_cancelling_stops_the_run(tmp_path):
    def cancel(state):
        raise TrainingCancelledException("stop")

    with pytest.raises(TrainingCancelledException):
        _train(tmp_path, _dataset(tmp_path / "data"), on_train_batch_end=cancel)


def test_early_stopping_and_strict_mode(tmp_path, monkeypatch):
    from app.services import seefold_trainer

    flat = {"metrics": {"map50": 0.0, "map50-95": 0.0, "precision": 0.0, "recall": 0.0}, "per_class_metrics": []}
    monkeypatch.setattr(seefold_trainer, "evaluate", lambda *args: flat)
    yaml_path = _dataset(tmp_path / "data", train=2, val=1)
    assert _train(tmp_path, yaml_path, epochs=5, patience=1)["epochs_completed"] == 2
    assert _train(tmp_path, yaml_path, epochs=5, patience=1, strict_epochs=True)["epochs_completed"] == 5


# ── pretraining ──────────────────────────────────────────────────────────────

def _save_weights(size, classes):
    net.WEIGHTS_DIR.mkdir()
    model = net.SeefoldDetector(size, len(classes))
    torch.nn.init.constant_(model.heads[0].boxes[-1].bias, 1.25)
    path = net.WEIGHTS_DIR / f"{size}.pt"
    SeefoldTrainer(size)._save(model, path, classes)
    return path


def test_training_starts_from_pretrained_weights_when_there_are_any():
    _save_weights("seefold-n", ["cat", "dog", "bird"])
    model = net.starting_model("seefold-n", 2).train()
    assert (model.heads[0].boxes[-1].bias == 1.25).all()
    assert model.heads[0].classes[-1].out_channels == 2  # the project's own classes
    assert not any(m.training for m in model.backbone.modules() if isinstance(m, torch.nn.BatchNorm2d))


def test_a_pretrained_size_predicts_without_training():
    _save_weights("seefold-n", ["cat", "dog"])
    engine = trainer_factory.create_inference("seefold-n", "seefold")
    assert engine.class_names == ["cat", "dog"]


def test_an_interrupted_run_continues_where_it_stopped(tmp_path, monkeypatch):
    monkeypatch.setattr(net, "Backbone", SmallBackbone)
    yaml_path = _dataset(tmp_path / "data")
    seen = []

    def stop_after_two(state):
        seen.append(state.epoch)
        if len(seen) == 2:
            raise TrainingCancelledException("power cut")

    with pytest.raises(TrainingCancelledException):
        _train(tmp_path, yaml_path, epochs=4, resumable=True, on_train_epoch_end=stop_after_two)
    result = _train(tmp_path, yaml_path, epochs=4, resumable=True, epoch_images=4,
                    on_train_epoch_end=lambda state: seen.append(state.epoch))
    assert seen == [0, 1, 2, 3] and result["epochs_completed"] == 4
    rows = list(csv.DictReader(open(tmp_path / "runs" / "run" / "results.csv")))
    assert [row["epoch"] for row in rows] == ["1", "2", "3", "4"]
    rates = [float(row["lr/pg0"]) for row in rows]
    assert rates[2] < rates[1]  # the schedule went on instead of warming up again


def test_coco_annotations_are_converted(tmp_path):
    from scripts.pretrain_seefold import convert

    (tmp_path / "images").mkdir()
    (tmp_path / "images" / "a.jpg").touch()
    source = tmp_path / "coco.json"
    source.write_text(json.dumps({
        "images": [{"id": 9, "file_name": "a.jpg"}, {"id": 10, "file_name": "b.jpg"}],
        "categories": [{"id": 3, "name": "car"}, {"id": 1, "name": "person"}],
        "annotations": [
            {"image_id": 9, "category_id": 3, "bbox": [1, 2, 3, 4], "iscrowd": 0},
            {"image_id": 9, "category_id": 1, "bbox": [0, 0, 9, 9], "iscrowd": 1},
        ],
    }))
    out = json.loads(Path(convert(source, tmp_path / "images", tmp_path / "out.json", limit=1)).read_text())
    assert [c["name"] for c in out["categories"]] == ["person", "car"]
    assert out["annotations"] == [{"image_id": 9, "category_id": 1, "bbox": [1, 2, 3, 4]}]
    with pytest.raises(SystemExit, match="b.jpg"):
        convert(source, tmp_path / "images", tmp_path / "out.json")


def test_a_label_with_an_unknown_class_is_named(tmp_path):
    yaml_path = _dataset(tmp_path / "data")
    (tmp_path / "data" / "train" / "labels" / "3.txt").write_text("7 0.5 0.5 0.2 0.2\n")
    with pytest.raises(ValueError, match=r"3\.png has a label with class id 7"):
        _train(tmp_path, yaml_path)


def test_a_dataset_without_validation_images_still_gives_a_model(tmp_path):
    yaml_path = _dataset(tmp_path / "data", train=4, val=0)
    result = _train(tmp_path, yaml_path, epochs=1)
    assert result["metrics"]["map50"] == 0.0
    assert trainer_factory.create_inference(result["model_path"], "seefold").class_names == ["red", "blue"]


def test_averaging_follows_the_model():
    model = net.SeefoldDetector("seefold-n", 1)
    averaged = AveragedWeights(model)
    with torch.no_grad():
        model.heads[0].boxes[-1].bias.fill_(5.0)
    for _ in range(200):
        averaged.update(model)
    assert averaged.model.heads[0].boxes[-1].bias.mean() == pytest.approx(5.0, abs=0.05)


def test_a_yolo_file_is_refused_with_a_clear_error(tmp_path):
    torch.save({"something": "else"}, tmp_path / "best.pt")
    with pytest.raises(ValueError, match="not a Seefold Detect checkpoint"):
        trainer_factory.create_inference(str(tmp_path / "best.pt"), "seefold")


def test_the_homepage_catalogue_matches_the_registry():
    source = (Path(__file__).parents[1] / "client/src/app/home/data/registry.js").read_text()
    row = next(line for line in source.splitlines() if 'backend: "seefold"' in line)
    listed = json.loads(re.search(r"models: (\[\[.*\]\])", row).group(1))
    assert listed == [
        [m.key, m.display_name, float(m.params.rstrip("M")), m.default_imgsz, m.license]
        for m in reg.get_models_by_backend("seefold")
    ]
