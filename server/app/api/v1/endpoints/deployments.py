"""One permanent prediction address per project, and the model behind it."""

import io
import time
from typing import List, Optional

from anyio import to_thread
from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    Form,
    HTTPException,
    Request,
    UploadFile,
)
from PIL import Image, ImageOps
from pydantic import BaseModel, Field
from slowapi import Limiter
from slowapi.util import get_remote_address

from app.api.v1.endpoints import inference
from app.api.v1.endpoints.annotations import _log_class_activity as log_activity
from app.api.v1.endpoints.auth import get_current_user
from app.api.v1.endpoints.monitoring import InferenceLog, _save_log
from app.api.v1.endpoints.training import _get_owned_job, _require_dataset_role
from app.core.license_policy import require_run_allowed
from app.core.logging import logger
from app.services import deployments, upgrades

router = APIRouter()
limiter = Limiter(key_func=get_remote_address)


class LiveModel(BaseModel):
    job_id: str
    # Go live although a check found it worse than the current model.
    accept_worse: bool = False


class CheckRequest(BaseModel):
    job_id: str


class CheckSettings(BaseModel):
    confidence: float = Field(ge=0.05, le=0.95)
    ignored_classes: List[str] = Field(default=[], max_length=1000)


class CaptureSettings(BaseModel):
    enabled: bool
    below: float = Field(default=0.5, ge=0.2, le=0.9)


def _describe(dataset_id: str) -> dict:
    row = deployments.get(dataset_id) or {}
    deployed_at = row.get("deployed_at") if row.get("job_id") else None
    return {
        "job_id": row.get("job_id"),
        "previous_job_id": row.get("previous_job_id"),
        "deployed_at": f"{deployed_at.isoformat()}Z" if deployed_at else None,
        "capture": row.get("capture", False),
        "capture_below": round(row.get("capture_below", 0.5), 2),
        "waiting": deployments.count_waiting(dataset_id),
        "max_waiting": deployments.MAX_WAITING,
        "keep_days": deployments.KEEP_DAYS,
        "check_confidence": round(row.get("check_confidence", 0.25), 2),
        "ignored_classes": row.get("ignored_classes", []),
    }


@router.get("/{dataset_id}")
def get_live_model(dataset_id: str, current_user: dict = Depends(get_current_user)):
    """The model a project serves, the one before it, and the capture settings."""
    _require_dataset_role(dataset_id, current_user, "viewer")
    return _describe(dataset_id)


@router.put("/{dataset_id}")
def set_live_model(dataset_id: str, request: LiveModel, current_user: dict = Depends(get_current_user)):
    """Serve one of the project's finished runs. Going back is the same call.

    409 if a check found the run worse than the live model, unless `accept_worse`.
    """
    job = _require_candidate(dataset_id, request.job_id, current_user)
    check = upgrades.get(dataset_id, request.job_id) or {}
    worse = check.get("verdict") == "worse"
    if worse and not request.accept_worse:
        raise HTTPException(
            status_code=409,
            detail="This model did worse than the live one. Set accept_worse to true to use it anyway.")
    deployments.make_live(dataset_id, request.job_id)
    log_activity(dataset_id, current_user["id"], "model_live", {
        "job_id": request.job_id, "model": (job.get("config") or {}).get("model_name", ""),
        "accepted_worse": worse,
    })
    return _describe(dataset_id)


def _require_candidate(dataset_id: str, job_id: str, current_user: dict) -> dict:
    """The run, if the caller may put it live and it can be."""
    _require_dataset_role(dataset_id, current_user, "admin")
    job = _get_owned_job(job_id, current_user)
    if job.get("dataset_id") != dataset_id:
        raise HTTPException(status_code=400, detail="That run belongs to another project")
    if job.get("status") != "completed":
        raise HTTPException(status_code=400, detail="Only a finished run can go live")
    inference.require_detector_run(job_id)
    require_run_allowed(job)
    inference._resolve_job_weights(job_id)  # 404 if the model's files are gone
    return job


@router.get("/{dataset_id}/check/{job_id}")
def get_check(dataset_id: str, job_id: str, current_user: dict = Depends(get_current_user)):
    """How a run compares with the model that is live now. `check` is null if nobody has compared them."""
    _require_dataset_role(dataset_id, current_user, "viewer")
    return {"check": upgrades.get(dataset_id, job_id)}


@router.post("/{dataset_id}/check", status_code=202)
def start_check(dataset_id: str, request: CheckRequest, current_user: dict = Depends(get_current_user)):
    """Compare a finished run with the live model, in the background."""
    _require_candidate(dataset_id, request.job_id, current_user)
    if not upgrades.request_check(dataset_id, request.job_id):
        raise HTTPException(status_code=409, detail="There is no other live model to compare this one with.")
    return {"check": upgrades.get(dataset_id, request.job_id)}


@router.put("/{dataset_id}/check")
def set_check(dataset_id: str, request: CheckSettings, current_user: dict = Depends(get_current_user)):
    """Choose the confidence to compare at, and the classes that may get worse."""
    _require_dataset_role(dataset_id, current_user, "admin")
    deployments.set_check(dataset_id, request.confidence, request.ignored_classes)
    return _describe(dataset_id)


@router.put("/{dataset_id}/capture")
def set_capture(dataset_id: str, request: CaptureSettings, current_user: dict = Depends(get_current_user)):
    """Choose whether images the live model is unsure about are kept for review."""
    _require_dataset_role(dataset_id, current_user, "admin")
    deployments.set_capture(dataset_id, request.enabled, request.below)
    return _describe(dataset_id)


def _load(dataset_id: str, current_user: dict) -> tuple:
    _require_dataset_role(dataset_id, current_user, "viewer")
    live = deployments.get(dataset_id)
    if not live or not live["job_id"]:
        raise HTTPException(status_code=409, detail="This project has no live model yet. Choose one under Deploy.")
    return live, inference._resolve_model(live["job_id"], None, current_user)


def _record(live: dict, name: str, content: bytes, returned: list, found: list, milliseconds: float) -> None:
    """After the response: a failure here must not cost the caller an answer."""
    _save_log(InferenceLog(
        dataset_id=live["dataset_id"], model_job_id=live["job_id"], image_name=name[:255],
        detections=returned, confidence_scores=[d["confidence"] for d in returned],
        num_detections=len(returned), inference_time_ms=milliseconds,
    ))
    if live["capture"]:
        try:
            deployments.capture(live, name, content, found)
        except Exception:
            logger.exception("Could not capture an image for project %s", live["dataset_id"])


@router.post("/{dataset_id}/predict")
@limiter.limit("120/minute")
async def predict(
    request: Request,
    background_tasks: BackgroundTasks,
    dataset_id: str,
    file: UploadFile = File(...),
    confidence: float = Form(0.25, ge=0, le=1),
    iou: float = Form(0.45, ge=0, le=1),
    current_user: dict = Depends(get_current_user),
):
    """Run the project's live model on an image.

    Boxes are in pixels of the upright image, with any EXIF rotation applied.
    """
    live, (path, backend, version) = await to_thread.run_sync(_load, dataset_id, current_user)
    content = await file.read(inference._MAX_INFERENCE_SIZE + 1)
    if len(content) > inference._MAX_INFERENCE_SIZE:
        raise HTTPException(status_code=413, detail="The image is larger than 10 MB")
    image = await to_thread.run_sync(_open, content)
    # Look below the caller's threshold to notice what the model nearly found.
    # A weaker box never displaces a stronger one, so the answer is unchanged.
    floor = min(confidence, deployments.REVIEW_FLOOR) if live["capture"] else confidence
    try:
        model = await inference._model_call(inference.get_inference_model, path, backend, version)
        started = time.perf_counter()
        found = await inference._model_call(model.predict, image, conf_threshold=floor, iou_threshold=iou)
        milliseconds = (time.perf_counter() - started) * 1000
    except Exception as exc:
        logger.exception("The live model of project %s failed", dataset_id)
        raise HTTPException(status_code=500, detail="The model could not process this image") from exc
    detections = [d for d in found if d["confidence"] >= confidence]
    name = file.filename or "image"
    background_tasks.add_task(_record, live, name, content, detections, found, milliseconds)
    return {
        "success": True, "job_id": live["job_id"], "image_name": name,
        "detections": detections, "num_detections": len(detections),
    }


def _open(content: bytes) -> Image.Image:
    try:
        return ImageOps.exif_transpose(Image.open(io.BytesIO(content))).convert("RGB")
    except Exception as exc:
        raise HTTPException(status_code=400, detail="The file is not a valid image") from exc


def require_not_live(job_id: Optional[str]) -> None:
    """409 before deleting a model that applications are still calling."""
    if job_id and deployments.is_live(job_id):
        raise HTTPException(
            status_code=409, detail="This model is live. Make another model live before deleting it.")
