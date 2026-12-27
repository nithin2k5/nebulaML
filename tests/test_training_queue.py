"""Opt-in queue tests against a new schema on a disposable local server."""

import os
import uuid
from concurrent.futures import ThreadPoolExecutor

import mysql.connector
import pytest
from mysql.connector.pooling import MySQLConnectionPool

from app.db import session
from app.services import training_queue as queue
from app.services.database import TrainingJobService

pytestmark = pytest.mark.integration


@pytest.fixture
def mysql_queue(monkeypatch):
    socket = os.getenv("NEBULA_TEST_MYSQL_SOCKET")
    if not socket:
        pytest.skip("Set NEBULA_TEST_MYSQL_SOCKET to an isolated local MySQL test socket")
    db = "nebula_test_" + uuid.uuid4().hex
    options = {"unix_socket": socket, "user": "root"}
    with mysql.connector.connect(**options, autocommit=True) as conn, conn.cursor() as cursor:
        cursor.execute(f"CREATE DATABASE {db}")
        try:
            cursor.execute(f"USE {db}")
            pool = MySQLConnectionPool(pool_size=6, database=db, **options)
            monkeypatch.setattr(session, "_pool", pool)
            assert session.create_tables()
            assert session.create_tables()
            cursor.execute("INSERT INTO users(username, email, password_hash) VALUES ('x','x@test','-')")
            cursor.execute("INSERT INTO datasets(id,user_id,name,classes) VALUES ('d',1,'demo','[]')")
            yield cursor
        finally:
            cursor.execute(f"DROP DATABASE {db}")


def submit(job_id):
    return queue.enqueue(job_id, {
        "user_id": 1, "dataset_id": "d", "version_id": "v", "model_type": "yolo",
        "config": {"epochs": 1, "batch_size": 1, "model_name": "yolov8n.pt"},
    }, {"yaml": "data.yaml"})


def jobs(**kwargs):
    return TrainingJobService.load_all_jobs(queued=True, **kwargs)


def test_competing_workers_and_cancellation(mysql_queue, monkeypatch):
    monkeypatch.setattr(queue, "MAX_OUTSTANDING", 3)
    with ThreadPoolExecutor(4) as clients:
        assert sum(clients.map(submit, ("a", "b", "c", "d"))) == 3
        claims = [item for item in clients.map(queue.claim, (1, 2, 1, 2)) if item]
    assert len(claims) == 2
    first, second = [claim[0] for claim in claims]
    assert first != second
    pending, = set(jobs(active_only=True)) - {first, second}
    assert queue.cancel(pending)
    assert jobs(job_id=pending)[pending]["status"] == "cancelled"
    assert not queue.heartbeat(first)
    assert queue.cancel(first)
    assert queue.heartbeat(first)
    assert jobs(job_id=first)[first]["cancel_requested"]
    assert queue.save(first, {"status": "cancelled"})
    assert queue.save(second, {"status": "completed", "progress": 100, "results": {"current_epoch": 1}})
    assert jobs()[second]["current_epoch"] == 1
    assert not jobs(active_only=True)


def test_expired_worker_cannot_overwrite_failure(mysql_queue):
    assert submit("old")
    assert queue.claim(1)[0] == "old"
    mysql_queue.execute("UPDATE training_queue SET heartbeat = NOW() - INTERVAL 3 MINUTE")
    assert submit("next")
    assert queue.claim(1)[0] == "next"
    assert queue.heartbeat("old")
    assert not queue.save("old", {"status": "completed"})
    assert jobs()["old"]["status"] == "failed"


async def test_worker_dispatch_and_api_visibility(mysql_queue, monkeypatch, tmp_path):
    from types import SimpleNamespace

    from fastapi import BackgroundTasks

    from app import training_worker
    from app.api.v1.endpoints import training

    monkeypatch.setattr(training.settings, "training_queue", True)
    monkeypatch.setenv("WEB_CONCURRENCY", "2")
    training._assert_single_worker()
    monkeypatch.setattr(training.webhook_service, "emit", lambda *args: None)
    monkeypatch.setattr(training, "_JOB_WORKSPACE_ROOT", tmp_path)
    yaml = tmp_path / "data.yaml"
    yaml.write_text("names: []")
    owner = {"id": 1}

    def train(**kwargs):
        assert kwargs["device"] == "cpu"
        kwargs["on_train_epoch_end"](SimpleNamespace(epoch=0, epochs=2, metrics={"loss": 1}))
        assert training.job_snapshot(job_id="example")["example"]["progress"] == 50
        return {"epochs_completed": 2, "model_path": "best.pt"}

    monkeypatch.setattr(training, "create_trainer", lambda _: SimpleNamespace(train=train))
    tasks = BackgroundTasks()
    config = training.TrainingConfig(epochs=2, device="cpu")
    training._submit("example", {
        "user_id": 1, "dataset_id": "d", "model_type": "yolo", "config": config.model_dump(),
    }, {"yaml": str(yaml)}, tasks, config)
    assert not tasks.tasks
    assert (await training.get_training_status("example", owner))["status"] == "pending"
    assert not await training_worker.run_one(1, "cuda")
    assert await training_worker.run_one(1, "cpu")
    assert "example" not in training.training_jobs
    result = await training.get_training_status("example", owner)
    assert result["status"] == "completed"
    assert result["current_epoch"] == 2
    assert result["model_path"] == "best.pt"
    assert result["weights_version"] == 1
    assert not await training_worker.run_one(1)
