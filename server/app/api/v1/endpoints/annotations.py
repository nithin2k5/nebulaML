import asyncio
import json
import logging
import math
import os
import re
import tempfile
import uuid
import zipfile
from datetime import datetime
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Dict, List, Literal, Optional

import aiofiles
from fastapi import (
    APIRouter,
    BackgroundTasks,
    Body,
    Depends,
    File,
    Form,
    HTTPException,
    Request,
    UploadFile,
)
from fastapi.encoders import jsonable_encoder
from fastapi.responses import FileResponse, JSONResponse
from PIL import Image, ImageOps
from pydantic import BaseModel, Field, field_validator
from starlette.background import BackgroundTask

from app.api.v1.endpoints.auth import get_current_user, require_permission
from app.core import plans
from app.core.access import require_role
from app.db.session import db_cursor, get_db_connection
from app.services import class_manager, deployments, storage
from app.services.class_manager import ClassOperationError

# Add parent directory to path for imports
# sys.path.append(str(Path(__file__).parent.parent.parent))
from app.services.database import AnnotationService, DatasetService
from app.services.dataset_importer import ClassesNeeded, DatasetImporter
from app.services.zero_shot import BY_NAME, NameFinder, as_phrase

router = APIRouter()
logger = logging.getLogger(__name__)

_SERVER_ROOT = Path(__file__).resolve().parents[4]  # …/server/
_RUNS_BASE = (_SERVER_ROOT / "runs" / "detect").resolve()

export_jobs: Dict[str, Dict] = {}
auto_label_jobs: Dict[str, Dict] = {}

# Both dicts above are append-only: a row goes in when a job starts and nothing
# ever takes it out, so a long-running process accumulates one entry per export
# and per auto-label run until it is restarted. Clients only poll a job until it
# reaches a terminal state, so finished entries are dead weight almost
# immediately — but they have to survive long enough for the poll that observes
# the result, hence a retained tail rather than deleting on completion.
_FINISHED_JOB_RETENTION = 50
_TERMINAL_STATUSES = ("completed", "failed")


def _prune_finished_jobs(jobs: Dict[str, Dict], keep: int = _FINISHED_JOB_RETENTION) -> None:
    """Drop all but the most recent `keep` finished jobs, oldest first."""
    finished = [
        job_id for job_id, job in jobs.items()
        if job.get("status") in _TERMINAL_STATUSES
    ]
    for job_id in finished[:-keep] if keep else finished:
        jobs.pop(job_id, None)

class BoundingBox(BaseModel):
    x: float
    y: float
    width: float
    height: float
    class_id: int
    class_name: str
    confidence: Optional[float] = 1.0
    # What is written inside the box (e.g. a handwritten heat number). Boxes
    # that carry it become text-recognition samples in an "ocr" version.
    text: Optional[str] = None

MAX_BOX_TEXT = 64


def normalise_box_text(value) -> Optional[str]:
    """A box's transcription, trimmed; None when there is none.

    Raises 400 for anything that is not a short single line of text, since it
    becomes a training target and a file line in the OCR label set.
    """
    if value is None:
        return None
    if not isinstance(value, str):
        raise HTTPException(status_code=400, detail="Box text must be a string")
    text = " ".join(value.split())
    if not text:
        return None
    if len(text) > MAX_BOX_TEXT:
        raise HTTPException(status_code=400, detail=f"Box text is limited to {MAX_BOX_TEXT} characters")
    return text


def _is_number(value) -> bool:
    try:
        return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
    except OverflowError:
        return False


def check_boxes(boxes, width, height, annotation_type: str, num_classes: int) -> None:
    """Answer 400 for labels that could not be written to a label file.

    This runs before anything is stored. Such a label used to reach the
    database first and fail afterwards, so it stayed there and broke training.
    """
    def refuse(reason: str):
        raise HTTPException(status_code=400, detail=reason)

    if not isinstance(boxes, list) or not all(isinstance(box, dict) for box in boxes):
        refuse("boxes must be a list of labels")
    whole_image = annotation_type == "classification"
    if boxes and not whole_image and not all(_is_number(side) and side > 0 for side in (width, height)):
        refuse("The width and height of the image must be positive numbers")

    for number, box in enumerate(boxes, start=1):
        class_id = box.get("class_id")
        if not isinstance(class_id, int) or isinstance(class_id, bool):
            refuse(f"Label {number} needs a class_id that is a whole number")
        if class_id < 0 or (num_classes > 0 and class_id >= num_classes):
            refuse(f"class_id {class_id} is out of range for this dataset ({num_classes} classes)")
        if whole_image:
            continue
        shape = box.get("type") or "box"
        if shape in ("polygon", "line"):
            points = box.get("points")
            if not isinstance(points, list) or len(points) < 2 or not all(
                isinstance(point, dict) and _is_number(point.get("x")) and _is_number(point.get("y")) for point in points
            ):
                refuse(f"Label {number} needs at least two points, each with a number for x and y")
        elif not (_is_number(box.get("x")) and _is_number(box.get("y"))):
            refuse(f"Label {number} needs a number for x and y")
        elif shape != "joint" and not all(_is_number(box.get(side)) and box[side] > 0 for side in ("width", "height")):
            refuse(f"Label {number} needs a width and height above zero")


class ImageAnnotation(BaseModel):
    image_id: str
    image_name: str
    width: int
    height: int
    boxes: List[BoundingBox]
    status: Optional[str] = "annotated"  # unlabeled, predicted, annotated, reviewed

# A dataset name is a human label, but it is also pasted into export filenames.
# `Path(dir) / f"{name}_export.zip"` does not sanitise anything, so a name of
# "../../../../tmp/x" resolved outside the dataset directory entirely — an
# authenticated write (and read) anywhere on disk that ends in _export.zip.
#
# Two layers, because names already stored in the database were never checked:
# reject the dangerous ones on the way in, and derive a filesystem-safe stem at
# every point of use.
_UNSAFE_IN_FILENAME = re.compile(r"[^\w\-. ]", re.UNICODE)


def safe_name_stem(name: str, fallback: str = "dataset") -> str:
    """Reduce a dataset name to something that cannot escape its directory."""
    # Take the final component first: that alone defeats "a/../../b".
    stem = PurePosixPath(str(name or "")).name
    stem = PureWindowsPath(stem).name
    stem = _UNSAFE_IN_FILENAME.sub("_", stem)
    stem = stem.strip(". ").strip()
    return stem[:100] or fallback


def _validate_project_name(v: str) -> str:
    """Shared by create and the rename PATCH, which must agree on what is legal.

    A project name reaches the filesystem through export and download naming,
    which is why separators and dot-only names are rejected here rather than
    at the point of use.
    """
    v = (v or "").strip()
    if not v:
        raise ValueError("Dataset name cannot be empty")
    if len(v) > 100:
        raise ValueError("Dataset name must be 100 characters or fewer")
    if any(sep in v for sep in ("/", "\\", "\x00")):
        raise ValueError("Dataset name may not contain path separators")
    if v.strip(". ") == "":
        raise ValueError("Dataset name must contain more than dots and spaces")
    return v


class Dataset(BaseModel):
    name: str
    description: Optional[str] = ""
    classes: List[str] = Field(max_length=10_000)  # empty: taken from the first imported ZIP

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str) -> str:
        return _validate_project_name(v)

    @field_validator("classes")
    @classmethod
    def validate_classes(cls, v: List[str]) -> List[str]:
        return class_manager.clean_list(v)

class ExportRequest(BaseModel):
    split_ratio: float = 0.8
    config: Optional[Dict[str, bool]] = None


@router.post("/datasets/create")
async def create_dataset(
    dataset: Dataset,
    current_user: dict = Depends(require_permission("create_dataset"))
):
    """
    Create a new dataset
    """
    dataset_id = str(uuid.uuid4())

    # Save to database
    success = DatasetService.create_dataset(
        dataset_id=dataset_id,
        name=dataset.name,
        classes=dataset.classes,
        description=dataset.description or "",
        user_id=current_user["id"]
    )

    if not success:
        raise HTTPException(status_code=500, detail="Failed to create dataset in database")

    fallback = {
        "id": dataset_id,
        "name": dataset.name,
        "description": dataset.description,
        "classes": dataset.classes,
        "images": [],
        "created_at": datetime.now().isoformat(),
        "updated_at": datetime.now().isoformat()
    }

    # Create dataset directory
    dataset_dir = Path(f"datasets/{dataset_id}")
    dataset_dir.mkdir(parents=True, exist_ok=True)
    (dataset_dir / "images").mkdir(exist_ok=True)
    (dataset_dir / "labels").mkdir(exist_ok=True)

    # Get from database to return complete data
    db_dataset = DatasetService.get_dataset(dataset_id)
    dataset_data = db_dataset or fallback

    # Convert datetime objects to strings for JSON serialization
    return JSONResponse(content=jsonable_encoder({
        "success": True,
        "dataset_id": dataset_id,
        "dataset": dataset_data
    }))

@router.get("/datasets/cards")
def dataset_cards(current_user: dict = Depends(get_current_user)):
    """One row per visible dataset, without loading images or box JSON."""
    # Keep dataset_id first in the preview order even though it is constant per
    # project. MySQL 8.4 otherwise sorts every matching image in this subquery
    # instead of walking idx_project_upload backwards and stopping at one.
    user_id = current_user["id"]
    with db_cursor(dictionary=True) as cursor:
        cursor.execute("""
            SELECT d.id, d.name, d.description, d.classes, d.total_images, d.annotated_images,
                   d.created_at, d.updated_at, d.user_id, m.role,
                   (SELECT /*+ INDEX(i idx_project_upload) */ i.filename FROM dataset_images i WHERE i.dataset_id = d.id
                    ORDER BY i.dataset_id DESC, i.uploaded_at DESC, i.id DESC LIMIT 1) AS preview,
                   (SELECT /*+ INDEX(a idx_project_review) */ COUNT(DISTINCT a.image_id) FROM annotations a
                    WHERE a.dataset_id = d.id AND a.status = 'reviewed') AS reviewed_images
            FROM datasets d
            LEFT JOIN project_members m ON m.dataset_id = d.id AND m.user_id = %s
            WHERE d.user_id = %s OR m.id IS NOT NULL
            ORDER BY d.updated_at DESC, d.id
        """, (user_id, user_id))
        datasets = cursor.fetchall()
    for ds in datasets:
        role = ds.pop("role")
        ds["your_role"] = "owner" if ds.pop("user_id") == user_id else role
        if isinstance(ds["classes"], str):
            ds["classes"] = json.loads(ds["classes"])
        ds["stats"] = {key: ds.pop(key) for key in ("total_images", "annotated_images", "reviewed_images")}
    return {"datasets": datasets}


@router.get("/datasets/list")
def list_datasets(current_user: dict = Depends(get_current_user)):
    """
    List all datasets owned by or shared with the current user.
    """
    owned = DatasetService.list_datasets(user_id=current_user["id"])

    # Fetch datasets where the user is a project member but not the owner
    member_datasets = []
    conn = get_db_connection()
    if conn:
        try:
            cursor = conn.cursor(dictionary=True)
            cursor.execute(
                "SELECT dataset_id FROM project_members WHERE user_id = %s",
                (current_user["id"],),
            )
            member_ids = [r["dataset_id"] for r in cursor.fetchall()]
            owned_ids = {d["id"] for d in owned}
            for did in member_ids:
                if did not in owned_ids:
                    ds = DatasetService.get_dataset(did)
                    if ds:
                        member_datasets.append(ds)
        finally:
            conn.close()

    # Deduplicate by id (guard against any edge-case double-listing)
    seen_ids: set = set()
    all_datasets = []
    for ds in owned + member_datasets:
        if ds["id"] not in seen_ids:
            seen_ids.add(ds["id"])
            all_datasets.append(ds)

    return {"datasets": all_datasets}

@router.get("/datasets/summary")
async def get_datasets_summary(current_user: dict = Depends(get_current_user)):
    """
    Get aggregated statistics across all accessible datasets for the current user.
    Solves the N+1 API request problem on the dashboard.
    """
    connection = get_db_connection()
    if not connection:
        raise HTTPException(status_code=503, detail="Database connection failed")

    try:
        cursor = connection.cursor(dictionary=True)

        # Get all dataset IDs the user has access to
        cursor.execute("SELECT id FROM datasets WHERE user_id = %s", (current_user["id"],))
        owned_ids = [r["id"] for r in cursor.fetchall()]

        cursor.execute("SELECT dataset_id FROM project_members WHERE user_id = %s", (current_user["id"],))
        member_ids = [r["dataset_id"] for r in cursor.fetchall()]

        all_dataset_ids = list(set(owned_ids + member_ids))

        if not all_dataset_ids:
            return {
                "total_datasets": 0,
                "total_images": 0,
                "annotated_images": 0,
                "reviewed_images": 0
            }

        format_strings = ','.join(['%s'] * len(all_dataset_ids))

        # Aggregate counts from dataset_images
        cursor.execute(f"""
            SELECT
                COUNT(id) as total_images,
                SUM(CASE WHEN annotated = TRUE THEN 1 ELSE 0 END) as annotated_images
            FROM dataset_images
            WHERE dataset_id IN ({format_strings})
        """, tuple(all_dataset_ids))

        counts = cursor.fetchone()

        # Aggregate reviewed count from annotations table
        cursor.execute(f"""
            SELECT COUNT(DISTINCT image_id) as reviewed_images
            FROM annotations
            WHERE dataset_id IN ({format_strings}) AND status = 'reviewed'
        """, tuple(all_dataset_ids))

        reviewed = cursor.fetchone()

        return {
            "total_datasets": len(all_dataset_ids),
            "total_images": counts["total_images"] or 0,
            "annotated_images": counts["annotated_images"] or 0,
            "reviewed_images": reviewed["reviewed_images"] or 0
        }
    except Exception as e:
        logger.error(f"Error getting datasets summary: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e
    finally:
        cursor.close()
        connection.close()

@router.get("/datasets/{dataset_id}/overview")
def project_overview(dataset_id: str, current_user: dict = Depends(get_current_user)):
    dataset = DatasetService.get_metadata(dataset_id)
    if not dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")
    role = require_role(dataset_id, current_user["id"], dataset["user_id"], "viewer")
    with db_cursor(dictionary=True) as cursor:
        cursor.execute("""
            SELECT (SELECT COUNT(*) FROM dataset_versions
                    WHERE dataset_id = %s AND yaml_path <> '') AS version_count,
                   (SELECT COUNT(*) FROM monitoring_logs WHERE dataset_id = %s) AS monitoring_total
        """, (dataset_id, dataset_id))
        return {**dataset, "your_role": role, **cursor.fetchone()}


@router.get("/datasets/{dataset_id}")
def get_dataset(
    dataset_id: str,
    current_user: dict = Depends(get_current_user)
):
    """
    Get dataset details
    """
    # Get from database
    db_dataset = DatasetService.get_dataset(dataset_id)

    if not db_dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")

    role = require_role(dataset_id, current_user["id"], db_dataset["user_id"], "viewer")

    # The client needs the caller's own role to decide what to offer them. It
    # had no way to ask, so it showed every collaborator the admin-only steps
    # and let the server turn the click into a 403. require_role already
    # resolved this, so reporting it costs no extra query.
    return {**db_dataset, "your_role": role}


@router.get("/datasets/{dataset_id}/unannotated-images")
async def get_unannotated_images(
    dataset_id: str,
    current_user: dict = Depends(get_current_user)
):
    """
    Fetch unannotated images separately for a dataset
    """
    db_dataset = DatasetService.get_metadata(dataset_id)
    if not db_dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")

    require_role(dataset_id, current_user["id"], db_dataset["user_id"], "viewer")

    unannotated_images = DatasetService.get_unannotated_images(dataset_id)
    return {"images": unannotated_images, "count": len(unannotated_images)}


@router.post("/datasets/{dataset_id}/upload")
async def upload_images_to_dataset(
    dataset_id: str,
    files: List[UploadFile] = File(...),
    current_user: dict = Depends(get_current_user)
):
    """
    Upload images to a dataset
    """
    db_dataset = DatasetService.get_metadata(dataset_id)
    if not db_dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")

    require_role(dataset_id, current_user["id"], db_dataset["user_id"], "annotator")

    # Validate files list
    if not files or len(files) == 0:
        raise HTTPException(status_code=400, detail="No files provided")
    await asyncio.to_thread(plans.require_image_room, dataset_id)

    # Create dataset directory if it doesn't exist
    dataset_dir = Path(f"datasets/{dataset_id}/images")
    dataset_dir.mkdir(parents=True, exist_ok=True)

    uploaded_files = []
    errors = []

    # Validate and process each file
    for file in files:
        try:
            # Check if file has a filename
            if not file.filename:
                errors.append("Unknown file: Missing filename")
                continue

            # Validate file type
            if not file.content_type or not file.content_type.startswith('image/'):
                errors.append(f"{file.filename}: Not a valid image file (content-type: {file.content_type})")
                continue

            image_id = str(uuid.uuid4())
            file_ext = Path(file.filename).suffix.lower()

            # If no extension, try to infer from content type
            if not file_ext:
                content_type_map = {
                    'image/jpeg': '.jpg',
                    'image/jpg': '.jpg',
                    'image/png': '.png',
                    'image/gif': '.gif',
                    'image/bmp': '.bmp',
                    'image/webp': '.webp'
                }
                file_ext = content_type_map.get(file.content_type, '.jpg')

            # Ensure valid extension
            if file_ext not in ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp']:
                errors.append(f"{file.filename}: Unsupported image format ({file_ext})")
                continue

            new_filename = f"{image_id}{file_ext}"
            file_path = dataset_dir / new_filename

            # Read and write file (with size check)
            file_content = await file.read(50 * 1024 * 1024 + 1)

            # Validate file size (max 50MB per file)
            if len(file_content) > 50 * 1024 * 1024:  # 50MB
                errors.append(f"{file.filename}: File too large (max 50MB)")
                continue

            # Validate minimum file size (at least 100 bytes)
            if len(file_content) < 100:
                errors.append(f"{file.filename}: File too small or corrupted")
                continue

            # Write file
            async with aiofiles.open(file_path, 'wb') as out_file:
                await out_file.write(file_content)

            # Verify file was written
            if not file_path.exists() or file_path.stat().st_size == 0:
                errors.append(f"{file.filename}: Failed to write file")
                continue

            # Pixel-level image validation — confirm the file is actually decodeable
            try:
                from PIL import Image as PILImage
                with PILImage.open(file_path) as pil_img:
                    pil_img.verify()  # raises if corrupt
            except Exception:
                try:
                    file_path.unlink(missing_ok=True)
                except Exception:
                    pass
                errors.append(f"{file.filename}: Image is corrupt or unreadable (failed pixel validation)")
                continue

            image_info = {
                "id": image_id,
                "filename": new_filename,
                "original_name": file.filename,
                "path": str(file_path),
                "annotated": False,
                "split": None,  # train, val, test, or None
                "uploaded_at": datetime.now().isoformat()
            }

            uploaded_files.append(image_info)

        except Exception as e:
            error_msg = f"{file.filename if file.filename else 'Unknown file'}: {str(e)}"
            errors.append(error_msg)
            # logger.exception records the traceback itself; no manual format_exc.
            logger.exception(f"Error uploading file: {error_msg}")
            continue

    try:
        await asyncio.to_thread(DatasetService.insert_images, dataset_id, uploaded_files)
    except Exception as exc:
        for item in uploaded_files:
            Path(item["path"]).unlink(missing_ok=True)
        if isinstance(exc, plans.PlanLimitError):
            raise
        raise HTTPException(status_code=500, detail="Could not register uploaded images") from exc

    # Return response
    response_data = {
        "success": len(uploaded_files) > 0,
        "uploaded": len(uploaded_files),
        "files": uploaded_files
    }

    if errors:
        response_data["errors"] = errors
        response_data["error_count"] = len(errors)

    return JSONResponse(content=response_data)

@router.post("/save")
@router.post("/annotations/save")
async def save_annotation(
    background_tasks: BackgroundTasks,
    request: dict = Body(...),
    current_user: dict = Depends(get_current_user),
):
    """
    Save image annotations
    """
    dataset_id = request.get("dataset_id")
    image_id = request.get("image_id")
    image_name = request.get("image_name")
    width = request.get("width")
    height = request.get("height")
    boxes = request.get("boxes", [])
    status = request.get("status", "annotated") # Default to annotated if manually saved
    split = request.get("split")
    annotation_type = request.get("annotation_type", "detection")  # 'detection' or 'classification'

    if not dataset_id or not image_id:
        raise HTTPException(status_code=400, detail="dataset_id and image_id are required")

    # Verify dataset exists and caller has annotator or higher role
    db_dataset = DatasetService.get_metadata(dataset_id)
    if not db_dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")
    require_role(dataset_id, current_user["id"], db_dataset["user_id"], "annotator")

    # Verify image belongs to this dataset
    image_belongs = DatasetService.has_image(dataset_id, image_id)
    if not image_belongs:
        raise HTTPException(status_code=404, detail="Image not found in this dataset")

    if not isinstance(image_name, str) or not image_name:
        raise HTTPException(status_code=400, detail="image_name is required")
    if status not in ("unlabeled", "predicted", "annotated", "reviewed"):
        raise HTTPException(status_code=400, detail="Status must be 'unlabeled', 'predicted', 'annotated', or 'reviewed'")
    check_boxes(boxes, width, height, annotation_type, len(db_dataset.get("classes", [])))

    # Validate split if provided
    if split and split not in ["train", "val", "test"]:
        raise HTTPException(status_code=400, detail="Split must be 'train', 'val', or 'test'")

    for box in boxes:
        box_text = normalise_box_text(box.get("text"))
        if box_text is None:
            box.pop("text", None)
        else:
            box["text"] = box_text

    # Save to database
    annotation_id = f"{dataset_id}_{image_id}"
    progress = {}
    success = await asyncio.to_thread(
        AnnotationService.save_annotation, progress=progress, clear_split="split" in request and split is None,
        annotation_id=annotation_id,
        dataset_id=dataset_id,
        image_id=image_id,
        image_name=image_name,
        width=width,
        height=height,
        boxes=boxes,
        split=split,
        status=status,
        annotation_type=annotation_type
    )

    if not success:
        raise HTTPException(status_code=500, detail="Failed to save annotation to database")

    # Convert to YOLO format and save
    labels_dir = Path(f"datasets/{dataset_id}/labels")
    labels_dir.mkdir(exist_ok=True, parents=True)
    label_file = labels_dir / f"{Path(image_name).stem}.txt"

    with open(label_file, 'w') as f:
        if annotation_type == "classification":
            # Classification: store only class_id (whole-image label)
            for box in boxes:
                f.write(f"{box['class_id']}\n")
        else:
            # Detection/Segmentation
            for box in boxes:
                if width <= 0 or height <= 0:
                    continue

                box_type = box.get("type", "box")

                if box_type == "polygon" or box_type == "line":
                    points = box.get("points", [])
                    if len(points) < 2:
                        continue

                    # YOLO Segmentation format: class_id x1 y1 x2 y2 ... (normalized)
                    coords = []
                    for p in points:
                        norm_x = max(0.0, min(1.0, p["x"] / width))
                        norm_y = max(0.0, min(1.0, p["y"] / height))
                        coords.extend([f"{norm_x:.6f}", f"{norm_y:.6f}"])

                    f.write(f"{box['class_id']} {' '.join(coords)}\n")

                elif box_type == "joint":
                    # For joints/keypoints without bbox, a proxy bbox could be used or just a point format depending on YOLO configuration
                    # Standard YOLO pose format requires a bbox. We'll make a tiny bounding box around the point.
                    # format: class_id center_x center_y width height px py visibility ...
                    center_x = max(0.0, min(1.0, box["x"] / width))
                    center_y = max(0.0, min(1.0, box["y"] / height))
                    pw = 0.02
                    ph = 0.02
                    # simple bounding box fallback
                    f.write(f"{box['class_id']} {center_x:.6f} {center_y:.6f} {pw:.6f} {ph:.6f}\n")

                else:
                    # Standard Bounding Box
                    center_x = (box["x"] + box["width"] / 2) / width
                    center_y = (box["y"] + box["height"] / 2) / height
                    norm_width = box["width"] / width
                    norm_height = box["height"] / height

                    center_x = max(0.0, min(1.0, center_x))
                    center_y = max(0.0, min(1.0, center_y))
                    norm_width = max(0.0, min(1.0, norm_width))
                    norm_height = max(0.0, min(1.0, norm_height))

                    f.write(f"{box['class_id']} {center_x:.6f} {center_y:.6f} {norm_width:.6f} {norm_height:.6f}\n")

    # ── Auto-retrain trigger ─────────────────────────────────────────────
    # Only the cheap part runs here: count the save and, at the threshold,
    # reserve a training slot. Preflight and freezing a version read every
    # image in the dataset, so they run in a background thread — they used to
    # run inline in this async handler and stall every request on the server.
    try:
        from app.api.v1.endpoints import training as training_routes
        from app.services.database import AutoRetrainConfigService

        new_count = AutoRetrainConfigService.increment_annotation_count(dataset_id)
        if new_count > 0:
            cfg = AutoRetrainConfigService.get_config(dataset_id)
            threshold = cfg.get("min_new_annotations", 50)
            if cfg.get("enabled") and new_count >= threshold:
                # The run belongs to the project owner, not to whichever
                # annotator's save happened to cross the threshold.
                job_id = training_routes.start_auto_retrain(
                    background_tasks, dataset_id, db_dataset["user_id"], new_count
                )
                if job_id:
                    # Reset only once a run is actually reserved. Resetting
                    # first meant a full queue silently discarded the count,
                    # and the retrain it had earned never happened.
                    AutoRetrainConfigService.reset_annotation_count(dataset_id)
                    logger.info(
                        f"Auto-retrain job {job_id} reserved for dataset {dataset_id} "
                        f"({new_count}/{threshold} new annotations)"
                    )
                else:
                    logger.info(
                        f"Auto-retrain for {dataset_id} deferred: the training queue is full or the "
                        "owner's plan has no runs left. The next save tries again."
                    )
    except Exception as ar_err:
        # Never fail the annotation save because of auto-retrain errors
        logger.warning(f"Auto-retrain check failed (non-fatal): {ar_err}")

    return JSONResponse(content={
        "success": True,
        "annotation_id": annotation_id,
        "label_file": str(label_file),
        "progress": progress,
        "annotated": bool(boxes) and status != "unlabeled",
        "split": split,
        "annotation_type": annotation_type
    })

@router.get("/annotations/{dataset_id}/{image_id}")
def get_annotation(
    dataset_id: str,
    image_id: str,
    current_user: dict = Depends(get_current_user)
):
    _gallery_access(dataset_id, current_user)
    return AnnotationService.get_annotation(dataset_id, image_id) or {"boxes": []}


async def _export_task(job_id: str, dataset_id: str, split_ratio: float, augmentations: dict, dataset: dict, annotated_images: list, images_with_split: list):
    from app.services.dataset_manifest import build_lock

    def run():
        with build_lock(dataset_id):
            _write_export(job_id, dataset_id, split_ratio, augmentations, dataset, annotated_images, images_with_split)

    await asyncio.to_thread(run)


def _write_export(job_id, dataset_id, split_ratio, augmentations, dataset, annotated_images, images_with_split):
    try:
        import shutil
        import zipfile
        from pathlib import Path

        from PIL import Image, ImageOps

        export_jobs[job_id]["status"] = "running"
        export_jobs[job_id]["progress"] = 0

        dataset_dir = Path(f"datasets/{dataset_id}")

        if images_with_split:
            train_images = [img for img in annotated_images if img.get("split") == "train"]
            val_images = [img for img in annotated_images if img.get("split") == "val"]
            test_images = [img for img in annotated_images if img.get("split") == "test"]
            train_images.extend([img for img in annotated_images if not img.get("split")])
        else:
            import random
            random.shuffle(annotated_images)
            split_idx = int(len(annotated_images) * split_ratio)
            if split_idx == 0 and len(annotated_images) > 0:
                split_idx = 1
            train_images = annotated_images[:split_idx]
            val_images = annotated_images[split_idx:]
            test_images = []

        # Rebuild the split tree from scratch.
        #
        # This directory is reused across exports, and the copies below are
        # additive (mkdir exist_ok + copy2), so without clearing it an image
        # that moved train -> val between exports stayed in BOTH: the zip and
        # the generated data.yaml then validated the model on images it had
        # trained on, inflating mAP with nothing logged. Deleted images and
        # augmented copies from a previous run's settings lingered the same way.
        split_root = dataset_dir / "split"
        if split_root.exists():
            shutil.rmtree(split_root)

        train_dir = split_root / "train"
        val_dir = split_root / "val"
        test_dir = split_root / "test"

        splits = [
            (train_dir, train_images, "train"),
            (val_dir, val_images, "val"),
            (test_dir, test_images, "test")
        ]

        total_steps = len(annotated_images)
        current_step = 0

        def _transform_label_line(line: str, flip_horizontal: bool, flip_vertical: bool) -> str:
            parts = line.strip().split()
            if not parts:
                return ""
            if len(parts) == 5:
                cls, x, y, w, h = parts[0], float(parts[1]), float(parts[2]), float(parts[3]), float(parts[4])
                if flip_horizontal:
                    x = 1.0 - x
                if flip_vertical:
                    y = 1.0 - y
                return f"{cls} {x:.6f} {y:.6f} {w:.6f} {h:.6f}\n"
            if len(parts) >= 7 and (len(parts) % 2 == 1):
                cls = parts[0]
                coords = [float(p) for p in parts[1:]]
                for i in range(0, len(coords), 2):
                    if flip_horizontal:
                        coords[i] = 1.0 - coords[i]
                    if flip_vertical:
                        coords[i + 1] = 1.0 - coords[i + 1]
                return f"{cls} " + " ".join(f"{c:.6f}" for c in coords) + "\n"
            return line

        for split_dir, images, split_name in splits:
            if split_name in ["train", "val"] or images:
                (split_dir / "images").mkdir(parents=True, exist_ok=True)
                (split_dir / "labels").mkdir(parents=True, exist_ok=True)

            if images:
                for img in images:
                    src_img = dataset_dir / "images" / img["filename"]
                    dst_img = split_dir / "images" / img["filename"]
                    if src_img.exists():
                        shutil.copy2(src_img, dst_img)

                    label_name = f"{Path(img['filename']).stem}.txt"
                    src_label = dataset_dir / "labels" / label_name
                    dst_label = split_dir / "labels" / label_name
                    if src_label.exists():
                        shutil.copy2(src_label, dst_label)
                    else:
                        (dst_label).write_text("")

                    if split_name == "train" and augmentations and any(augmentations.values()):
                        try:
                            with Image.open(src_img) as im:
                                if augmentations.get("flipHorizontal"):
                                    aug_filename = f"aug_hflip_{img['filename']}"
                                    aug_img_path = split_dir / "images" / aug_filename
                                    aug_label_path = split_dir / "labels" / f"{Path(aug_filename).stem}.txt"
                                    im_flipped = ImageOps.mirror(im)
                                    im_flipped.save(aug_img_path)

                                    if src_label.exists():
                                        with open(src_label, 'r') as f_src, open(aug_label_path, 'w') as f_dst:
                                            for line in f_src:
                                                f_dst.write(_transform_label_line(line, True, False))
                                    else:
                                        aug_label_path.write_text("")

                                if augmentations.get("flipVertical"):
                                    aug_filename = f"aug_vflip_{img['filename']}"
                                    aug_img_path = split_dir / "images" / aug_filename
                                    aug_label_path = split_dir / "labels" / f"{Path(aug_filename).stem}.txt"
                                    im_flipped = ImageOps.flip(im)
                                    im_flipped.save(aug_img_path)

                                    if src_label.exists():
                                        with open(src_label, 'r') as f_src, open(aug_label_path, 'w') as f_dst:
                                            for line in f_src:
                                                f_dst.write(_transform_label_line(line, False, True))
                                    else:
                                        aug_label_path.write_text("")

                                if augmentations.get("noise"):
                                    aug_filename = f"aug_noise_{img['filename']}"
                                    aug_img_path = split_dir / "images" / aug_filename
                                    aug_label_path = split_dir / "labels" / f"{Path(aug_filename).stem}.txt"
                                    im_noise = im.convert("L").convert("RGB")
                                    im_noise.save(aug_img_path)
                                    if src_label.exists():
                                        shutil.copy2(src_label, aug_label_path)
                                    else:
                                        aug_label_path.write_text("")
                        except Exception as e:
                            logger.error(f"Augmentation failed for {img['filename']}: {e}")

                    current_step += 1
                    export_jobs[job_id]["progress"] = int((current_step / total_steps) * 80)

        split_path = (dataset_dir / 'split').resolve()
        yaml_content = f"""# YOLO Dataset Configuration
# Generated from dataset: {dataset['name']}

path: {split_path}
train: train/images
val: val/images
"""
        if test_images:
            yaml_content += "test: test/images\n"

        yaml_content += "\n# Classes\nnames:\n"
        for idx, class_name in enumerate(dataset["classes"]):
            yaml_content += f"  {idx}: {class_name}\n"
        yaml_content += f"\nnc: {len(dataset['classes'])}\n"

        yaml_path = dataset_dir / "data.yaml"
        with open(yaml_path, 'w') as f:
            f.write(yaml_content)

        zip_path = dataset_dir / f"{safe_name_stem(dataset['name'])}_export.zip"
        temporary_zip = zip_path.with_suffix(".zip.part")
        with zipfile.ZipFile(temporary_zip, "w", zipfile.ZIP_DEFLATED) as zipf:
            zipf.write(yaml_path, "data.yaml")
            for split_name in ["train", "val", "test"]:
                split_path = dataset_dir / "split" / split_name
                if split_path.exists():
                    for folder in ["images", "labels"]:
                        folder_path = split_path / folder
                        if folder_path.exists():
                            for file in folder_path.iterdir():
                                if file.is_file():
                                    arcname = f"{split_name}/{folder}/{file.name}"
                                    zipf.write(file, arcname)

        temporary_zip.replace(zip_path)
        export_jobs[job_id]["progress"] = 100
        export_jobs[job_id]["status"] = "completed"
        export_jobs[job_id]["yaml_path"] = str(yaml_path)
        export_jobs[job_id]["zip_path"] = str(zip_path)

    except Exception as e:
        logger.error(f"Export task failed: {str(e)}")
        export_jobs[job_id]["status"] = "failed"
        export_jobs[job_id]["error"] = str(e)


@router.post("/datasets/{dataset_id}/split")
def split_dataset(
    dataset_id: str,
    request: dict,
    current_user: dict = Depends(get_current_user)
):
    """
    Automatically re-balance dataset images into Train/Val/Test splits using stratified sampling.
    """
    db_dataset = DatasetService.get_dataset(dataset_id)
    if not db_dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")

    require_role(dataset_id, current_user["id"], db_dataset["user_id"], "admin")

    train_ratio = request.get("train", 0.7)
    val_ratio = request.get("val", 0.2)
    test_ratio = request.get("test", 0.1)

    # Normalize if they don't sum to 1.0 (with a small tolerance)
    total = train_ratio + val_ratio + test_ratio
    if abs(total - 1.0) > 0.01:
        if total == 0:
            train_ratio, val_ratio, test_ratio = 0.7, 0.2, 0.1
        else:
            train_ratio /= total
            val_ratio /= total
            test_ratio /= total

    # Fetch images and annotations
    images = db_dataset["images"]
    annotations = {ann['image_id']: ann['boxes'] for ann in AnnotationService.get_all_dataset_annotations(dataset_id)}

    # Merge annotations into images for the splitter
    for img in images:
        img['annotations'] = annotations.get(img['id'], [])

    # Perform stratified split
    from utils.dataset_utils import split_dataset_stratified
    splits = split_dataset_stratified(
        images=images,
        train_ratio=train_ratio,
        val_ratio=val_ratio,
        test_ratio=test_ratio
    )

    try:
        with db_cursor(commit=True) as cursor:
            for split_name, split_imgs in splits.items():
                for start in range(0, len(split_imgs), 500):
                    ids = [img["id"] for img in split_imgs[start:start + 500]]
                    placeholders = ",".join(["%s"] * len(ids))
                    cursor.execute(
                        f"UPDATE dataset_images SET split = %s WHERE dataset_id = %s AND id IN ({placeholders})",
                        (split_name, dataset_id, *ids),
                    )
            cursor.execute("UPDATE datasets SET updated_at = CURRENT_TIMESTAMP WHERE id = %s", (dataset_id,))

        return JSONResponse(content={
            "success": True,
            "message": f"Successfully split dataset: {len(splits['train'])} train, {len(splits['val'])} val, {len(splits['test'])} test",
            "counts": {
                "train": len(splits.get('train', [])),
                "val": len(splits.get('val', [])),
                "test": len(splits.get('test', []))
            }
        })
    except Exception as e:
        logger.error(f"Error splitting dataset: {e}")
        raise HTTPException(status_code=500, detail=f"Failed to apply splits: {str(e)}") from e
@router.get("/datasets/{dataset_id}/export-status/{job_id}")
async def get_export_status(dataset_id: str, job_id: str, current_user: dict = Depends(get_current_user)):
    # The only check here used to be job.dataset_id == dataset_id, which
    # compares one piece of caller input against another and says nothing about
    # whether the caller may see this dataset. Satisfying it was a matter of
    # passing the job's own dataset_id. Establish access to the dataset first,
    # the way every neighbouring endpoint does.
    db_dataset = DatasetService.get_metadata(dataset_id)
    if not db_dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")
    require_role(dataset_id, current_user["id"], db_dataset["user_id"], "viewer")

    if job_id not in export_jobs:
        raise HTTPException(status_code=404, detail="Job not found")
    job = export_jobs[job_id]
    if job.get("dataset_id") and job["dataset_id"] != dataset_id:
        # 404, not 403: the caller has access to the dataset they named, so
        # confirming this job exists under a different one tells them about
        # a dataset they may have no access to at all.
        raise HTTPException(status_code=404, detail="Job not found")

    # yaml_path and zip_path are absolute server paths; the client only needs
    # progress and outcome.
    return {
        k: v for k, v in job.items()
        if k in ("status", "progress", "dataset_id", "error")
    }


@router.post("/datasets/{dataset_id}/export")
async def export_dataset(
    dataset_id: str,
    background_tasks: BackgroundTasks,
    request: ExportRequest = Body(default_factory=ExportRequest),
    current_user: dict = Depends(get_current_user)
):
    split_ratio = request.split_ratio
    augmentations = request.config or {}

    db_dataset = DatasetService.get_dataset(dataset_id)
    if not db_dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")

    require_role(dataset_id, current_user["id"], db_dataset["user_id"], "admin")

    dataset = db_dataset

    annotated_images = list(dataset["images"])

    if not annotated_images:
        raise HTTPException(status_code=400, detail="No images in dataset")

    images_with_split = [img for img in annotated_images if img.get("split")]

    job_id = str(uuid.uuid4())
    _prune_finished_jobs(export_jobs)
    export_jobs[job_id] = {
        "status": "pending",
        "progress": 0,
        "dataset_id": dataset_id
    }

    background_tasks.add_task(
        _export_task,
        job_id, dataset_id, split_ratio, augmentations, dataset, annotated_images, images_with_split
    )

    return {
        "success": True,
        "job_id": job_id,
        "message": "Export started in the background"
    }


@router.get("/datasets/{dataset_id}/download")
async def download_dataset(
    dataset_id: str,
    current_user: dict = Depends(get_current_user)
):
    """
    Download exported dataset
    """
    db_dataset = DatasetService.get_metadata(dataset_id)
    if not db_dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")

    require_role(dataset_id, current_user["id"], db_dataset["user_id"], "admin")

    dataset = db_dataset
    zip_path = Path(f"datasets/{dataset_id}/{safe_name_stem(dataset['name'])}_export.zip")

    if not zip_path.exists():
        raise HTTPException(status_code=404, detail="Dataset not exported yet. Export first.")

    return FileResponse(
        path=str(zip_path),
        filename=f"{dataset['name']}_dataset.zip",
        media_type="application/zip"
    )

# Maximum size accepted for an uploaded dataset archive. The importer applies
# its own caps to what the archive *expands* to; this bounds what we are willing
# to spool to disk in the first place.
MAX_IMPORT_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024  # 2 GiB


@router.post("/datasets/{dataset_id}/import")
async def import_dataset(
    dataset_id: str,
    file: UploadFile = File(...),
    format_type: str = Form("yolo"),
    current_user: dict = Depends(get_current_user),
):
    """
    Import a COCO or YOLO dataset from a zip archive.

    A project without classes takes them from the archive, or answers 422 if
    the archive does not name them.

    DatasetImporter has been able to do this all along; it simply had no route
    in front of it, so the Upload tab's import control called a URL that did
    not exist.
    """
    db_dataset = DatasetService.get_metadata(dataset_id)
    if not db_dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")

    require_role(dataset_id, current_user["id"], db_dataset["user_id"], "admin")

    fmt = (format_type or "").strip().lower()
    if fmt not in ("yolo", "coco", "auto"):
        raise HTTPException(
            status_code=400, detail="format_type must be 'yolo', 'coco' or 'auto'"
        )

    if not (file.filename or "").lower().endswith(".zip"):
        raise HTTPException(status_code=400, detail="Upload a .zip archive")

    # Spool to a temp file rather than holding the upload in memory, and stop
    # as soon as it exceeds the cap instead of after reading the whole thing.
    tmp_fd, tmp_name = tempfile.mkstemp(suffix=".zip")
    written = 0
    try:
        with os.fdopen(tmp_fd, "wb") as tmp:
            while chunk := await file.read(1024 * 1024):
                written += len(chunk)
                if written > MAX_IMPORT_UPLOAD_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail=(
                            "Archive is larger than the "
                            f"{MAX_IMPORT_UPLOAD_BYTES // 1024 ** 3} GiB import limit"
                        ),
                    )
                tmp.write(chunk)

        if written == 0:
            raise HTTPException(status_code=400, detail="Uploaded file is empty")

        result = await asyncio.to_thread(DatasetImporter.import_zip, dataset_id, tmp_name, fmt)
    except HTTPException:
        raise
    except ClassesNeeded as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    except ValueError as e:
        # The importer raises this for class names it cannot use.
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:
        logger.exception("Dataset import failed for %s", dataset_id)
        raise HTTPException(status_code=500, detail=f"Import failed: {e}") from e
    finally:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass

    if not result.get("success"):
        raise HTTPException(
            status_code=400, detail=result.get("detail", "Import failed")
        )

    return result


class GalleryFilter(BaseModel):
    status: Literal["all", "annotated", "unannotated"] = "all"
    split: Literal["all", "train", "val", "test"] = "all"
    hits: Optional[List[str]] = Field(None, max_length=500)
    page: int = Field(0, ge=0)
    ids_only: bool = False

    def where(self, dataset_id):
        clauses, args = ["dataset_id = %s"], [dataset_id]
        if self.status != "all":
            clauses.append("annotated = %s")
            args.append(self.status == "annotated")
        if self.split != "all":
            clauses.append("split = %s")
            args.append(self.split)
        if self.hits is not None:
            placeholders = ",".join(["%s"] * len(self.hits))
            clauses.append(f"id IN ({placeholders})" if self.hits else "FALSE")
            args.extend(self.hits)
        return " AND ".join(clauses), args


def _gallery_access(dataset_id, current_user, role="viewer"):
    dataset = DatasetService.get_metadata(dataset_id)
    if not dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")
    require_role(dataset_id, current_user["id"], dataset["user_id"], role)


@router.post("/datasets/{dataset_id}/gallery")
def gallery(dataset_id: str, filters: GalleryFilter, current_user: dict = Depends(get_current_user)):
    _gallery_access(dataset_id, current_user)
    where, args = filters.where(dataset_id)
    with db_cursor(dictionary=True) as cursor:
        if filters.ids_only:
            cursor.execute(f"SELECT id FROM dataset_images WHERE {where}", tuple(args))
            return {"ids": [row["id"] for row in cursor.fetchall()]}
        cursor.execute(f"SELECT COUNT(*) AS total FROM dataset_images WHERE {where}", tuple(args))
        total = cursor.fetchone()["total"]
        order = "uploaded_at, id"
        if filters.hits:
            placeholders = ",".join(["%s"] * len(filters.hits))
            order = f"FIELD(id, {placeholders})"
            args.extend(filters.hits)
        page = min(filters.page, max(0, (total - 1) // 60))
        cursor.execute(
            f"SELECT id, filename, original_name, annotated, split FROM dataset_images WHERE {where} "
            f"ORDER BY {order} LIMIT 60 OFFSET %s", (*args, page * 60),
        )
        return {"images": cursor.fetchall(), "total": total, "page": page}


@router.post("/datasets/{dataset_id}/gallery/archive")
def gallery_archive(dataset_id: str, filters: GalleryFilter, current_user: dict = Depends(get_current_user)):
    _gallery_access(dataset_id, current_user)
    where, args = filters.where(dataset_id)
    with db_cursor() as cursor:
        cursor.execute(f"SELECT filename FROM dataset_images WHERE {where}", tuple(args))
        filenames = [row[0] for row in cursor.fetchall()]
    if not filenames:
        raise HTTPException(status_code=404, detail="No matching images")
    with tempfile.NamedTemporaryFile(suffix=".zip", delete=False) as tmp:
        path = Path(tmp.name)
    try:
        with zipfile.ZipFile(path, "w") as archive:
            for filename in filenames:
                name = Path(filename).name
                archive.write(Path("datasets") / dataset_id / "images" / name, f"images/{name}")
        return FileResponse(path, filename="images.zip", background=BackgroundTask(path.unlink, missing_ok=True))
    except Exception:
        path.unlink(missing_ok=True)
        raise


@router.post("/datasets/{dataset_id}/gallery/delete")
def delete_images(dataset_id: str, image_ids: List[str] = Body(..., min_length=1, max_length=500),
                  current_user: dict = Depends(get_current_user)):
    _gallery_access(dataset_id, current_user, "annotator")
    ids = sorted(set(image_ids))
    placeholders = ",".join(["%s"] * len(ids))
    where = f"dataset_id = %s AND id IN ({placeholders})"
    with db_cursor(dictionary=True, commit=True) as cursor:
        cursor.execute(f"SELECT id, filename, annotated FROM dataset_images WHERE {where} FOR UPDATE",
                       (dataset_id, *ids))
        rows = cursor.fetchall()
        if rows:
            from app.services.embedding_cache import invalidate

            # Annotation and embedding foreign keys cascade on image deletion.
            cursor.execute(f"DELETE FROM dataset_images WHERE {where}", (dataset_id, *ids))
            invalidate(cursor, dataset_id)
            cursor.execute("""
                UPDATE datasets SET total_images = GREATEST(0, total_images - %s),
                    annotated_images = GREATEST(0, annotated_images - %s) WHERE id = %s
            """, (len(rows), sum(bool(row["annotated"]) for row in rows), dataset_id))
    root = Path("datasets") / dataset_id
    for row in rows:
        name = Path(row["filename"]).name
        paths = [root / "images" / name, root / "labels" / (Path(name).stem + ".txt")]
        paths.extend(_thumbnail_path(dataset_id, name, width) for width in THUMBNAIL_WIDTHS)
        for path in paths:
            try:
                path.unlink(missing_ok=True)
            except OSError:
                logger.warning("Failed to remove file %s", path)
    return {"deleted": [row["id"] for row in rows]}


@router.delete("/datasets/{dataset_id}/images/{image_id}")
def delete_image(dataset_id: str, image_id: str, current_user: dict = Depends(get_current_user)):
    if not delete_images(dataset_id, [image_id], current_user)["deleted"]:
        raise HTTPException(status_code=404, detail="Image not found")
    return {"success": True, "message": "Image deleted"}


@router.delete("/datasets/{dataset_id}")
def delete_dataset(
    dataset_id: str,
    current_user: dict = Depends(get_current_user)
):
    """
    Delete a dataset, with its frozen versions and published copies
    """
    db_dataset = DatasetService.get_metadata(dataset_id)
    if not db_dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")

    require_role(dataset_id, current_user["id"], db_dataset["user_id"], "owner")

    with db_cursor() as cursor:
        folders = storage.project_folders(cursor, dataset_id)
    if not DatasetService.delete_dataset(dataset_id):
        raise HTTPException(status_code=500, detail="Could not delete the project")
    storage.remove(folders)
    return {"success": True, "message": "Dataset deleted"}

@router.get("/datasets/{dataset_id}/progress")
def dataset_progress(dataset_id: str, current_user: dict = Depends(get_current_user)):
    dataset = DatasetService.get_metadata(dataset_id)
    if not dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")
    require_role(dataset_id, current_user["id"], dataset["user_id"], "viewer")
    return {key: dataset[key] for key in ("total_images", "annotated_images")}


@router.get("/datasets/{dataset_id}/stats")
def get_dataset_stats(
    dataset_id: str,
    current_user: dict = Depends(get_current_user)
):
    """
    Get dataset statistics
    """
    # Get from database
    db_dataset = DatasetService.get_metadata(dataset_id)
    if not db_dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")

    require_role(dataset_id, current_user["id"], db_dataset["user_id"], "viewer")

    stats = AnnotationService.get_dataset_stats(dataset_id)
    return stats

# ---------------------------------------------------------------------------
# Project and class editing
#
# `datasets.classes` was write-once until now: it was set at create time and
# `DatasetService.update_dataset` existed but had no caller, so correcting a
# typo in a class name or folding two labels that turned out to mean the same
# thing meant editing MySQL by hand. The index rewrite that makes deletes and
# merges safe lives in `services/class_manager.py`.
#
# These all require `admin` rather than `annotator`: a delete discards every
# box of that class across the dataset, and a merge is not reversible from the
# UI either.
# ---------------------------------------------------------------------------


class DatasetPatch(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    # "any" or "permissive"; see app/core/license_policy.py
    license_policy: Optional[Literal["any", "permissive"]] = None

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: Optional[str]) -> Optional[str]:
        return v if v is None else _validate_project_name(v)


class ClassNameBody(BaseModel):
    name: str


class ClassMergeBody(BaseModel):
    sources: List[int]
    target: int


def _require_class_admin(dataset_id: str, current_user: dict) -> dict:
    """Load the dataset and assert the caller may reshape its class list."""
    db_dataset = DatasetService.get_dataset(dataset_id)
    if not db_dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")
    require_role(dataset_id, current_user["id"], db_dataset["user_id"], "admin")
    return db_dataset


def _log_class_activity(dataset_id: str, user_id: int, action: str, details: dict) -> None:
    """Record a class edit on the project activity log.

    Best-effort: a class change that already committed should not report
    failure because its audit line did not insert.
    """
    try:
        with db_cursor(commit=True) as cursor:
            cursor.execute(
                "INSERT INTO activity_logs (dataset_id, user_id, action, details) "
                "VALUES (%s, %s, %s, %s)",
                (dataset_id, user_id, action, json.dumps(details)),
            )
    except Exception as e:  # noqa: BLE001 - audit must never break the write
        logger.warning("Could not log %s on dataset %s: %s", action, dataset_id, e)


def _run_class_plan(dataset_id: str, current_user: dict, action: str, planner, details: dict):
    """Plan, apply and log one class operation.

    `planner` is a zero-argument callable so the planner's validation errors
    are raised inside this one try block and turn into a 400 in one place,
    rather than every route repeating the same handler.
    """
    try:
        new_classes, mapping = planner()
    except ClassOperationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e

    stats = class_manager.apply(dataset_id, new_classes, mapping)
    _log_class_activity(
        dataset_id, current_user["id"], action, {**details, "result": stats}
    )
    return {"success": True, "classes": new_classes, **stats}


@router.patch("/datasets/{dataset_id}")
async def update_dataset_details(
    dataset_id: str,
    patch: DatasetPatch,
    current_user: dict = Depends(get_current_user),
):
    """Rename a project, edit its description, or set its model licence policy."""
    _require_class_admin(dataset_id, current_user)

    fields = {
        k: v for k, v in patch.model_dump(exclude_unset=True).items() if v is not None
    }
    if not fields:
        raise HTTPException(status_code=400, detail="Nothing to update")

    if not DatasetService.update_dataset(dataset_id, **fields):
        raise HTTPException(status_code=500, detail="Failed to update project")

    _log_class_activity(
        dataset_id, current_user["id"], "project_updated", {"fields": sorted(fields)}
    )
    return {"success": True, "dataset": DatasetService.get_dataset(dataset_id)}


@router.get("/datasets/{dataset_id}/classes")
async def list_dataset_classes(
    dataset_id: str,
    current_user: dict = Depends(get_current_user),
):
    """The class list with how many boxes use each one.

    The counts are what make a delete decidable — "background: 4 instances" is
    the signal that a class was a mistake.
    """
    db_dataset = DatasetService.get_dataset(dataset_id)
    if not db_dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")
    require_role(dataset_id, current_user["id"], db_dataset["user_id"], "viewer")

    classes = db_dataset.get("classes", []) or []
    counts = class_manager.instance_counts(dataset_id, len(classes))
    return {
        "classes": [
            {"index": i, "name": name, "instances": counts[i]}
            for i, name in enumerate(classes)
        ]
    }


@router.post("/datasets/{dataset_id}/classes")
async def add_dataset_class(
    dataset_id: str,
    body: ClassNameBody,
    current_user: dict = Depends(get_current_user),
):
    """Append a class. Existing annotations keep their indices."""
    classes = _require_class_admin(dataset_id, current_user).get("classes", []) or []
    return _run_class_plan(
        dataset_id,
        current_user,
        "class_added",
        lambda: class_manager.plan_add(classes, body.name),
        {"name": (body.name or "").strip()},
    )


@router.patch("/datasets/{dataset_id}/classes/{index}")
async def rename_dataset_class(
    dataset_id: str,
    index: int,
    body: ClassNameBody,
    current_user: dict = Depends(get_current_user),
):
    """Rename one class. Indices stay put; stored box names are refreshed."""
    classes = _require_class_admin(dataset_id, current_user).get("classes", []) or []
    return _run_class_plan(
        dataset_id,
        current_user,
        "class_renamed",
        lambda: class_manager.plan_rename(classes, index, body.name),
        {
            "from": classes[index] if 0 <= index < len(classes) else None,
            "to": (body.name or "").strip(),
        },
    )


@router.post("/datasets/{dataset_id}/classes/merge")
async def merge_dataset_classes(
    dataset_id: str,
    body: ClassMergeBody,
    current_user: dict = Depends(get_current_user),
):
    """Fold one or more classes into another, keeping all of their boxes."""
    classes = _require_class_admin(dataset_id, current_user).get("classes", []) or []
    return _run_class_plan(
        dataset_id,
        current_user,
        "classes_merged",
        lambda: class_manager.plan_merge(classes, body.sources, body.target),
        {
            "sources": [classes[i] for i in body.sources if 0 <= i < len(classes)],
            "target": classes[body.target] if 0 <= body.target < len(classes) else None,
        },
    )


@router.delete("/datasets/{dataset_id}/classes/{index}")
async def delete_dataset_class(
    dataset_id: str,
    index: int,
    current_user: dict = Depends(get_current_user),
):
    """Remove a class and every box that used it."""
    classes = _require_class_admin(dataset_id, current_user).get("classes", []) or []
    return _run_class_plan(
        dataset_id,
        current_user,
        "class_deleted",
        lambda: class_manager.plan_delete(classes, index),
        {"name": classes[index] if 0 <= index < len(classes) else None},
    )


@router.put("/datasets/{dataset_id}/images/{image_id}/split")
async def update_image_split(
    dataset_id: str,
    image_id: str,
    request: dict,
    current_user: dict = Depends(get_current_user)
):
    """
    Update the split assignment for an image
    """
    # Check if dataset exists and user has access
    db_dataset = DatasetService.get_metadata(dataset_id)
    if not db_dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")

    require_role(dataset_id, current_user["id"], db_dataset["user_id"], "annotator")

    split = request.get("split")
    if split and split not in ["train", "val", "test"]:
        raise HTTPException(status_code=400, detail="Split must be 'train', 'val', or 'test'")

    # Update in database
    success = DatasetService.update_image_split(dataset_id, image_id, split)

    if not success:
        raise HTTPException(status_code=500, detail="Failed to update split in database")

    return JSONResponse(content={
        "success": True,
        "image_id": image_id,
        "split": split
    })


def _resolve_auto_label_model(
    model_name: str, job_id: Optional[str], current_user: dict, dataset_id: Optional[str] = None
) -> tuple:
    """Turn the caller's model choice into (weights path, backend).

    Two kinds of choice are valid. A trained run — the modal sends its
    directory name, `job_<id>`, from the models list — resolves through the
    same access rule as every other job endpoint, and runs on that run's own
    backend. A stock checkpoint must be one the model registry knows.

    This used to pass model_name straight to the loader, so a run name was
    treated as a file path and failed, and any other string was loaded as a
    path on the server — a .pt file is a pickle. A job_id whose weights were
    missing silently fell back to COCO yolov8n.

    The model must also pass the licence policy of the project being labelled,
    and a run that of the project it was trained on.
    """
    from app.api.v1.endpoints.training import _get_owned_job
    from app.core.license_policy import require_model_allowed, require_run_allowed
    from app.services.model_registry import get_allowed_model_keys, get_backend, get_task

    run_id = job_id or (model_name[len("job_"):] if model_name.startswith("job_") else None)
    if run_id:
        job = _get_owned_job(run_id, current_user)
        require_run_allowed(job)
        from app.api.v1.endpoints.inference import require_detector_run
        require_detector_run(run_id)
        require_model_allowed(dataset_id, (job.get("config") or {}).get("model_name", ""))
        weights = _RUNS_BASE / f"job_{run_id}" / "weights" / "best.pt"
        if not weights.exists():
            raise HTTPException(status_code=404, detail="That training run has no weights to label with")
        base = (job.get("config") or {}).get("model_name", "")
        return str(weights), job.get("model_type") or get_backend(base)

    if model_name == BY_NAME:
        return BY_NAME, BY_NAME
    if model_name not in get_allowed_model_keys():
        raise HTTPException(status_code=400, detail=f"Unknown model '{model_name}'")
    if get_task(model_name) == "ocr":
        raise HTTPException(status_code=400, detail="A text-recognition model cannot draw boxes")
    require_model_allowed(dataset_id, model_name)
    return model_name, get_backend(model_name)


# Two everyday names of the stock models that end in the name of something else.
_NOT_WHAT_THEY_END_IN = {"hot dog", "teddy bear"}


def _class_for(found: str, classes: List[str]) -> int:
    """Which class a model's own name for an object belongs to, or -1.

    The same name, or its last words: "cell phone" is a phone. Any shared
    letters used to count, so a project with the class "car" got every carrot.
    """
    if found in classes:
        return classes.index(found)
    names = [as_phrase(name) for name in classes]
    found = as_phrase(found)
    if found in names:
        return names.index(found)
    if found in _NOT_WHAT_THEY_END_IN:
        return -1
    ends = [i for i, name in enumerate(names) if name and found.endswith(" " + name)]
    return max(ends, key=lambda i: len(names[i]), default=-1)


def _read_upright(path: Path) -> Image.Image:
    """The photo as a browser shows it, so that boxes land where they are seen."""
    with Image.open(path) as photo:
        return ImageOps.exif_transpose(photo).convert("RGB")


def _phrases(sent: Optional[str], classes: List[str]) -> Dict[str, str]:
    """The words to look for, per class. A class without its own is its name."""
    try:
        own = json.loads(sent) if sent else {}
    except ValueError:
        own = None
    if not isinstance(own, dict) or not all(isinstance(words, str) for words in own.values()):
        raise HTTPException(status_code=400, detail="The words to look for could not be read")
    return {name: own.get(name, "").strip() or name for name in classes}


async def _auto_label_task(job_id: str, dataset_id: str, dataset: dict, target_images: list,
                           model_path: str, model_type: str, confidence: float,
                           phrases: Optional[Dict[str, str]] = None):
    try:
        from app.services.trainer_factory import create_inference

        auto_label_jobs[job_id]["status"] = "running"
        auto_label_jobs[job_id]["progress"] = 0

        if model_type == BY_NAME:
            local_model = NameFinder(phrases or {})
        else:
            local_model = await asyncio.to_thread(create_inference, model_path, model_type)

        count = skipped = 0
        problem = None  # what went wrong last
        total_steps = len(target_images)
        current_step = 0

        for img in target_images:
            image_path = Path(img["path"])
            if not image_path.exists():
                current_step += 1
                auto_label_jobs[job_id]["progress"] = int((current_step / total_steps) * 100)
                continue

            try:
                # Off the event loop: a model forward pass per image used to stall
                # every other request for as long as the job ran.
                photo = await asyncio.to_thread(_read_upright, image_path)
                detections = await asyncio.to_thread(local_model.predict, photo, conf_threshold=confidence)
            except Exception as e:
                # One damaged photo is no reason to stop labeling the others.
                logger.warning("Auto-label skipped image %s: %s", img["id"], e)
                skipped, problem = skipped + 1, e
                current_step += 1
                auto_label_jobs[job_id]["progress"] = int((current_step / total_steps) * 100)
                continue

            boxes = []
            width, height = photo.size

            for det in detections:
                bbox = det["bbox"]
                w = bbox[2] - bbox[0]
                h = bbox[3] - bbox[1]
                x = bbox[0]
                y = bbox[1]

                class_id = _class_for(det["class_name"], dataset["classes"])

                if class_id != -1:
                    boxes.append({
                        "x": x,
                        "y": y,
                        "width": w,
                        "height": h,
                        "class_id": class_id,
                        "class_name": dataset["classes"][class_id],
                        "confidence": det["confidence"]
                    })

            if boxes:
                annotation_id = f"{dataset_id}_{img['id']}"
                saved = await asyncio.to_thread(
                    AnnotationService.save_annotation,
                    annotation_id=annotation_id,
                    dataset_id=dataset_id,
                    image_id=img['id'],
                    image_name=img['filename'],
                    width=width,
                    height=height,
                    boxes=boxes,
                    split=img.get("split"),
                    status="predicted"
                )

                if saved:
                    count += 1

            current_step += 1
            auto_label_jobs[job_id]["progress"] = int((current_step / total_steps) * 100)

        if problem and skipped == total_steps:
            raise problem
        auto_label_jobs[job_id].update(status="completed", progress=100, labeled_count=count, skipped_count=skipped)

    except Exception as e:
        logger.error(f"Auto-label task failed: {str(e)}")
        auto_label_jobs[job_id]["status"] = "failed"
        auto_label_jobs[job_id]["error"] = str(e)


@router.get("/datasets/{dataset_id}/auto-label-status/{job_id}")
async def get_auto_label_status(dataset_id: str, job_id: str, current_user: dict = Depends(get_current_user)):
    db_dataset = DatasetService.get_metadata(dataset_id)
    if not db_dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")
    require_role(dataset_id, current_user["id"], db_dataset["user_id"], "annotator")

    job = auto_label_jobs.get(job_id)
    if not job or job["dataset_id"] != dataset_id:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


@router.post("/auto-label")
async def auto_label_images(
    background_tasks: BackgroundTasks,
    dataset_id: str = Form(...),
    image_ids: str = Form(...),
    model_name: str = Form("yolov8n.pt"),
    confidence: float = Form(0.25),
    job_id: Optional[str] = Form(None),
    prompts: Optional[str] = Form(None),
    current_user: dict = Depends(get_current_user)
):
    db_dataset = DatasetService.get_dataset(dataset_id)
    if not db_dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")

    require_role(dataset_id, current_user["id"], db_dataset["user_id"], "annotator")

    dataset = db_dataset

    model_path, model_type = _resolve_auto_label_model(model_name, job_id, current_user, dataset_id)
    phrases = _phrases(prompts, dataset["classes"]) if model_type == BY_NAME else None

    target_images = []

    # What a person drew or reviewed is never a target. "unlabeled" also leaves
    # the suggestions of an earlier run alone; anything else replaces them.
    replaceable = {"unlabeled"} if image_ids == "unlabeled" else {"unlabeled", "predicted"}
    target_images = [img for img in dataset.get("images", []) if (img.get("status") or "unlabeled") in replaceable]
    if image_ids not in ("all", "unlabeled"):
        ids = set(image_ids.split(","))
        target_images = [img for img in target_images if img["id"] in ids]

    if not target_images:
        raise HTTPException(status_code=400, detail="There are no images left to label: labels you drew or reviewed are kept.")

    task_job_id = str(uuid.uuid4())
    _prune_finished_jobs(auto_label_jobs)
    auto_label_jobs[task_job_id] = {
        "dataset_id": dataset_id,
        "status": "pending",
        "progress": 0,
        "total": len(target_images)
    }

    background_tasks.add_task(
        _auto_label_task,
        task_job_id, dataset_id, dataset, target_images, model_path, model_type, confidence, phrases
    )

    return {
        "success": True,
        "job_id": task_job_id,
        "message": "Auto-labeling started in the background"
    }


# Widths the thumbnail cache will produce. The filmstrip asks for the smallest
# one; the larger is there for a denser grid without a second round of changes.
THUMBNAIL_WIDTHS = {160, 320}


def _thumbnail_path(dataset_id: str, safe_filename: str, width: int) -> Path:
    return Path(f"datasets/{dataset_id}/thumbs/{width}/{safe_filename}")


def _ensure_thumbnail(source: Path, thumb: Path, width: int) -> bool:
    """
    Make sure a thumbnail of *source* exists at *thumb*, regenerating it when the
    source has changed since. Returns False if one could not be produced, so the
    caller can fall back to serving the original rather than failing the request.
    """
    try:
        if thumb.exists() and thumb.stat().st_mtime >= source.stat().st_mtime:
            return True

        from PIL import Image as PILImage

        thumb.parent.mkdir(parents=True, exist_ok=True)
        with PILImage.open(source) as im:
            if im.width <= width:
                # Already small enough that a copy would only waste disk.
                return False
            # Read the format before thumbnail(), which does not preserve it, and
            # pass it to save() explicitly: the staging name below ends in .part,
            # from which Pillow cannot infer one.
            fmt = im.format or "JPEG"
            im.thumbnail((width, width * 4), PILImage.LANCZOS)
            # Write beside the target and move into place, so a reader never
            # sees a half-written file when two requests race on the same image.
            staging = thumb.with_suffix(thumb.suffix + f".{os.getpid()}.part")
            im.save(staging, format=fmt)
            os.replace(staging, thumb)
        return True
    except Exception as e:
        logger.warning(f"Could not build thumbnail for {source} at w={width}: {e}")
        return False


@router.get("/image/{dataset_id}/{image_filename}")
def serve_image(
    dataset_id: str,
    image_filename: str,
    request: Request,
    token: Optional[str] = None,
    w: Optional[int] = None,
):
    """
    Serve an image file.
    Accepts auth via Bearer header OR ?token= query param so <img src> tags work.

    Pass ?w= for a downscaled copy, cached on disk. The annotator's filmstrip
    used to point at the full-resolution file for every thumbnail, so scrolling
    a set of large photos pulled megabytes per frame to fill a 64px box.
    """
    from app.core.rbac import decode_access_token

    # The docstring has always promised the Authorization header, but only the
    # query parameter was ever read — so every non-browser client (and anything
    # that would rather keep its token out of a URL) got a 401 here. Prefer the
    # header; fall back to ?token= for <img src>, which cannot send one.
    bearer = request.headers.get("Authorization", "")
    header_token = bearer[7:].strip() if bearer.lower().startswith("bearer ") else None

    payload = None
    for candidate in (header_token, token):
        if candidate:
            payload = decode_access_token(candidate)
            if payload:
                break
    if not payload:
        raise HTTPException(status_code=401, detail="Authentication required to view images")

    db_dataset = DatasetService.get_metadata(dataset_id)
    if not db_dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")

    require_role(dataset_id, payload["user_id"], db_dataset["user_id"], "viewer")

    # Reject any path-traversal attempt; only a bare filename may be requested.
    safe_filename = Path(image_filename).name
    if safe_filename != image_filename or safe_filename in ("", ".", ".."):
        raise HTTPException(status_code=400, detail="Invalid image filename")

    image_path = Path(f"datasets/{dataset_id}/images/{safe_filename}")
    if not image_path.exists():
        # Captured from the live model and still waiting for review.
        image_path = deployments.image_path(dataset_id, safe_filename)

    if not image_path.exists():
        raise HTTPException(status_code=404, detail=f"Image not found: {safe_filename}")

    # Determine media type based on extension
    ext = image_filename.lower().split('.')[-1]
    media_types = {
        'jpg': 'image/jpeg',
        'jpeg': 'image/jpeg',
        'png': 'image/png',
        'gif': 'image/gif',
        'webp': 'image/webp'
    }
    media_type = media_types.get(ext, 'image/jpeg')

    # A downscaled copy, if one was asked for. Widths are an allowlist rather
    # than a free integer so a caller cannot fill the disk with one cache
    # directory per pixel width.
    if w is not None:
        if w not in THUMBNAIL_WIDTHS:
            raise HTTPException(
                status_code=400,
                detail=f"Unsupported width. Choose one of: {sorted(THUMBNAIL_WIDTHS)}",
            )
        thumb_path = _thumbnail_path(dataset_id, safe_filename, w)
        if _ensure_thumbnail(image_path, thumb_path, w):
            image_path = thumb_path

    return FileResponse(
        path=str(image_path),
        media_type=media_type,
        headers={
            "Access-Control-Allow-Origin": "*",
            # `public` let any shared cache along the path store a per-user
            # authorised image and hand it to a different viewer. The browser
            # may still cache it for this user; nothing in between may.
            "Cache-Control": "private, max-age=3600",
            # ?token= puts a credential in the URL, which travels in Referer on
            # any outbound navigation from a page that embeds the image.
            "Referrer-Policy": "no-referrer",
        }
    )


@router.get("/datasets/{dataset_id}/download-format")
def download_format(
    dataset_id: str,
    format: str = "yolo",
    current_user: dict = Depends(get_current_user)
):
    """
    Download dataset annotations in a specific format.
    Supported formats: yolo, coco, voc, csv, createml
    """
    from app.services.export_service import ExportService

    db_dataset = DatasetService.get_dataset(dataset_id)
    if not db_dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")

    require_role(dataset_id, current_user["id"], db_dataset["user_id"], "admin")

    images = db_dataset["images"]
    classes = db_dataset.get("classes", [])

    if format == "yolo":
        # Return existing YOLO export
        zip_path = Path(f"datasets/{dataset_id}/{safe_name_stem(db_dataset['name'])}_export.zip")
        if not zip_path.exists():
            raise HTTPException(status_code=404, detail="YOLO export not found. Export dataset first.")
        return FileResponse(path=str(zip_path), filename=f"{db_dataset['name']}_yolo.zip", media_type="application/zip")

    elif format == "coco":
        output_path = ExportService.export_coco(dataset_id, images, [], classes)
        return FileResponse(path=output_path, background=BackgroundTask(os.unlink, output_path), filename=f"{db_dataset['name']}_coco.json", media_type="application/json")

    elif format == "voc":
        output_path = ExportService.export_voc(dataset_id, images, classes)
        return FileResponse(path=output_path, background=BackgroundTask(os.unlink, output_path), filename=f"{db_dataset['name']}_voc.zip", media_type="application/zip")

    elif format == "csv":
        output_path = ExportService.export_csv(dataset_id, images, classes)
        return FileResponse(path=output_path, background=BackgroundTask(os.unlink, output_path), filename=f"{db_dataset['name']}_annotations.csv", media_type="text/csv")

    elif format == "createml":
        output_path = ExportService.export_createml(dataset_id, images, classes)
        return FileResponse(path=output_path, background=BackgroundTask(os.unlink, output_path), filename=f"{db_dataset['name']}_createml.json", media_type="application/json")

    else:
        raise HTTPException(status_code=400, detail=f"Unsupported format: {format}. Use: yolo, coco, voc, csv, createml")


# ──────────────────────────────────────────────────────────────────────────────
# Propagate Annotations to All Images
# ──────────────────────────────────────────────────────────────────────────────

class PropagateAnnotationsRequest(BaseModel):
    dataset_id: str
    source_image_id: str
    source_width: int
    source_height: int
    boxes: List[dict]
    mode: str = "overwrite"          # "overwrite" | "skip_annotated"
    annotation_type: str = "detection"


@router.post("/annotations/propagate-to-all")
async def propagate_annotations_to_all(
    request: PropagateAnnotationsRequest,
    current_user: dict = Depends(get_current_user),
):
    """
    Copy the bounding boxes from a source image to every image in the dataset.

    Coordinates are normalised relative to the source image dimensions and then
    re-scaled to each target image's actual dimensions (fetched via PIL), so the
    propagation is safe even when the dataset contains images of varying sizes.

    Modes
    -----
    overwrite        – Replace existing annotations on ALL images.
    skip_annotated   – Only apply to images that are currently unlabeled/predicted.
    """
    dataset_id = request.dataset_id
    source_image_id = request.source_image_id
    source_width = request.source_width
    source_height = request.source_height
    boxes = request.boxes
    mode = request.mode
    annotation_type = request.annotation_type

    if source_width <= 0 or source_height <= 0:
        raise HTTPException(status_code=400, detail="source_width and source_height must be positive integers")

    # Verify dataset exists and caller has the annotator role or higher
    db_dataset = DatasetService.get_dataset(dataset_id)
    if not db_dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")
    require_role(dataset_id, current_user["id"], db_dataset["user_id"], "annotator")

    images = db_dataset.get("images", [])
    if not images:
        raise HTTPException(status_code=400, detail="Dataset has no images")

    check_boxes(boxes, source_width, source_height, annotation_type, len(db_dataset.get("classes", [])))

    # Normalise coordinates of each box relative to the source image.
    # We store them as fractions [0‥1] so we can scale to any target size.
    def _normalise_box(box: dict, sw: int, sh: int) -> dict:
        """Return a copy of *box* with pixel coords replaced by normalised ones."""
        nb = dict(box)
        if annotation_type == "classification":
            return nb  # a label for the whole image has no place on it
        box_type = box.get("type", "box")
        if box_type in ("polygon", "line"):
            pts = box.get("points", [])
            nb["points"] = [{"x": p["x"] / sw, "y": p["y"] / sh} for p in pts]
        elif box_type == "joint":
            nb["x"] = box["x"] / sw
            nb["y"] = box["y"] / sh
        else:
            nb["x"] = box["x"] / sw
            nb["y"] = box["y"] / sh
            nb["width"] = box["width"] / sw
            nb["height"] = box["height"] / sh
        return nb

    def _scale_box(norm_box: dict, tw: int, th: int) -> dict:
        """Scale a normalised box to *target* pixel dimensions."""
        sb = dict(norm_box)
        if annotation_type == "classification":
            return sb
        box_type = norm_box.get("type", "box")
        if box_type in ("polygon", "line"):
            pts = norm_box.get("points", [])
            sb["points"] = [{"x": p["x"] * tw, "y": p["y"] * th} for p in pts]
        elif box_type == "joint":
            sb["x"] = norm_box["x"] * tw
            sb["y"] = norm_box["y"] * th
        else:
            sb["x"] = norm_box["x"] * tw
            sb["y"] = norm_box["y"] * th
            sb["width"] = norm_box["width"] * tw
            sb["height"] = norm_box["height"] * th
        return sb

    normalised_boxes = [_normalise_box(b, source_width, source_height) for b in boxes]

    dataset_dir = Path(f"datasets/{dataset_id}")
    labels_dir = dataset_dir / "labels"
    labels_dir.mkdir(exist_ok=True, parents=True)


    # Pre-fetch annotation statuses for all images from the DB so that
    # skip_annotated mode can correctly identify already-labelled images.
    image_status_map: dict = {}
    if mode == "skip_annotated":
        try:
            with db_cursor(dictionary=True) as _cur:
                _cur.execute(
                    "SELECT image_id, status FROM annotations WHERE dataset_id = %s",
                    (dataset_id,)
                )
                for row in _cur.fetchall():
                    image_status_map[str(row["image_id"])] = row["status"]
        except Exception as _e:
            logger.warning(f"Could not pre-fetch annotation statuses: {_e}")

    applied = 0
    skipped = 0

    for img in images:
        img_id = img["id"]
        img_id_str = str(img_id)

        # Skip the source image itself
        if img_id_str == str(source_image_id):
            continue

        # If mode is skip_annotated, leave images that already have annotations
        if mode == "skip_annotated":
            current_status = image_status_map.get(img_id_str, "unlabeled")
            if current_status in ("annotated", "reviewed"):
                skipped += 1
                continue

        # Determine target dimensions
        target_width: int = img.get("width", 0)
        target_height: int = img.get("height", 0)

        img_path = dataset_dir / "images" / img.get("filename", "")
        if not img_path.exists() and img.get("path"):
            img_path = Path(img["path"])
        if img_path.exists():
            if target_width <= 0 or target_height <= 0:
                try:
                    with Image.open(img_path) as pil_img:
                        target_width, target_height = pil_img.size
                except Exception:
                    target_width, target_height = source_width, source_height
        else:
            target_width, target_height = source_width, source_height

        target_boxes = [_scale_box(nb, target_width, target_height) for nb in normalised_boxes]

        # Persist via AnnotationService (same path as single-image save)
        annotation_id = f"{dataset_id}_{img_id}"
        AnnotationService.save_annotation(
            annotation_id=annotation_id,
            dataset_id=dataset_id,
            image_id=img_id,
            image_name=img["filename"],
            width=target_width,
            height=target_height,
            boxes=target_boxes,
            split=img.get("split"),
            status="annotated",
            annotation_type=annotation_type,
        )

        # Write YOLO label file
        label_file = labels_dir / f"{Path(img['filename']).stem}.txt"
        with open(label_file, "w") as f:
            if annotation_type == "classification":
                for box in target_boxes:
                    f.write(f"{box['class_id']}\n")
            else:
                for box in target_boxes:
                    tw, th = target_width, target_height
                    if tw <= 0 or th <= 0:
                        continue
                    box_type = box.get("type", "box")
                    if box_type in ("polygon", "line"):
                        pts = box.get("points", [])
                        if len(pts) < 2:
                            continue
                        coords = []
                        for p in pts:
                            coords.extend([
                                f"{max(0.0, min(1.0, p['x'] / tw)):.6f}",
                                f"{max(0.0, min(1.0, p['y'] / th)):.6f}",
                            ])
                        f.write(f"{box['class_id']} {' '.join(coords)}\n")
                    elif box_type == "joint":
                        cx = max(0.0, min(1.0, box["x"] / tw))
                        cy = max(0.0, min(1.0, box["y"] / th))
                        f.write(f"{box['class_id']} {cx:.6f} {cy:.6f} 0.02 0.02\n")
                    else:
                        cx = max(0.0, min(1.0, (box["x"] + box["width"] / 2) / tw))
                        cy = max(0.0, min(1.0, (box["y"] + box["height"] / 2) / th))
                        nw = max(0.0, min(1.0, box["width"] / tw))
                        nh = max(0.0, min(1.0, box["height"] / th))
                        f.write(f"{box['class_id']} {cx:.6f} {cy:.6f} {nw:.6f} {nh:.6f}\n")

        applied += 1

    return JSONResponse(content={
        "success": True,
        "applied": applied,
        "skipped": skipped,
        "total_images": len(images) - 1,  # excluding source
    })
