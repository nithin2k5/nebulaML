"""The Hugging Face detection backend trains and serves real architectures.

The end-to-end tests build tiny, randomly initialised models from configs —
nothing is downloaded — save them as local checkpoints, and run the actual
training loop and inference engine against a synthetic YOLO dataset. They
cover what differs between architectures: fixed-size (RT-DETR) versus
shortest-edge (DETR, YOLOS) processors, padded batches with a pixel mask, and
a model whose forward() takes no mask at all (YOLOS).
"""

import csv
import inspect
import json

import pytest
import torch

from app.services import transformers_trainer as tt

transformers = pytest.importorskip("transformers")


# ── pure helpers ─────────────────────────────────────────────────────────────

def test_fixed_size_processors_get_a_square():
    assert tt.processor_size_for({"height": 640, "width": 640}, 512) == {"height": 512, "width": 512}


def test_shortest_edge_processors_keep_detrs_aspect_cap():
    assert tt.processor_size_for({"shortest_edge": 800, "longest_edge": 1333}, 800) == {
        "shortest_edge": 800, "longest_edge": 1333,
    }
    assert tt.processor_size_for({"shortest_edge": 800, "longest_edge": 1333}, 480)["longest_edge"] == 800


def test_unknown_size_schemes_are_left_alone():
    assert tt.processor_size_for({"max_size": 3}, 640) is None
    assert tt.processor_size_for(None, 640) is None


def test_a_size_object_is_read_by_attribute():
    class SizeDict:  # transformers 5 uses an object, not a dict
        height, width, shortest_edge, longest_edge = 640, 640, None, None

    assert tt.processor_size_for(SizeDict(), 320) == {"height": 320, "width": 320}


def test_pad_batch_pads_to_the_largest_and_masks_the_padding():
    out = tt.pad_batch([torch.ones(3, 4, 6), torch.ones(3, 5, 2)])
    assert out["pixel_values"].shape == (2, 3, 5, 6)
    assert out["pixel_mask"][0].sum() == 4 * 6
    assert out["pixel_mask"][1].sum() == 5 * 2
    assert out["pixel_values"][1, :, :, 2:].abs().sum() == 0


def test_both_backend_names_dispatch_to_the_transformers_engine():
    from app.services import trainer_factory

    for backend in ("transformers", "rtdetr"):
        with pytest.raises(FileNotFoundError):  # reached the engine, then no checkpoint
            trainer_factory.create_inference("/nonexistent/weights/best.pt", backend)


# ── end to end, on tiny random models ───────────────────────────────────────

def _tiny_backbone():
    return transformers.ResNetConfig(
        embedding_size=8, hidden_sizes=[8, 16], depths=[1, 1],
        layer_type="basic", out_features=["stage1", "stage2"],
    )


def _with_supported(cls, **kwargs):
    """Drop kwargs this transformers version's config does not take."""
    accepted = inspect.signature(cls).parameters
    has_var_kw = any(p.kind is p.VAR_KEYWORD for p in accepted.values())
    keep = {k: v for k, v in kwargs.items() if k in accepted or (has_var_kw and k.startswith("use_"))}
    return cls(**keep)


def _detr(path):
    config = _with_supported(
        transformers.DetrConfig,
        use_timm_backbone=False, use_pretrained_backbone=False, backbone=None,
        backbone_config=_tiny_backbone(), d_model=16, encoder_layers=1, decoder_layers=1,
        encoder_attention_heads=2, decoder_attention_heads=2,
        encoder_ffn_dim=32, decoder_ffn_dim=32, num_queries=10, num_labels=2,
    )
    transformers.DetrForObjectDetection(config).save_pretrained(path)
    transformers.DetrImageProcessor(size={"shortest_edge": 64, "longest_edge": 96}).save_pretrained(path)


def _yolos(path):
    config = transformers.YolosConfig(
        hidden_size=16, num_hidden_layers=1, num_attention_heads=2, intermediate_size=32,
        image_size=[64, 64], patch_size=16, num_detection_tokens=10, num_labels=2,
    )
    transformers.YolosForObjectDetection(config).save_pretrained(path)
    transformers.YolosImageProcessor(size={"shortest_edge": 64, "longest_edge": 96}).save_pretrained(path)


def _rtdetr(path):
    config = _with_supported(
        transformers.RTDetrConfig,
        use_timm_backbone=False, use_pretrained_backbone=False, backbone=None,
        backbone_config=transformers.RTDetrResNetConfig(
            embedding_size=8, hidden_sizes=[8, 16, 16, 16], depths=[1, 1, 1, 1],
            layer_type="basic", out_features=["stage2", "stage3", "stage4"],
        ),
        encoder_hidden_dim=16, encoder_in_channels=[16, 16, 16], feat_strides=[8, 16, 32],
        encoder_layers=1, encoder_ffn_dim=32, encoder_attention_heads=2,
        d_model=16, decoder_layers=1, decoder_ffn_dim=32, decoder_attention_heads=2,
        decoder_in_channels=[16, 16, 16], num_queries=10, num_denoising=0, num_labels=2,
    )
    transformers.RTDetrForObjectDetection(config).save_pretrained(path)
    transformers.RTDetrImageProcessor(size={"height": 64, "width": 64}).save_pretrained(path)


def _dataset(root):
    """Two classes, a filled rectangle per image, at two image sizes."""
    from PIL import Image, ImageDraw

    for split, count in (("train", 4), ("val", 2)):
        (root / split / "images").mkdir(parents=True)
        (root / split / "labels").mkdir(parents=True)
        for i in range(count):
            w, h = (80, 60) if i % 2 else (60, 90)
            img = Image.new("RGB", (w, h), "white")
            ImageDraw.Draw(img).rectangle([10, 10, 40, 40], fill="red" if i % 2 else "blue")
            img.save(root / split / "images" / f"{i}.jpg")
            cx, cy, bw, bh = 25 / w, 25 / h, 30 / w, 30 / h
            (root / split / "labels" / f"{i}.txt").write_text(f"{i % 2} {cx} {cy} {bw} {bh}\n")
    yaml_path = root / "data.yaml"
    yaml_path.write_text(
        f"path: {root.as_posix()}\ntrain: train/images\nval: val/images\nnames:\n  0: a\n  1: b\n"
    )
    return yaml_path


@pytest.mark.parametrize("build", [_detr, _yolos, _rtdetr], ids=["detr", "yolos", "rtdetr"])
def test_train_then_infer(tmp_path, build):
    ckpt = tmp_path / "ckpt"
    build(ckpt)
    data_yaml = _dataset(tmp_path / "data")

    epochs_seen = []
    trainer = tt.TransformersDetectionTrainer(str(ckpt))
    result = trainer.train(
        data_yaml=str(data_yaml), epochs=3, imgsz=64, batch=2,
        name="run", project=str(tmp_path / "runs"), device="cpu",
        on_train_epoch_end=lambda state: epochs_seen.append(state.epoch),
    )

    run_dir = tmp_path / "runs" / "run"
    assert result["success"] and epochs_seen
    assert (run_dir / "weights" / "best.pt").exists()
    meta = json.loads((run_dir / "model_meta.json").read_text())
    assert meta["backend"] == "transformers" and meta["class_names"] == ["a", "b"]

    rows = list(csv.DictReader(open(run_dir / "results.csv")))
    assert len(rows) == len(epochs_seen)
    assert "metrics/mAP50-95(B)" in rows[0] and rows[0]["metrics/mAP50-95(B)"] != ""

    from app.services.transformers_inference import TransformersInference

    engine = TransformersInference(result["model_path"])
    images = sorted((tmp_path / "data" / "val" / "images").glob("*.jpg"))
    batched = engine.predict_batch([str(p) for p in images], conf_threshold=0.0)
    assert len(batched) == len(images)
    for detections in batched:
        for det in detections:
            assert det["class_name"] in ("a", "b")
            assert len(det["bbox"]) == 4


def test_patience_stops_a_plateaued_run(tmp_path, monkeypatch):
    ckpt = tmp_path / "ckpt"
    _detr(ckpt)
    data_yaml = _dataset(tmp_path / "data")

    # Validation never improves after the first epoch.
    scores = iter([0.5] + [0.1] * 20)
    real_evaluate = tt.TransformersDetectionTrainer._evaluate

    def flat_evaluate(*args, **kwargs):
        evaluation = real_evaluate(*args, **kwargs)
        evaluation["metrics"]["map50-95"] = next(scores)
        return evaluation

    monkeypatch.setattr(tt.TransformersDetectionTrainer, "_evaluate", staticmethod(flat_evaluate))
    result = tt.TransformersDetectionTrainer(str(ckpt)).train(
        data_yaml=str(data_yaml), epochs=10, imgsz=64, batch=2, patience=2,
        name="run", project=str(tmp_path / "runs"), device="cpu",
    )
    assert result["epochs_completed"] == 3
