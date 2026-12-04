"""
The operator check list for text readings: list what is waiting, show the
capture, and confirm, correct or dismiss each one.
"""

import logging
import uuid
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse
from PIL import Image
from pydantic import BaseModel

from app.api.v1.endpoints.auth import get_current_user
from app.core.access import require_role
from app.services import ocr_reviews
from app.services.database import AnnotationService, DatasetService

logger = logging.getLogger(__name__)
router = APIRouter()

ACTIONS = ("accept", "dismiss")


class ResolveReview(BaseModel):
    # "accept" closes it with `text` as what the marking says (confirmed when
    # it equals the reading, corrected when it doesn't); "dismiss" closes it
    # without a reading, e.g. for a capture of the wrong thing.
    action: str = "accept"
    text: Optional[str] = None
    # Put the capture into the project as a labelled image, so the next OCR
    # version learns from it.
    add_to_dataset: bool = False


def _dataset_or_404(dataset_id: str) -> dict:
    dataset = DatasetService.get_dataset(dataset_id)
    if not dataset:
        raise HTTPException(status_code=404, detail="Project not found")
    return dataset


def _review_or_404(review_id: str, current_user: dict, minimum: str, with_path: bool = False):
    review = ocr_reviews.get_review(review_id, with_path=with_path)
    if not review:
        raise HTTPException(status_code=404, detail="Reading not found")
    dataset = _dataset_or_404(review["dataset_id"])
    require_role(review["dataset_id"], current_user["id"], dataset["user_id"], minimum)
    return review, dataset


@router.get("")
async def list_reviews(
    dataset_id: str,
    status: Optional[str] = Query(ocr_reviews.PENDING),
    current_user: dict = Depends(get_current_user),
):
    """Readings for a project, newest first; pending only unless *status* says otherwise ("all" for every one)."""
    dataset = _dataset_or_404(dataset_id)
    require_role(dataset_id, current_user["id"], dataset["user_id"], "viewer")
    if status == "all":
        status = None
    elif status not in ocr_reviews.REVIEW_STATUSES:
        raise HTTPException(status_code=400, detail=f"status must be 'all' or one of {', '.join(ocr_reviews.REVIEW_STATUSES)}")
    return {
        "reviews": ocr_reviews.list_reviews(dataset_id, status),
        "counts": ocr_reviews.count_by_status(dataset_id),
    }


@router.get("/{review_id}/image")
async def review_image(review_id: str, current_user: dict = Depends(get_current_user)):
    review, _ = _review_or_404(review_id, current_user, "viewer", with_path=True)
    path = Path(review["image_path"])
    if not path.is_file():
        raise HTTPException(status_code=404, detail="The capture for this reading is no longer stored")
    return FileResponse(path, media_type="image/jpeg")


def _class_for(dataset: dict, class_name: Optional[str]):
    """(class_id, class_name) for the box added from a review."""
    classes = dataset.get("classes") or []
    if class_name and class_name in classes:
        return classes.index(class_name), class_name
    if classes:
        return 0, classes[0]
    raise HTTPException(
        status_code=400,
        detail="The project has no classes yet. Add the class that holds the text (e.g. heat_number) first.",
    )


def _add_capture(review: dict, dataset: dict, text: str) -> str:
    """Copy the capture into the project with one box carrying *text*. Returns the new image id."""
    dataset_id = review["dataset_id"]
    class_id, class_name = _class_for(dataset, review.get("class_name"))
    source = Path(review["image_path"])
    if not source.is_file():
        raise HTTPException(status_code=404, detail="The capture for this reading is no longer stored")

    image_id = str(uuid.uuid4())
    filename = f"{image_id}.jpg"
    images_dir = Path("datasets") / dataset_id / "images"
    images_dir.mkdir(parents=True, exist_ok=True)
    target = images_dir / filename
    with Image.open(source) as img:
        width, height = img.size
        img.convert("RGB").save(target, format="JPEG", quality=95)

    original = review.get("image_name") or filename
    if not DatasetService.add_image(dataset_id, image_id, filename, f"review-{original}", str(target)):
        target.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail="Could not add the capture to the project")

    box = ocr_reviews.annotation_box(review.get("bbox"), width, height, class_id, class_name, text)
    if not AnnotationService.save_annotation(
        annotation_id=f"{dataset_id}_{image_id}",
        dataset_id=dataset_id,
        image_id=image_id,
        image_name=filename,
        width=width,
        height=height,
        boxes=[box],
    ):
        raise HTTPException(status_code=500, detail="The capture was added but its label could not be saved")

    # The YOLO label file the export and the auto-split read, as the
    # annotator's save writes it.
    labels_dir = Path("datasets") / dataset_id / "labels"
    labels_dir.mkdir(parents=True, exist_ok=True)
    cx = (box["x"] + box["width"] / 2) / width
    cy = (box["y"] + box["height"] / 2) / height
    (labels_dir / f"{image_id}.txt").write_text(
        f"{class_id} {cx:.6f} {cy:.6f} {box['width'] / width:.6f} {box['height'] / height:.6f}\n"
    )
    return image_id


@router.post("/{review_id}/resolve")
async def resolve_review(review_id: str, body: ResolveReview, current_user: dict = Depends(get_current_user)):
    review, dataset = _review_or_404(review_id, current_user, "annotator", with_path=True)
    if review["status"] != ocr_reviews.PENDING:
        raise HTTPException(status_code=409, detail="Someone has already checked this reading")
    if body.action not in ACTIONS:
        raise HTTPException(status_code=400, detail=f"action must be one of {', '.join(ACTIONS)}")

    if body.action == "dismiss":
        if not ocr_reviews.resolve_review(review_id, ocr_reviews.DISMISSED, None, current_user["id"]):
            raise HTTPException(status_code=409, detail="Someone has already checked this reading")
        return {"success": True, "status": ocr_reviews.DISMISSED}

    text = (body.text or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="Type what the marking says")
    if len(text) > ocr_reviews.MAX_REVIEW_TEXT or "\n" in text or "\r" in text:
        raise HTTPException(status_code=400, detail=f"The text must be one line of at most {ocr_reviews.MAX_REVIEW_TEXT} characters")

    status = ocr_reviews.resolution_for(review.get("reading_text") or "", text)
    image_id = _add_capture(review, dataset, text) if body.add_to_dataset else None
    if not ocr_reviews.resolve_review(review_id, status, text, current_user["id"], image_id):
        raise HTTPException(status_code=409, detail="Someone has already checked this reading")
    return {"success": True, "status": status, "text": text, "image_id": image_id}
