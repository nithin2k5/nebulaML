"""Email alerts: who gets one, when, and what it says."""

import json

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import auth, training
from app.core import email as mail
from app.core import plans
from app.services import notifications, training_queue
from app.services.database import DatasetService, TrainingJobService

FACTS = [("Project", "<b>Cars</b>")]


class Server:
    sent = []

    def __init__(self, host, port, timeout):
        assert timeout  # a hung mail server must not hold the thread forever

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def starttls(self):
        pass

    def send_message(self, message):
        self.sent.append(message)


def send(**changes):
    return mail.send_alert_email(**{
        "to_email": "a@test", "subject": "Training finished: Cars", "heading": "Training finished",
        "text": "Ready.", "facts": FACTS, "link_label": "View the run", "link": "https://x.test/p?a=1&b=2",
        "settings_link": "https://x.test/profile", **changes})


def test_the_email_has_a_text_part_and_escaped_html(monkeypatch):
    monkeypatch.setattr(mail, "SMTP_HOST", "smtp.test")
    monkeypatch.setattr(mail, "SMTP_USERNAME", "")
    monkeypatch.setattr(mail.smtplib, "SMTP", Server)
    monkeypatch.setattr(Server, "sent", [])
    assert send(subject="Training finished: Cars\r\nBcc: other@test")
    (message,) = Server.sent
    assert message["Bcc"] is None and "\n" not in message["Subject"]
    plain, body = (part.get_payload(decode=True).decode() for part in message.get_payload())
    assert "https://x.test/p?a=1&b=2" in plain and "https://x.test/profile" in plain
    assert "&lt;b&gt;Cars&lt;/b&gt;" in body and "<b>Cars" not in body


def test_a_mail_failure_is_reported_not_raised(monkeypatch):
    def refuse(*args, **kwargs):
        raise OSError("no route")

    monkeypatch.setattr(mail, "SMTP_HOST", "smtp.test")
    monkeypatch.setattr(mail.smtplib, "SMTP", refuse)
    assert send() is False


def test_an_alert_that_cannot_be_prepared_is_only_logged():
    def explode():
        raise RuntimeError("database gone")

    notifications._run(explode)


# ── Against MySQL ────────────────────────────────────────────────────────────

@pytest.fixture
def outbox(monkeypatch):
    sent = []
    monkeypatch.setattr(notifications, "send_alert_email",
                        lambda to, subject, heading, text, facts, label, link, settings: sent.append(
                            {"to": to, "subject": subject, "text": text, "facts": dict(facts), "link": link}))
    return sent


def deliver(alerts):
    for send_alert, *args in alerts:
        send_alert(*args)
    alerts.clear()


def store(job_id="j", **changes):
    assert TrainingJobService.upsert_job(job_id, {
        "user_id": 1, "dataset_id": "d", "status": "completed", "config": {"model_name": "yolov8n.pt"},
        "results": {"metrics": {"map50": 0.8129}, "current_epoch": 12}, **changes})


@pytest.mark.integration
def test_a_finished_run_reports_its_score(isolated_mysql, outbox):
    store()
    notifications._send_training_ended("j")
    (email,) = outbox
    assert email["to"] == "x@test" and email["subject"] == "Training finished: demo"
    assert email["facts"] == {"Project": "demo", "Model": "yolov8n.pt", "Epochs": "12", "mAP50": "81.3%"}
    assert email["link"].endswith("/project/d?tab=versions")


@pytest.mark.integration
def test_a_score_on_training_images_says_so(isolated_mysql, outbox):
    isolated_mysql.execute("INSERT INTO dataset_versions(id,dataset_id,version_number,name,augmentations) "
                           "VALUES ('v','d',1,'v',%s)", (json.dumps({"_val_is_train": True}),))
    store(results={"metrics": {"map50": 0.9}, "version_id": "v"})
    notifications._send_training_ended("j")
    assert outbox[0]["facts"]["mAP50 on training images"] == "90.0%"


@pytest.mark.integration
@pytest.mark.parametrize("error, text", [
    ("Out of\n memory", "Out of memory"),
    (notifications.RESTARTED, "The server restarted while this run was in progress."),
    (None, "The run stopped before it finished."),
])
def test_a_failed_run_says_why(isolated_mysql, outbox, error, text):
    store(status="failed", error=error)
    notifications._send_training_ended("j")
    assert outbox[0]["subject"] == "Training failed: demo" and outbox[0]["text"] == text


@pytest.mark.integration
def test_no_email_for_a_cancelled_run_or_an_account_that_opted_out(isolated_mysql, outbox):
    store("a", status="cancelled")
    store("b")
    auth.set_email_alerts(auth.EmailAlertsRequest(enabled=False), {"id": 1})
    for job_id in ("a", "b", "missing"):
        notifications._send_training_ended(job_id)
    notifications._send_plan_nearly_used(plans.Usage(1, plans.PLANS["free"], "images", 900))
    assert outbox == []


@pytest.mark.integration
async def test_a_run_that_fails_queues_one_alert(isolated_mysql, alerts, outbox, monkeypatch):
    monkeypatch.setattr(training.webhook_service, "emit", lambda *args: None)
    config = training.TrainingConfig(epochs=1)
    monkeypatch.setattr(training, "training_jobs", {"j": {
        "user_id": 1, "dataset_id": "d", "status": "pending", "config": config.model_dump()}})
    await training.run_training("j", "missing.yaml", config)
    deliver(alerts)
    (email,) = outbox
    assert email["subject"] == "Training failed: demo" and "missing.yaml" in email["text"]


async def test_a_run_that_was_stopped_queues_nothing(alerts, monkeypatch):
    config = training.TrainingConfig(epochs=1)
    monkeypatch.setattr(training, "_persist_job", lambda job_id: None)
    monkeypatch.setattr(training, "training_jobs", {"j": {"user_id": 1, "status": "pending", "cancel_requested": True}})
    await training.run_training("j", "missing.yaml", config)
    assert training.training_jobs["j"]["status"] == "cancelled" and alerts == []


@pytest.mark.integration
def test_a_worker_that_dies_is_reported(isolated_mysql, alerts, outbox):
    training_queue.enqueue("j", {
        "user_id": 1, "dataset_id": "d", "model_type": "yolo",
        "config": {"epochs": 1, "batch_size": 1, "model_name": "yolov8n.pt"}}, {"yaml": "x"})
    assert training_queue.claim(1)[0] == "j"
    isolated_mysql.execute("UPDATE training_queue SET heartbeat = NOW(6) - INTERVAL 5 MINUTE")
    assert training_queue.claim(1) is None
    deliver(alerts)
    assert [email["subject"] for email in outbox] == ["Training failed: demo"]


@pytest.mark.integration
def test_plan_alerts_go_out_once_a_month_for_each_limit(isolated_mysql, alerts, outbox, monkeypatch):
    free = plans.asdict(plans.PLANS["free"])
    monkeypatch.setitem(plans.PLANS, "free", plans.Plan(**{**free, "images": 10, "training_runs": 5}))

    def add(count, start):
        DatasetService.insert_images("d", [
            {"id": f"i{start + n}", "filename": "a", "original_name": "a", "path": "a"} for n in range(count)])
        deliver(alerts)

    add(7, 0)
    assert outbox == []
    add(1, 7)
    add(1, 8)
    assert [email["subject"] for email in outbox] == ["You have used 80% of your images"]
    assert outbox[0]["facts"] == {"Plan": "Free", "Used": "8 of 10"}

    for _ in range(5):
        plans.reserve_training_run(1)
    deliver(alerts)
    assert outbox[-1]["subject"] == "You have used 80% of your training runs this month" and len(outbox) == 2

    for name in ("two", "three"):  # the fixture owns the first of three
        DatasetService.create_dataset(name, name, [], "", 1)
    deliver(alerts)
    assert outbox[-1]["subject"] == "You have used all of your projects" and len(outbox) == 3

    monkeypatch.setattr(plans, "current_period", lambda: "2999-01")
    add(1, 9)
    assert outbox[-1]["subject"] == "You have used all of your images" and len(outbox) == 4


@pytest.mark.integration
def test_a_refused_addition_sends_nothing(isolated_mysql, alerts, monkeypatch):
    free = plans.asdict(plans.PLANS["free"])
    monkeypatch.setitem(plans.PLANS, "free", plans.Plan(**{**free, "projects": 1}))
    with pytest.raises(HTTPException):
        DatasetService.create_dataset("two", "two", [], "", 1)
    assert alerts == []
