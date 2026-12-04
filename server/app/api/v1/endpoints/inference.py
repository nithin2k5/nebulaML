import io
import logging
import time
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse
from PIL import Image
from slowapi import Limiter
from slowapi.util import get_remote_address

from app.api.v1.endpoints.auth import get_current_user

router = APIRouter()
limiter = Limiter(key_func=get_remote_address)

# Resolve the runs directory relative to this file's location so it is always
# consistent regardless of the working directory uvicorn is launched from.
_SERVER_ROOT = Path(__file__).resolve().parents[4]  # …/server/
_RUNS_BASE = (_SERVER_ROOT / "runs" / "detect").resolve()

# Max image upload size for inference: 10 MB
_MAX_INFERENCE_SIZE = 10 * 1024 * 1024



class ModelCache:
    """Production model cache sized by approximate memory budget."""
    def __init__(self, max_models: int = 10):
        self.max_models = max_models
        self.cache = {}
        self.access_times = {}

    def get(self, model_path: str, model_type: str = "yolo", version: str = None):
        if version is not None:
            cache_key = f"{model_path}_{version}"
        else:
            cache_key = model_path

        # Invalidate old keys for the same path
        keys_to_delete = [k for k in self.cache.keys() if k.startswith(model_path + "_") and k != cache_key]
        for k in keys_to_delete:
            del self.cache[k]
            del self.access_times[k]

        if cache_key not in self.cache:
            if len(self.cache) >= self.max_models:
                # Evict LRU
                oldest_key = min(self.access_times.keys(), key=lambda k: self.access_times[k])
                del self.cache[oldest_key]
                del self.access_times[oldest_key]

            from app.services.trainer_factory import create_inference
            self.cache[cache_key] = create_inference(model_path, model_type)

        self.access_times[cache_key] = time.time()
        return self.cache[cache_key]

_model_cache = ModelCache(max_models=10)

def get_inference_model(model_path: str, model_type: str = "yolo", version: str = None):
    """Load and cache models in memory for fast swapping"""
    return _model_cache.get(model_path, model_type, version)


logger = logging.getLogger(__name__)

def _get_job_info(job_id: str) -> dict:
    """Get job information."""
    from app.api.v1.endpoints.training import _ensure_jobs_loaded, training_jobs
    _ensure_jobs_loaded()
    return training_jobs.get(job_id, {})

def _get_job_model_type(job_id: str) -> str:
    """Get the model backend type for a training job.

    Derived from the job's own base model when `model_type` is absent. The
    Train tab's start path never set it and it is not persisted, so the old
    "yolo" default meant every RT-DETR or torchvision run — and every run of
    any kind after a restart — was handed to the YOLO loader and failed to
    load for testing, deployment and evaluation.
    """
    from app.services.model_registry import get_backend

    job = _get_job_info(job_id)
    if job.get("model_type"):
        return job["model_type"]
    backend = get_backend((job.get("config") or {}).get("model_name", ""))
    return backend if backend != "unknown" else "yolo"

def require_detector_run(job_id: str) -> None:
    """400 for a text-recognition run where a detector is needed.

    An OCR run reads the text in a crop; it does not find objects. Scoring it
    as a detector, labelling with it or mining it for uncertain boxes would
    either fail on load or produce one whole-image "box" per image.
    """
    if _get_job_model_type(job_id) == "ocr":
        raise HTTPException(
            status_code=400,
            detail="That is a text-recognition (OCR) run. It reads text, it doesn't detect "
                   "objects; use a detection run here, or the read endpoint for OCR.",
        )


def _resolve_job_weights(job_id: str) -> str:
    """Return the absolute path to the best weights for a training job.

    Raises HTTPException 400 if job_id looks malicious, 404 if weights are missing.
    """
    # Reject obvious path-traversal attempts
    if ".." in job_id or "/" in job_id or "\\" in job_id:
        raise HTTPException(status_code=400, detail="Invalid job_id")

    weights_dir = (_RUNS_BASE / f"job_{job_id}" / "weights").resolve()

    # Verify the resolved path is still inside the expected subtree
    if not str(weights_dir).startswith(str(_RUNS_BASE)):
        raise HTTPException(status_code=400, detail="Invalid job_id")

    onnx_path = weights_dir / "best.onnx"
    pt_path = weights_dir / "best.pt"
    meta_path = weights_dir.parent / "model_meta.json"

    # ONNX exports exist only for YOLO runs, and only YOLOInference loads them.
    if onnx_path.exists() and _get_job_model_type(job_id) == "yolo":
        return str(onnx_path)
    if pt_path.exists():
        return str(pt_path)
    if meta_path.exists():
        return str(meta_path)

    raise HTTPException(
        status_code=404,
        detail=f"Trained model weights not found for this job. Ensure training completed successfully (expected: {weights_dir})"
    )


def _resolve_model(
    job_id: Optional[str],
    model_name: Optional[str],
    current_user: dict,
    dataset_id: Optional[str] = None,
) -> tuple:
    """(weights path, backend, cache version) for a predict request.

    A trained run is resolved through the same access rule as every other job
    endpoint. It used to be loaded for anyone who knew its id, so any signed-in
    user (or API key) could run inference with another user's model. A stock
    model must be a registry key: any other string was handed to the loader as
    a path on the server, and a .pt file is a pickle.

    Both are held to the licence policy: a run to its own project's, a stock
    model to that of the project it is being tried from (dataset_id), if any.
    """
    from app.api.v1.endpoints.training import _get_owned_job
    from app.core.license_policy import require_model_allowed, require_run_allowed
    from app.services.model_registry import get_allowed_model_keys, get_backend

    if job_id:
        job = _get_owned_job(job_id, current_user)
        require_run_allowed(job)
        return (
            _resolve_job_weights(job_id),
            _get_job_model_type(job_id),
            str(job.get("weights_version", "")),
        )
    name = model_name or "yolov8n.pt"
    if name not in get_allowed_model_keys():
        raise HTTPException(status_code=400, detail=f"Unknown model '{name}'")
    if dataset_id:
        from app.api.v1.endpoints.training import _require_dataset_role
        _require_dataset_role(dataset_id, current_user, "viewer")
        require_model_allowed(dataset_id, name)
    return name, get_backend(name), None


@router.post("/predict")
@limiter.limit("30/minute")
async def predict_image(
    request: Request,
    file: UploadFile = File(...),
    confidence: Optional[float] = Form(0.25),
    iou: Optional[float] = Form(0.45),
    model_name: Optional[str] = Form("yolov8n.pt"),
    job_id: Optional[str] = Form(None),
    dataset_id: Optional[str] = Form(None),
    agnostic_nms: Optional[bool] = Form(False),
    augment: Optional[bool] = Form(False),
    current_user: dict = Depends(get_current_user)
):
    """
    Run inference on uploaded image. Requires authentication.
    If job_id is provided, loads trained weights from that job.
    Otherwise uses pretrained model_name.
    """
    try:
        # Determine model path and type
        model_path, model_type, version = _resolve_model(job_id, model_name, current_user, dataset_id)

        # Get cached model
        inference_model = get_inference_model(model_path, model_type, version)

        # Enforce file size limit
        content = await file.read()
        if len(content) > _MAX_INFERENCE_SIZE:
            raise HTTPException(status_code=413, detail=f"File too large (max {_MAX_INFERENCE_SIZE // 1024 // 1024} MB)")

        # Validate it's a real image
        try:
            image = Image.open(io.BytesIO(content))
            image.verify()
            image = Image.open(io.BytesIO(content))  # re-open after verify
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Uploaded file is not a valid image") from exc

        # Run inference
        detections = inference_model.predict(
            image,
            conf_threshold=confidence,
            iou_threshold=iou,
            agnostic_nms=agnostic_nms,
            augment=augment
        )

        return JSONResponse(content={
            "success": True,
            "detections": detections,
            "image_name": file.filename,
            "num_detections": len(detections)
        })

    except HTTPException:
        raise
    except Exception as e:
        # This handler, and the one above, used to append to
        # /tmp/inference_debug.log. Where /tmp does not exist (Windows) the
        # open() itself raised, so every 4xx came back as an unhandled error.
        logger.exception("Inference failed")
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.post("/predict-batch")
async def predict_batch(
    files: List[UploadFile] = File(...),
    confidence: Optional[float] = Form(0.25),
    agnostic_nms: Optional[bool] = Form(False),
    augment: Optional[bool] = Form(False),
    model_name: Optional[str] = Form("yolov8n.pt"),
    job_id: Optional[str] = Form(None),
    dataset_id: Optional[str] = Form(None),
    current_user: dict = Depends(get_current_user)
):
    """
    Run inference on multiple images. Requires authentication.
    """
    # Limit batch size to 20 images
    if len(files) > 20:
        raise HTTPException(status_code=400, detail="Batch inference is limited to 20 images at a time")

    try:
        # Resolve model path and type (same logic as /predict)
        model_path, model_type, version = _resolve_model(job_id, model_name, current_user, dataset_id)

        inference_model = get_inference_model(model_path, model_type, version)

        all_results = []
        images = []

        # Read all files into memory
        for file in files:
            content = await file.read()
            if len(content) > _MAX_INFERENCE_SIZE:
                raise HTTPException(status_code=413, detail=f"{file.filename}: File too large (max {_MAX_INFERENCE_SIZE // 1024 // 1024} MB)")
            try:
                images.append(Image.open(io.BytesIO(content)))
            except Exception as exc:
                raise HTTPException(status_code=400, detail=f"{file.filename}: Not a valid image") from exc

        # Run batch inference
        all_detections = inference_model.predict_batch(
            images,
            conf_threshold=confidence,
            agnostic_nms=agnostic_nms,
            augment=augment
        )

        # Format results
        for file, detections in zip(files, all_detections):
            all_results.append({
                "image_name": file.filename,
                "detections": detections,
                "num_detections": len(detections)
            })

        return JSONResponse(content={
            "success": True,
            "results": all_results,
            "total_images": len(files)
        })

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.get("/models")
async def list_available_models(current_user: dict = Depends(get_current_user)):
    """
    List available models from the registry
    """
    from app.services.model_registry import get_registry_for_api
    return {"models": get_registry_for_api()}

