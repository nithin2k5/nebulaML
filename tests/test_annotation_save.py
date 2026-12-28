"""Unit tests for the annotation save endpoint.

The old version of this file imported `app.routes.annotations`, a module path
that no longer exists, and called `sys.exit(1)` at import time when that failed
— which aborted the whole pytest run. It now targets the real handler at
`app.api.v1.endpoints.annotations` and patches the DB services, so it needs no
database.
"""


import pytest
from fastapi import BackgroundTasks, HTTPException

from app.api.v1.endpoints import annotations as ann

DATASET_ID = "test_ds"
IMAGE_ID = "img1"
USER = {"id": 1, "role": "admin"}


@pytest.fixture
def patched(monkeypatch, tmp_path):
    """Patch the DB layer and run with cwd at tmp_path.

    The handler writes YOLO label files to `datasets/<id>/labels` relative to
    the working directory, so the chdir keeps the test off the real dataset tree.
    """
    saved = {}

    def fake_get_dataset(dataset_id):
        if dataset_id != DATASET_ID:
            return None
        return {
            "id": DATASET_ID,
            "user_id": USER["id"],
            "name": "Test",
            "classes": ["A", "B"],
            "images": [{"id": IMAGE_ID, "annotated": False}],
        }

    def fake_save_annotation(**kwargs):
        saved.update(kwargs)
        return True

    monkeypatch.setattr(ann.DatasetService, "get_metadata", staticmethod(fake_get_dataset))
    monkeypatch.setattr(ann.DatasetService, "has_image", lambda ds, img: ds == DATASET_ID and img == IMAGE_ID)
    monkeypatch.setattr(ann.AnnotationService, "save_annotation", staticmethod(fake_save_annotation))
    # Ownership is exercised by the RBAC tests; here it should always pass.
    monkeypatch.setattr(ann, "require_role", lambda *a, **k: None)
    monkeypatch.chdir(tmp_path)
    return saved


def _request(**overrides):
    payload = {
        "dataset_id": DATASET_ID,
        "image_id": IMAGE_ID,
        "image_name": "test.jpg",
        "width": 100,
        "height": 100,
        "boxes": [{"x": 10, "y": 10, "width": 20, "height": 20, "class_id": 0, "class_name": "A"}],
        "split": "train",
    }
    payload.update(overrides)
    return payload


@pytest.mark.asyncio
async def test_save_writes_normalised_yolo_label(patched, tmp_path):
    await ann.save_annotation(BackgroundTasks(), _request(), current_user=USER)

    label_file = tmp_path / "datasets" / DATASET_ID / "labels" / "test.txt"
    assert label_file.exists(), "handler did not write a YOLO label file"

    # Box (10,10) 20x20 in a 100x100 image → centre (0.2, 0.2), size (0.2, 0.2).
    class_id, cx, cy, w, h = label_file.read_text().split()
    assert class_id == "0"
    assert float(cx) == pytest.approx(0.2)
    assert float(cy) == pytest.approx(0.2)
    assert float(w) == pytest.approx(0.2)
    assert float(h) == pytest.approx(0.2)


@pytest.mark.asyncio
async def test_save_rejects_class_id_outside_dataset_range(patched):
    with pytest.raises(HTTPException) as exc:
        await ann.save_annotation(
            BackgroundTasks(),
            _request(boxes=[{"x": 1, "y": 1, "width": 2, "height": 2, "class_id": 9}]),
            current_user=USER,
        )
    assert exc.value.status_code == 400
    assert "out of range" in exc.value.detail


GOOD = {"x": 1, "y": 1, "width": 2, "height": 2, "class_id": 0}
POINT = {"x": 1, "y": 1}


@pytest.mark.parametrize("broken", [
    {"boxes": [{k: v for k, v in GOOD.items() if k != missing}]} for missing in GOOD
] + [
    {"boxes": [GOOD, {**GOOD, **change}]} for change in (
        {"x": "1"}, {"y": None}, {"x": float("nan")}, {"width": float("inf")}, {"width": 0}, {"height": -3},
        {"x": 10 ** 400}, {"class_id": "0"}, {"class_id": 0.5}, {"class_id": None}, {"class_id": True}, {"class_id": -1},
        {"type": "polygon"}, {"type": "polygon", "points": [POINT]}, {"type": "polygon", "points": [POINT, {"x": 1}]},
        {"type": "line", "points": "12"}, {"type": "joint", "x": None},
    )
] + [{"boxes": "none"}, {"boxes": ["box"]}, {"boxes": None}, {"width": 0}, {"height": None},
     {"image_name": None}, {"status": "done"}])
async def test_a_label_that_cannot_be_used_is_refused_before_it_is_stored(patched, tmp_path, broken):
    with pytest.raises(HTTPException) as exc:
        await ann.save_annotation(BackgroundTasks(), _request(**broken), current_user=USER)
    assert exc.value.status_code == 400
    assert patched == {}, "the label was stored although the request failed"
    assert not (tmp_path / "datasets").exists()


async def test_every_shape_of_the_annotator_is_still_saved(patched, tmp_path):
    boxes = [GOOD, {**GOOD, "type": "box", "x": -1.5}, {"type": "polygon", "points": [POINT] * 3, "class_id": 1},
             {"type": "line", "points": [POINT] * 2, "class_id": 1}, {"type": "joint", **POINT, "class_id": 0}]
    await ann.save_annotation(BackgroundTasks(), _request(boxes=boxes), current_user=USER)
    assert patched["boxes"] == boxes
    assert len((tmp_path / "datasets" / DATASET_ID / "labels" / "test.txt").read_text().splitlines()) == 5


async def test_copying_to_every_image_refuses_broken_labels_too(patched, monkeypatch):
    images = [{"id": name, "filename": name + ".jpg", "width": 50, "height": 50} for name in (IMAGE_ID, "other")]
    monkeypatch.setattr(ann.DatasetService, "get_dataset", staticmethod(
        lambda d: {"id": d, "user_id": 1, "classes": ["A", "B"], "images": images}))

    def copy(box, kind="detection"):
        return ann.propagate_annotations_to_all(ann.PropagateAnnotationsRequest(
            dataset_id=DATASET_ID, source_image_id=IMAGE_ID, source_width=100, source_height=100,
            boxes=[box], mode="overwrite", annotation_type=kind), current_user=USER)

    with pytest.raises(HTTPException) as exc:
        await copy({"class_id": 0})
    assert exc.value.status_code == 400 and patched == {}
    await copy({"class_id": 1}, "classification")
    assert patched["image_id"] == "other" and patched["boxes"] == [{"class_id": 1}]


@pytest.mark.asyncio
async def test_save_rejects_unknown_split(patched):
    with pytest.raises(HTTPException) as exc:
        await ann.save_annotation(BackgroundTasks(), _request(split="holdout"), current_user=USER)
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_save_rejects_image_not_in_dataset(patched):
    with pytest.raises(HTTPException) as exc:
        await ann.save_annotation(BackgroundTasks(), _request(image_id="not-mine"), current_user=USER)
    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_save_requires_dataset_and_image_ids(patched):
    with pytest.raises(HTTPException) as exc:
        await ann.save_annotation(BackgroundTasks(), _request(dataset_id=None), current_user=USER)
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_save_writes_classification_label_without_coordinates(patched, tmp_path):
    await ann.save_annotation(
        BackgroundTasks(),
        _request(annotation_type="classification", boxes=[{"class_id": 1}]),
        current_user=USER,
    )
    label_file = tmp_path / "datasets" / DATASET_ID / "labels" / "test.txt"
    assert label_file.read_text().strip() == "1"


async def test_save_annotation_declares_background_tasks(patched):
    """The auto-retrain path calls background_tasks.add_task().

    It used to reference a `background_tasks` name the handler never declared
    and a `get_backend` never imported, so the moment auto-retrain fired it
    raised NameError into a bare `except Exception` and the feature silently
    did nothing.
    """
    import inspect

    sig = inspect.signature(ann.save_annotation)
    assert "background_tasks" in sig.parameters
    assert sig.parameters["background_tasks"].annotation is BackgroundTasks


async def test_auto_retrain_helpers_are_importable():
    """get_backend must resolve in this module's namespace at call time."""
    from app.services.model_registry import get_backend

    assert callable(get_backend)


# ── Auto-retrain ─────────────────────────────────────────────────────────────

@pytest.fixture
def retrain_due(patched, monkeypatch):
    """Auto-retrain is enabled and this save crosses the threshold."""
    from app.api.v1.endpoints import training
    from app.services import database as db

    state = {"resets": 0}
    monkeypatch.setattr(db.AutoRetrainConfigService, "increment_annotation_count",
                        staticmethod(lambda _d: 50))
    monkeypatch.setattr(db.AutoRetrainConfigService, "get_config",
                        staticmethod(lambda _d: {"enabled": True, "min_new_annotations": 50}))
    monkeypatch.setattr(db.AutoRetrainConfigService, "reset_annotation_count",
                        staticmethod(lambda _d: state.__setitem__("resets", state["resets"] + 1)))
    monkeypatch.setattr(training, "_persist_job", lambda _j: None)
    monkeypatch.setattr(training.plans, "reserve_training_run", lambda _owner: None)
    monkeypatch.setattr(training, "_jobs_loaded", True)
    monkeypatch.setattr(training, "training_jobs", {})
    return state


@pytest.mark.asyncio
async def test_threshold_reserves_a_job_and_defers_the_heavy_work(retrain_due):
    from app.api.v1.endpoints import training

    tasks = BackgroundTasks()
    await ann.save_annotation(tasks, _request(), current_user={"id": 5, "role": "user"})

    assert retrain_due["resets"] == 1
    (job_id, job), = training.training_jobs.items()
    assert job["status"] == "pending" and job["auto_retrain"] is True
    # Owned by the project owner, not by the annotator whose save fired it.
    assert job["user_id"] == USER["id"]
    # Preflight and version freezing are scheduled, not run inline.
    assert [t.func for t in tasks.tasks] == [training.run_auto_retrain]


@pytest.mark.asyncio
async def test_a_full_queue_keeps_the_count(retrain_due):
    from app.api.v1.endpoints import training

    for i in range(training.MAX_CONCURRENT_JOBS):
        training.training_jobs[f"busy{i}"] = {"status": "running"}
    tasks = BackgroundTasks()
    await ann.save_annotation(tasks, _request(), current_user=USER)

    assert retrain_due["resets"] == 0, "a deferred retrain must not discard its count"
    assert tasks.tasks == []


@pytest.mark.asyncio
async def test_triggered_webhook_carries_the_count(monkeypatch):
    from app.api.v1.endpoints import training

    emitted = []
    monkeypatch.setattr(training.webhook_service, "emit",
                        lambda d, event, payload: emitted.append((event, payload)))
    monkeypatch.setattr(training, "_freeze_auto_retrain_version", lambda _d: ("v1", "/x/data.yaml"))
    monkeypatch.setattr(training, "_persist_job", lambda _j: None)

    async def fake_run(job_id, yaml_path, config):
        emitted.append(("ran", yaml_path))

    monkeypatch.setattr(training, "run_training", fake_run)
    monkeypatch.setitem(training.training_jobs, "j", {"status": "pending"})

    await training.run_auto_retrain("j", "d", training._auto_retrain_config(), 57)

    assert emitted[0][0] == "autoretrain.triggered"
    assert emitted[0][1]["triggered_by_annotations"] == 57
    assert emitted[0][1]["version_id"] == "v1"
    assert emitted[1] == ("ran", "/x/data.yaml")


@pytest.mark.asyncio
async def test_a_blocked_auto_retrain_fails_visibly(monkeypatch):
    from app.api.v1.endpoints import training

    def blocked(_d):
        raise ValueError("Preflight blocked the auto-retrain: no val images")

    monkeypatch.setattr(training, "_freeze_auto_retrain_version", blocked)
    monkeypatch.setattr(training, "_persist_job", lambda _j: None)
    monkeypatch.setattr(training.webhook_service, "emit", lambda *a: None)
    monkeypatch.setitem(training.training_jobs, "j", {"status": "pending"})

    await training.run_auto_retrain("j", "d", training._auto_retrain_config(), 50)

    assert training.training_jobs["j"]["status"] == "failed"
    assert "Preflight blocked" in training.training_jobs["j"]["error"]


@pytest.mark.parametrize("previous,boxes,delta", [(False, [{}], 1), (True, [{}], 0), (True, [], -1)])
def test_save_uses_one_transaction_and_delta(monkeypatch, previous, boxes, delta):
    from unittest.mock import MagicMock

    from app.services import database

    context = MagicMock()
    cursor = context.return_value.__enter__.return_value
    cursor.fetchone.return_value = (previous,)
    monkeypatch.setattr(database, "db_cursor", context)
    assert database.AnnotationService.save_annotation("d_i", "d", "i", "i.jpg", 10, 10, boxes)
    context.assert_called_once_with(commit=True)
    assert cursor.execute.call_args.args[1] == (delta, "d")
    assert "FOR UPDATE" in cursor.execute.call_args_list[0].args[0]


def test_inflight_prediction_cannot_overwrite_review(monkeypatch):
    from unittest.mock import MagicMock

    from app.services import database

    context = MagicMock()
    cursor = context.return_value.__enter__.return_value
    cursor.fetchone.side_effect = [(True,), ("reviewed",)]
    monkeypatch.setattr(database, "db_cursor", context)
    assert not database.AnnotationService.save_annotation(
        "d_i", "d", "i", "i.jpg", 10, 10, [{}], status="predicted"
    )
    assert all("SELECT" in call.args[0] for call in cursor.execute.call_args_list)


def test_explicit_split_clear_updates_image_without_label_delta(monkeypatch):
    from unittest.mock import MagicMock

    from app.services import database

    context = MagicMock()
    cursor = context.return_value.__enter__.return_value
    cursor.fetchone.return_value = (True,)
    monkeypatch.setattr(database, "db_cursor", context)
    assert database.AnnotationService.save_annotation(
        "d_i", "d", "i", "i.jpg", 10, 10, [{}], clear_split=True
    )
    update, = [call for call in cursor.execute.call_args_list if "UPDATE dataset_images" in call.args[0]]
    assert update.args[1] == (True, True, None, "d", "i")
