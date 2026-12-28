"""
Active Learning Endpoint

Collects low-confidence predictions from deployed models,
flags uncertain images for human review, and supports re-training loops.
"""

import json
import logging
from pathlib import Path
from typing import Dict, List, Tuple

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.api.v1.endpoints.auth import get_current_user
from app.core.access import require_role
from app.db.session import db_cursor, get_db_connection
from app.services import deployments
from app.services.database import AnnotationService, DatasetService

router = APIRouter()
logger = logging.getLogger(__name__)

_SERVER_ROOT = Path(__file__).resolve().parents[4]
_RUNS_BASE = (_SERVER_ROOT / "runs" / "detect").resolve()

active_learning_jobs: Dict[str, Dict] = {}


class CollectRequest(BaseModel):
    dataset_id: str
    model_job_id: str
    confidence_threshold: float = 0.5
    max_images: int = 50
    # "diversity" clusters the uncertain pool in embedding space and takes the
    # most uncertain image from each cluster; "uncertainty" keeps the original
    # behaviour of taking whatever scores lowest. Diversity is the default
    # because pure uncertainty sampling tends to return many near-identical
    # frames of one hard scene — all correctly flagged, all redundant to review.
    # It falls back to uncertainty automatically when the dataset has no
    # embeddings, so no client has to check first.
    sampling: str = "diversity"


class ApproveRequest(BaseModel):
    dataset_id: str
    image_ids: List[str] = Field(max_length=500)
    # Save the boxes as predictions to correct, rather than as finished labels.
    to_correct: bool = False


class RejectRequest(BaseModel):
    dataset_id: str
    image_ids: List[str]


# ---------------------------------------------------------------------------
# DB helpers
# ---------------------------------------------------------------------------

def _save_uncertain_batch(dataset_id: str, images: List[Dict]) -> None:
    """Upsert uncertain images for a dataset (replaces previous batch)."""
    connection = get_db_connection()
    if not connection:
        return
    try:
        cursor = connection.cursor()
        # Clear existing for this dataset first (full rescan replaces old results)
        cursor.execute("DELETE FROM uncertain_images WHERE dataset_id = %s", (dataset_id,))
        for img in images:
            cursor.execute(
                """INSERT INTO uncertain_images
                   (dataset_id, image_id, filename, low_confidence_detections,
                    high_confidence_detections, total_detections, min_confidence)
                   VALUES (%s, %s, %s, %s, %s, %s, %s)
                   ON DUPLICATE KEY UPDATE
                       low_confidence_detections = VALUES(low_confidence_detections),
                       high_confidence_detections = VALUES(high_confidence_detections),
                       total_detections = VALUES(total_detections),
                       min_confidence = VALUES(min_confidence)""",
                (
                    dataset_id,
                    img["image_id"],
                    img["filename"],
                    json.dumps(img.get("low_confidence_detections", [])),
                    json.dumps(img.get("high_confidence_detections", [])),
                    img.get("total_detections", 0),
                    img.get("min_confidence", 0),
                ),
            )
        connection.commit()
        cursor.close()
    except Exception as e:
        logger.error(f"Failed to save uncertain batch: {e}")
    finally:
        connection.close()


def _load_uncertain_images(dataset_id: str) -> List[Dict]:
    connection = get_db_connection()
    if not connection:
        return []
    try:
        cursor = connection.cursor(dictionary=True)
        cursor.execute(
            """SELECT image_id, filename, low_confidence_detections,
                      high_confidence_detections, total_detections, min_confidence
               FROM uncertain_images
               WHERE dataset_id = %s
               ORDER BY min_confidence ASC""",
            (dataset_id,),
        )
        rows = cursor.fetchall()
        cursor.close()
        for row in rows:
            row["low_confidence_detections"] = json.loads(row["low_confidence_detections"] or "[]")
            row["high_confidence_detections"] = json.loads(row["high_confidence_detections"] or "[]")
            row["needs_review"] = True
        return rows
    except Exception as e:
        logger.error(f"Failed to load uncertain images: {e}")
        return []
    finally:
        connection.close()


def _remove_uncertain_images(dataset_id: str, image_ids: set) -> None:
    if not image_ids:
        return
    connection = get_db_connection()
    if not connection:
        return
    try:
        cursor = connection.cursor()
        placeholders = ",".join(["%s"] * len(image_ids))
        cursor.execute(
            f"DELETE FROM uncertain_images WHERE dataset_id = %s AND image_id IN ({placeholders})",
            (dataset_id, *image_ids),
        )
        connection.commit()
        cursor.close()
    except Exception as e:
        logger.error(f"Failed to remove uncertain images: {e}")
    finally:
        connection.close()


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

def _require_project(dataset_id: str, current_user: dict, minimum: str) -> dict:
    """404 for an unknown project, 403 below *minimum* role. Returns the project."""
    dataset = DatasetService.get_metadata(dataset_id)
    if not dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")
    require_role(dataset_id, current_user["id"], dataset["user_id"], minimum)
    return dataset


def _apply_diversity(
    dataset_id: str, candidates: List[Dict], max_images: int
) -> Tuple[List[Dict], str]:
    """
    Narrow an over-collected uncertain pool to a visually spread-out subset.

    Returns (selected, strategy_actually_used). Any reason the embedding path
    cannot run — no index, numpy missing, a short pool — degrades to plain
    uncertainty ranking rather than failing the collection, because a reviewer
    waiting on a scan would rather have redundant images than none.
    """
    by_uncertainty = sorted(candidates, key=lambda c: c.get("min_confidence", 0.0))

    if len(candidates) <= max_images:
        return by_uncertainty[:max_images], "uncertainty"

    try:
        from app.api.v1.endpoints.search import _load_dataset_vectors
        from app.services import embeddings

        if not embeddings.is_available():
            return by_uncertainty[:max_images], "uncertainty"

        indexed_ids, matrix = _load_dataset_vectors(dataset_id)
        if matrix is None:
            return by_uncertainty[:max_images], "uncertainty"

        # Restrict the index to the candidate pool, keeping ids and rows aligned.
        position = {image_id: i for i, image_id in enumerate(indexed_ids)}
        rows, pool_ids, priority = [], [], []
        for candidate in candidates:
            i = position.get(candidate["image_id"])
            if i is None:
                continue
            rows.append(i)
            pool_ids.append(candidate["image_id"])
            # Higher priority = more uncertain, so the cluster winner is the
            # hardest image in its neighbourhood rather than an arbitrary one.
            priority.append(1.0 - float(candidate.get("min_confidence", 0.0)))

        # Too little of the pool is indexed for clustering to mean anything.
        if len(pool_ids) < max_images:
            return by_uncertainty[:max_images], "uncertainty"

        picked = set(embeddings.diverse_sample(
            matrix[rows], pool_ids, max_images, priority=priority
        ))
        if not picked:
            return by_uncertainty[:max_images], "uncertainty"

        selected = [c for c in by_uncertainty if c["image_id"] in picked]
        return selected[:max_images], "diversity"
    except Exception as e:
        logger.warning(f"Diversity sampling unavailable, using uncertainty: {e}")
        return by_uncertainty[:max_images], "uncertainty"


def _collect_task(
    dataset_id: str,
    model_job_id: str,
    confidence_threshold: float,
    max_images: int,
    sampling: str = "diversity",
):
    try:
        from PIL import Image as PILImage
        from PIL import ImageOps

        from app.api.v1.endpoints.inference import _get_job_model_type
        from app.services.trainer_factory import create_inference

        # Determine model path
        weights_dir = (_RUNS_BASE / f"job_{model_job_id}" / "weights").resolve()
        onnx_path = weights_dir / "best.onnx"
        pt_path = weights_dir / "best.pt"

        backend = _get_job_model_type(model_job_id)

        if onnx_path.exists() and backend == "yolo":
            model_path = str(onnx_path)
        elif pt_path.exists():
            model_path = str(pt_path)
        else:
            raise Exception("Model not found")

        # This always loaded YOLOInference, so a scan with a transformer or
        # torchvision run failed to load its checkpoint.
        inference = create_inference(model_path, backend)

        # Diversity sampling needs more candidates than it will keep, otherwise
        # there is nothing to choose between. Uncertainty-only stops as soon as
        # it has enough, which is the cheaper scan it has always been.
        want_diversity = sampling == "diversity"
        candidate_cap = max_images * 4 if want_diversity else max_images
        scan_limit = max_images * 6 if want_diversity else max_images * 3

        with db_cursor(dictionary=True) as cursor:
            cursor.execute("""
                SELECT id, path, filename FROM dataset_images
                WHERE dataset_id = %s ORDER BY uploaded_at, id LIMIT %s
            """, (dataset_id, max(0, scan_limit)))
            images = cursor.fetchall()

        uncertain = []
        for img_data in images:
            if len(uncertain) >= candidate_cap:
                break

            img_path = Path(img_data.get("path", ""))
            if not img_path.exists():
                continue

            try:
                with PILImage.open(img_path) as pil_img:
                    upright = ImageOps.exif_transpose(pil_img)
                    detections = deployments.with_fractions(
                        inference.predict(upright, conf_threshold=deployments.REVIEW_FLOOR), *upright.size)

                low_conf = [d for d in detections if d.get("confidence", 1.0) < confidence_threshold]
                high_conf = [d for d in detections if d.get("confidence", 1.0) >= confidence_threshold]

                if low_conf or (not detections):
                    uncertain.append({
                        "image_id": img_data["id"],
                        "filename": img_data.get("filename", ""),
                        "path": img_data.get("path", ""),
                        "low_confidence_detections": low_conf,
                        "high_confidence_detections": high_conf,
                        "total_detections": len(detections),
                        "min_confidence": min((d.get("confidence", 0) for d in detections), default=0),
                        "needs_review": True,
                    })
            except Exception as e:
                logger.warning(f"Failed to process image {img_data.get('filename')}: {e}")

        strategy = "uncertainty"
        if want_diversity:
            uncertain, strategy = _apply_diversity(dataset_id, uncertain, max_images)
        else:
            uncertain = sorted(
                uncertain, key=lambda c: c.get("min_confidence", 0.0)
            )[:max_images]

        _save_uncertain_batch(dataset_id, uncertain)

        active_learning_jobs[dataset_id] = {
            "status": "completed",
            "uncertain_count": len(uncertain),
            "sampling": strategy,
        }
    except Exception as e:
        logger.error(f"Active learning collection failed: {e}")
        active_learning_jobs[dataset_id] = {
            "status": "failed",
            "error": str(e)
        }


@router.post("/collect")
async def collect_uncertain(
    request: CollectRequest,
    background_tasks: BackgroundTasks,
    current_user: dict = Depends(get_current_user),
):
    """
    Run inference on dataset images and collect predictions with confidence
    below the threshold. These are flagged for human review.
    """
    dataset = DatasetService.get_metadata(request.dataset_id)
    if not dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")
    require_role(request.dataset_id, current_user["id"], dataset["user_id"], "annotator")

    # The run must be one the caller may use; any job id was accepted before.
    from app.api.v1.endpoints.training import _get_owned_job
    from app.core.license_policy import require_model_allowed, require_run_allowed
    job = _get_owned_job(request.model_job_id, current_user)
    require_run_allowed(job)
    from app.api.v1.endpoints.inference import require_detector_run
    require_detector_run(request.model_job_id)
    require_model_allowed(request.dataset_id, (job.get("config") or {}).get("model_name", ""))

    weights_dir = (_RUNS_BASE / f"job_{request.model_job_id}" / "weights").resolve()
    if not str(weights_dir).startswith(str(_RUNS_BASE)):
        raise HTTPException(status_code=400, detail="Invalid job ID")

    active_learning_jobs[request.dataset_id] = {
        "status": "processing"
    }

    if request.sampling not in ("diversity", "uncertainty"):
        raise HTTPException(
            status_code=400,
            detail="sampling must be 'diversity' or 'uncertainty'",
        )

    background_tasks.add_task(
        _collect_task,
        request.dataset_id,
        request.model_job_id,
        request.confidence_threshold,
        request.max_images,
        request.sampling,
    )

    return JSONResponse(content={
        "status": "processing",
        "message": "Scanning dataset in background"
    })

@router.get("/collect-status/{dataset_id}")
def get_collect_status(dataset_id: str, current_user: dict = Depends(get_current_user)):
    _require_project(dataset_id, current_user, "viewer")
    if dataset_id not in active_learning_jobs:
        # Default to completed if no job exists to prevent infinite polling
        return {"status": "completed", "uncertain_count": 0}
    return active_learning_jobs[dataset_id]


def _queue(dataset_id: str) -> List[Dict]:
    """Everything waiting for review: live captures first, then the last scan."""
    live = deployments.get(dataset_id)
    below = live["capture_below"] if live else 0.5
    captured = [{
        "image_id": item["id"],
        "filename": item["filename"],
        "name": item["original_name"],
        "source": "live",
        "low_confidence_detections": [d for d in item["detections"] if d["confidence"] < below],
        "high_confidence_detections": [d for d in item["detections"] if d["confidence"] >= below],
        "total_detections": len(item["detections"]),
        "min_confidence": min(d["confidence"] for d in item["detections"]),
        "needs_review": True,
    } for item in deployments.waiting(dataset_id)]
    return captured + [{**row, "source": "scan"} for row in _load_uncertain_images(dataset_id)]


@router.get("/uncertain/{dataset_id}")
def get_uncertain_images(
    dataset_id: str,
    current_user: dict = Depends(get_current_user),
):
    """List images with uncertain/low-confidence predictions that need human review."""
    _require_project(dataset_id, current_user, "viewer")
    images = _queue(dataset_id)
    return {
        "dataset_id": dataset_id,
        "total_uncertain": len(images),
        "images": images,
    }


def _label_scanned(dataset: dict, item: Dict, to_correct: bool) -> bool:
    """Save a scanned image's predictions, unless a person already labeled it."""
    with db_cursor(dictionary=True) as cursor:
        cursor.execute("""
            SELECT i.path, i.split, a.status FROM dataset_images i
            LEFT JOIN annotations a ON a.id = CONCAT(i.dataset_id, '_', i.id)
            WHERE i.dataset_id = %s AND i.id = %s
        """, (dataset["id"], item["image_id"]))
        image = cursor.fetchone()
    if not image or image["status"] in ("annotated", "reviewed"):
        return False
    from PIL import Image as PILImage
    from PIL import ImageOps

    detections = item["low_confidence_detections"] + item["high_confidence_detections"]
    with PILImage.open(image["path"]) as original:
        width, height = ImageOps.exif_transpose(original).size
    return AnnotationService.save_annotation(
        annotation_id=f"{dataset['id']}_{item['image_id']}", dataset_id=dataset["id"],
        image_id=item["image_id"], image_name=item["filename"], width=width, height=height,
        boxes=deployments.labels(detections, dataset["classes"]), split=image["split"],
        status="predicted" if to_correct else "annotated",
    )


@router.post("/approve")
def approve_predictions(
    request: ApproveRequest,
    current_user: dict = Depends(get_current_user),
):
    """
    Save the predictions on these images as labels and take them off the queue.

    A captured image joins the project here. An image with no usable box is
    left in the queue unless it is going to the annotator to be corrected, and
    labels a person made are never replaced.
    """
    dataset = _require_project(request.dataset_id, current_user, "annotator")
    wanted = list(dict.fromkeys(request.image_ids))
    scanned = {row["image_id"]: row for row in _load_uncertain_images(request.dataset_id)}
    status = "predicted" if request.to_correct else "annotated"
    approved, unlabeled, kept, done = 0, 0, 0, set()

    for item in deployments.waiting(request.dataset_id, wanted):
        boxes = deployments.labels(item["detections"], dataset["classes"])
        if not boxes and not request.to_correct:
            unlabeled += 1
        elif deployments.add_to_project(request.dataset_id, item, boxes, status):
            approved += 1

    for image_id in wanted:
        item = scanned.get(image_id)
        if not item:
            continue
        detections = item["low_confidence_detections"] + item["high_confidence_detections"]
        if not deployments.labels(detections, dataset["classes"]):
            if request.to_correct:
                done.add(image_id)
            else:
                unlabeled += 1
        elif _label_scanned(dataset, item, request.to_correct):
            approved += 1
            done.add(image_id)
        else:
            kept += 1
            done.add(image_id)
    _remove_uncertain_images(request.dataset_id, done)

    return {
        "success": True,
        "approved_count": approved,
        "unlabeled_count": unlabeled,
        "already_labeled_count": kept,
        "remaining_uncertain": len(_queue(request.dataset_id)),
    }


@router.post("/reject")
def reject_predictions(
    request: RejectRequest,
    current_user: dict = Depends(get_current_user),
):
    """
    Take these images off the queue. A captured image is deleted; an image that
    is already in the project stays there.
    """
    _require_project(request.dataset_id, current_user, "annotator")
    deployments.discard(request.dataset_id, request.image_ids)
    _remove_uncertain_images(request.dataset_id, set(request.image_ids))
    return {
        "success": True,
        "rejected_count": len(request.image_ids),
        "remaining_uncertain": len(_queue(request.dataset_id)),
    }


@router.delete("/clear/{dataset_id}")
def clear_uncertain(
    dataset_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Clear the images a scan found. Images captured from the live model stay."""
    _require_project(dataset_id, current_user, "annotator")
    _save_uncertain_batch(dataset_id, [])
    return {"success": True, "message": "Cleared uncertain predictions"}
