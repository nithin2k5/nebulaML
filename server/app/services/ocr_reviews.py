"""
The operator check list for text readings (spec §5.3).

A reading the system will not accept on its own (unreadable, or read
confidently but not in the expected list) has to reach a person, who either
confirms what was read or types what the marking really says. The read
endpoint reports `needs_verification`, but until now nothing kept the item:
once the response was gone, so was the case.

Each such reading is stored here with the capture it came from. Resolving one
records the final text. Optionally it also adds the capture to the project as
a labelled image, with the marking's box and the confirmed text, so the next
OCR version trains on exactly the cases the model got wrong.
"""

import json
import logging
import uuid
from pathlib import Path
from typing import Dict, List, Optional

from app.db.session import db_cursor
from app.services.ocr_metrics import normalise_text

logger = logging.getLogger(__name__)

PENDING = "pending"
CONFIRMED = "confirmed"
CORRECTED = "corrected"
DISMISSED = "dismissed"
REVIEW_STATUSES = (PENDING, CONFIRMED, CORRECTED, DISMISSED)

MAX_REVIEW_TEXT = 64


def review_dir(dataset_id: str) -> Path:
    return Path("datasets") / dataset_id / "reviews"


def pick_review_frame(best_per_frame: List[Dict], reading_text: str) -> int:
    """Which capture to show the operator.

    The most confident capture that read the consensus text, when one did;
    otherwise the most confident capture that read anything; otherwise the
    first. That is the frame the operator can best judge the reading from.
    """
    if not best_per_frame:
        return 0
    target = normalise_text(reading_text or "")

    def best_of(indices):
        return max(indices, key=lambda i: best_per_frame[i].get("confidence") or 0.0)

    agreeing = [i for i, f in enumerate(best_per_frame) if target and normalise_text(f.get("text") or "") == target]
    if agreeing:
        return best_of(agreeing)
    read_something = [i for i, f in enumerate(best_per_frame) if (f.get("text") or "").strip()]
    if read_something:
        return best_of(read_something)
    return 0


def resolution_for(reading_text: str, final_text: str) -> str:
    """"confirmed" when the operator kept what was read, "corrected" otherwise.

    Compared the way readings are matched: case, spaces and dashes ignored.
    """
    if normalise_text(reading_text or "") == normalise_text(final_text or ""):
        return CONFIRMED
    return CORRECTED


def annotation_box(bbox: Optional[List[float]], width: int, height: int,
                   class_id: int, class_name: str, text: str) -> Dict:
    """An annotator box (top-left x/y, width, height in pixels) for a reviewed capture.

    *bbox* is the marking's region as [x1, y1, x2, y2]; without one, the
    capture was already a crop, so the box is the whole image.
    """
    if not bbox or len(bbox) != 4:
        bbox = [0.0, 0.0, float(width), float(height)]
    x1, y1, x2, y2 = (float(v) for v in bbox)
    x1, x2 = sorted((max(0.0, min(x1, width)), max(0.0, min(x2, width))))
    y1, y2 = sorted((max(0.0, min(y1, height)), max(0.0, min(y2, height))))
    if x2 - x1 < 1 or y2 - y1 < 1:
        x1, y1, x2, y2 = 0.0, 0.0, float(width), float(height)
    return {
        "x": round(x1, 1),
        "y": round(y1, 1),
        "width": round(x2 - x1, 1),
        "height": round(y2 - y1, 1),
        "class_id": class_id,
        "class_name": class_name,
        "confidence": 1.0,
        "text": text,
    }


def _row(row: Dict) -> Dict:
    for key in ("expected", "bbox"):
        try:
            row[key] = json.loads(row[key]) if row.get(key) else None
        except (TypeError, ValueError):
            row[key] = None
    for key in ("created_at", "reviewed_at"):
        if row.get(key) is not None and hasattr(row[key], "isoformat"):
            row[key] = row[key].isoformat()
    row.pop("image_path", None)
    return row


def create_review(*, dataset_id: str, image, image_name: str, read_status: str,
                  reading: Dict, expected: Optional[List[str]], matched: Optional[str],
                  bbox: Optional[List[float]], class_name: Optional[str],
                  recognizer_job_id: str, user_id: int) -> str:
    """Store a reading for a person to check, with its capture. Returns its id."""
    review_id = str(uuid.uuid4())
    folder = review_dir(dataset_id)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{review_id}.jpg"
    image.convert("RGB").save(path, format="JPEG", quality=92)
    try:
        with db_cursor(commit=True) as cursor:
            cursor.execute(
                """
                INSERT INTO ocr_reviews
                    (id, dataset_id, status, read_status, reading_text, confidence, agreement,
                     expected, matched_expected, bbox, class_name, image_path, image_name,
                     recognizer_job_id, created_by)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    review_id, dataset_id, PENDING, read_status,
                    (reading.get("text") or "")[:MAX_REVIEW_TEXT],
                    float(reading.get("confidence") or 0.0),
                    float(reading.get("agreement") or 0.0),
                    json.dumps(expected) if expected is not None else None,
                    matched,
                    json.dumps([float(v) for v in bbox]) if bbox else None,
                    class_name,
                    str(path),
                    (image_name or "")[:255],
                    recognizer_job_id,
                    user_id,
                ),
            )
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return review_id


def list_reviews(dataset_id: str, status: Optional[str] = PENDING, limit: int = 200) -> List[Dict]:
    query = "SELECT * FROM ocr_reviews WHERE dataset_id = %s"
    params: list = [dataset_id]
    if status:
        query += " AND status = %s"
        params.append(status)
    query += " ORDER BY created_at DESC LIMIT %s"
    params.append(int(limit))
    with db_cursor(dictionary=True) as cursor:
        cursor.execute(query, tuple(params))
        return [_row(r) for r in cursor.fetchall()]


def count_by_status(dataset_id: str) -> Dict[str, int]:
    with db_cursor(dictionary=True) as cursor:
        cursor.execute(
            "SELECT status, COUNT(*) AS n FROM ocr_reviews WHERE dataset_id = %s GROUP BY status",
            (dataset_id,),
        )
        counts = dict.fromkeys(REVIEW_STATUSES, 0)
        for row in cursor.fetchall():
            counts[row["status"]] = int(row["n"])
        return counts


def get_review(review_id: str, with_path: bool = False) -> Optional[Dict]:
    with db_cursor(dictionary=True) as cursor:
        cursor.execute("SELECT * FROM ocr_reviews WHERE id = %s", (review_id,))
        row = cursor.fetchone()
    if not row:
        return None
    path = row.get("image_path")
    row = _row(row)
    if with_path:
        row["image_path"] = path
    return row


def resolve_review(review_id: str, status: str, final_text: Optional[str],
                   user_id: int, image_id: Optional[str] = None) -> bool:
    """Close a pending review. False when it was already closed (someone else got there first)."""
    with db_cursor(commit=True) as cursor:
        cursor.execute(
            """
            UPDATE ocr_reviews
            SET status = %s, final_text = %s, image_id = %s,
                reviewed_by = %s, reviewed_at = CURRENT_TIMESTAMP
            WHERE id = %s AND status = %s
            """,
            (status, final_text, image_id, user_id, review_id, PENDING),
        )
        return cursor.rowcount == 1
