"""Dedicated worker for the opt-in MySQL training queue."""

import argparse
import asyncio
import logging
import threading

from app.api.v1.endpoints import training
from app.core.access import require_role
from app.core.config import settings
from app.core.license_policy import require_model_allowed
from app.services import notifications
from app.services import training_queue as queue
from app.services.database import DatasetService

logger = logging.getLogger(__name__)


def _monitor(job_id, job, stop):
    # Separate from the training event loop so a blocking model initialization
    # or version freeze cannot starve cancellation and lease renewal.
    while not stop.wait(2):
        try:
            if queue.heartbeat(job_id):
                job["cancel_requested"] = True
                return
        except Exception:
            logger.exception("Lost database contact during training")
            job["cancel_requested"] = True
            return


async def run_one(slot, device=None):
    claim = queue.claim(slot, device)
    if not claim:
        return False
    job_id, task = claim
    stop = threading.Event()
    monitor = None
    try:
        job = training.job_snapshot(job_id=job_id)[job_id]
        training.training_jobs[job_id] = job
        monitor = threading.Thread(target=_monitor, args=(job_id, job, stop), daemon=True)
        monitor.start()
        if job["cancel_requested"]:
            queue.save(job_id, {**job, "status": "cancelled"})
            return True
        dataset_id = job["dataset_id"]
        dataset = DatasetService.get_metadata(dataset_id) if dataset_id else None
        if not dataset:
            raise RuntimeError("Project no longer available")
        require_role(dataset_id, job["user_id"], dataset["user_id"], "admin")
        config = training.TrainingConfig(**job["config"])
        require_model_allowed(dataset_id, config.model_name)
        if device:
            config.device = device
        if "new_count" in task:
            await training.run_auto_retrain(job_id, dataset_id, config, task["new_count"])
        else:
            yaml = task["yaml"]
            if task.get("classes"):
                from utils.dataset_utils import create_filtered_dataset

                yaml = await asyncio.to_thread(
                    create_filtered_dataset, original_yaml_path=yaml,
                    target_dir=str(training._JOB_WORKSPACE_ROOT / job_id / "filtered"),
                    selected_classes=task["classes"],
                )
                job["filtered_classes"] = task["classes"]
            await training.run_training(job_id, yaml, config)
    except Exception as exc:
        logger.exception("Could not execute training job %s", job_id)
        if queue.save(job_id, {"status": "failed", "error": str(exc)}):
            notifications.training_ended(job_id)
    finally:
        stop.set()
        if monitor:
            monitor.join(timeout=3)
        training.training_jobs.pop(job_id, None)
        training._cleanup_job_workspace(job_id)
    return True


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--slot", type=int, choices=range(1, queue.MAX_SLOTS + 1), required=True)
    parser.add_argument("--device", choices=("cpu", "cuda", "mps"))
    args = parser.parse_args()
    if not settings.training_queue:
        parser.error("Set TRAINING_QUEUE=true for both the API and worker")
    while True:
        try:
            if not await run_one(args.slot, args.device):
                await asyncio.sleep(2)
        except Exception:
            logger.exception("Queue unavailable, retrying")
            await asyncio.sleep(5)


if __name__ == "__main__":
    asyncio.run(main())
