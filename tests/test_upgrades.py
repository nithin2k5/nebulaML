"""Comparing a new model with the live one before it goes live."""

import json
import random

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.api.v1.endpoints import inference, training
from app.api.v1.endpoints.auth import get_current_user
from app.db import session
from app.services import deployments, notifications, upgrades, webhooks
from app.services.database import TrainingJobService
from main import app

client = TestClient(app)


# ── The decision ─────────────────────────────────────────────────────────────

def images(count, lost=0, gained=0, noisier=0, quieter=0):
    """*count* images with two objects each, of which the live model finds one."""
    rows = []
    for i in range(count):
        new = 0 if i < lost else 2 if i < lost + gained else 1
        rows.append((2, 1, new, 1 if i < quieter else 0, 1 if i >= count - noisier else 0))
    return rows


def judge(*classes, ignored=(), **flags):
    result = {"classes": list(classes), "tuned": False, "unknown_history": False, **flags}
    return upgrades.judge(result, ignored)[0]


def one(name="car", **changes):
    return upgrades.compare_class(name, images(100, **changes))


@pytest.mark.parametrize("changes, expected", [
    ({}, "same"),
    ({"lost": 3, "gained": 3}, "same"),
    ({"gained": 20}, "better"),
    ({"quieter": 20}, "better"),
    ({"lost": 20}, "worse"),
    ({"noisier": 20}, "worse"),
    ({"lost": 20, "gained": 14}, "same"),
    ({"gained": 20, "noisier": 20}, "worse"),
    ({"lost": 5}, "unclear"),   # likely worse, but not proven
    ({"lost": 40, "gained": 28}, "unclear"),  # may be luck, but a large drop
])
def test_the_verdict_for_one_class(changes, expected):
    assert judge(one(**changes)) == expected


def test_one_bad_class_is_not_hidden_by_a_better_average():
    better, bad = [one(str(i), gained=20) for i in range(5)], one("child", lost=20)
    assert judge(*better) == "better"
    assert judge(*better, bad) == "worse"
    assert judge(*better, bad, ignored=["child"]) == "better"


def test_a_small_drop_in_every_class_adds_up():
    assert judge(one(lost=5)) == "unclear"
    assert judge(*(one(str(i), lost=5) for i in range(8))) == "worse"


def test_too_little_evidence_is_never_a_pass():
    few = upgrades.compare_class("car", images(19, gained=19))
    assert judge(few) == "unclear"
    assert judge(one(gained=20), few | {"name": "bus"}) == "unclear"
    assert judge(one(gained=20), tuned=True) == "unclear"
    assert judge(one(gained=20), unknown_history=True) == "unclear"
    assert judge(one(lost=20), tuned=True) == "worse"
    assert judge(one(), ignored=["car"]) == "unclear"
    assert judge(upgrades.compare_class("car", [])) == "unclear"


def test_classes_only_one_model_knows():
    new = upgrades.compare_class("bus", images(100, gained=50), live_knows=False)
    gone = upgrades.compare_class("van", images(100), new_knows=False)
    assert judge(new) == "unclear"
    assert judge(one(gained=20), new) == "better"
    assert judge(one(gained=20), gone) == "worse"


def test_equal_models_are_rarely_called_worse():
    luck = random.Random(4)

    def rows():
        return [(1, int(luck.random() < 0.8), int(luck.random() < 0.8), 0, 0) for _ in range(60)]

    verdicts = [judge(*(upgrades.compare_class(str(c), rows()) for c in range(10))) for _ in range(100)]
    assert verdicts.count("worse") <= 8


# ── Against MySQL ────────────────────────────────────────────────────────────

CAR, BUS = (10, 10, 50, 50), (80, 60, 140, 110)


def found(name, bbox, confidence=0.9):
    return {"class_id": 7, "class_name": name, "confidence": confidence, "bbox": list(bbox)}


class Engine:
    """Finds what it is told to, in every image. Class numbers are its own."""
    def __init__(self, *detections, knows=("Car", "bus")):
        self.detections, self.class_names, self.sizes = detections, list(knows), []

    def predict(self, image, conf_threshold, iou_threshold):
        self.sizes.append(image.size)
        return list(self.detections)


@pytest.fixture
def project(isolated_mysql, monkeypatch, tmp_path):
    """Project d with runs old (live) and new, and 30 test images with a car and a bus."""
    cursor = isolated_mysql
    cursor.execute("INSERT INTO users(username,email,password_hash) VALUES ('y','y@test','-')")
    cursor.execute("UPDATE datasets SET classes='[\"bus\",\"car\"]' WHERE id='d'")
    monkeypatch.setattr(training, "training_jobs", {})
    monkeypatch.setattr(training, "_ensure_jobs_loaded", lambda: None)
    monkeypatch.setattr(inference, "_RUNS_BASE", tmp_path / "runs")
    for job_id in ("old", "new"):
        cursor.execute("INSERT INTO dataset_versions(id,dataset_id,version_number) VALUES (%s,'d',1)", ("v" + job_id,))
        job = {"user_id": 1, "dataset_id": "d", "status": "completed", "version_id": "v" + job_id,
               "config": {"model_name": "yolov8n.pt"}, "results": {"metrics": {"map50": 0.8}}}
        assert TrainingJobService.upsert_job(job_id, job)
        training.training_jobs[job_id] = job
        (tmp_path / "runs" / f"job_{job_id}" / "weights").mkdir(parents=True)
        (tmp_path / "runs" / f"job_{job_id}" / "weights" / "best.pt").write_text("x")
    for i in range(30):
        add_image(cursor, f"t{i}")
        snapshot(cursor, "vold", f"t{i}", "test")
        snapshot(cursor, "vnew", f"t{i}", "test")
    engines = {"old": Engine(found("car", CAR), found("bus", BUS)), "new": Engine(found("car", CAR), found("bus", BUS))}
    monkeypatch.setattr(upgrades, "_load", lambda job_id: engines[job_id])
    act_as(1)
    deployments.make_live("d", "old")
    cursor.engines = engines
    yield cursor
    app.dependency_overrides.pop(get_current_user, None)


def add_image(cursor, image_id, split="test", status="annotated", boxes=True):
    path = f"{image_id}.jpg"
    Image.new("RGB", (160, 120)).save(path)
    labels = [{"x": 10, "y": 10, "width": 40, "height": 40, "class_id": 1, "class_name": "car"},
              {"x": 80, "y": 60, "width": 60, "height": 50, "class_id": 0, "class_name": "bus"}] if boxes else []
    cursor.execute("INSERT INTO dataset_images(id,dataset_id,filename,original_name,path,split,annotated) VALUES (%s,'d',%s,%s,%s,%s,%s)",
                   (image_id, path, path, path, split, boxes))
    cursor.execute("INSERT INTO annotations(id,dataset_id,image_id,image_name,width,height,boxes,status) VALUES (%s,'d',%s,%s,160,120,%s,%s)",
                   (image_id, image_id, path, json.dumps(labels), status))


def snapshot(cursor, version_id, image_id, split):
    cursor.execute("INSERT INTO dataset_version_images(id,version_id,original_image_id,filename,path,split,width,height) VALUES (UUID(),%s,%s,'f','p',%s,160,120)",
                   (version_id, image_id, split))


def act_as(user_id):
    app.dependency_overrides[get_current_user] = lambda: {"id": user_id, "role": "user"}


def check(run=True):
    assert client.post("/api/live/d/check", json={"job_id": "new"}).status_code == 202
    if run:
        assert upgrades.run_next()
    return client.get("/api/live/d/check/new").json()["check"]


@pytest.mark.integration
def test_a_worse_model_needs_a_deliberate_choice(project):
    project.engines["new"].detections = (found("car", CAR), found("car", (0, 80, 40, 118)))
    result = check()
    assert result["verdict"] == "worse"
    bus, car = result["result"]["classes"]
    assert (bus["status"], bus["live_found"], bus["new_found"], bus["labeled"]) == ("worse", 30, 0, 30)
    assert (car["status"], car["live_false"], car["new_false"]) == ("worse", 0, 30)
    assert result["result"]["regressed_images"] == 30
    shown = result["result"]["regressions"]
    assert len(shown) == upgrades.SHOWN_IMAGES
    assert shown[0]["lost"] == [{"class_name": "bus", "box": [0.5, 0.5, 0.375, 0.41667]}]
    assert [a["class_name"] for a in shown[0]["added"]] == ["car"]

    refused = client.put("/api/live/d", json={"job_id": "new"})
    assert refused.status_code == 409 and "worse" in refused.json()["detail"]
    assert deployments.get("d")["job_id"] == "old"
    assert client.put("/api/live/d", json={"job_id": "new", "accept_worse": True}).json()["job_id"] == "new"
    project.execute("SELECT details FROM activity_logs WHERE action='model_live'")
    assert json.loads(project.fetchone()[0])["accepted_worse"] is True
    # Going back never needs a check.
    assert client.put("/api/live/d", json={"job_id": "old"}).status_code == 200


@pytest.mark.integration
def test_a_better_model_goes_live_without_questions(project):
    project.engines["old"].detections = (found("car", CAR),)
    result = check()
    assert result["verdict"] == "better" and result["result"]["images"] == 30
    assert result["result"]["new_map50"] > result["result"]["live_map50"]
    assert client.put("/api/live/d", json={"job_id": "new"}).status_code == 200
    # The comparison was with the model that is no longer live.
    assert client.get("/api/live/d/check/new").json()["check"] is None


@pytest.mark.integration
def test_settings_change_the_verdict(project):
    project.engines["new"].detections = (found("car", CAR), found("bus", BUS, 0.4))
    assert check()["verdict"] == "same"
    saved = client.put("/api/live/d/check", json={"confidence": 0.5, "ignored_classes": []}).json()
    assert (saved["check_confidence"], saved["ignored_classes"]) == (0.5, [])
    assert check()["verdict"] == "worse"
    client.put("/api/live/d/check", json={"confidence": 0.5, "ignored_classes": ["bus"]})
    assert client.get("/api/live/d/check/new").json()["check"]["verdict"] == "same"  # without running again
    assert client.put("/api/live/d", json={"job_id": "new"}).status_code == 200
    assert client.put("/api/live/d/check", json={"confidence": 2}).status_code == 422


@pytest.mark.integration
def test_only_images_neither_model_has_seen_count(project):
    for image_id, version, split in (("a", "vold", "train"), ("b", "vnew", "train"), ("c", "vold", "val"), ("e", "vnew", "val")):
        add_image(project, image_id)
        snapshot(project, version, image_id, split)
    add_image(project, "guess", status="predicted")
    add_image(project, "loose", split=None)
    add_image(project, "empty", status="reviewed", boxes=False)
    picked = upgrades.pick_images("d", ["vold", "vnew"])
    assert {i["id"] for i in picked["images"]} == {f"t{i}" for i in range(30)} | {"empty"}
    assert (picked["tuned"], picked["unknown_history"], picked["left_out"]) == (False, False, 4)

    project.execute("UPDATE dataset_images SET split='val'")
    picked = upgrades.pick_images("d", ["vold", "vnew"])
    assert picked["tuned"] and {"a", "b"}.isdisjoint(i["id"] for i in picked["images"]) and len(picked["images"]) == 34

    project.execute("DELETE FROM dataset_versions WHERE id='vold'")
    assert upgrades.pick_images("d", ["vold", "vnew"])["unknown_history"]
    project.execute("UPDATE dataset_version_images SET split='train'")
    project.execute("DELETE FROM dataset_images WHERE id IN ('a','c','loose','empty')")
    assert "no labeled images" in check()["error"]
    assert client.put("/api/live/d", json={"job_id": "new"}).status_code == 200


@pytest.mark.integration
def test_photos_are_read_upright_and_bad_files_skipped(project):
    exif = Image.Exif()
    exif[0x0112] = 6
    Image.new("RGB", (120, 160)).save("t0.jpg", exif=exif)
    with open("t1.jpg", "w") as broken:
        broken.write("no")
    result = check()["result"]
    assert (result["images"], result["unreadable"]) == (29, 1)
    assert set(project.engines["new"].sizes) == {(160, 120)}


@pytest.mark.integration
def test_access_and_requests_that_make_no_sense(project):
    assert client.post("/api/live/d/check", json={"job_id": "old"}).status_code == 409
    assert client.post("/api/live/d/check", json={"job_id": "nope"}).status_code == 404
    act_as(2)
    assert client.get("/api/live/d/check/new").status_code == 403
    project.execute("INSERT INTO project_members(dataset_id,user_id,role) VALUES ('d',2,'viewer')")
    assert client.get("/api/live/d/check/new").json() == {"check": None}
    assert client.post("/api/live/d/check", json={"job_id": "new"}).status_code == 403
    assert client.put("/api/live/d/check", json={"confidence": 0.5}).status_code == 403


@pytest.mark.integration
def test_the_queue_survives_a_crash(project):
    assert check(run=False)["status"] == "queued"
    check(run=False)
    project.execute("SELECT COUNT(*) FROM upgrade_checks")
    assert project.fetchone()[0] == 1

    lost = upgrades._claim()
    assert not upgrades.run_next()  # somebody is working on it
    project.execute("UPDATE upgrade_checks SET heartbeat = UTC_TIMESTAMP() - INTERVAL 6 MINUTE")
    assert upgrades.run_next()
    with pytest.raises(upgrades.Superseded):
        upgrades._update(lost, progress=1)
    assert client.get("/api/live/d/check/new").json()["check"]["status"] == "done"

    check(run=False)
    project.execute("UPDATE upgrade_checks SET status='running', attempts=3, heartbeat = UTC_TIMESTAMP() - INTERVAL 6 MINUTE")
    assert upgrades.run_next() and not upgrades.run_next()
    failed = client.get("/api/live/d/check/new").json()["check"]
    assert failed["status"] == "failed" and "verdict" not in failed


@pytest.mark.integration
def test_deleting_the_run_stops_its_check(project):
    check(run=False)
    claimed = upgrades._claim()
    project.execute("DELETE FROM training_jobs WHERE id='new'")
    upgrades._run(claimed)
    assert not upgrades.run_next()


@pytest.fixture
def outbox(monkeypatch):
    sent = []
    monkeypatch.setattr(notifications, "_submit", lambda send, *args: send(*args))
    monkeypatch.setattr(notifications, "send_alert_email", lambda to, subject, heading, text, facts, label, link, settings:
                        sent.append({"subject": subject, "facts": dict(facts), "link": link}))
    return sent


@pytest.mark.integration
def test_the_email_after_training_carries_the_result(project, outbox, monkeypatch):
    events = []
    monkeypatch.setattr(webhooks, "emit", lambda *args: events.append(args))
    project.engines["new"].detections = (found("car", CAR),)
    assert upgrades.after_training("new", training.training_jobs["new"])
    assert not outbox and upgrades.run_next()
    (mail,) = outbox
    assert mail["subject"] == "Keep your live model: demo"
    assert mail["facts"]["Found"] == "60 by the live model, 30 by the new one" and mail["facts"]["Look at"] == "bus"
    assert mail["link"].endswith("/project/d?tab=deploy&model=new")
    ((dataset_id, event, payload),) = events
    assert (dataset_id, event, payload["verdict"]) == ("d", "model.checked", "worse")
    check()  # asked for by hand: no second email
    assert len(outbox) == 1


@pytest.mark.integration
@pytest.mark.parametrize("break_it", ["load", "switch"])
def test_a_check_that_cannot_help_still_reports_the_run(project, outbox, monkeypatch, break_it):
    def explode(job_id):
        raise RuntimeError("bad weights")

    assert upgrades.after_training("new", training.training_jobs["new"])
    if break_it == "load":
        monkeypatch.setattr(upgrades, "_load", explode)
    else:
        deployments.make_live("d", "new")
    assert upgrades.run_next()
    assert [mail["subject"] for mail in outbox] == ["Training finished: demo"]


@pytest.mark.integration
def test_nothing_is_checked_without_a_live_model(project, monkeypatch):
    project.execute("DELETE FROM deployments")
    assert not upgrades.after_training("new", training.training_jobs["new"])
    deployments.make_live("d", "old")
    monkeypatch.setattr(inference, "_get_job_model_type", lambda job_id: "ocr")
    assert not upgrades.after_training("new", training.training_jobs["new"])


@pytest.mark.integration
def test_an_older_deployments_table_gains_the_settings(project):
    project.execute("ALTER TABLE deployments DROP COLUMN check_confidence, DROP COLUMN ignored_classes")
    assert session.create_tables()
    row = deployments.get("d")
    assert (row["job_id"], row["check_confidence"], row["ignored_classes"]) == ("old", 0.25, [])
