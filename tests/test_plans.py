"""Plan limits: the shared definition, and the checks that enforce it."""

import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import BackgroundTasks, FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.api.v1.endpoints import annotations, auth, collaboration, training
from app.api.v1.endpoints import plans as plan_routes
from app.core import plans
from app.services.database import DatasetService

CLIENT_COPY = Path(__file__).resolve().parents[1] / "client" / "src" / "lib" / "plans.json"


def client_for(user):
    app = FastAPI()
    app.include_router(plan_routes.router, prefix="/api/plans")
    app.include_router(collaboration.router, prefix="/api/datasets")
    app.include_router(annotations.router, prefix="/api/annotations")
    app.dependency_overrides[auth.get_current_user] = lambda: user
    return TestClient(app)


def test_the_pricing_page_shows_the_limits_the_server_enforces():
    assert json.loads(CLIENT_COPY.read_text()) == plans.catalogue()


def test_each_plan_allows_at_least_as_much_as_the_one_before():
    order = list(plans.PLANS.values())
    for smaller, larger in zip(order, order[1:]):
        assert larger.price > smaller.price
        for limit in ("projects", "images", "training_runs", "teammates"):
            low, high = getattr(smaller, limit), getattr(larger, limit)
            assert high is None or (low is not None and high > low), limit


def test_an_unknown_plan_falls_back_to_free():
    assert plans.get_plan(None).id == plans.get_plan("gone").id == "free"


def test_the_plan_list_needs_no_sign_in():
    app = FastAPI()
    app.include_router(plan_routes.router, prefix="/api/plans")
    response = TestClient(app).get("/api/plans")
    assert response.status_code == 200
    assert [plan["id"] for plan in response.json()["plans"]] == ["free", "pro", "team"]


def test_only_an_admin_can_assign_a_plan():
    client = client_for({"id": 1, "role": "user"})
    assert client.put("/api/plans/assign", json={"account": "x", "plan": "team"}).status_code == 403


# ── Against MySQL ────────────────────────────────────────────────────────────

ROW = {"filename": "a.jpg", "original_name": "a.jpg", "path": "a.jpg"}


def set_limits(monkeypatch, **limits):
    free = plans.PLANS["free"]
    monkeypatch.setitem(plans.PLANS, "free", plans.Plan(**{**plans.asdict(free), **limits}))


def add_images(prefix, count, dataset="d"):
    DatasetService.insert_images(dataset, [{**ROW, "id": f"{prefix}{i}"} for i in range(count)])


def attempt(call, *args):
    try:
        return call(*args) is not False
    except plans.PlanLimitError:
        return False


def scalar(cursor, query):
    cursor.execute(query)
    return cursor.fetchone()[0]


@pytest.mark.integration
def test_simultaneous_projects_cannot_pass_the_limit(isolated_mysql):
    with ThreadPoolExecutor(5) as pool:
        created = list(pool.map(
            lambda i: attempt(DatasetService.create_dataset, f"p{i}", "p", [], "", 1), range(5)))
    assert sum(created) == 2  # the fixture already owns one of the three
    assert scalar(isolated_mysql, "SELECT COUNT(*) FROM datasets") == 3


@pytest.mark.integration
def test_simultaneous_uploads_cannot_pass_the_limit(isolated_mysql, monkeypatch):
    set_limits(monkeypatch, images=10)
    with ThreadPoolExecutor(5) as pool:
        stored = list(pool.map(lambda i: attempt(add_images, f"i{i}-", 4) , range(5)))
    assert sum(stored) == 2
    assert scalar(isolated_mysql, "SELECT total_images FROM datasets WHERE id='d'") == 8
    add_images("last", 2)
    with pytest.raises(plans.PlanLimitError, match="is full"):
        plans.require_image_room("d")


@pytest.mark.integration
def test_the_image_limit_spans_the_owners_projects(isolated_mysql, monkeypatch):
    set_limits(monkeypatch, images=10)
    assert DatasetService.create_dataset("e", "e", [], "", 1)
    add_images("d", 7)
    with pytest.raises(plans.PlanLimitError, match="room for 3 more, not 4"):
        add_images("e", 4, "e")


@pytest.mark.integration
def test_an_account_over_its_limit_keeps_its_data(isolated_mysql, monkeypatch):
    add_images("d", 5)
    set_limits(monkeypatch, images=2, projects=0)
    assert plans.usage(1)["images"] == 5
    assert DatasetService.get_metadata("d")["total_images"] == 5
    with pytest.raises(plans.PlanLimitError):
        add_images("more", 1)


@pytest.mark.integration
@pytest.mark.parametrize("lift", ["admin", "setting", "plan"])
def test_limits_can_be_lifted(isolated_mysql, monkeypatch, lift):
    set_limits(monkeypatch, projects=1, training_runs=0)
    assert not attempt(DatasetService.create_dataset, "p", "p", [], "", 1)
    if lift == "admin":
        isolated_mysql.execute("UPDATE users SET role='admin' WHERE id=1")
    elif lift == "setting":
        monkeypatch.setattr(plans.settings, "enforce_plan_limits", False)
    else:
        isolated_mysql.execute("UPDATE users SET plan='team' WHERE id=1")
    assert attempt(DatasetService.create_dataset, "p", "p", [], "", 1)
    plans.reserve_training_run(1)


@pytest.mark.integration
def test_simultaneous_runs_cannot_pass_the_limit(isolated_mysql, monkeypatch):
    set_limits(monkeypatch, training_runs=2)

    def reserve(_):
        try:
            plans.reserve_training_run(1)
            return True
        except plans.PlanLimitError:
            return False

    with ThreadPoolExecutor(5) as pool:
        assert sum(pool.map(reserve, range(5))) == 2
    plans.release_training_run(1)
    assert reserve(0) and not reserve(0)
    monkeypatch.setattr(plans, "current_period", lambda: "2999-01")
    assert reserve(0)


@pytest.mark.integration
def test_a_run_counts_against_the_project_owner(isolated_mysql, monkeypatch):
    set_limits(monkeypatch, training_runs=1)
    monkeypatch.setattr(training, "training_jobs", {})
    monkeypatch.setattr(training, "_persist_job", lambda job_id: None)
    config = SimpleNamespace(model_name="yolov8n.pt")

    def submit(job_id):
        training._submit(job_id, {"user_id": 2}, {"yaml": "x"}, BackgroundTasks(), config, 1)

    submit("a")
    with pytest.raises(plans.PlanLimitError):
        submit("b")
    assert list(training.training_jobs) == ["a"]
    monkeypatch.setattr(training, "_jobs_loaded", True)
    assert training.start_auto_retrain(BackgroundTasks(), "d", 1, 50) is None


@pytest.mark.integration
def test_a_full_queue_gives_the_run_back(isolated_mysql, monkeypatch):
    monkeypatch.setattr(training.settings, "training_queue", True)
    monkeypatch.setattr(training.training_queue, "enqueue", lambda *args: False)
    with pytest.raises(HTTPException) as refused:
        training._submit("a", {}, {}, BackgroundTasks(), None, 1)
    assert refused.value.status_code == 429
    assert plans.usage(1)["training_runs"] == 0


@pytest.mark.integration
def test_invitations_stop_at_the_teammate_limit(isolated_mysql, monkeypatch):
    for name in ("bob", "cat"):
        isolated_mysql.execute(
            f"INSERT INTO users(username,email,password_hash) VALUES ('{name}','{name}@test.com','-')")
    links = []
    monkeypatch.setattr(
        collaboration, "send_project_invite_email", lambda **kw: links.append(kw["invite_link"]) or True)
    owner = client_for({"id": 1, "username": "x", "email": "x@test", "role": "user"})
    invite = lambda name: owner.post("/api/datasets/d/members", json={"query": name, "role": "viewer"})  # noqa: E731
    assert invite("bob").status_code == invite("cat").status_code == 200

    def accept(user_id, name, link):
        client = client_for({"id": user_id, "email": f"{name}@test.com", "role": "user"})
        return client.post("/api/datasets/invites/accept", json={"token": link.split("token=")[1]})

    assert accept(2, "bob", links[0]).status_code == 200
    refused = accept(3, "cat", links[1])
    assert refused.status_code == 402 and "allows 1 teammate per project" in refused.json()["detail"]
    assert invite("cat").status_code == 402
    assert scalar(isolated_mysql, "SELECT COUNT(*) FROM project_members") == 1


@pytest.mark.integration
def test_routes_report_the_limit(isolated_mysql, monkeypatch):
    set_limits(monkeypatch, projects=1, images=0)
    client = client_for({"id": 1, "username": "x", "email": "x@test", "role": "user", "plan": "free"})
    refused = client.post("/api/annotations/datasets/create", json={"name": "Two", "classes": ["a"]})
    assert refused.status_code == 402, refused.text
    refused = client.post(
        "/api/annotations/datasets/d/upload", files={"files": ("a.jpg", b"x" * 200, "image/jpeg")})
    assert refused.status_code == 402, refused.text
    assert client.get("/api/plans/me").json() == {
        "plan": plans.asdict(plans.PLANS["free"]), "unlimited": False,
        "usage": {"projects": 1, "images": 0, "training_runs": 0},
    }


@pytest.mark.integration
def test_an_admin_assigns_a_plan(isolated_mysql):
    admin = client_for({"id": 9, "role": "admin"})
    for account in ("x", "x@test"):
        reply = admin.put("/api/plans/assign", json={"account": account, "plan": "pro"})
        assert reply.json() == {"username": "x", "plan": "pro"}
    assert scalar(isolated_mysql, "SELECT plan FROM users WHERE id=1") == "pro"
    assert admin.put("/api/plans/assign", json={"account": "nobody", "plan": "pro"}).status_code == 404
    assert admin.put("/api/plans/assign", json={"account": "x", "plan": "gold"}).status_code == 422


@pytest.mark.integration
def test_existing_accounts_are_migrated_to_free(isolated_mysql):
    from app.db import session

    isolated_mysql.execute("ALTER TABLE users DROP COLUMN plan, DROP COLUMN email_alerts")
    assert session.create_tables()
    assert scalar(isolated_mysql, "SELECT plan FROM users WHERE id=1") == "free"
    assert scalar(isolated_mysql, "SELECT email_alerts FROM users WHERE id=1") == 1
