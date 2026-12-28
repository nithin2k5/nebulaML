"""The OCR backend trains and reads text with a real encoder-decoder.

A tiny VisionEncoderDecoder (ViT encoder, TrOCR decoder) and a character-level
tokenizer are built in the test, saved as a local checkpoint, and fine-tuned
on synthetic crops in the layout an "ocr" version writes. Nothing is
downloaded.
"""

import csv
import json

import pytest
from PIL import Image, ImageDraw

transformers = pytest.importorskip("transformers")
tokenizers = pytest.importorskip("tokenizers")

from app.services import ocr_metrics as om  # noqa: E402

CHARS = "ABH0123456789"


# ── text metrics ─────────────────────────────────────────────────────────────

def test_normalisation_ignores_case_and_separators():
    assert om.normalise_text(" c 12-34/5 ") == "C12345"


def test_accuracy_and_cer():
    scores = om.score_readings(["C123", "C124", ""], ["c-123", "C123", "AB"])
    assert scores["accuracy"] == pytest.approx(1 / 3)
    assert scores["cer"] == pytest.approx((0 + 1 + 2) / (4 + 4 + 2))


def test_threshold_is_the_lowest_confidence_that_keeps_precision():
    readings = [(0.99, True), (0.95, True), (0.9, True), (0.6, False), (0.5, True)]
    assert om.suggest_threshold(readings, target_precision=0.98) == 0.9
    assert om.suggest_threshold([(0.9, False)]) is None
    assert om.suggest_threshold([]) is None


def test_consensus_weighs_votes_by_confidence():
    result = om.consensus([
        {"text": "C123", "confidence": 0.9},
        {"text": "c 123", "confidence": 0.8},
        {"text": "C128", "confidence": 0.95},
        {"text": "", "confidence": 0.0},
    ])
    assert om.normalise_text(result["text"]) == "C123"
    assert result["votes"] == 2 and result["frames"] == 4
    assert result["agreement"] == pytest.approx(2 / 3)


def test_unreadable_is_never_a_mismatch():
    expected = ["C123", "C124"]
    assert om.classify_reading("c-123", 0.99, expected, 0.8)["status"] == om.MATCH
    assert om.classify_reading("C999", 0.99, expected, 0.8)["status"] == om.MISMATCH
    assert om.classify_reading("C999", 0.5, expected, 0.8)["status"] == om.UNREADABLE
    assert om.classify_reading("", 1.0, expected, 0.8)["status"] == om.UNREADABLE
    assert om.classify_reading("C999", 0.99, expected, 0.8, agreement=0.4)["status"] == om.UNREADABLE
    assert om.classify_reading("C123", 0.99, None, 0.8)["status"] is None


# ── tiny model end to end ────────────────────────────────────────────────────

def _tokenizer():
    from tokenizers import Regex, Tokenizer, decoders, models, pre_tokenizers, processors

    vocab = {"<pad>": 0, "<s>": 1, "</s>": 2, "<unk>": 3}
    for c in CHARS:
        vocab[c] = len(vocab)
    tok = Tokenizer(models.WordLevel(vocab, unk_token="<unk>"))
    tok.pre_tokenizer = pre_tokenizers.Split(Regex("."), "isolated")
    tok.post_processor = processors.TemplateProcessing(
        single="<s> $A </s>", special_tokens=[("<s>", 1), ("</s>", 2)],
    )
    tok.decoder = decoders.Fuse()
    return transformers.PreTrainedTokenizerFast(
        tokenizer_object=tok, pad_token="<pad>", bos_token="<s>", eos_token="</s>",
        unk_token="<unk>", cls_token="<s>",
    )


def _checkpoint(path):
    tokenizer = _tokenizer()
    encoder = transformers.ViTConfig(
        image_size=32, patch_size=8, hidden_size=32, num_hidden_layers=1,
        num_attention_heads=2, intermediate_size=64,
    )
    decoder = transformers.TrOCRConfig(
        vocab_size=len(tokenizer), d_model=32, decoder_layers=1, decoder_attention_heads=2,
        decoder_ffn_dim=64, max_position_embeddings=64,
        pad_token_id=0, bos_token_id=1, eos_token_id=2, decoder_start_token_id=1,
    )
    config = transformers.VisionEncoderDecoderConfig.from_encoder_decoder_configs(encoder, decoder)
    config.decoder_start_token_id, config.pad_token_id, config.eos_token_id = 1, 0, 2
    transformers.VisionEncoderDecoderModel(config=config).save_pretrained(path)
    tokenizer.save_pretrained(path)
    transformers.ViTImageProcessor(size={"height": 32, "width": 32}).save_pretrained(path)


def _ocr_version(root, texts=("H01", "B23")):
    """The layout an "ocr" version writes: crops plus labels.jsonl per split."""
    for split in ("train", "val"):
        split_dir = root / "ocr" / split
        split_dir.mkdir(parents=True)
        with open(split_dir / "labels.jsonl", "w") as f:
            for i, text in enumerate(texts):
                # A randomly initialised encoder barely sees faint text, so the
                # two crops differ in a way it can: dark ink on light, and the
                # reverse. The point is the loop, not the encoder's eyesight.
                bg, ink = ("white", "black") if i % 2 == 0 else ("black", "white")
                img = Image.new("RGB", (64, 32), bg)
                ImageDraw.Draw(img).text((4, 8), text, fill=ink)
                img.save(split_dir / f"{i}.png")
                f.write(json.dumps({"image": f"{i}.png", "text": text}) + "\n")
    (root / "data.yaml").write_text(
        f"path: {root.as_posix()}\nnames: {{0: heat_number}}\n"
        "ocr:\n  train: ocr/train/labels.jsonl\n  val: ocr/val/labels.jsonl\n"
    )
    return root / "data.yaml"


@pytest.fixture
def trained(tmp_path):
    from app.services.ocr_trainer import OCRTrainer

    ckpt = tmp_path / "ckpt"
    _checkpoint(ckpt)
    data_yaml = _ocr_version(tmp_path / "data")
    epochs_seen = []
    result = OCRTrainer(str(ckpt)).train(
        data_yaml=str(data_yaml), epochs=60, batch=2, lr0=3e-3, device="cpu",
        name="run", project=str(tmp_path / "runs"),
        on_train_epoch_end=lambda state: epochs_seen.append(state.epoch),
    )
    return tmp_path, result, epochs_seen


def test_training_writes_weights_metrics_and_meta(trained):
    tmp_path, result, epochs_seen = trained
    run_dir = tmp_path / "runs" / "run"
    assert result["success"] and len(epochs_seen) == result["epochs_completed"]
    assert (run_dir / "weights" / "best.pt").exists()
    assert (run_dir / "weights" / "hf_model").is_dir()
    meta = json.loads((run_dir / "model_meta.json").read_text())
    assert meta["backend"] == "ocr" and "suggested_threshold" in meta
    rows = list(csv.DictReader(open(run_dir / "results.csv")))
    assert len(rows) == len(epochs_seen)
    assert {"metrics/accuracy", "metrics/cer", "train/loss"} <= set(rows[0])


def test_the_model_learns_and_reads_back(trained):
    """Two crops, sixty epochs: a working loop memorises them, confidently."""
    from app.services.trainer_factory import create_inference

    tmp_path, result, _ = trained
    assert result["metrics"]["accuracy"] == 1.0

    engine = create_inference(result["model_path"], "ocr")
    crops = sorted((tmp_path / "data" / "ocr" / "val").glob("*.png"))
    readings = engine.read([str(p) for p in crops])
    assert [r["text"] for r in readings] == ["H01", "B23"]
    # 0.12 before the best epoch broke ties on confidence
    assert all(0.3 < r["confidence"] <= 1.0 for r in readings)

    detections = engine.predict(str(crops[0]))
    assert detections[0]["text"] == "H01" and detections[0]["class_name"] == "text"


def test_a_checkpoints_own_start_token_is_kept():
    """TrOCR keeps it only on the generation config; guessing another one makes it read nonsense."""
    from types import SimpleNamespace as Settings

    from app.services.ocr_trainer import configure_special_tokens

    tokenizer = Settings(cls_token_id=0, bos_token_id=0, pad_token_id=1, eos_token_id=2)
    for config in (Settings(decoder_start_token_id=None, pad_token_id=None, eos_token_id=None), Settings()):
        model = Settings(config=config, generation_config=Settings(decoder_start_token_id=2, pad_token_id=1, eos_token_id=2))
        configure_special_tokens(model, tokenizer)
        assert model.config.decoder_start_token_id == model.generation_config.decoder_start_token_id == 2
        assert (model.config.pad_token_id, model.config.eos_token_id) == (1, 2)


def test_the_vocabulary_readers_are_installed():
    """TrOCR Small cannot load its tokenizer without them."""
    import google.protobuf  # noqa: F401
    import sentencepiece  # noqa: F401


def test_a_version_without_crops_is_refused(tmp_path):
    from app.services.ocr_trainer import OCRTrainer

    (tmp_path / "data.yaml").write_text("path: .\nnames: {0: a}\n")
    with pytest.raises(ValueError, match="no OCR training crops"):
        OCRTrainer("unused").train(data_yaml=str(tmp_path / "data.yaml"), epochs=1)


def test_ocr_models_are_registered_and_dispatch():
    from app.services import model_registry as reg

    info = reg.MODEL_REGISTRY["trocr-base-handwritten"]
    assert info.task == "ocr" and info.backend == "ocr" and info.license == "MIT"
    assert reg.is_permissive("trocr-base-handwritten")
    assert not reg.is_permissive("trocr-small-handwritten")  # card declares no licence
    from app.services.ocr_trainer import OCRTrainer
    from app.services.trainer_factory import create_trainer

    assert isinstance(create_trainer("trocr-small-handwritten"), OCRTrainer)


def test_ocr_runs_are_refused_where_a_detector_is_needed(monkeypatch):
    from fastapi import HTTPException

    from app.api.v1.endpoints import annotations, inference

    monkeypatch.setattr(inference, "_get_job_model_type", lambda job_id: "ocr")
    with pytest.raises(HTTPException) as exc:
        inference.require_detector_run("j")
    assert exc.value.status_code == 400
    monkeypatch.setattr(inference, "_get_job_model_type", lambda job_id: "yolo")
    inference.require_detector_run("j")

    with pytest.raises(HTTPException, match="cannot draw boxes"):
        annotations._resolve_auto_label_model("trocr-base-handwritten", None, {"id": 1})
