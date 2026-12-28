"""Email alerts: a training run ended, or a plan is nearly used up.

Alerts go to the account's own address and can be turned off in the profile.
They are sent from a small thread pool, never inline: a slow mail server must
not hold up an upload or a training slot, and a failed alert is only logged.
"""

import json
from concurrent.futures import ThreadPoolExecutor
from typing import Optional

from app.core.config import settings
from app.core.email import send_alert_email
from app.core.logging import logger
from app.db.session import db_cursor

_POOL = ThreadPoolExecutor(max_workers=2, thread_name_prefix="alert")

RESTARTED = "orphaned_on_restart"
RESOURCES = {
    "projects": "projects",
    "images": "images",
    "training_runs": "training runs this month",
}


def _page(path: str) -> str:
    return settings.frontend_url.rstrip("/") + path


def _run(send, *args) -> None:
    try:
        send(*args)
    except Exception:
        logger.exception("Could not prepare an email alert")


def _submit(send, *args) -> None:
    try:
        _POOL.submit(_run, send, *args)
    except RuntimeError:  # the process is shutting down
        logger.warning("Dropped an email alert during shutdown")


def training_ended(job_id: str) -> None:
    """Tell whoever started the run that it completed or failed.

    Call after the outcome is saved: the email is written from the stored row.
    """
    _submit(_send_training_ended, job_id)


def plan_nearly_used(usage) -> None:
    """Send the alert that `plans.claim_alert` returned, if it returned one."""
    if usage is not None:
        _submit(_send_plan_nearly_used, usage)


def _score(cursor, results: dict) -> Optional[tuple]:
    metrics = results.get("metrics") or {}
    for key, name in (("map50", "mAP50"), ("accuracy", "Text accuracy")):
        if metrics.get(key) is None:
            continue
        cursor.execute("SELECT augmentations FROM dataset_versions WHERE id = %s", (results.get("version_id"),))
        version = cursor.fetchone()
        flags = json.loads(version["augmentations"] or "{}") if version else {}
        # With no validation images a run is scored on what it trained on.
        borrowed = flags.get("_val_is_train") or (key == "accuracy" and flags.get("_ocr_val_is_train"))
        return name + (" on training images" if borrowed else ""), f"{float(metrics[key]):.1%}"
    return None


def _send_training_ended(job_id: str) -> None:
    with db_cursor(dictionary=True) as cursor:
        cursor.execute("""
            SELECT j.status, j.model_name, j.results, j.error_message, j.dataset_id,
                   d.name AS project, u.email
            FROM training_jobs j JOIN users u ON u.id = j.user_id
            LEFT JOIN datasets d ON d.id = j.dataset_id
            WHERE j.id = %s AND u.email_alerts
        """, (job_id,))
        job = cursor.fetchone()
        if not job or job["status"] not in ("completed", "failed"):
            return
        results = json.loads(job["results"] or "{}")
        score = _score(cursor, results) if job["status"] == "completed" else None

    project = job["project"] or "a deleted project"
    facts = [("Project", project), ("Model", job["model_name"])]
    if job["status"] == "completed":
        heading, text = "Training finished", "Your model is ready to test, evaluate and deploy."
        if results.get("current_epoch"):
            facts.append(("Epochs", str(results["current_epoch"])))
        if score:
            facts.append(score)
    else:
        heading = "Training failed"
        error = " ".join((job["error_message"] or "").split())
        if error == RESTARTED:
            error = "The server restarted while this run was in progress."
        text = error[:300] or "The run stopped before it finished."
    path = f"/project/{job['dataset_id']}?tab=versions" if job["dataset_id"] else "/dashboard?tab=training"
    send_alert_email(job["email"], f"{heading}: {project}", heading, text, facts,
                     "View the run", _page(path), _page("/dashboard?tab=profile"))


def _send_plan_nearly_used(usage) -> None:
    with db_cursor(dictionary=True) as cursor:
        cursor.execute("SELECT email FROM users WHERE id = %s AND email_alerts", (usage.owner_id,))
        user = cursor.fetchone()
    if not user:
        return
    what, full = RESOURCES[usage.resource], usage.used >= usage.limit
    heading = f"You have used {'all' if full else f'{usage.used * 100 // usage.limit}%'} of your {what}"
    text = (
        f"The {usage.plan.name} plan includes {usage.limit:,} {what}. "
        + ("You cannot add more" if full else "Once they are used, you cannot add more")
        + (" until the 1st (UTC)" if usage.resource == "training_runs" else " until you remove some")
        + " or move to a larger plan. Everything you have stays as it is."
    )
    send_alert_email(user["email"], heading, heading, text,
                     [("Plan", usage.plan.name), ("Used", f"{usage.used:,} of {usage.limit:,}")],
                     "Compare plans", _page("/pricing"), _page("/dashboard?tab=profile"))
