"""MySQL-backed training dispatch. Each slot runs one job in a separate process."""

import json

from app.db.session import db_cursor
from app.services import notifications

MAX_SLOTS = 2
MAX_OUTSTANDING = 64


def _serialize(cursor):
    # One short transaction per submission/claim. Avoid racing on an empty
    # queue or depending on the isolation level for a gap lock.
    cursor.execute("SELECT id FROM training_dispatch WHERE id = 1 FOR UPDATE")
    if not cursor.fetchone():
        raise RuntimeError("Training queue has not been initialized")


def enqueue(job_id, job, task):
    """Publish a job and the private work description in one commit."""
    config = job["config"]
    with db_cursor(commit=True) as cursor:
        _serialize(cursor)
        cursor.execute("SELECT COUNT(*) FROM training_queue")
        if cursor.fetchone()[0] >= MAX_OUTSTANDING:
            return False
        cursor.execute("""
            INSERT INTO training_jobs
                (id, user_id, dataset_id, model_name, epochs, batch_size, config, results)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
        """, (
            job_id, job["user_id"], job["dataset_id"], config["model_name"],
            config["epochs"], config["batch_size"], json.dumps(config),
            json.dumps({"version_id": job.get("version_id"), "model_type": job["model_type"],
                        "auto_retrain": job.get("auto_retrain", False)}),
        ))
        cursor.execute("INSERT INTO training_queue (job_id, task) VALUES (%s, %s)",
                       (job_id, json.dumps(task)))
    return True


def claim(slot, device=None):
    """Recover lost slots, then take the oldest compatible job.

    Never replay a partly trained run into the same output directory. Removing
    its queue row fences a stalled worker from publishing any further updates.
    """
    if slot not in range(1, MAX_SLOTS + 1):
        raise ValueError("Invalid worker slot")
    expired = []
    job = _claim(slot, device, expired)
    for job_id in expired:
        notifications.training_ended(job_id)
    return job


def _claim(slot, device, expired):
    with db_cursor(commit=True) as cursor:
        _serialize(cursor)
        cursor.execute("""
            SELECT job_id FROM training_queue WHERE slot IS NOT NULL
            AND heartbeat < NOW(6) - INTERVAL 2 MINUTE FOR UPDATE
        """)
        for job_id, in cursor.fetchall():
            cursor.execute("""
                UPDATE training_jobs SET status='failed', error_message='Worker heartbeat expired'
                WHERE id=%s
            """, (job_id,))
            cursor.execute("DELETE FROM training_queue WHERE job_id=%s", (job_id,))
            expired.append(job_id)
        cursor.execute("SELECT 1 FROM training_queue WHERE slot=%s FOR UPDATE", (slot,))
        if cursor.fetchone():
            return None
        cursor.execute("""
            SELECT q.job_id, q.task FROM training_queue q JOIN training_jobs j ON j.id=q.job_id
            WHERE q.slot IS NULL AND (
                %s IS NULL OR COALESCE(JSON_UNQUOTE(JSON_EXTRACT(j.config, '$.device')), 'null')
                    IN ('null', '', %s)
            )
            ORDER BY q.queued_at, q.job_id LIMIT 1 FOR UPDATE
        """, (device, device))
        row = cursor.fetchone()
        if not row:
            return None
        job_id, task = row
        cursor.execute("UPDATE training_queue SET slot=%s, heartbeat=NOW(6) WHERE job_id=%s",
                       (slot, job_id))
        cursor.execute("UPDATE training_jobs SET status='running' WHERE id=%s", (job_id,))
        return job_id, json.loads(task)


def heartbeat(job_id):
    """Return True when the trainer should stop, including loss of ownership."""
    with db_cursor(commit=True) as cursor:
        cursor.execute("UPDATE training_queue SET heartbeat=NOW(6) WHERE job_id=%s AND slot IS NOT NULL",
                       (job_id,))
        cursor.execute("SELECT cancel_requested FROM training_queue WHERE job_id=%s AND slot IS NOT NULL",
                       (job_id,))
        row = cursor.fetchone()
        return not row or bool(row[0])


def cancel(job_id):
    with db_cursor(commit=True) as cursor:
        cursor.execute("SELECT slot FROM training_queue WHERE job_id=%s FOR UPDATE", (job_id,))
        row = cursor.fetchone()
        if not row:
            return False
        if row[0] is None:
            cursor.execute("UPDATE training_jobs SET status='cancelled' WHERE id=%s", (job_id,))
            cursor.execute("DELETE FROM training_queue WHERE job_id=%s", (job_id,))
        else:
            cursor.execute("UPDATE training_queue SET cancel_requested=TRUE WHERE job_id=%s", (job_id,))
        return True


def save(job_id, job):
    """Write progress or atomically finish a claimed job and release its slot."""
    with db_cursor(commit=True) as cursor:
        cursor.execute("SELECT slot FROM training_queue WHERE job_id=%s FOR UPDATE", (job_id,))
        row = cursor.fetchone()
        if not row or row[0] is None:
            return False
        cursor.execute("""
            UPDATE training_jobs SET status=%s, progress=%s, results=%s, error_message=%s
            WHERE id=%s
        """, (job["status"], int(job.get("progress", 0)),
              json.dumps(job.get("results", {}), default=str), job.get("error"), job_id))
        if job["status"] in ("completed", "cancelled", "failed"):
            cursor.execute("DELETE FROM training_queue WHERE job_id=%s", (job_id,))
        return True
