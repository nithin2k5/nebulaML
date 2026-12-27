import logging
import threading
import uuid
from dataclasses import asdict
from pathlib import Path

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from fastapi.responses import JSONResponse

from app.api.v1.endpoints.auth import get_current_user
from app.core.access import require_role
from app.services.database import DatasetService, QualitySnapshotService
from app.services.dataset_analyzer import DatasetAnalyzer

router = APIRouter()
logger = logging.getLogger(__name__)

# One API worker, with synchronous background tasks running on worker threads.
_scans = {}
_scan_lock = threading.Lock()


def _revision(dataset):
    return str((dataset.get("updated_at"), dataset.get("total_images"), dataset.get("annotated_images")))


def run_analysis_task(dataset_id: str, revision: str):
    status = "failed"
    try:
        result = asdict(DatasetAnalyzer.analyze_dataset(dataset_id))
        result["revision"] = revision
        current = DatasetService.get_metadata(dataset_id)
        if current and _revision(current) == revision and QualitySnapshotService.save_snapshot(dataset_id, result):
            status = "completed"
    except Exception:
        logger.exception("Background analysis failed for %s", dataset_id)
    finally:
        with _scan_lock:
            _scans[dataset_id]["status"] = status


@router.get("/datasets/{dataset_id}/analyze")
def analyze_dataset(
    dataset_id: str,
    background_tasks: BackgroundTasks,
    force_refresh: bool = False,
    job_id: str = None,
    current_user: dict = Depends(get_current_user)
):
    dataset = DatasetService.get_metadata(dataset_id)
    if not dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")
    require_role(dataset_id, current_user["id"], dataset["user_id"], "annotator")
    revision = _revision(dataset)
    with _scan_lock:
        scan = _scans.get(dataset_id)
        if job_id and (not scan or scan["job_id"] != job_id):
            raise HTTPException(status_code=409, detail="Scan expired")
        if scan and (scan["status"] == "processing" or (job_id and scan["status"] == "failed")):
            return dict(scan)
    latest = QualitySnapshotService.get_latest_snapshot(dataset_id)
    if latest and latest.get("revision") == revision and (job_id or not force_refresh):
        return {"success": True, "status": "completed", "analysis": latest}
    if job_id:
        return {"success": False, "status": "failed"}
    with _scan_lock:
        current = _scans.get(dataset_id)
        if current is not scan or (current and current["status"] == "processing"):
            return {"status": "processing", "job_id": current["job_id"]}
        job = {"success": True, "status": "processing", "job_id": uuid.uuid4().hex}
        _scans[dataset_id] = job
        background_tasks.add_task(run_analysis_task, dataset_id, revision)
        return dict(job)


@router.get("/datasets/{dataset_id}/quality-history")
def get_quality_history(
    dataset_id: str,
    limit: int = 30,
    current_user: dict = Depends(get_current_user),
):
    """Return historical quality scores for a dataset (for trend charts)."""
    try:
        from app.services.database import DatasetService, QualitySnapshotService
        dataset = DatasetService.get_metadata(dataset_id)
        if not dataset:
            raise HTTPException(status_code=404, detail="Dataset not found")
        require_role(dataset_id, current_user["id"], dataset["user_id"], "viewer")

        history = QualitySnapshotService.get_history(dataset_id, min(limit, 100))
        return JSONResponse(content={"success": True, "history": history})
    except Exception as e:
        logger.error(f"Error fetching quality history: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e)) from e

@router.get("/datasets/{dataset_id}/uncertainty")
def analyze_uncertainty(dataset_id: str, current_user: dict = Depends(get_current_user)):
    """
    Analyze unlabeled images and return them sorted by uncertainty (active learning).
    Uncertainty is calculated as 1.0 - max_confidence.
    """
    try:

        from app.services.database import DatasetService
        from app.services.inference import YOLOInference

        dataset = DatasetService.get_metadata(dataset_id)
        if not dataset:
            raise HTTPException(status_code=404, detail="Dataset not found")
        require_role(dataset_id, current_user["id"], dataset["user_id"], "viewer")

        from app.db.session import db_cursor

        with db_cursor(dictionary=True) as cursor:
            cursor.execute("""
                SELECT id, filename, original_name, path, annotated, split, uploaded_at
                FROM dataset_images WHERE dataset_id = %s AND annotated = FALSE
                ORDER BY uploaded_at, id LIMIT 50
            """, (dataset_id,))
            unlabeled_images = cursor.fetchall()

        if not unlabeled_images:
            return JSONResponse(content={"success": True, "images": []})

        # Initialize model (use best available or default)
        model_name = "yolov8n.pt" # Default

        try:
            model = YOLOInference(model_name)
        except Exception as e:
            logger.warning(f"Failed to load model {model_name}, using default: {e}")
            model = YOLOInference("yolov8n.pt")

        datasets_dir = Path("datasets") / dataset_id / "images"

        scored_images = []

        for img in unlabeled_images:
            if img.get("uploaded_at"):
                img["uploaded_at"] = img["uploaded_at"].isoformat()
            img["status"] = "unlabeled"
            img_path = datasets_dir / img["filename"]
            if not img_path.exists():
                continue

            # Run inference
            results = model.predict(str(img_path), conf_threshold=0.25)

            # Calculate uncertainty: 1.0 - max_confidence
            if not results:
                # No detections = high uncertainty (or high certainty it's empty?)
                # For active learning, we typically want to check "hard" cases.
                uncertainty = 1.0
            else:
                max_conf = max([r.get("confidence", 0) for r in results])
                uncertainty = 1.0 - max_conf

            scored_images.append({
                **img,
                "uncertainty_score": round(uncertainty, 4),
                "detections_count": len(results)
            })

        # Sort by uncertainty (descending) -> highest uncertainty first
        scored_images.sort(key=lambda x: x["uncertainty_score"], reverse=True)

        return JSONResponse(content={
            "success": True,
            "images": scored_images,
            "total_unlabeled": dataset["total_images"] - dataset["annotated_images"],
            "analyzed_count": len(scored_images)
        })

    except Exception as e:
        logger.error(f"Error analyzing uncertainty: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e)) from e

