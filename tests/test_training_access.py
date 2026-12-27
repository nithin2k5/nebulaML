"""Access control on the training endpoints.

Every route that starts a job or exposes one has to answer two questions: may
this caller use this dataset, and may they see this job. Three of the four
start paths asked the first; /start-micro did not.
"""

import inspect

import pytest

from app.api.v1.endpoints import training


ALICE = {"id": 1, "username": "alice", "role": "user"}
BOB = {"id": 2, "username": "bob", "role": "user"}
ADMIN = {"id": 9, "username": "root", "role": "admin"}


# ── Job visibility ───────────────────────────────────────────────────────────

def test_owner_sees_their_own_job():
    assert training._job_owner_ok({"user_id": 1}, ALICE) is True


def test_other_users_do_not_see_it():
    assert training._job_owner_ok({"user_id": 1}, BOB) is False


def test_unowned_job_is_not_visible_to_everyone():
    """This returned True — a fail-open default in an auth function."""
    assert training._job_owner_ok({"user_id": None}, ALICE) is False
    assert training._job_owner_ok({}, ALICE) is False


def test_unowned_job_is_still_reachable_by_an_admin():
    """Legacy rows must stay addressable by someone, or they are unmanageable."""
    assert training._job_owner_ok({"user_id": None}, ADMIN) is True


def test_listing_and_single_job_use_the_same_rule():
    """Two copies of an auth rule drift; the listing must call the helper."""
    source = inspect.getsource(training.list_training_jobs)
    assert "_job_owner_ok" in source
    assert "is None" not in source, "listing re-implements the ownership rule"


# ── Project members ──────────────────────────────────────────────────────────

def _with_role(monkeypatch, role):
    import app.core.access as access
    monkeypatch.setattr(access, "dataset_role", lambda _d, _u: role)


def test_a_project_member_sees_a_teammates_job(monkeypatch):
    _with_role(monkeypatch, "viewer")
    assert training._job_owner_ok({"user_id": 1, "dataset_id": "p"}, BOB) is True


def test_a_viewer_cannot_manage_a_teammates_job(monkeypatch):
    _with_role(monkeypatch, "viewer")
    job = {"user_id": 1, "dataset_id": "p"}
    assert training._job_owner_ok(job, BOB, minimum="admin") is False


def test_a_project_admin_can_manage_a_teammates_job(monkeypatch):
    _with_role(monkeypatch, "admin")
    job = {"user_id": 1, "dataset_id": "p"}
    assert training._job_owner_ok(job, BOB, minimum="admin") is True


def test_a_non_member_does_not_see_the_job(monkeypatch):
    _with_role(monkeypatch, None)
    assert training._job_owner_ok({"user_id": 1, "dataset_id": "p"}, BOB) is False


def test_listing_looks_up_each_project_once(monkeypatch):
    import app.core.access as access
    calls = []
    monkeypatch.setattr(access, "dataset_role", lambda d, _u: calls.append(d) or "viewer")
    cache = {}
    for _ in range(3):
        training._job_owner_ok({"user_id": 1, "dataset_id": "p"}, BOB, _role_cache=cache)
    assert calls == ["p"]


@pytest.mark.parametrize("endpoint", ["cancel_training_job", "delete_training_job"])
def test_managing_a_job_needs_project_admin(endpoint):
    source = inspect.getsource(getattr(training, endpoint))
    assert 'minimum="admin"' in source


def test_deleting_a_job_removes_its_row():
    source = inspect.getsource(training.delete_training_job)
    assert "TrainingJobService.delete_job(job_id)" in source


# ── Start paths ──────────────────────────────────────────────────────────────

@pytest.mark.parametrize(
    "endpoint",
    ["start_micro_training", "start_training_from_dataset"],
)
def test_every_dataset_start_path_checks_dataset_access(endpoint):
    """Every start path takes a dataset_id and must check access to it."""
    source = inspect.getsource(getattr(training, endpoint))
    assert "require_role" in source, f"{endpoint} starts training with no access check"


def test_start_micro_checks_access_before_touching_the_path():
    """dataset_id goes into an f-string path; validate it before using it."""
    source = inspect.getsource(training.start_micro_training)
    assert source.index("require_role") < source.index('f"datasets/{dataset_id}')


def test_start_micro_checks_access_before_consuming_a_queue_slot():
    source = inspect.getsource(training.start_micro_training)
    assert source.index("require_role") < source.index("_assert_capacity()")


@pytest.mark.parametrize(
    "endpoint",
    [
        "start_micro_training",
        "start_training_from_dataset",
    ],
)
def test_every_start_path_enforces_the_queue_cap(endpoint):
    source = inspect.getsource(getattr(training, endpoint))
    assert "_assert_capacity()" in source


# ── Dataset-scoped helpers ───────────────────────────────────────────────────

@pytest.mark.parametrize(
    "endpoint,minimum",
    [
        # Preflight writes splits and the result versioning is gated on.
        ("preflight_check", "admin"),
        ("set_auto_retrain_config", "admin"),
        ("get_auto_retrain_config", "viewer"),
        # Returns a real image from the dataset.
        ("preview_augmentation", "viewer"),
    ],
)
def test_dataset_scoped_endpoints_check_the_role(endpoint, minimum):
    source = inspect.getsource(getattr(training, endpoint))
    assert f'_require_dataset_role(' in source and f'"{minimum}"' in source, (
        f"{endpoint} touches a dataset without a {minimum} role check"
    )


def test_dataset_role_helper_refuses_an_unknown_dataset(monkeypatch):
    from fastapi import HTTPException
    monkeypatch.setattr(training.DatasetService, "get_metadata", staticmethod(lambda _id: None))
    with pytest.raises(HTTPException) as exc:
        training._require_dataset_role("nope", ALICE, "viewer")
    assert exc.value.status_code == 404


def test_the_uploaded_yaml_start_path_is_gone():
    """A YAML's `path:` is resolved server-side: arbitrary directory read."""
    assert not hasattr(training, "start_training")
    paths = {getattr(r, "path", None) for r in training.router.routes}
    assert "/start" not in paths


# ── Per-job endpoints ────────────────────────────────────────────────────────

@pytest.mark.parametrize(
    "endpoint",
    [
        "get_training_status",
        "get_training_job_by_id",
        "cancel_training_job",
        "delete_training_job",
        "get_training_metrics",
        "get_confusion_matrix",
        "get_per_class_metrics",
    ],
)
def test_per_job_endpoints_resolve_through_the_owner_check(endpoint):
    source = inspect.getsource(getattr(training, endpoint))
    assert "_get_owned_job" in source or "_job_owner_ok" in source, (
        f"{endpoint} reads a job without an ownership check"
    )


@pytest.mark.parametrize("suffix, media_type", [("png", "image/png"), ("svg", "image/svg+xml")])
async def test_matrix_serves_normalized_artifacts(monkeypatch, tmp_path, suffix, media_type):
    monkeypatch.setattr(training, "_RUNS_BASE", tmp_path)
    monkeypatch.setattr(training, "_get_owned_job", lambda job_id, caller: {})
    directory = tmp_path / "job_example"
    directory.mkdir()
    (directory / "confusion_matrix.png").touch()
    normalized = directory / f"confusion_matrix_normalized.{suffix}"
    normalized.touch()
    response = await training.get_confusion_matrix("example", ALICE)
    assert response.path == str(normalized)
    assert response.media_type == media_type
    assert "sandbox" in response.headers["content-security-policy"]


# ── No anonymous endpoints ───────────────────────────────────────────────────

def test_no_training_endpoint_is_anonymous():
    """Every route on this router should require a caller.

    /model-registry and /presets took no auth dependency. They return static
    catalogue data rather than user data, so nothing leaked — but an
    unauthenticated route on an otherwise authenticated router is a default
    worth not having.
    """
    anonymous = []
    for route in training.router.routes:
        endpoint = getattr(route, "endpoint", None)
        if endpoint is None:
            continue
        params = inspect.signature(endpoint).parameters
        if "current_user" not in params:
            anonymous.append(getattr(route, "path", endpoint.__name__))
    assert not anonymous, f"training endpoints with no caller: {anonymous}"


async def test_project_job_filter_preserves_visibility(monkeypatch):
    monkeypatch.setattr(training, "_jobs_loaded", True)
    monkeypatch.setattr(training, "training_jobs", {
        "mine": {"dataset_id": "p", "user_id": ALICE["id"]},
        "other": {"dataset_id": "q", "user_id": ALICE["id"]},
        "hidden": {"dataset_id": "p", "user_id": 9999},
    })
    _with_role(monkeypatch, None)
    result = await training.list_training_jobs(ALICE, dataset_id="p")
    assert [job["job_id"] for job in result["jobs"]] == ["mine"]


async def test_training_rejects_foreign_version_before_analysis(monkeypatch):
    from fastapi import BackgroundTasks, HTTPException
    from types import SimpleNamespace
    from unittest.mock import Mock

    monkeypatch.setattr(training, "_jobs_loaded", True)
    monkeypatch.setattr(training, "training_jobs", {})
    monkeypatch.setattr(training, "require_model_allowed", lambda *a: None)
    monkeypatch.setattr(training.DatasetService, "get_metadata", lambda ds: {"user_id": ALICE["id"]})
    version = Mock(return_value={"dataset_id": "other", "yaml_path": "data.yaml"})
    monkeypatch.setattr(training.DatasetVersionService, "get_version", version)
    analyze = Mock()
    monkeypatch.setattr(training.DatasetAnalyzer, "analyze_dataset", analyze)
    request = SimpleNamespace(dataset_id="mine", version_id="v", config=SimpleNamespace(model_name="m"))
    with pytest.raises(HTTPException) as error:
        await training.start_training_from_dataset(BackgroundTasks(), request, ALICE)
    assert error.value.status_code == 404
    version.assert_called_once_with("v", include_images=False)
    analyze.assert_not_called()


async def test_active_jobs_omit_history_and_details(monkeypatch):
    monkeypatch.setattr(training, "_jobs_loaded", True)
    monkeypatch.setattr(training, "training_jobs", {
        "mine": {"status": "running", "user_id": ALICE["id"], "output": "logs"},
        "old": {"status": "completed", "user_id": ALICE["id"]},
        "hidden": {"status": "running", "user_id": 9999, "dataset_id": "p"},
    })
    _with_role(monkeypatch, None)
    result = await training.list_training_jobs(ALICE, active_only=True)
    assert [job["job_id"] for job in result["jobs"]] == ["mine"]
    assert "output" not in result["jobs"][0]
