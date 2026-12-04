"""A project set to "permissive" never trains, serves, exports or labels with
an AGPL model, and its auto-retrain switches to a permissive one."""

import pytest
from fastapi import HTTPException

from app.core import license_policy as lp
from app.services import model_registry as reg
from app.services.database import DatasetService

POLICIES = {"open": "any", "strict": "permissive"}


@pytest.fixture(autouse=True)
def policies(monkeypatch):
    monkeypatch.setattr(DatasetService, "get_license_policy", staticmethod(POLICIES.get))


def test_licences_are_classified():
    assert not reg.is_permissive("yolov8n.pt")
    assert reg.is_permissive("rtdetr-r50")
    assert reg.is_permissive("fasterrcnn-mobilenet")
    assert not reg.is_permissive("not-a-model.pt")
    by_key = {m["key"]: m for m in reg.get_registry_for_api()}
    assert by_key["yolov8n.pt"]["permissive"] is False
    assert by_key["dfine-s"]["permissive"] is True


def test_policy_defaults_to_any():
    assert lp.project_policy(None) == "any"
    assert lp.project_policy("missing") == "any"
    assert lp.project_policy("strict") == "permissive"


def test_only_permissive_projects_refuse_agpl():
    lp.require_model_allowed("open", "yolov8n.pt")
    lp.require_model_allowed("strict", "rtdetr-r50")
    with pytest.raises(HTTPException) as exc:
        lp.require_model_allowed("strict", "yolov8n.pt")
    assert exc.value.status_code == 403 and "AGPL-3.0" in exc.value.detail


def test_a_run_is_judged_by_its_base_model_and_its_own_project():
    lp.require_run_allowed({"dataset_id": "strict", "config": {"model_name": "dfine-s"}})
    lp.require_run_allowed({"dataset_id": "open", "config": {"model_name": "yolov8n.pt"}})
    with pytest.raises(HTTPException):
        lp.require_run_allowed({"dataset_id": "strict", "config": {"model_name": "yolov8n.pt"}})


def test_auto_retrain_picks_a_permissive_model_with_its_own_hyperparameters():
    from app.api.v1.endpoints import training

    assert training._auto_retrain_config("open").model_name == training.AUTO_RETRAIN_MODEL
    config = training._auto_retrain_config("strict")
    assert reg.is_permissive(config.model_name)
    info = reg.MODEL_REGISTRY[config.model_name]
    if info.default_lr:
        assert config.learning_rate == info.default_lr


def test_auto_retrain_falls_back_to_torchvision_without_transformers(monkeypatch):
    from app.api.v1.endpoints import training

    monkeypatch.setattr(reg, "_object_detection_architectures", lambda: None)
    assert training._auto_retrain_config("strict").model_name == "fasterrcnn-mobilenet"


@pytest.fixture
def yolo_run(monkeypatch):
    from app.api.v1.endpoints import inference, training

    monkeypatch.setattr(training, "_ensure_jobs_loaded", lambda: None)
    monkeypatch.setitem(training.training_jobs, "y1", {
        "user_id": 1, "dataset_id": "strict", "config": {"model_name": "yolov8n.pt"},
    })
    monkeypatch.setattr(inference, "_resolve_job_weights", lambda job_id: "best.pt")
    return "y1"


def test_predict_refuses_a_blocked_run(yolo_run):
    from app.api.v1.endpoints import inference

    with pytest.raises(HTTPException) as exc:
        inference._resolve_model(yolo_run, None, {"id": 1, "role": "user"})
    assert exc.value.status_code == 403


def test_predict_refuses_a_blocked_stock_model_in_a_strict_project(monkeypatch):
    from app.api.v1.endpoints import inference, training

    monkeypatch.setattr(training, "_require_dataset_role", lambda *a, **k: {})
    inference._resolve_model(None, "yolov8n.pt", {"id": 1})  # no project: allowed
    inference._resolve_model(None, "rtdetr-r50", {"id": 1}, "strict")
    with pytest.raises(HTTPException):
        inference._resolve_model(None, "yolov8n.pt", {"id": 1}, "strict")


def test_download_and_export_refuse_a_blocked_run(yolo_run):
    from app.api.v1.endpoints import models

    with pytest.raises(HTTPException) as exc:
        models._require_model_license("job_y1")
    assert exc.value.status_code == 403
    models._require_model_license("some_uploaded_model")  # not a run: nothing to check


def test_auto_label_checks_the_labelled_project(monkeypatch):
    from app.api.v1.endpoints import annotations

    with pytest.raises(HTTPException):
        annotations._resolve_auto_label_model("yolov8n.pt", None, {"id": 1}, "strict")
    assert annotations._resolve_auto_label_model("yolov8n.pt", None, {"id": 1}, "open")[1] == "yolo"


def test_the_policy_is_settable_and_validated():
    from pydantic import ValidationError

    from app.api.v1.endpoints.annotations import DatasetPatch

    assert DatasetPatch(license_policy="permissive").license_policy == "permissive"
    with pytest.raises(ValidationError):
        DatasetPatch(license_policy="anything-goes")


def test_update_dataset_writes_the_policy(monkeypatch):
    from app.services import database as db

    executed = []

    class Cur:
        def execute(self, sql, params):
            executed.append((sql, params))

        def close(self):
            pass

    class Conn:
        def cursor(self):
            return Cur()

        def commit(self):
            pass

        def close(self):
            pass

    monkeypatch.setattr(db, "get_db_connection", lambda: Conn())
    assert db.DatasetService.update_dataset("d1", license_policy="permissive")
    sql, params = executed[0]
    assert "license_policy = %s" in sql and params[0] == "permissive"


def test_the_model_list_marks_blocked_runs(yolo_run, monkeypatch, tmp_path):
    import asyncio

    from app.api.v1.endpoints import models, training

    monkeypatch.setattr(models, "_RUNS_BASE", tmp_path)
    monkeypatch.setitem(training.training_jobs, "d1", {
        "user_id": 1, "dataset_id": "strict", "config": {"model_name": "dfine-s"},
    })
    for run in ("job_y1", "job_d1"):
        (tmp_path / run / "weights").mkdir(parents=True)
        (tmp_path / run / "weights" / "best.pt").write_text("x")

    listed = asyncio.run(models.list_models({"id": 1, "role": "admin"}))["models"]
    by_name = {m["name"]: m for m in listed}
    assert by_name["job_y1"]["license"] == "AGPL-3.0" and by_name["job_y1"]["license_blocked"]
    assert by_name["job_d1"]["license"] == "Apache-2.0" and by_name["job_d1"]["license_blocked"] is None
