import asyncio
import json
import logging
import os
import shutil
import tempfile
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, Form, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, validator

from app.api.v1.endpoints.auth import get_current_user
from app.core import plans
from app.core.config import settings
from app.core.license_policy import project_policy, require_model_allowed
from app.services import notifications, training_queue, upgrades
from app.services import webhooks as webhook_service

# Import trainer
from app.services.base_trainer import TrainingCancelledException, find_confusion_matrix
from app.services.database import (
    AutoRetrainConfigService,
    DatasetService,
    DatasetVersionService,
    TrainingJobService,
)
from app.services.dataset_analyzer import DatasetAnalyzer
from app.services.model_registry import (
    get_allowed_model_keys,
    get_backend,
    get_registry_for_api,
    get_task,
    model_availability,
)
from app.services.trainer_factory import create_trainer
from app.services.versioning import VersioningEngine

router = APIRouter()
logger = logging.getLogger(__name__)

_SERVER_ROOT = Path(__file__).resolve().parents[4]  # …/server/
_RUNS_BASE = (_SERVER_ROOT / "runs" / "detect").resolve()

MAX_CONCURRENT_JOBS = training_queue.MAX_SLOTS


# Only the default in-process backend depends on one API process.
def _assert_single_worker() -> None:
    workers = os.environ.get("WEB_CONCURRENCY") or os.environ.get("UVICORN_WORKERS")
    try:
        count = int(workers) if workers else 1
    except ValueError:
        return
    if count > 1 and not settings.training_queue:
        raise RuntimeError(
            f"NebulaML is configured for {count} workers, but training job state "
            "is per-process: the concurrency limit, cancellation and status polling "
            "all break across workers. Run a single worker, or move job state to the "
            "database before scaling out."
        )


_assert_single_worker()

training_jobs: Dict[str, Dict[str, Any]] = {}
_jobs_loaded = False

def _ensure_jobs_loaded():
    global _jobs_loaded
    if settings.training_queue:
        return
    if not _jobs_loaded:
        try:
            persisted = TrainingJobService.load_all_jobs()
            # On startup, reconcile: any job marked running in the DB gets marked failed: orphaned_on_restart.
            # (In a multi-process setup, we would check if the PID is still alive here.)
            for jid, jdata in persisted.items():
                if jdata.get("status") in ("running", "pending"):
                    jdata["status"] = "failed"
                    jdata["error"] = notifications.RESTARTED
                    try:
                        if TrainingJobService.upsert_job(jid, jdata):
                            notifications.training_ended(jid)
                    except Exception:
                        pass
            training_jobs.update(persisted)
            _jobs_loaded = True
            logger.info(f"Loaded {len(persisted)} training jobs from DB")
        except Exception as e:
            logger.warning(f"Could not load jobs from DB: {e}")
            _jobs_loaded = True

def job_snapshot(**filters):
    """Query only the requested rows in worker mode. Local jobs stay in memory."""
    if settings.training_queue:
        return TrainingJobService.load_all_jobs(queued=True, **filters)
    _ensure_jobs_loaded()
    return training_jobs


def _submit(job_id, job, task, background_tasks, config, owner_id):
    plans.reserve_training_run(owner_id)
    if settings.training_queue:
        try:
            queued = training_queue.enqueue(job_id, job, task)
        except Exception:
            plans.release_training_run(owner_id)
            raise
        if not queued:
            plans.release_training_run(owner_id)
            raise HTTPException(status_code=429, detail="Training queue is full")
    else:
        training_jobs[job_id] = job
        _persist_job(job_id)
        background_tasks.add_task(run_training, job_id, task["yaml"], config)


def _persist_job(job_id: str):
    """Persist full job state to DB — includes extended fields beyond the base schema."""
    try:
        job = training_jobs[job_id]
        # Build an enriched data dict so the DB load can restore all runtime fields
        enriched = dict(job)
        # Pack extended fields into the results JSON blob. This used to be a
        # setdefault, so once a completed job carried the trainer's own
        # `results` the extended fields were skipped — a finished run
        # reloaded after a restart without its version_id or epoch count.
        enriched["results"] = {
            **(job.get("results") or {}),
            "metrics": job.get("metrics", {}),
            "model_path": job.get("model_path", ""),
            "per_class_metrics": job.get("per_class_metrics", []),
            "confusion_matrix_path": job.get("confusion_matrix_path"),
            "current_epoch": job.get("current_epoch", 0),
            "version_id": job.get("version_id"),
        }
        if settings.training_queue:
            for key in ("device_used", "weights_version", "model_type", "auto_retrain",
                        "completed_at", "cancelled_at", "failed_at", "filtered_classes"):
                if key in job:
                    enriched["results"][key] = job[key]
            if not training_queue.save(job_id, enriched):
                job["cancel_requested"] = True
                raise RuntimeError("Training slot no longer held")
        else:
            TrainingJobService.upsert_job(job_id, enriched)
    except Exception as e:
        if settings.training_queue:
            raise
        logger.warning(f"Could not persist job {job_id}: {e}")


def _assert_capacity():
    """Reject the request if the training queue is full.

    Counts pending as well as running: a job sits in 'pending' between
    registration and the background task picking it up, so counting only
    'running' lets concurrent requests slip past the limit.
    """
    if settings.training_queue:
        return  # enqueue checks the backlog atomically with insertion
    active = sum(1 for j in training_jobs.values() if j.get("status") in ("running", "pending"))
    if active >= MAX_CONCURRENT_JOBS:
        raise HTTPException(
            status_code=429,
            detail=f"Too many training jobs in progress ({active}/{MAX_CONCURRENT_JOBS}). "
                   "Wait for one to finish before starting another."
        )


_JOB_WORKSPACE_ROOT = Path(tempfile.gettempdir()) / "yolo_training"


def _cleanup_job_workspace(job_id: str) -> None:
    """Remove the scratch directory a training job staged its inputs in."""
    workspace = _JOB_WORKSPACE_ROOT / job_id
    try:
        if workspace.exists():
            shutil.rmtree(workspace, ignore_errors=True)
    except OSError as e:
        # Never let cleanup failure change the outcome of a finished run.
        logger.warning(f"Could not clean up workspace for job {job_id}: {e}")


def _job_owner_ok(
    job: Dict[str, Any],
    current_user: dict,
    minimum: str = "viewer",
    _role_cache: Optional[Dict[str, Optional[str]]] = None,
) -> bool:
    """Whether the caller may see (or, with minimum="admin", manage) this job.

    The creator always may. Otherwise the caller needs *minimum* role on the
    project the job trained on: a run used to be visible to its creator alone,
    so an admin's training was invisible to the rest of the team, and an
    auto-retrain run belonged to whichever annotator's save happened to fire
    it. A job tied to no project, and with no owner, stays admin-only rather
    than visible to everybody.
    """
    from app.core.access import dataset_role, role_at_least

    uid = job.get("user_id")
    if uid is not None and uid == current_user.get("id"):
        return True
    if uid is None and current_user.get("role") == "admin":
        return True
    dataset_id = job.get("dataset_id")
    if not dataset_id:
        return False
    if _role_cache is not None and dataset_id in _role_cache:
        role = _role_cache[dataset_id]
    else:
        role = dataset_role(dataset_id, current_user["id"])
        if _role_cache is not None:
            _role_cache[dataset_id] = role
    return role_at_least(role, minimum)


def _get_owned_job(job_id: str, current_user: dict, minimum: str = "viewer") -> Dict[str, Any]:
    """Fetch a job the caller is allowed to see, or raise 404/403.

    Also loads persisted jobs first, so a job started before the last restart is
    still addressable.
    """
    job = job_snapshot(job_id=job_id).get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    if not _job_owner_ok(job, current_user, minimum):
        raise HTTPException(status_code=403, detail="Not authorized to access this job")
    return job


def _require_dataset_role(dataset_id: str, current_user: dict, minimum: str) -> dict:
    """404 for an unknown dataset, 403 below *minimum* role. Returns the dataset."""
    from app.core.access import require_role
    dataset = DatasetService.get_metadata(dataset_id)
    if not dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")
    require_role(dataset_id, current_user["id"], dataset["user_id"], minimum)
    return dataset


ALLOWED_MODELS = get_allowed_model_keys()

ALLOWED_OPTIMIZERS = {"auto", "SGD", "Adam", "AdamW", "NAdam", "RAdam", "RMSProp"}


class TrainingConfig(BaseModel):
    epochs: int = Field(default=100, ge=1, le=1000, description="Number of training epochs (1-1000)")
    batch_size: int = Field(default=16, ge=-1, le=128, description="Batch size (1-128), or -1 to size it automatically from available memory")
    img_size: int = Field(default=640, ge=320, le=1280, description="Image size (320-1280)")
    model_name: str = Field(default="yolov8n.pt", description="Base model name (yolov8, yolov9, yolov10, yolo11)")
    learning_rate: Optional[float] = Field(default=None, ge=0.00001, le=1.0, description="Initial learning rate (lr0)")
    patience: Optional[int] = Field(default=50, ge=1, le=200, description="Early stopping patience")
    device: Optional[str] = Field(default=None, description="Device (cpu, cuda, mps, or None for auto)")
    strict_epochs: bool = Field(default=False, description="If True, enforce exact epoch count (disable early stopping)")
    augmentations: Optional[Dict[str, Any]] = Field(default=None, description="Data augmentation parameters")
    preset: Optional[str] = Field(default=None, description="Preset name: fast, balanced, accurate")

    # Reproducibility
    seed: int = Field(default=0, ge=0, le=2_147_483_647, description="Random seed; the same seed and config reproduces a run")
    deterministic: bool = Field(default=True, description="Force deterministic algorithms. Slower, but makes runs exactly repeatable")

    # Optimisation schedule
    optimizer: str = Field(default="auto", description=f"One of {sorted(ALLOWED_OPTIMIZERS)}")
    lr_final: Optional[float] = Field(default=None, ge=0.0001, le=1.0, description="Final LR as a fraction of the initial LR (lrf)")
    weight_decay: Optional[float] = Field(default=None, ge=0.0, le=0.1, description="Optimizer weight decay")
    warmup_epochs: Optional[float] = Field(default=None, ge=0.0, le=20.0, description="Epochs of LR warmup before the main schedule")
    cos_lr: bool = Field(default=False, description="Use a cosine LR schedule instead of linear decay")

    # Throughput / memory
    workers: Optional[int] = Field(default=None, ge=0, le=16, description="Dataloader worker processes")
    cache: bool = Field(default=False, description="Cache images in RAM. Much faster per epoch on small datasets")
    amp: bool = Field(default=True, description="Mixed precision training")

    # Fine-tuning behaviour
    freeze: Optional[int] = Field(default=None, ge=0, le=24, description="Freeze the first N layers; useful for small datasets")
    dropout: Optional[float] = Field(default=None, ge=0.0, le=0.9, description="Dropout regularisation")
    close_mosaic: int = Field(default=10, ge=0, le=100, description="Disable mosaic augmentation for the final N epochs so the model settles on real images")
    save_period: int = Field(default=10, ge=-1, le=100, description="Checkpoint every N epochs (-1 disables), so an interrupted run can resume")

    @validator('model_name')
    def validate_model_name(cls, v):
        if v not in ALLOWED_MODELS:
            raise ValueError(f"Unsupported model '{v}'. Allowed: {sorted(ALLOWED_MODELS)}")
        # Refused here rather than minutes into the run, after the job has
        # taken one of the two training slots.
        available, reason = model_availability(v)
        if not available:
            raise ValueError(f"{v} cannot be trained on this server: {reason}")
        return v

    @validator('optimizer')
    def validate_optimizer(cls, v):
        if v not in ALLOWED_OPTIMIZERS:
            raise ValueError(f"Unsupported optimizer '{v}'. Allowed: {sorted(ALLOWED_OPTIMIZERS)}")
        return v

    @validator('batch_size')
    def validate_batch_size(cls, v):
        # -1 means AutoBatch; anything else below 1 is meaningless.
        if v < 1 and v != -1:
            raise ValueError("Batch size must be at least 1, or -1 for automatic sizing")
        return v

    def apply_preset(self):
        """Apply a named preset, overriding defaults but not user-set values."""
        presets = {
            "fast": {"epochs": 25, "batch_size": 32, "img_size": 416, "model_name": "yolov8n.pt", "patience": 10, "learning_rate": 0.01},
            "balanced": {"epochs": 100, "batch_size": 16, "img_size": 640, "model_name": "yolov8s.pt", "patience": 50, "learning_rate": 0.01},
            "accurate": {"epochs": 300, "batch_size": 8, "img_size": 1024, "model_name": "yolov8m.pt", "patience": 80, "learning_rate": 0.001},
            "rtdetr_balanced": {
                "model_name": "rtdetr-r50",
                "epochs": 50,
                "batch_size": 4,
                "img_size": 640,
                "learning_rate": 0.00005,
                "patience": 20,
                "description": "RT-DETR balanced (Apache 2.0)"
            },
            "torchvision_fast": {
                "model_name": "fasterrcnn-mobilenet",
                "epochs": 30,
                "batch_size": 8,
                "img_size": 800,
                "learning_rate": 0.005,
                "patience": 15,
                "description": "Faster R-CNN MobileNet — fast (BSD)"
            },
        }
        if self.preset and self.preset in presets:
            p = presets[self.preset]
            set_fields = getattr(self, "__fields_set__", set())
            for k, v in p.items():
                if k not in set_fields:
                    setattr(self, k, v)
        return self

class DatasetTrainingRequest(BaseModel):
    dataset_id: str
    version_id: str
    config: TrainingConfig
    classes: Optional[List[str]] = None  # Optional list of class names to filter

class GenerateVersionRequest(BaseModel):
    dataset_id: str
    name: str = "Version 1"
    preprocessing: Dict[str, Any] = {}
    augmentations: Dict[str, Any] = {}
    force: bool = False
    # "detect" writes box labels, "segment" writes polygon labels, "ocr" writes
    # box labels plus text-recognition crops. Defaulted so every existing
    # caller keeps producing detection versions.
    task: str = "detect"

    @validator('task')
    def validate_task(cls, v):
        from app.services.versioning import VERSION_TASKS
        if v not in VERSION_TASKS:
            raise ValueError(f"task must be one of {', '.join(VERSION_TASKS)}")
        return v

class AutoRetrainConfig(BaseModel):
    dataset_id: str
    enabled: bool = False
    min_new_annotations: int = Field(default=50, ge=10, le=1000)


@router.post("/versions/generate")
def generate_dataset_version(
    request: GenerateVersionRequest,
    current_user: dict = Depends(get_current_user)
):
    """
    Generate an immutable Roboflow-style version of a dataset
    with specific preprocessing and augmentations.
    Requires authentication.
    """
    dataset = DatasetService.get_metadata(request.dataset_id)
    if not dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")
    from app.core.access import require_role
    require_role(request.dataset_id, current_user["id"], dataset["user_id"], "admin")

    engine = VersioningEngine()
    try:
        from app.services.dataset_manifest import build_lock
        from app.services.versioning import DatasetDriftError
        with build_lock(request.dataset_id):
            version_id = engine.generate_version(
                dataset_id=request.dataset_id,
                name=request.name,
                preprocessing=request.preprocessing,
                augmentations=request.augmentations,
                force=request.force,
                task=request.task
            )
    except DatasetDriftError as e:
        return JSONResponse(
            status_code=409,
            content={"detail": str(e), "diff_summary": e.diff_summary}
        )
    except ValueError as e:
        # No polygons for a segment version, or an unsupported task.
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e)) from e

    if not version_id:
        raise HTTPException(status_code=500, detail="Failed to generate dataset version")

    return {
        "success": True,
        "version_id": version_id,
        "message": "Dataset version successfully generated."
    }

@router.get("/versions/list/{dataset_id}")
def list_dataset_versions(dataset_id: str, current_user: dict = Depends(get_current_user)):
    """
    List all generated versions of a dataset
    """
    from app.core.access import require_role
    dataset = DatasetService.get_metadata(dataset_id)
    if not dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")
    require_role(dataset_id, current_user["id"], dataset["user_id"], "viewer")

    versions = DatasetVersionService.list_dataset_versions(dataset_id)
    return {"versions": [v for v in versions if v.get("yaml_path")]}

# There was a POST /start here that trained from an uploaded data.yaml. The
# YAML's `path:` key is resolved on the server, so it could point training at
# any directory the process can read, under no project's access control.
# Nothing in the client called it; every real path trains from a version.

@router.post("/start-micro")
async def start_micro_training(
    background_tasks: BackgroundTasks,
    dataset_id: str = Form(...),
    model_name: str = Form("yolov8n.pt"),
    epochs: int = Form(10),
    batch_size: int = Form(16),
    img_size: int = Form(416),
    device: Optional[str] = Form(None),
    current_user: dict = Depends(get_current_user)
):
    """
    Start a 'Micro-Training' job for quick iteration.
    Uses existing dataset from database instead of uploaded YAML.
    """
    _ensure_jobs_loaded()

    # Every other start path checks this; this one did not, so any signed-in
    # user could train against any dataset_id — burning a slot in the shared
    # two-job queue and producing a model from someone else's data. The check
    # also validates dataset_id before it reaches the f-string path below.
    from app.core.access import require_role
    dataset = DatasetService.get_metadata(dataset_id)
    if not dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")
    require_role(dataset_id, current_user["id"], dataset["user_id"], "admin")
    require_model_allowed(dataset_id, model_name)

    _assert_capacity()
    try:
        # Create minimal config
        config = TrainingConfig(
            epochs=epochs,
            batch_size=batch_size,
            img_size=img_size,
            model_name=model_name,
            device=device,
            patience=5, # Short patience
            strict_epochs=False
        )

        job_id = str(uuid.uuid4())

        yaml_path = Path(f"datasets/{dataset_id}/data.yaml")
        if not yaml_path.exists():
            raise HTTPException(status_code=400, detail="Dataset not exported yet. Please export the dataset before micro-training.")

        # Fetch recommendations to improve micro-training accuracy
        try:
            analysis = await asyncio.to_thread(DatasetAnalyzer.analyze_dataset, dataset_id)
            recs = analysis.augmentation_recommendations
            # Override defaults with recommendations if it's a micro-job
            config.img_size = analysis.recommended_image_size
            config.augmentations = recs
            logger.info(f"Applied analyzer recommendations for job {job_id}: imgsz={config.img_size}")
        except Exception as e:
            logger.warning(f"Could not fetch recommendations: {e}")

        # Another request could reserve a slot while analysis was running.
        _assert_capacity()
        job = {
            "status": "pending",
            "config": config.dict(),
            "output": [f"Starting micro-training on dataset {dataset_id}..."],
            "metrics": {},
            "progress": 0,
            "dataset_id": dataset_id,
            "created_at": datetime.now().isoformat(),
            "user_id": current_user["id"],
            "cancel_requested": False,
            "model_type": get_backend(config.model_name),
        }
        _submit(job_id, job, {"yaml": str(yaml_path)}, background_tasks, config, dataset["user_id"])

        return {"job_id": job_id, "status": "started"}

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to start micro-training: {str(e)}")
        raise HTTPException(status_code=500, detail=str(e)) from e


async def run_training(job_id: str, data_yaml: str, config: TrainingConfig):
    """
    Background task to run training with strict validation
    """
    # Seeded before the try so the finally block is always well defined — an early
    # return or a failure on the very first statement used to raise UnboundLocalError
    # there, masking the real error.
    final_status = "failed"
    error_msg = "Training did not start"
    results: Dict[str, Any] = {}
    trainer = None

    try:
        training_jobs[job_id]["status"] = "running"
        training_jobs[job_id]["progress"] = 0
        training_jobs[job_id]["current_epoch"] = 0
        training_jobs[job_id]["cancel_requested"] = training_jobs[job_id].get("cancel_requested", False)
        _persist_job(job_id)

        if training_jobs[job_id].get("cancel_requested"):
            logger.info(f"Training job {job_id} cancelled before start")
            final_status = "cancelled"
            return

        logger.info(f"Starting training job {job_id} with {config.epochs} epochs")

        # Validate dataset YAML exists
        if not Path(data_yaml).exists():
            raise FileNotFoundError(f"Dataset YAML not found: {data_yaml}")

        # Initialize trainer
        trainer = create_trainer(config.model_name)

        # Training parameters with strict configuration
        train_params = {
            "data_yaml": data_yaml,
            "epochs": config.epochs,
            "imgsz": config.img_size,
            "batch": config.batch_size,
            "name": f"job_{job_id}",
            "project": str(_RUNS_BASE),
            "exist_ok": True,
            "strict_epochs": config.strict_epochs,  # Pass strict mode to trainer
        }

        # Reproducibility and schedule settings always apply.
        train_params.update({
            "seed": config.seed,
            "deterministic": config.deterministic,
            "optimizer": config.optimizer,
            "cos_lr": config.cos_lr,
            "amp": config.amp,
            "cache": config.cache,
            # Mosaic hurts in the final epochs; turning it off lets the model settle.
            "close_mosaic": min(config.close_mosaic, config.epochs),
            # Checkpoint regardless of strict mode so an interrupted run can resume.
            "save_period": config.save_period,
        })

        # Add optional parameters
        if config.learning_rate is not None:
            train_params["lr0"] = config.learning_rate
        if config.lr_final is not None:
            train_params["lrf"] = config.lr_final
        if config.weight_decay is not None:
            train_params["weight_decay"] = config.weight_decay
        if config.warmup_epochs is not None:
            train_params["warmup_epochs"] = config.warmup_epochs
        if config.workers is not None:
            train_params["workers"] = config.workers
        if config.freeze is not None:
            train_params["freeze"] = config.freeze
        if config.dropout is not None:
            train_params["dropout"] = config.dropout

        if config.strict_epochs:
            # In strict mode, disable early stopping - ensure all epochs run
            train_params["patience"] = config.epochs + 1
        elif config.patience:
            train_params["patience"] = config.patience

        if config.device:
            train_params["device"] = config.device

        # Add augmentations if present
        if config.augmentations:
            train_params["augmentations"] = config.augmentations

        def batch_end_callback(trainer_obj):
            if training_jobs.get(job_id, {}).get("cancel_requested"):
                raise TrainingCancelledException("Training cancelled by user")

        def epoch_end_callback(trainer_obj):
            try:
                epoch = trainer_obj.epoch + 1
                total_epochs = trainer_obj.epochs
                progress = (epoch / total_epochs) * 100

                metrics = {}
                if hasattr(trainer_obj, 'metrics') and isinstance(trainer_obj.metrics, dict):
                    metrics = {k: float(v) for k, v in trainer_obj.metrics.items()}

                if job_id in training_jobs:
                    training_jobs[job_id]["progress"] = progress
                    training_jobs[job_id]["current_epoch"] = epoch
                    if metrics:
                        training_jobs[job_id]["metrics"] = metrics
                    if training_jobs[job_id].get("cancel_requested"):
                        raise TrainingCancelledException("Training cancelled by user")
                    _persist_job(job_id)
            except TrainingCancelledException:
                raise
            except Exception as e:
                logger.error(f"Error in training callback: {e}")

        train_params["on_train_epoch_end"] = epoch_end_callback
        train_params["on_train_batch_end"] = batch_end_callback
        train_params["job_info"] = training_jobs[job_id]

        logger.info(f"Training parameters: {train_params}")
        results = await asyncio.to_thread(trainer.train, **train_params)

        # Task 1: increment weights_version
        training_jobs[job_id]["weights_version"] = training_jobs[job_id].get("weights_version", 0) + 1

        final_status = "completed"


    except TrainingCancelledException:
        logger.info(f"Training job {job_id} cancelled by user")
        final_status = "cancelled"

    except Exception as e:
        logger.error(f"Training job {job_id} failed: {str(e)}", exc_info=True)
        final_status = "failed"
        error_msg = str(e)


    finally:
        # Task 3: Ensure GPU memory is released before the job slot is freed
        if trainer is not None:
            if hasattr(trainer, "model"):
                trainer.model = None
            trainer = None

        import gc

        import torch
        gc.collect()

        mem_before = 0
        mem_after = 0
        if torch.cuda.is_available():
            mem_before = torch.cuda.memory_allocated()
            torch.cuda.empty_cache()
            mem_after = torch.cuda.memory_allocated()
            logger.info(f"GPU memory cleanup (CUDA): {mem_before} -> {mem_after} bytes")
        elif hasattr(torch.backends, 'mps') and torch.backends.mps.is_available():
            torch.mps.empty_cache()
            logger.info("GPU memory cleanup (MPS) completed")

        # Only after cleanup, we update the DB and mark the slot free
        if final_status == "completed":
            training_jobs[job_id].update({
                "status": "completed",
                "progress": 100,
                # Early stopping can finish short of config.epochs.
                "current_epoch": results.get("epochs_completed", config.epochs),
                "results": results,
                "model_path": results.get("model_path", ""),
                "metrics": results.get("metrics", {}),
                "per_class_metrics": results.get("per_class_metrics", []),
                "confusion_matrix_path": results.get("confusion_matrix_path"),
                "completed_at": datetime.now().isoformat(),
            })
        elif final_status == "cancelled":
            training_jobs[job_id].update({
                "status": "cancelled",
                "progress": training_jobs[job_id].get("progress", 0),
                "cancelled_at": datetime.now().isoformat(),
            })
        elif final_status == "failed":
            training_jobs[job_id].update({
                "status": "failed",
                "error": error_msg,
                "progress": training_jobs[job_id].get("progress", 0),
                "failed_at": datetime.now().isoformat(),
            })

        _persist_job(job_id)

        # The scratch directory this job staged its data.yaml (and, for
        # a class filter, a whole filtered copy of the dataset) into was
        # never removed — /tmp/yolo_training accumulated one per run forever.
        # The trained weights live under runs/detect, not here, so nothing
        # downstream reads this after the run.
        _cleanup_job_workspace(job_id)

        # A worker that lost its lease stops as "cancelled", but the run is stored
        # as failed and whoever expired the lease has already sent the email.
        # With a model live, the email waits for the comparison with it.
        if final_status != "cancelled" and not (
            final_status == "completed" and upgrades.after_training(job_id, training_jobs[job_id])
        ):
            notifications.training_ended(job_id)

        # Notify subscribers. A run takes minutes to hours and nothing was
        # watching it except a browser tab, so this is the first point at
        # which finishing is observable from outside the app.
        job = training_jobs.get(job_id, {})
        if final_status == "completed":
            logger.info(f"Training job {job_id} completed successfully")
            webhook_service.emit(
                job.get("dataset_id"),
                "training.completed",
                {
                    "job_id": job_id,
                    "dataset_id": job.get("dataset_id"),
                    "version_id": job.get("version_id"),
                    "model_name": config.model_name,
                    "epochs_completed": results.get("epochs_completed"),
                    "metrics": results.get("metrics", {}),
                    "model_path": results.get("model_path", ""),
                },
            )
        elif final_status == "failed":
            webhook_service.emit(
                job.get("dataset_id"),
                "training.failed",
                {
                    "job_id": job_id,
                    "dataset_id": job.get("dataset_id"),
                    "version_id": job.get("version_id"),
                    "model_name": config.model_name,
                    "error": error_msg,
                },
            )

def task_trains_on(model_task: str, version_task: str) -> bool:
    """Whether a model of *model_task* can train on a *version_task* version.

    An OCR version holds ordinary box labels too, so a detector (the stage
    that finds the text) trains on it as well as a recognizer.
    """
    if model_task == version_task:
        return True
    return model_task == "detect" and version_task == "ocr"


# ── Auto-retrain ─────────────────────────────────────────────────────────────

AUTO_RETRAIN_MODEL = "yolov8n.pt"
# Tried in order for projects that only allow permissive licences: the first
# this server can run wins. Faster R-CNN needs only torchvision, so there is
# always one.
AUTO_RETRAIN_PERMISSIVE_MODELS = ("rtdetr-r18", "fasterrcnn-mobilenet")


def _auto_retrain_config(dataset_id: Optional[str] = None) -> TrainingConfig:
    if project_policy(dataset_id) != "permissive":
        return TrainingConfig(
            epochs=50, batch_size=16, img_size=640,
            model_name=AUTO_RETRAIN_MODEL, patience=20, strict_epochs=False,
        )
    from app.services.model_registry import MODEL_REGISTRY

    key = next(k for k in AUTO_RETRAIN_PERMISSIVE_MODELS if model_availability(k)[0])
    info = MODEL_REGISTRY[key]
    return TrainingConfig(
        epochs=info.default_epochs or 50,
        batch_size=info.default_batch or 4,
        img_size=info.default_imgsz,
        learning_rate=info.default_lr,
        model_name=key, patience=20, strict_epochs=False,
    )


def start_auto_retrain(
    background_tasks: BackgroundTasks, dataset_id: str, owner_id: int, new_count: int
) -> Optional[str]:
    """Reserve a training slot for an auto-retrain and schedule the work.

    Returns the job id, or None when the queue is full or the owner's plan has
    no training runs left. The job is registered
    as pending straight away so it holds its slot (and shows up for the team)
    while the slow part — preflight and freezing a version — runs in the
    background.
    """
    _ensure_jobs_loaded()
    active = sum(1 for j in training_jobs.values() if j.get("status") in ("running", "pending"))
    if not settings.training_queue and active >= MAX_CONCURRENT_JOBS:
        return None

    try:
        plans.reserve_training_run(owner_id)
    except plans.PlanLimitError:
        return None

    config = _auto_retrain_config(dataset_id)
    job_id = str(uuid.uuid4())
    job = {
        "status": "pending",
        "config": config.dict(),
        "progress": 0,
        "dataset_id": dataset_id,
        "version_id": None,
        "auto_retrain": True,
        "created_at": datetime.now().isoformat(),
        "user_id": owner_id,
        "cancel_requested": False,
        "model_type": get_backend(config.model_name),
    }
    if settings.training_queue:
        try:
            queued = training_queue.enqueue(job_id, job, {"new_count": new_count})
        except Exception:
            plans.release_training_run(owner_id)
            raise
        if not queued:
            plans.release_training_run(owner_id)
        return job_id if queued else None
    training_jobs[job_id] = job
    _persist_job(job_id)
    background_tasks.add_task(run_auto_retrain, job_id, dataset_id, config, new_count)
    return job_id


def _freeze_auto_retrain_version(dataset_id: str) -> tuple:
    """Preflight, then freeze a version. Blocking: call from a worker thread."""
    from app.services.preflight import PreflightPipeline

    preflight = PreflightPipeline.run_all(dataset_id)
    if not preflight.get("can_train"):
        reasons = "; ".join(
            b.get("message") or b.get("check", "") for b in preflight.get("blockers", [])[:3]
        )
        raise ValueError(f"Preflight blocked the auto-retrain: {reasons}")

    versions = DatasetVersionService.list_dataset_versions(dataset_id)
    version_id = VersioningEngine().generate_version(
        dataset_id=dataset_id,
        name=f"Auto-Retrain v{len(versions) + 1}",
        preprocessing={},
        augmentations={},
    )
    version = DatasetVersionService.get_version(version_id, include_images=False) if version_id else None
    if not version or not version.get("yaml_path"):
        raise RuntimeError(f"Version {version_id} was frozen without a data.yaml")
    return version_id, version["yaml_path"]


async def run_auto_retrain(job_id: str, dataset_id: str, config: TrainingConfig, new_count: int):
    """Background task: freeze a version off the event loop, then train it."""
    try:
        version_id, yaml_path = await asyncio.to_thread(_freeze_auto_retrain_version, dataset_id)
    except Exception as e:
        logger.warning(f"Auto-retrain {job_id} for {dataset_id} did not start: {e}")
        job = training_jobs.get(job_id)
        if job is not None:
            job.update({"status": "failed", "error": str(e), "failed_at": datetime.now().isoformat()})
            _persist_job(job_id)
            plans.release_training_run(job.get("user_id"))
            notifications.training_ended(job_id)
        webhook_service.emit(
            dataset_id,
            "training.failed",
            {
                "job_id": job_id,
                "dataset_id": dataset_id,
                "version_id": None,
                "model_name": config.model_name,
                "error": str(e),
            },
        )
        return

    job = training_jobs.get(job_id)
    if job is None:
        return
    job["version_id"] = version_id
    _persist_job(job_id)

    # Auto-retrain fires from somebody else's annotation save, so without this
    # nobody learns a run started until it finishes.
    webhook_service.emit(
        dataset_id,
        "autoretrain.triggered",
        {
            "job_id": job_id,
            "dataset_id": dataset_id,
            "version_id": version_id,
            "model_name": config.model_name,
            # This used to read config.min_new_annotations, which TrainingConfig
            # does not have: the AttributeError was swallowed after the job was
            # queued, so the run happened and this event never went out.
            "triggered_by_annotations": new_count,
        },
    )
    await run_training(job_id, yaml_path, config)


@router.get("/status/{job_id}")
async def get_training_status(job_id: str, current_user: dict = Depends(get_current_user)):
    """
    Get training job status
    """
    return _get_owned_job(job_id, current_user)


@router.get("/job/{job_id}")
async def get_training_job_by_id(job_id: str, current_user: dict = Depends(get_current_user)):
    return _get_owned_job(job_id, current_user)

@router.get("/job/{job_id}/stream")
async def stream_job_details(job_id: str, current_user: dict = Depends(get_current_user)):
    from fastapi.responses import StreamingResponse

    _get_owned_job(job_id, current_user)

    async def event_stream():
        last_signature = None
        while True:
            # Re-fetch the job from the dict to get latest reference
            current_job = job_snapshot(job_id=job_id).get(job_id)
            if not current_job:
                break

            status = current_job.get("status")
            signature = (status, current_job.get("current_epoch"), current_job.get("progress"))

            # Only push when something actually changed; a terminal status always
            # gets one final frame so the client can close cleanly.
            terminal = status in ("completed", "failed", "cancelled", "success")
            if signature != last_signature or terminal:
                last_signature = signature
                # Omit full output to prevent massive payloads
                payload_dict = current_job.copy()
                if "output" in payload_dict and len(payload_dict["output"]) > 1000:
                    payload_dict["output"] = payload_dict["output"][-1000:]
                yield f"data: {json.dumps(payload_dict, default=str)}\n\n"
            else:
                yield ": keep-alive\n\n"

            if terminal:
                break

            await asyncio.sleep(2.0)

    return StreamingResponse(event_stream(), media_type="text/event-stream")

@router.post("/cancel/{job_id}")
async def cancel_training_job(job_id: str, current_user: dict = Depends(get_current_user)):
    # Stopping a run is managing it: its creator or a project admin.
    job = _get_owned_job(job_id, current_user, minimum="admin")
    status = job.get("status")
    if status not in ("running", "pending"):
        raise HTTPException(status_code=400, detail=f"Cannot cancel job with status '{status}'")
    if settings.training_queue:
        if not training_queue.cancel(job_id):
            raise HTTPException(status_code=409, detail="This run already ended")
    else:
        job["cancel_requested"] = True
        _persist_job(job_id)
    return {"success": True, "message": "Cancellation requested; training stops at the next batch boundary"}

@router.get("/queue-status")
async def get_queue_status(current_user: dict = Depends(get_current_user)):
    """
    Return current queue capacity so the UI can show slot availability and position.
    """
    snapshot = job_snapshot(active_only=True)
    running = sum(1 for j in snapshot.values() if j.get("status") == "running")
    pending_jobs = [
        {"job_id": jid, "created_at": j.get("created_at"), "dataset_id": j.get("dataset_id")}
        for jid, j in snapshot.items() if j.get("status") == "pending" and _job_owner_ok(j, current_user)
    ]
    # Sort pending by creation time so callers know queue order
    pending_jobs.sort(key=lambda x: x.get("created_at") or "")
    return {
        "running": running,
        "pending": len(pending_jobs),
        "pending_jobs": pending_jobs,
        "max_concurrent": MAX_CONCURRENT_JOBS,
        "slots_available": max(0, MAX_CONCURRENT_JOBS - running - len(pending_jobs)),
    }


@router.get("/jobs")
def list_training_jobs(
    current_user: dict = Depends(get_current_user),
    dataset_id: Optional[str] = None,
    active_only: bool = False,
):
    """Run blocking queue and membership queries in FastAPI's thread pool."""
    snapshot = job_snapshot(dataset_id=dataset_id or None, active_only=active_only)
    if not settings.training_queue:
        # A concurrent submission can change the in-memory dictionary while
        # this worker waits for project membership queries.
        snapshot = snapshot.copy()
    # Same rule as _job_owner_ok, rather than a second copy of it that drifts:
    # an unowned legacy job is admin-only, not everyone's. The cache keeps it
    # to one role lookup per project rather than one per job.
    roles: Dict[str, Optional[str]] = {}
    return {
        "jobs": [
            ({
                "job_id": job_id,
                "dataset_id": job_data.get("dataset_id"),
                "status": job_data["status"],
                "progress": job_data.get("progress", 0),
                "model_name": (job_data.get("config") or {}).get("model_name"),
            } if active_only else {"job_id": job_id, **job_data})
            for job_id, job_data in snapshot.items()
            if (not active_only or job_data.get("status") in ("pending", "running"))
            and (not dataset_id or job_data.get("dataset_id") == dataset_id)
            and _job_owner_ok(job_data, current_user, _role_cache=roles)
        ]
    }

@router.delete("/job/{job_id}")
async def delete_training_job(job_id: str, current_user: dict = Depends(get_current_user)):
    """
    Remove a finished training job from the list. Use POST /cancel while running.
    """
    job = _get_owned_job(job_id, current_user, minimum="admin")
    if job.get("status") in ("running", "pending"):
        raise HTTPException(status_code=400, detail="Cancel the job first; training is still in progress")
    from app.api.v1.endpoints.deployments import require_not_live
    require_not_live(job_id)
    training_jobs.pop(job_id, None)
    # Removing it from memory alone meant the row reloaded on the next
    # restart, so a deleted job came back.
    if not TrainingJobService.delete_job(job_id) and settings.training_queue:
        raise HTTPException(status_code=503, detail="Could not delete training job")
    # Belt and braces: the run's finally already removed this, but a job
    # deleted after a crash mid-run would otherwise leave it behind.
    _cleanup_job_workspace(job_id)
    return {"success": True, "message": "Job deleted"}

@router.get("/job/{job_id}/metrics")
async def get_training_metrics(job_id: str, current_user: dict = Depends(get_current_user)):
    """
    Get training metrics from results.csv
    """

    import pandas as pd

    _get_owned_job(job_id, current_user)

    # Must match the project dir run_training passes to the trainer.
    results_path = _RUNS_BASE / f"job_{job_id}" / "results.csv"

    if not results_path.exists():
        # If training just started, results might not exist yet
        return {"metrics": []}

    try:
        # Read with pandas and standardise column names
        df = pd.read_csv(results_path)

        # Clean column names (strip spaces)
        df.columns = [c.strip() for c in df.columns]

        # Return as list of dicts
        return {"metrics": df.to_dict(orient="records")}

    except Exception as e:
        logger.error(f"Error reading metrics for {job_id}: {e}")
        return {"metrics": [], "error": str(e)}


@router.get("/preflight/{dataset_id}")
async def preflight_check(dataset_id: str, current_user: dict = Depends(get_current_user)):
    """
    Run pre-flight validation before training using the new pipeline stages.

    Admin only: this is not a read. It assigns splits to every unsplit image
    and records the result that version generation is gated on, and it had no
    role check at all — any signed-in user could do both to any dataset.
    """
    _require_dataset_role(dataset_id, current_user, "admin")
    try:
        from app.services.preflight import PreflightPipeline
        return await asyncio.to_thread(PreflightPipeline.run_all, dataset_id)
    except Exception as e:
        logger.error(f"Preflight check failed: {e}")
        return {
            "success": False,
            "reports": [],
            "warnings": [],
            "blockers": [{"stage": "System", "check": "execution_error", "severity": "blocking", "message": str(e)}],
            "can_train": False
        }


@router.get("/job/{job_id}/confusion-matrix")
async def get_confusion_matrix(job_id: str, current_user: dict = Depends(get_current_user)):
    """
    Return the confusion matrix image for a completed training job.
    """
    from fastapi.responses import FileResponse

    _get_owned_job(job_id, current_user)

    matrix = find_confusion_matrix(_RUNS_BASE / f"job_{job_id}")
    if matrix is not None:
        # SVG labels come from datasets. Restrict the file to a passive image
        # even if the response is opened as a standalone document.
        return FileResponse(
            str(matrix),
            media_type="image/svg+xml" if matrix.suffix == ".svg" else "image/png",
            headers={
                "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
                "X-Content-Type-Options": "nosniff",
            },
        )

    raise HTTPException(status_code=404, detail="Confusion matrix not available yet")


@router.get("/job/{job_id}/per-class-metrics")
async def get_per_class_metrics(job_id: str, current_user: dict = Depends(get_current_user)):
    """
    Return per-class precision, recall, mAP50 from the results.
    """
    job = _get_owned_job(job_id, current_user)
    per_class = job.get("per_class_metrics", [])

    return {
        "success": True,
        "job_id": job_id,
        "per_class_metrics": per_class,
        "overall_metrics": job.get("metrics", {})
    }

@router.get("/model-registry")
async def get_model_registry(current_user: dict = Depends(get_current_user)):
    """Return the full model registry for client-side model selection."""
    return {"models": get_registry_for_api()}


@router.post("/auto-retrain-config")
async def set_auto_retrain_config(config: AutoRetrainConfig, current_user: dict = Depends(get_current_user)):
    """
    Configure auto-retrain triggers for a dataset. Persisted to MySQL.

    Admin only, the same as starting a run by hand: enabling this is what lets
    an annotator's saves start training.
    """
    _require_dataset_role(config.dataset_id, current_user, "admin")
    AutoRetrainConfigService.upsert_config(
        dataset_id=config.dataset_id,
        enabled=config.enabled,
        min_new_annotations=config.min_new_annotations,
    )
    saved = AutoRetrainConfigService.get_config(config.dataset_id)
    return {"success": True, "config": saved}


@router.get("/auto-retrain-config/{dataset_id}")
async def get_auto_retrain_config(dataset_id: str, current_user: dict = Depends(get_current_user)):
    """
    Get auto-retrain configuration for a dataset.
    """
    _require_dataset_role(dataset_id, current_user, "viewer")
    config = AutoRetrainConfigService.get_config(dataset_id)
    return {"success": True, "config": config}


@router.get("/presets")
async def get_training_presets(current_user: dict = Depends(get_current_user)):
    """
    Return available training presets with descriptions.
    """
    return {
        "presets": {
            "fast": {
                "label": "Fast",
                "description": "Quick training for rapid iteration. Lower accuracy.",
                "epochs": 25, "batch_size": 32, "img_size": 416,
                "model_name": "yolov8n.pt", "patience": 10, "learning_rate": 0.01,
                "estimated_time": "~5 min"
            },
            "balanced": {
                "label": "Balanced",
                "description": "Good tradeoff between speed and accuracy.",
                "epochs": 100, "batch_size": 16, "img_size": 640,
                "model_name": "yolov8s.pt", "patience": 50, "learning_rate": 0.01,
                "estimated_time": "~30 min"
            },
            "accurate": {
                "label": "High Accuracy",
                "description": "Maximum accuracy. Best for production models.",
                "epochs": 300, "batch_size": 8, "img_size": 1024,
                "model_name": "yolov8m.pt", "patience": 80, "learning_rate": 0.001,
                "estimated_time": "~2 hours"
            }
        }
    }


@router.post("/start-from-dataset")
async def start_training_from_dataset(
    background_tasks: BackgroundTasks,
    request: DatasetTrainingRequest,
    current_user: dict = Depends(get_current_user)
):
    """
    Start training from an exported dataset. Auto-exports if not already exported.
    """
    _ensure_jobs_loaded()
    try:
        from app.core.access import require_role
        dataset = DatasetService.get_metadata(request.dataset_id)
        if not dataset:
            raise HTTPException(status_code=404, detail="Dataset not found")
        require_role(request.dataset_id, current_user["id"], dataset["user_id"], "admin")
        # After TrainingConfig's validators, so a preset that picked the model
        # is checked too.
        require_model_allowed(request.dataset_id, request.config.model_name)

        _assert_capacity()

        version = DatasetVersionService.get_version(request.version_id, include_images=False)
        if not version or version.get("dataset_id") != request.dataset_id or not version.get("yaml_path"):
            raise HTTPException(status_code=404, detail="Dataset version or generated YAML not found. Please generate a version first.")

        yaml_path = Path(version['yaml_path'])

        if not yaml_path.exists():
            raise HTTPException(status_code=404, detail="YAML file missing from disk.")

        train_images_dir = yaml_path.parent / 'train' / 'images'
        if not train_images_dir.exists() or not any(train_images_dir.iterdir()):
            raise HTTPException(status_code=400, detail="This dataset version has no training images. Please annotate some images and generate a new version before training.")

        # A model and the labels it is pointed at have to train the same task.
        # Neither mismatch fails loudly on its own: a segmentation checkpoint
        # given box labels trains on rectangular masks, and a detection
        # checkpoint given polygon labels reads the first two vertices as a
        # centre and the next two as a size. Both report metrics that look
        # ordinary, which is why this is refused here rather than left to be
        # noticed in the results.
        version_task = version.get('task') or 'detect'
        model_task = get_task(request.config.model_name)
        if not task_trains_on(model_task, version_task):
            raise HTTPException(
                status_code=400,
                detail=(
                    f"{request.config.model_name} trains {model_task}, but version "
                    f"{version.get('version_number', '?')} holds {version_task} labels. "
                    f"Pick a {version_task} model, or generate a {model_task} version."
                ),
            )


        if not request.config.augmentations:
            try:
                analysis = await asyncio.to_thread(DatasetAnalyzer.analyze_dataset, request.dataset_id)
                request.config.augmentations = analysis.augmentation_recommendations
            except Exception as e:
                logger.warning(f"Failed to analyze dataset: {e}")

        # Recheck after yielding to keep queue admission and registration atomic.
        _assert_capacity()
        # Generate job ID
        job_id = str(uuid.uuid4())

        # Default config in job init
        job = {
            "status": "pending",
            "config": request.config.dict(),
            "progress": 0,
            "version_id": request.version_id,
            "dataset_id": request.dataset_id,
            "created_at": datetime.now().isoformat(),
            "user_id": current_user["id"],
            "cancel_requested": False,
            "model_type": get_backend(request.config.model_name),
        }
        if settings.training_queue:
            task = {"yaml": str(yaml_path)}
            if request.classes and model_task != "ocr" and set(request.classes) != set(dataset.get("classes", [])):
                task["classes"] = request.classes
            _submit(job_id, job, task, background_tasks, request.config, dataset["user_id"])
            return JSONResponse(content={"success": True, "job_id": job_id, "message": "Training queued"})
        plans.reserve_training_run(dataset["user_id"])
        training_jobs[job_id] = job
        _persist_job(job_id)

        # Handle Class Filtering
        final_yaml_path = str(yaml_path)

        # The OCR crop set is not split by class, so a class filter, which
        # rebuilds only the box labels, would leave the recognizer without it.
        if request.classes and model_task != "ocr":
            try:
                from utils.dataset_utils import create_filtered_dataset

                if set(request.classes) != set(dataset.get("classes", [])):
                    temp_dir = _JOB_WORKSPACE_ROOT / job_id / "filtered"
                    final_yaml_path = await asyncio.to_thread(
                        create_filtered_dataset, original_yaml_path=str(yaml_path),
                        target_dir=str(temp_dir), selected_classes=request.classes,
                    )
                    training_jobs[job_id]["filtered_classes"] = request.classes

            except Exception as e:
                training_jobs[job_id].update(status="failed", error="Could not prepare filtered dataset")
                _persist_job(job_id)
                _cleanup_job_workspace(job_id)
                plans.release_training_run(dataset["user_id"])
                logger.error(f"Failed to create filtered dataset: {e}")
                raise HTTPException(status_code=500, detail=f"Failed to prepare filtered dataset: {str(e)}") from e


        # Add training to background tasks
        background_tasks.add_task(
            run_training,
            job_id,
            final_yaml_path,
            request.config
        )

        return JSONResponse(content={
            "success": True,
            "job_id": job_id,
            "message": "Training job started from dataset"
        })

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error starting training from dataset: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e)) from e

class PreviewAugmentationRequest(BaseModel):
    dataset_id: str
    preprocessing: Dict[str, Any] = {}
    augmentations: Dict[str, Any] = {}


@router.post("/preview-augmentation")
async def preview_augmentation(request: PreviewAugmentationRequest, current_user: dict = Depends(get_current_user)):
    """
    Preview augmentation on a random image from the dataset.
    Returns original and augmented images as base64.
    """
    import base64
    import random

    import cv2

    # Returns a real image from the dataset, so it needs the same read access
    # as the images themselves; without it any user could page through any
    # project's images one random pick at a time.
    _require_dataset_role(request.dataset_id, current_user, "viewer")

    images = DatasetService.get_dataset_images(request.dataset_id)
    if not images:
        raise HTTPException(status_code=400, detail="No images in dataset")

    # Pick a random image
    img_data = random.choice(images)
    img_path = Path(img_data.get("path", ""))

    if not img_path.exists():
        raise HTTPException(status_code=404, detail="Image file not found on disk")

    # Read image
    img = cv2.imread(str(img_path))
    if img is None:
        raise HTTPException(status_code=500, detail="Failed to read image")

    # Encode original as base64
    _, orig_buffer = cv2.imencode('.jpg', img)
    orig_b64 = base64.b64encode(orig_buffer).decode('utf-8')

    # Build augmentation pipeline using VersioningEngine
    engine = VersioningEngine()
    pipeline = engine._build_augmentation_pipeline(
        request.preprocessing, request.augmentations
    )

    # Apply augmentations
    try:
        augmented = pipeline(image=img)
        aug_img = augmented["image"]
    except Exception as e:
        logger.warning(f"Augmentation failed, returning original: {e}")
        aug_img = img

    # Encode augmented as base64
    _, aug_buffer = cv2.imencode('.jpg', aug_img)
    aug_b64 = base64.b64encode(aug_buffer).decode('utf-8')

    return {
        "success": True,
        "original": {
            "base64": orig_b64,
            "filename": img_data.get("filename", ""),
            "width": img.shape[1],
            "height": img.shape[0]
        },
        "augmented": {
            "base64": aug_b64,
            "width": aug_img.shape[1],
            "height": aug_img.shape[0]
        },
        "config": {
            "preprocessing": request.preprocessing,
            "augmentations": request.augmentations
        }
    }
