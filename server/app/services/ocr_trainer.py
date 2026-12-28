"""Text recognition trainer: fine-tunes a TrOCR-style encoder-decoder.

Reads the crop-and-text set an "ocr" dataset version writes
(`ocr/<split>/labels.jsonl`, referenced from data.yaml) and fine-tunes any
Hugging Face VisionEncoderDecoder checkpoint on it — TrOCR's handwritten
checkpoints are the starting point for handwritten heat numbers.

Each epoch is scored on the validation crops by exact-match accuracy and
character error rate, and written to results.csv for the live chart. At the
end the best epoch's validation readings are used to suggest a confidence
threshold: below it a reading should be reported as unreadable rather than
accepted.
"""

import json
import logging
import math
import random
from pathlib import Path
from typing import Any, Dict, List, Optional

import torch
from PIL import Image

from app.services.base_trainer import (
    BaseTrainer,
    TrainerState,
    TrainingCancelledException,
    append_results_row,
)
from app.services.ocr_metrics import normalise_text, score_readings, suggest_threshold

logger = logging.getLogger(__name__)

# Heat numbers are short; this bounds generation and label length, with room
# for tokenizers that split a character into several pieces.
MAX_TEXT_TOKENS = 32


def _get_device(requested: Optional[str] = None) -> torch.device:
    if requested:
        if requested.isdigit():
            return torch.device(f"cuda:{requested}")
        return torch.device(requested)
    if torch.cuda.is_available():
        return torch.device("cuda")
    if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


def load_ocr_split(data_yaml: str, split: str) -> List[Dict[str, str]]:
    """[{"path", "text"}] for one split of an OCR version, or [] if absent."""
    import yaml

    yaml_path = Path(data_yaml)
    with open(yaml_path, encoding="utf-8") as f:
        data = yaml.safe_load(f) or {}
    section = data.get("ocr") or {}
    rel = section.get(split)
    if not rel:
        return []
    base = Path(data.get("path") or yaml_path.parent)
    if not base.is_absolute():
        base = yaml_path.parent / base
    labels = base / rel
    if not labels.exists():
        return []
    samples = []
    with open(labels, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            samples.append({"path": str(labels.parent / row["image"]), "text": row["text"]})
    return samples


def configure_special_tokens(model, tokenizer) -> None:
    """Make sure generation knows how to start, pad and stop.

    TrOCR checkpoints already carry these; a checkpoint assembled from a
    separate encoder and decoder does not, and generate() fails without them.
    """
    def known(name, *fallbacks):
        # transformers 5 keeps these only on the generation config.
        for source in (model.config, getattr(model, "generation_config", None)):
            if getattr(source, name, None) is not None:
                return getattr(source, name)
        return next((token for token in fallbacks if token is not None), None)

    start = known("decoder_start_token_id", tokenizer.cls_token_id, tokenizer.bos_token_id)
    pad = known("pad_token_id", tokenizer.pad_token_id)
    eos = known("eos_token_id", tokenizer.eos_token_id)
    for cfg in (model.config, getattr(model, "generation_config", None)):
        if cfg is None:
            continue
        cfg.decoder_start_token_id = start
        cfg.pad_token_id = pad
        cfg.eos_token_id = eos
    if getattr(model, "generation_config", None) is not None:
        model.generation_config.max_new_tokens = MAX_TEXT_TOKENS
        model.generation_config.max_length = None


def read_batch(model, image_processor, tokenizer, images: List[Image.Image], device) -> List[Dict[str, Any]]:
    """Greedy-decode a batch of crops into [{"text", "confidence"}].

    Confidence is the *lowest* probability among the generated tokens, not
    the average: one ambiguous character makes the whole heat number wrong,
    and averaging would let eight confident digits hide it.
    """
    pixel_values = image_processor(images=images, return_tensors="pt")["pixel_values"].to(device)
    with torch.no_grad():
        out = model.generate(
            pixel_values,
            max_new_tokens=MAX_TEXT_TOKENS,
            num_beams=1,
            do_sample=False,
            return_dict_in_generate=True,
            output_scores=True,
        )
        scores = model.compute_transition_scores(out.sequences, out.scores, normalize_logits=True)
    texts = tokenizer.batch_decode(out.sequences, skip_special_tokens=True)
    # scores line up with the generated tokens (sequences minus the start token).
    generated = out.sequences[:, -scores.shape[1]:]
    pad_id = model.generation_config.pad_token_id
    eos_id = model.generation_config.eos_token_id
    readings = []
    for i, text in enumerate(texts):
        probs = []
        for token, logp in zip(generated[i].tolist(), scores[i].tolist()):
            if pad_id is not None and token == pad_id and token != eos_id:
                break
            probs.append(math.exp(logp))
            if token == eos_id:
                break
        readings.append({
            "text": " ".join(text.split()),
            "confidence": round(min(probs) if probs else 0.0, 4),
        })
    return readings


def text_labels(tokenizer, texts: List[str], start_id: Optional[int]) -> torch.Tensor:
    """Token ids to train on, padding masked out with -100.

    The model prepends *start_id* to the decoder input itself. When the
    tokenizer also opens every sequence with that same token, the model is
    taught to emit the start token again as its first output, and generation
    then reads nothing. TrOCR checkpoints start from </s> while their
    tokenizer opens with <s>, which is how they were pretrained, so a leading
    token is only dropped when it duplicates the start token.
    """
    labels = tokenizer(
        texts, padding=True, truncation=True, max_length=MAX_TEXT_TOKENS, return_tensors="pt",
    ).input_ids
    if start_id is not None and labels.shape[1] > 1 and bool((labels[:, 0] == start_id).all()):
        labels = labels[:, 1:]
    labels = labels.clone()
    labels[labels == tokenizer.pad_token_id] = -100
    return labels


class OCRTrainer(BaseTrainer):
    """Fine-tunes a VisionEncoderDecoder (TrOCR) checkpoint on text crops."""

    def __init__(self, checkpoint: str):
        self.checkpoint = checkpoint
        self.model = None

    def train(
        self,
        data_yaml: str = "",
        epochs: int = 30,
        imgsz: int = 384,
        batch: int = 8,
        name: str = "ocr_run",
        project: str = "runs/detect",
        exist_ok: bool = True,
        strict_epochs: bool = False,
        augmentations: Optional[dict] = None,
        **kwargs,
    ) -> Dict[str, Any]:
        try:
            from transformers import AutoImageProcessor, AutoTokenizer, VisionEncoderDecoderModel
        except ImportError as e:
            raise RuntimeError("Text recognition requires the 'transformers' package") from e

        lr = float(kwargs.pop("lr0", None) or 5e-5)
        device = _get_device(kwargs.pop("device", None))
        epoch_end_cb = kwargs.pop("on_train_epoch_end", None)
        batch_end_cb = kwargs.pop("on_train_batch_end", None)
        patience = None if strict_epochs else kwargs.pop("patience", None)
        seed = int(kwargs.pop("seed", 0) or 0)
        random.seed(seed)
        torch.manual_seed(seed)

        train_samples = load_ocr_split(data_yaml, "train")
        val_samples = load_ocr_split(data_yaml, "val")
        if not train_samples:
            raise ValueError(
                "This version has no OCR training crops. Generate an OCR version from "
                "boxes that have their text typed in."
            )
        if not val_samples:
            val_samples = train_samples

        image_processor = AutoImageProcessor.from_pretrained(self.checkpoint)
        tokenizer = AutoTokenizer.from_pretrained(self.checkpoint)
        model = VisionEncoderDecoderModel.from_pretrained(self.checkpoint)
        configure_special_tokens(model, tokenizer)
        model.to(device)
        self.model = model

        run_dir = Path(project) / name
        weights_dir = run_dir / "weights"
        weights_dir.mkdir(parents=True, exist_ok=True)
        best_pt = weights_dir / "best.pt"
        results_csv = run_dir / "results.csv"
        if results_csv.exists():
            results_csv.unlink()

        start_id = model.config.decoder_start_token_id
        optimizer = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=0.01)
        steps_per_epoch = max(1, math.ceil(len(train_samples) / batch))
        scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(
            optimizer, T_max=max(1, epochs * steps_per_epoch)
        )
        use_amp = device.type == "cuda"
        scaler = torch.cuda.amp.GradScaler() if use_amp else None

        def load(path):
            return Image.open(path).convert("RGB")

        def evaluate():
            model.eval()
            readings = []
            for start in range(0, len(val_samples), batch):
                chunk = val_samples[start:start + batch]
                readings.extend(read_batch(model, image_processor, tokenizer,
                                           [load(s["path"]) for s in chunk], device))
            targets = [s["text"] for s in val_samples]
            scores = score_readings([r["text"] for r in readings], targets)
            pairs = [
                (r["confidence"], normalise_text(r["text"]) == normalise_text(t))
                for r, t in zip(readings, targets)
            ]
            return scores, pairs, readings

        best = {"accuracy": -1.0, "cer": float("inf"), "confidence": -1.0}
        best_pairs: List = []
        best_examples: List[Dict[str, Any]] = []
        since_best = 0
        epoch = 0

        for epoch in range(1, epochs + 1):
            model.train()
            order = list(range(len(train_samples)))
            random.shuffle(order)
            total_loss = 0.0
            for step in range(steps_per_epoch):
                idx = order[step * batch:(step + 1) * batch]
                if not idx:
                    continue
                chunk = [train_samples[i] for i in idx]
                pixel_values = image_processor(
                    images=[load(s["path"]) for s in chunk], return_tensors="pt"
                )["pixel_values"].to(device)
                labels = text_labels(tokenizer, [s["text"] for s in chunk], start_id)
                labels = labels.to(device)

                optimizer.zero_grad()
                with torch.autocast(device_type=device.type, enabled=use_amp):
                    # The decoder input already starts one token behind the
                    # targets. Some Transformers releases default to causal LM
                    # loss here, shifting the targets a second time and teaching
                    # the model to predict the second character first.
                    decoder_ids = model.prepare_decoder_input_ids_from_labels(labels=labels)
                    logits = model(
                        pixel_values=pixel_values, decoder_input_ids=decoder_ids, use_cache=False,
                    ).logits
                    loss = torch.nn.functional.cross_entropy(
                        logits.flatten(0, 1), labels.flatten(), ignore_index=-100,
                    )
                if scaler:
                    scaler.scale(loss).backward()
                    scaler.unscale_(optimizer)
                    torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                    scaler.step(optimizer)
                    scaler.update()
                else:
                    loss.backward()
                    torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                    optimizer.step()
                scheduler.step()
                total_loss += float(loss.item())

                if batch_end_cb:
                    batch_end_cb(TrainerState(epoch=epoch - 1, epochs=epochs))

            avg_loss = total_loss / steps_per_epoch
            scores, pairs, readings = evaluate()
            mean_conf = sum(c for c, _ in pairs) / max(len(pairs), 1)
            # Confidence breaks ties. Accuracy saturates early on a small val
            # set, and the epochs after it keep getting surer of the same
            # answers; ranking on accuracy and CER alone kept the first,
            # least confident epoch and let patience stop the run there.
            key = (scores["accuracy"], -scores["cer"], mean_conf)
            improved = key > (best["accuracy"], -best["cer"], best["confidence"])
            if improved:
                best = dict(scores, confidence=mean_conf)
                best_pairs = pairs
                best_examples = [
                    {"target": s["text"], "read": r["text"], "confidence": r["confidence"]}
                    for s, r in zip(val_samples, readings)
                ][:50]
                since_best = 0
                torch.save(model.state_dict(), best_pt)
                model.save_pretrained(weights_dir / "hf_model")
                image_processor.save_pretrained(weights_dir / "hf_model")
                tokenizer.save_pretrained(weights_dir / "hf_model")
            else:
                since_best += 1

            append_results_row(run_dir, {
                "epoch": epoch,
                "train/loss": round(avg_loss, 5),
                "metrics/accuracy": round(scores["accuracy"], 5),
                "metrics/cer": round(scores["cer"], 5),
                "metrics/confidence": round(mean_conf, 5),
                "lr/pg0": optimizer.param_groups[0]["lr"],
            })

            if epoch_end_cb:
                state = TrainerState(epoch=epoch - 1, epochs=epochs, metrics={
                    "train/loss": avg_loss,
                    "metrics/accuracy": scores["accuracy"],
                    "metrics/cer": scores["cer"],
                })
                try:
                    epoch_end_cb(state)
                except TrainingCancelledException:
                    raise
                except Exception as cb_err:
                    logger.error("Epoch callback error: %s", cb_err)
                if state.stop:
                    break

            logger.info("OCR epoch %d/%d — loss %.4f, accuracy %.3f, CER %.3f",
                        epoch, epochs, avg_loss, scores["accuracy"], scores["cer"])
            if patience and since_best >= patience:
                logger.info("Early stopping: no improvement for %d epochs", patience)
                break

        threshold = suggest_threshold(best_pairs)
        meta = {
            "backend": "ocr",
            "architecture": "vision-encoder-decoder",
            "checkpoint": self.checkpoint,
            "task": "ocr",
            "suggested_threshold": threshold,
            "val_count": len(val_samples),
            "val_is_train": val_samples is train_samples,
        }
        with open(run_dir / "model_meta.json", "w") as f:
            json.dump(meta, f)
        with open(run_dir / "ocr_val_readings.json", "w", encoding="utf-8") as f:
            json.dump(best_examples, f, ensure_ascii=False)

        return {
            "success": True,
            "epochs_completed": epoch,
            "model_path": str(best_pt),
            "results_dir": str(run_dir),
            "metrics": {
                "accuracy": best["accuracy"],
                "cer": best["cer"],
                "suggested_threshold": threshold,
            },
            "per_class_metrics": [],
            "confusion_matrix_path": None,
        }

    def validate(self, data_yaml: str = "", **kwargs) -> Dict[str, Any]:
        raise NotImplementedError("Score an OCR run with the read endpoint or its training metrics")

    def export(self, model_path: str = "", format: str = "onnx", **kwargs) -> str:
        raise NotImplementedError("Export is not supported for OCR runs yet; download the weights")
