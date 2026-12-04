"""Training job rows keep what the rest of the app reads back from them.

The owner column was never written, so after a restart every job reloaded as
admin-only and the models endpoints hid each user's own trained models. And a
completed job's persisted results dropped its version_id, because the extended
fields were packed with setdefault and the trainer's results already existed.
"""

import json
from datetime import datetime

from app.api.v1.endpoints import training
from app.services import database as db


class _Cursor:
    def __init__(self, conn):
        self.conn = conn

    def execute(self, sql, params=None):
        self.conn.queries.append((" ".join(sql.split()), params))

    def fetchall(self):
        return self.conn.rows

    def close(self):
        pass


class _Conn:
    def __init__(self, rows=None):
        self.queries = []
        self.rows = rows or []

    def cursor(self, dictionary=False):
        return _Cursor(self)

    def commit(self):
        pass

    def close(self):
        pass


def test_upsert_writes_the_owner(monkeypatch):
    conn = _Conn()
    monkeypatch.setattr(db, "get_db_connection", lambda: conn)
    db.TrainingJobService.upsert_job("j1", {"user_id": 7, "config": {"model_name": "yolov8n.pt"}})
    sql, params = conn.queries[0]
    assert "user_id" in sql.split("VALUES")[0]
    assert params[0] == "j1" and params[1] == 7


def test_load_restores_the_owner(monkeypatch):
    conn = _Conn(rows=[{
        "id": "j1", "user_id": 7, "dataset_id": "d", "model_name": "m",
        "status": "completed", "progress": 100, "epochs": 1, "batch_size": 1,
        "config": "{}", "results": json.dumps({"version_id": "v1"}),
        "error_message": None, "created_at": datetime(2026, 1, 1),
    }])
    monkeypatch.setattr(db, "get_db_connection", lambda: conn)
    jobs = db.TrainingJobService.load_all_jobs()
    assert jobs["j1"]["user_id"] == 7
    assert jobs["j1"]["version_id"] == "v1"


def test_completed_job_keeps_version_id_in_results(monkeypatch):
    captured = {}
    monkeypatch.setattr(
        training.TrainingJobService, "upsert_job",
        staticmethod(lambda jid, data: captured.update(data)),
    )
    monkeypatch.setitem(training.training_jobs, "j2", {
        "status": "completed", "version_id": "v9", "current_epoch": 12,
        "results": {"model_path": "best.pt", "epochs_completed": 12},
    })
    training._persist_job("j2")
    assert captured["results"]["version_id"] == "v9"
    assert captured["results"]["current_epoch"] == 12
    assert captured["results"]["epochs_completed"] == 12
