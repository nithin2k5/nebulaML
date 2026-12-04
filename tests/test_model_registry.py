"""The model catalogue: transformer detectors, availability and defaults."""

import pytest

from app.services import model_registry as reg

HF = [m for m in reg.MODEL_REGISTRY.values() if m.backend == "transformers"]


def test_the_transformer_families_are_registered():
    families = {m.family for m in HF}
    assert {"RT-DETR", "RT-DETRv2", "D-FINE", "DETR", "Conditional DETR",
            "Deformable DETR", "YOLOS"} <= families


@pytest.mark.parametrize("model", HF, ids=lambda m: m.key)
def test_every_transformer_entry_is_complete(model):
    assert model.architecture, "availability is decided from the architecture"
    assert "/" in model.checkpoint, "Hugging Face checkpoints are org/name"
    assert model.license == "Apache-2.0"
    assert model.default_lr and model.default_epochs and model.default_batch


def test_checkpoints_are_not_registered_twice():
    checkpoints = [m.checkpoint for m in reg.MODEL_REGISTRY.values()]
    assert len(checkpoints) == len(set(checkpoints))


def test_a_missing_architecture_makes_the_model_unavailable(monkeypatch):
    monkeypatch.setattr(reg, "_object_detection_architectures", lambda: frozenset({"detr"}))
    assert reg.model_availability("detr-r50") == (True, "")
    available, reason = reg.model_availability("dfine-s")
    assert not available and "d_fine" in reason


def test_without_transformers_nothing_hugging_face_is_available(monkeypatch):
    monkeypatch.setattr(reg, "_object_detection_architectures", lambda: None)
    assert reg.model_availability("rtdetr-r50")[0] is False
    # Other backends never depend on transformers.
    assert reg.model_availability("yolov8n.pt") == (True, "")
    assert reg.model_availability("fasterrcnn-mobilenet") == (True, "")


def test_the_api_reports_availability_and_defaults(monkeypatch):
    monkeypatch.setattr(reg, "_object_detection_architectures", lambda: frozenset())
    by_key = {m["key"]: m for m in reg.get_registry_for_api()}
    assert by_key["dfine-s"]["available"] is False
    assert by_key["dfine-s"]["unavailable_reason"]
    assert by_key["yolov8n.pt"]["available"] is True
    assert by_key["detr-r50"]["default_epochs"] == 150


def test_training_refuses_a_model_this_install_cannot_run(monkeypatch):
    from pydantic import ValidationError

    from app.api.v1.endpoints.training import TrainingConfig

    monkeypatch.setattr(reg, "_object_detection_architectures", lambda: frozenset())
    with pytest.raises(ValidationError, match="cannot be trained on this server"):
        TrainingConfig(model_name="dfine-s")
