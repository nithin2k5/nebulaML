"""Auto-label resolves the chosen model safely, and the task can actually run."""

import inspect

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import annotations as ann
from app.api.v1.endpoints import training

USER = {"id": 1, "role": "user"}


@pytest.fixture
def run_on_disk(monkeypatch, tmp_path):
    monkeypatch.setattr(ann, "_RUNS_BASE", tmp_path)
    weights = tmp_path / "job_r1" / "weights"
    weights.mkdir(parents=True)
    (weights / "best.pt").write_bytes(b"")
    monkeypatch.setattr(training, "_jobs_loaded", True)
    monkeypatch.setitem(training.training_jobs, "r1",
                        {"user_id": 1, "config": {"model_name": "rtdetr-r50"}})
    return weights / "best.pt"


def test_a_run_name_from_the_models_list_resolves_to_its_weights(run_on_disk):
    path, backend = ann._resolve_auto_label_model("job_r1", None, USER)
    assert path == str(run_on_disk)
    # The run's own backend, not YOLO by assumption.
    assert backend == "transformers"


def test_someone_elses_run_is_refused(run_on_disk):
    with pytest.raises(HTTPException) as exc:
        ann._resolve_auto_label_model("job_r1", None, {"id": 2, "role": "user"})
    assert exc.value.status_code in (403, 404)


def test_missing_weights_is_an_error_not_a_coco_fallback(run_on_disk):
    run_on_disk.unlink()
    with pytest.raises(HTTPException) as exc:
        ann._resolve_auto_label_model("yolov8n.pt", "r1", USER)
    assert exc.value.status_code == 404


def test_a_registry_checkpoint_is_allowed():
    assert ann._resolve_auto_label_model("yolov8n.pt", None, USER) == ("yolov8n.pt", "yolo")


@pytest.mark.parametrize("name", ["../../uploads/evil.pt", "C:/x/y.pt", "/etc/model.pt"])
def test_an_arbitrary_path_is_never_loaded(name):
    with pytest.raises(HTTPException) as exc:
        ann._resolve_auto_label_model(name, None, USER)
    assert exc.value.status_code == 400


def test_the_task_loads_through_the_backend_factory():
    source = inspect.getsource(ann._auto_label_task)
    assert "from app.routes" not in source
    assert "create_inference" in source
    assert "asyncio.to_thread(\n                local_model.predict" in source
