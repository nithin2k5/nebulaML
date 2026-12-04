"""Predict endpoints load only runs the caller may use, and only registry models.

A trained run used to be loaded for anyone who knew its job id, and a stock
model name was handed to the loader as a server path (a .pt file is a pickle).
"""

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import inference, training


@pytest.fixture
def job(monkeypatch, tmp_path):
    monkeypatch.setattr(training, "_ensure_jobs_loaded", lambda: None)
    monkeypatch.setitem(training.training_jobs, "jx", {
        "user_id": 1, "dataset_id": None, "model_type": "transformers",
        "weights_version": 3, "config": {"model_name": "rtdetr-r50"},
    })
    monkeypatch.setattr(inference, "_resolve_job_weights", lambda job_id: "/runs/job_jx/weights/best.pt")
    return "jx"


def test_the_owner_can_use_their_run(job):
    path, backend, version = inference._resolve_model(job, None, {"id": 1, "role": "user"})
    assert path.endswith("best.pt") and backend == "transformers" and version == "3"


def test_another_user_cannot_use_the_run(job):
    with pytest.raises(HTTPException) as exc:
        inference._resolve_model(job, None, {"id": 2, "role": "user"})
    assert exc.value.status_code == 403


def test_an_unknown_run_is_404(job):
    with pytest.raises(HTTPException) as exc:
        inference._resolve_model("nope", None, {"id": 1, "role": "user"})
    assert exc.value.status_code == 404


def test_stock_models_must_be_registry_keys():
    path, backend, version = inference._resolve_model(None, "yolov8n.pt", {"id": 1})
    assert (path, backend, version) == ("yolov8n.pt", "yolo", None)
    with pytest.raises(HTTPException) as exc:
        inference._resolve_model(None, "/etc/evil.pt", {"id": 1})
    assert exc.value.status_code == 400


def test_onnx_is_only_picked_for_yolo_runs(monkeypatch, tmp_path):
    monkeypatch.setattr(inference, "_RUNS_BASE", tmp_path)
    weights = tmp_path / "job_j1" / "weights"
    weights.mkdir(parents=True)
    (weights / "best.onnx").write_text("x")
    (weights / "best.pt").write_text("x")
    monkeypatch.setattr(inference, "_get_job_model_type", lambda job_id: "transformers")
    assert inference._resolve_job_weights("j1").endswith("best.pt")
    monkeypatch.setattr(inference, "_get_job_model_type", lambda job_id: "yolo")
    assert inference._resolve_job_weights("j1").endswith("best.onnx")


def test_active_learning_loads_the_runs_own_backend(monkeypatch, tmp_path):
    from app.api.v1.endpoints import active_learning as al
    from app.services import trainer_factory

    monkeypatch.setattr(al, "_RUNS_BASE", tmp_path)
    (tmp_path / "job_j1" / "weights").mkdir(parents=True)
    (tmp_path / "job_j1" / "weights" / "best.pt").write_text("x")
    monkeypatch.setattr(inference, "_get_job_model_type", lambda job_id: "torchvision")
    loaded = []

    def fake_create(path, backend):
        loaded.append(backend)
        raise RuntimeError("stop here")

    monkeypatch.setattr(trainer_factory, "create_inference", fake_create)
    monkeypatch.setitem(al.active_learning_jobs, "d1", {})
    al._collect_task("d1", "j1", 0.5, 5)
    assert loaded == ["torchvision"]
