"""The live model address, image capture, and the review queue it feeds."""

import io
import json
import random
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.api.v1.endpoints import active_learning, inference, training
from app.api.v1.endpoints.auth import get_current_user
from app.core import plans
from app.services import deployments
from app.services.database import DatasetService, TrainingJobService
from main import app

client = TestClient(app)


def detection(confidence, name="car", bbox=(10, 20, 60, 50)):
    return {"class_id": 0, "class_name": name, "confidence": confidence, "bbox": list(bbox)}


def test_labels_use_the_format_of_saved_annotations():
    found = [detection(0.9), detection(0.1), detection(0.8, "Truck"), detection(0.8, "gone")]
    assert deployments.labels(found, ["truck", "car"]) == [
        {"x": 10, "y": 20, "width": 50, "height": 30, "class_id": 1, "class_name": "car", "confidence": 0.9},
        {"x": 10, "y": 20, "width": 50, "height": 30, "class_id": 0, "class_name": "truck", "confidence": 0.8},
    ]


def test_boxes_are_given_as_fractions_of_the_image():
    (item,) = deployments.with_fractions([detection(0.5)], 100, 200)
    assert item["box"] == [0.1, 0.1, 0.5, 0.15]


# ── Against MySQL ────────────────────────────────────────────────────────────

def picture(shape=0, fmt="JPEG", **options):
    """An uneven scene, different for each *shape*, that survives compression."""
    noise = random.Random(shape)
    image = Image.new("RGB", (8, 6))
    image.putdata([(noise.randrange(256),) * 3 for _ in range(48)])
    out = io.BytesIO()
    image.resize((160, 120), Image.BICUBIC).save(out, fmt, **options)
    return out.getvalue()


class Model:
    found = []
    asked = []

    def predict(self, image, conf_threshold, iou_threshold):
        self.asked.append((conf_threshold, image.size))
        return [d for d in self.found if d["confidence"] >= conf_threshold]


@pytest.fixture
def project(isolated_mysql, monkeypatch, tmp_path):
    """User 1 owns project d with finished runs a and b. User 2 is a stranger."""
    cursor = isolated_mysql
    cursor.execute("INSERT INTO users(username,email,password_hash) VALUES ('y','y@test','-')")
    cursor.execute("INSERT INTO datasets(id,user_id,name,classes) VALUES ('e',2,'other','[]')")
    cursor.execute("UPDATE datasets SET classes='[\"car\"]' WHERE id='d'")
    monkeypatch.setattr(training, "training_jobs", {})
    monkeypatch.setattr(training, "_jobs_loaded", False, raising=False)
    monkeypatch.setattr(inference, "_RUNS_BASE", tmp_path / "runs")
    for job_id, dataset_id, status in (("a", "d", "completed"), ("b", "d", "completed"),
                                       ("c", "d", "failed"), ("z", "e", "completed")):
        job = {"user_id": 1 if dataset_id == "d" else 2, "dataset_id": dataset_id, "status": status,
               "config": {"model_name": "yolov8n.pt", "epochs": 1, "batch_size": 1}}
        assert TrainingJobService.upsert_job(job_id, job)
        training.training_jobs[job_id] = {"job_id": job_id, **job}
        weights = tmp_path / "runs" / f"job_{job_id}" / "weights"
        weights.mkdir(parents=True)
        (weights / "best.pt").write_text("x")
    monkeypatch.setattr(training, "_ensure_jobs_loaded", lambda: None)
    monkeypatch.setattr(Model, "found", [detection(0.9), detection(0.3)])
    monkeypatch.setattr(Model, "asked", [])
    monkeypatch.setattr(inference, "get_inference_model", lambda *args: Model())
    act_as(1)
    yield cursor
    app.dependency_overrides.pop(get_current_user, None)


def act_as(user_id):
    app.dependency_overrides[get_current_user] = lambda: {"id": user_id, "role": "user"}


def send(content=None, **data):
    return client.post("/api/live/d/predict", files={"file": ("dock.jpg", content or picture())}, data=data)


def turn_on(below=0.5):
    assert client.put("/api/live/d", json={"job_id": "a"}).status_code == 200
    assert client.put("/api/live/d/capture", json={"enabled": True, "below": below}).status_code == 200


def queue():
    return client.get("/api/active-learning/uncertain/d").json()["images"]


def files(folder):
    return sorted(p.name for p in Path(f"datasets/d/{folder}").glob("*"))


@pytest.mark.integration
def test_the_address_stays_while_the_model_changes(project):
    assert send().status_code == 409
    assert client.put("/api/live/d", json={"job_id": "a"}).json()["previous_job_id"] is None
    assert send().json()["job_id"] == "a"
    changed = client.put("/api/live/d", json={"job_id": "b"}).json()
    assert (changed["job_id"], changed["previous_job_id"]) == ("b", "a")
    assert send().json()["job_id"] == "b"
    again = client.put("/api/live/d", json={"job_id": "b"}).json()
    assert again == changed
    back = client.put("/api/live/d", json={"job_id": "a"}).json()
    assert (back["job_id"], back["previous_job_id"]) == ("a", "b")


@pytest.mark.integration
def test_only_a_finished_run_of_the_project_can_go_live(project, monkeypatch):
    assert client.put("/api/live/d", json={"job_id": "c"}).status_code == 400
    assert client.put("/api/live/d", json={"job_id": "z"}).status_code == 403
    assert client.put("/api/live/d", json={"job_id": "nope"}).status_code == 404
    (inference._RUNS_BASE / "job_a" / "weights" / "best.pt").unlink()
    assert client.put("/api/live/d", json={"job_id": "a"}).status_code == 404
    monkeypatch.setattr(inference, "_get_job_model_type", lambda job_id: "ocr")
    assert client.put("/api/live/d", json={"job_id": "b"}).status_code == 400


@pytest.mark.integration
def test_access(project):
    turn_on()
    send()
    act_as(2)
    calls = [
        ("GET", "/api/live/d", None), ("PUT", "/api/live/d", {"job_id": "b"}),
        ("PUT", "/api/live/d/capture", {"enabled": False}),
        ("GET", "/api/active-learning/uncertain/d", None), ("GET", "/api/active-learning/collect-status/d", None),
        ("DELETE", "/api/active-learning/clear/d", None),
        ("POST", "/api/active-learning/approve", {"dataset_id": "d", "image_ids": []}),
        ("POST", "/api/active-learning/reject", {"dataset_id": "d", "image_ids": []}),
    ]
    for method, url, body in calls:
        assert client.request(method, url, json=body).status_code == 403, url
    assert send().status_code == 403
    project.execute("INSERT INTO project_members(dataset_id,user_id,role) VALUES ('d',2,'viewer')")
    assert send().status_code == 200
    assert [client.request(m, u, json=b).status_code for m, u, b in calls] == [200, 403, 403, 200, 200, 403, 403, 403]


@pytest.mark.integration
def test_predictions_are_logged_and_capture_does_not_change_the_answer(project):
    client.put("/api/live/d", json={"job_id": "a"})
    without = send(confidence=0.5).json()
    turn_on()
    with_capture = send(confidence=0.5).json()
    assert with_capture == without and with_capture["num_detections"] == 1
    assert [asked[0] for asked in Model.asked] == [0.5, deployments.REVIEW_FLOOR]
    project.execute("SELECT model_job_id, image_name, num_detections FROM monitoring_logs")
    assert project.fetchall() == [("a", "dock.jpg", 1)] * 2
    stats = client.get("/api/monitoring/stats/d?include_drift=true").json()
    assert stats["total_inferences"] == 2 and stats["class_distribution"] == {"car": 2}
    assert stats["recent_predictions"][0]["timestamp"] and stats["drift"]["drift_detected"] is False


@pytest.mark.integration
def test_only_doubtful_new_scenes_are_captured(project):
    client.put("/api/live/d", json={"job_id": "a"})
    send()
    assert queue() == []  # off until an admin turns it on
    turn_on()
    Model.found = [detection(0.9)]
    send()
    Model.found = [detection(0.05)]
    send()
    Model.found = []
    send()
    assert queue() == []
    Model.found = [detection(0.9), detection(0.3), detection(0.05)]
    send()
    send(picture(quality=40))  # the same scene, compressed differently
    (item,) = queue()
    assert item["name"] == "dock.jpg" and item["source"] == "live"
    assert [d["confidence"] for d in item["low_confidence_detections"]] == [0.3]
    assert [d["confidence"] for d in item["high_confidence_detections"]] == [0.9]
    Model.found = [detection(0.9), detection(0.3), detection(0.3, bbox=(100, 60, 150, 110))]
    send()  # something new in front of the same background
    send(picture(1))
    assert len(queue()) == 3 == client.get("/api/live/d").json()["waiting"]
    assert len(files("captures")) == 3


@pytest.mark.integration
def test_capture_stops_at_the_limit(project, monkeypatch):
    monkeypatch.setattr(deployments, "MAX_WAITING", 1)
    turn_on()
    send()
    assert send(picture(1)).status_code == 200
    assert len(queue()) == 1


@pytest.mark.integration
def test_a_rotated_photo_is_read_and_stored_upright(project):
    exif = Image.Exif()
    exif[0x0112] = 6
    turn_on()
    send(picture(exif=exif))
    assert Model.asked[-1][1] == (120, 160)
    project.execute("SELECT width, height FROM captured_images")
    assert project.fetchall() == [(120, 160)]


@pytest.mark.integration
@pytest.mark.parametrize("to_correct, status", [(False, "annotated"), (True, "predicted")])
def test_an_approved_capture_becomes_a_labeled_project_image(project, to_correct, status):
    turn_on()
    send()
    (item,) = queue()
    body = {"dataset_id": "d", "image_ids": [item["image_id"]], "to_correct": to_correct}
    assert client.post("/api/active-learning/approve", json=body).json()["approved_count"] == 1
    assert client.post("/api/active-learning/approve", json=body).json()["approved_count"] == 0
    (image,) = DatasetService.get_dataset_images("d")
    assert image["original_name"] == "dock.jpg" and Path(f"datasets/d/images/{image['filename']}").is_file()
    project.execute("SELECT width, height, status, boxes FROM annotations")
    ((width, height, saved, boxes),) = project.fetchall()
    assert (width, height, saved) == (160, 120, status)
    assert {"x", "y", "width", "height", "class_id"} <= set(json.loads(boxes)[0]) and len(json.loads(boxes)) == 2
    assert queue() == [] and files("captures") == []
    send()  # the scene was reviewed, so it does not come back
    assert queue() == []


@pytest.mark.integration
def test_a_full_plan_leaves_the_capture_in_the_queue(project, monkeypatch):
    turn_on()
    send()
    (item,) = queue()
    free = plans.asdict(plans.PLANS["free"])
    monkeypatch.setitem(plans.PLANS, "free", plans.Plan(**{**free, "images": 0}))
    body = {"dataset_id": "d", "image_ids": [item["image_id"]]}
    assert client.post("/api/active-learning/approve", json=body).status_code == 402
    assert len(queue()) == 1 and len(files("captures")) == 1 and files("images") == []


@pytest.mark.integration
def test_rejecting_deletes_the_file(project):
    turn_on()
    send()
    (item,) = queue()
    client.post("/api/active-learning/reject", json={"dataset_id": "d", "image_ids": [item["image_id"]]})
    assert queue() == [] and files("captures") == []
    send()
    assert queue() == []


def scanned(cursor, image_id, detections, status=None):
    path = Path(f"datasets/d/images/{image_id}.jpg")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(picture())
    cursor.execute("INSERT INTO dataset_images(id,dataset_id,filename,original_name,path,split) "
                   "VALUES (%s,'d',%s,'n',%s,'val')", (image_id, path.name, str(path)))
    if status:
        cursor.execute("INSERT INTO annotations(id,dataset_id,image_id,image_name,width,height,boxes,status) "
                       "VALUES (%s,'d',%s,'n',160,120,'[]',%s)", (f"d_{image_id}", image_id, status))
    return {"image_id": image_id, "filename": path.name, "low_confidence_detections": detections}


@pytest.mark.integration
def test_approving_scanned_images(project):
    turn_on()
    send()
    active_learning._save_uncertain_batch("d", [
        scanned(project, "new", [detection(0.3)]), scanned(project, "mine", [detection(0.3)], "reviewed"),
        scanned(project, "blank", []),
    ])
    assert len(queue()) == 4  # a scan does not replace what the live model captured
    body = {"dataset_id": "d", "image_ids": ["new", "mine", "blank"]}
    result = client.post("/api/active-learning/approve", json=body).json()
    assert (result["approved_count"], result["already_labeled_count"], result["unlabeled_count"]) == (1, 1, 1)
    project.execute("SELECT image_id, width, height, split, status, JSON_LENGTH(boxes) FROM annotations ORDER BY image_id")
    assert project.fetchall() == [("mine", 160, 120, None, "reviewed", 0), ("new", 160, 120, "val", "annotated", 1)]
    assert client.delete("/api/active-learning/clear/d").status_code == 200
    assert [item["source"] for item in queue()] == ["live"]


@pytest.mark.integration
def test_a_live_model_cannot_be_deleted(project):
    client.put("/api/live/d", json={"job_id": "a"})
    assert client.delete("/api/training/job/a").status_code == 409
    client.put("/api/live/d", json={"job_id": "b"})
    assert client.delete("/api/training/job/a").status_code == 200
    assert client.get("/api/live/d").json()["previous_job_id"] is None


@pytest.mark.integration
def test_purge_removes_only_what_is_out_of_date(project, monkeypatch):
    turn_on()
    for shape in (0, 1, 2):
        send(picture(shape))
    newest, approved, old = queue()
    client.post("/api/active-learning/approve", json={"dataset_id": "d", "image_ids": [approved["image_id"]]})
    project.execute("UPDATE captured_images SET created_at = UTC_TIMESTAMP() - INTERVAL 31 DAY WHERE id <> %s",
                    (newest["image_id"],))
    monkeypatch.setattr(deployments, "KEEP_LOGS", 2)
    deployments.purge()
    assert files("captures") == [newest["filename"]] and files("images") == [approved["filename"]]
    project.execute("SELECT COUNT(*) FROM monitoring_logs")
    assert project.fetchone() == (2,)


@pytest.mark.integration
def test_bad_uploads(project):
    client.put("/api/live/d", json={"job_id": "a"})
    assert send(b"not an image").status_code == 400
    assert send(confidence=2).status_code == 422
