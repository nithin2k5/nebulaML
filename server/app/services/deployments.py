"""The model a project serves, and the images it was unsure about.

Applications call one address per project, so the model behind it can change
without touching them. With capture on, an image is kept for review when the
model found something but was not confident about it.

Captured images are not project images: they do not count towards the plan and
are not trained on until somebody approves them. Their files sit beside the
project's images, so deleting the project deletes them too.
"""

import io
import json
import uuid
from pathlib import Path
from typing import Dict, List, Optional

from PIL import Image

from app.core.logging import logger
from app.db.session import db_cursor
from app.services.database import DatasetService

# Below this a box is noise, not a doubtful detection.
REVIEW_FLOOR = 0.15
MAX_WAITING = 200
KEEP_DAYS = 30
KEEP_LOGS = 10_000  # monitoring reads no further back than this
# Two images whose 64-bit perceptual hashes differ by this little show the same
# scene. Recompressing a photo changes 0 to 2 bits, and different photos differ
# by 28 or more.
SAME_SCENE_BITS = 6
_SUFFIXES = {"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp", "BMP": ".bmp"}


def get(dataset_id: str) -> Optional[Dict]:
    """The project's row, or None if no model was ever live and capture is untouched."""
    with db_cursor(dictionary=True) as cursor:
        cursor.execute("SELECT * FROM deployments WHERE dataset_id = %s", (dataset_id,))
        row = cursor.fetchone()
    if row:
        row["capture"] = bool(row["capture"])
        row["ignored_classes"] = json.loads(row["ignored_classes"] or "[]")
    return row


def make_live(dataset_id: str, job_id: str) -> None:
    """Serve *job_id* from now on, remembering the model it replaces."""
    with db_cursor(commit=True) as cursor:
        # MySQL assigns left to right, so previous_job_id sees the old job_id.
        cursor.execute("""
            INSERT INTO deployments (dataset_id, job_id, deployed_at) VALUES (%s, %s, UTC_TIMESTAMP())
            ON DUPLICATE KEY UPDATE
                previous_job_id = IF(job_id <=> VALUES(job_id), previous_job_id, job_id),
                deployed_at = IF(job_id <=> VALUES(job_id), deployed_at, VALUES(deployed_at)),
                job_id = VALUES(job_id)
        """, (dataset_id, job_id))


def set_capture(dataset_id: str, enabled: bool, below: float) -> None:
    with db_cursor(commit=True) as cursor:
        cursor.execute("""
            INSERT INTO deployments (dataset_id, capture, capture_below) VALUES (%s, %s, %s)
            ON DUPLICATE KEY UPDATE capture = VALUES(capture), capture_below = VALUES(capture_below)
        """, (dataset_id, enabled, below))


def set_check(dataset_id: str, confidence: float, ignored_classes: List[str]) -> None:
    with db_cursor(commit=True) as cursor:
        cursor.execute("""
            INSERT INTO deployments (dataset_id, check_confidence, ignored_classes) VALUES (%s, %s, %s)
            ON DUPLICATE KEY UPDATE check_confidence = VALUES(check_confidence), ignored_classes = VALUES(ignored_classes)
        """, (dataset_id, confidence, json.dumps(ignored_classes)))


def is_live(job_id: str) -> bool:
    with db_cursor() as cursor:
        cursor.execute("SELECT 1 FROM deployments WHERE job_id = %s LIMIT 1", (job_id,))
        return cursor.fetchone() is not None


def with_fractions(detections: List[Dict], width: int, height: int) -> List[Dict]:
    """Add `box`, [x, y, width, height] as fractions, to draw at any size."""
    result = []
    for detection in detections:
        x1, y1, x2, y2 = detection["bbox"]
        result.append({**detection, "box": [
            round(v, 5) for v in (x1 / width, y1 / height, (x2 - x1) / width, (y2 - y1) / height)]})
    return result


def labels(detections: List[Dict], classes: List[str]) -> List[Dict]:
    """Detections as the label boxes the annotator, versions and exports use.

    Leaves out noise, and classes the project no longer has.
    """
    ids = {name.lower(): i for i, name in enumerate(classes)}
    boxes = []
    for detection in detections:
        class_id = ids.get(str(detection.get("class_name", "")).lower())
        if class_id is None or detection.get("confidence", 0) < REVIEW_FLOOR:
            continue
        x1, y1, x2, y2 = detection["bbox"]
        boxes.append({
            "x": x1, "y": y1, "width": x2 - x1, "height": y2 - y1,
            "class_id": class_id, "class_name": classes[class_id], "confidence": detection["confidence"],
        })
    return boxes


# ── Captured images ──────────────────────────────────────────────────────────

def _folder(dataset_id: str) -> Path:
    return Path("datasets") / dataset_id / "captures"


def image_path(dataset_id: str, filename: str) -> Path:
    return _folder(dataset_id) / filename


def _delete_file(dataset_id: str, filename: str) -> None:
    thumbs = (Path("datasets") / dataset_id / "thumbs").glob(f"*/{filename}")
    for path in (image_path(dataset_id, filename), *thumbs):
        path.unlink(missing_ok=True)


def _overlap(a: List[float], b: List[float]) -> float:
    """Intersection over union of two [x, y, width, height] boxes."""
    width = min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0])
    height = min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1])
    shared = max(0, width) * max(0, height)
    return shared / ((a[2] * a[3] + b[2] * b[3] - shared) or 1)


def _already_seen(doubtful: List[Dict], captured: List[Dict]) -> bool:
    """Whether every doubtful object was in the earlier image, in the same place.

    The scene alone is not enough: to a fixed camera, a new object in front of
    the same background is what is worth reviewing.
    """
    return all(
        any(d["class_name"] == c["class_name"] and _overlap(d["box"], c["box"]) >= 0.5 for c in captured)
        for d in doubtful
    )


def capture(live: Dict, name: str, content: bytes, detections: List[Dict]) -> bool:
    """Keep the image for review if the model was unsure about it. True if kept.

    *detections* must reach down to REVIEW_FLOOR, whatever the caller asked for.
    """
    detections = [d for d in detections if d["confidence"] >= REVIEW_FLOOR]
    if not any(d["confidence"] < live["capture_below"] for d in detections):
        return False

    import imagehash
    from PIL import ImageOps

    with Image.open(io.BytesIO(content)) as original:
        suffix = _SUFFIXES.get(original.format)
        image = ImageOps.exif_transpose(original).convert("RGB")
    if suffix is None:
        return False
    scene = int(str(imagehash.phash(image)), 16)
    detections = with_fractions(detections, image.width, image.height)
    doubtful = [d for d in detections if d["confidence"] < live["capture_below"]]

    dataset_id, capture_id = live["dataset_id"], str(uuid.uuid4())
    path = image_path(dataset_id, capture_id + suffix)
    try:
        with db_cursor(commit=True) as cursor:
            # One capture at a time per project, so the limit and the repeat
            # check hold. Also sees capture being switched off meanwhile.
            cursor.execute("SELECT capture FROM deployments WHERE dataset_id = %s FOR UPDATE", (dataset_id,))
            row = cursor.fetchone()
            if not row or not row[0]:
                return False
            cursor.execute("SELECT COUNT(*) FROM captured_images WHERE dataset_id = %s AND waiting", (dataset_id,))
            if cursor.fetchone()[0] >= MAX_WAITING:
                return False
            cursor.execute("""
                SELECT detections FROM captured_images WHERE dataset_id = %s AND BIT_COUNT(scene ^ %s) <= %s
            """, (dataset_id, scene, SAME_SCENE_BITS))
            if any(_already_seen(doubtful, json.loads(row[0])) for row in cursor.fetchall()):
                return False
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content)
            cursor.execute("""
                INSERT INTO captured_images (id, dataset_id, job_id, filename, original_name, width, height,
                                             detections, scene, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, UTC_TIMESTAMP())
            """, (capture_id, dataset_id, live["job_id"], path.name, name[:255], image.width, image.height,
                  json.dumps(detections), scene))
        return True
    except Exception:
        path.unlink(missing_ok=True)
        raise


def count_waiting(dataset_id: str) -> int:
    with db_cursor() as cursor:
        cursor.execute("SELECT COUNT(*) FROM captured_images WHERE dataset_id = %s AND waiting", (dataset_id,))
        return cursor.fetchone()[0]


def waiting(dataset_id: str, ids: Optional[List[str]] = None) -> List[Dict]:
    """Images waiting for review, newest first; only those in *ids* if given."""
    if ids is not None and not ids:
        return []
    chosen = f" AND id IN ({','.join(['%s'] * len(ids))})" if ids else ""
    with db_cursor(dictionary=True) as cursor:
        cursor.execute(f"""
            SELECT id, filename, original_name, width, height, detections, created_at FROM captured_images
            WHERE dataset_id = %s AND waiting{chosen} ORDER BY created_at DESC, id
        """, (dataset_id, *(ids or ())))
        rows = cursor.fetchall()
    for row in rows:
        row["detections"] = json.loads(row["detections"])
    return rows


def _claim(dataset_id: str, capture_id: str, waiting_now: bool) -> bool:
    """Flip `waiting`. False if somebody else reviewed the image first."""
    with db_cursor(commit=True) as cursor:
        cursor.execute(
            "UPDATE captured_images SET waiting = %s WHERE id = %s AND dataset_id = %s AND waiting = %s",
            (waiting_now, capture_id, dataset_id, not waiting_now),
        )
        return cursor.rowcount == 1


def add_to_project(dataset_id: str, item: Dict, boxes: List[Dict], status: str) -> bool:
    """Turn a captured image into a project image with *boxes* as its labels.

    Raises PlanLimitError, leaving the image in the queue, if the plan is full.
    """
    if not _claim(dataset_id, item["id"], False):
        return False
    source = image_path(dataset_id, item["filename"])
    target = Path("datasets") / dataset_id / "images" / item["filename"]
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        source.replace(target)
        DatasetService.insert_images(dataset_id, [{
            "id": item["id"], "filename": item["filename"], "original_name": item["original_name"],
            "path": str(target), "width": item["width"], "height": item["height"],
            "boxes": boxes, "status": status,
        }])
        return True
    except Exception:
        if target.exists():
            target.replace(source)
        _claim(dataset_id, item["id"], True)
        raise


def discard(dataset_id: str, ids: List[str]) -> int:
    """Delete the images. Their rows stay until they expire, without the file,
    so that the next frame of the same scene is not captured again."""
    count = 0
    for item in waiting(dataset_id, ids):
        if _claim(dataset_id, item["id"], False):
            _delete_file(dataset_id, item["filename"])
            count += 1
    return count


def purge() -> None:
    """Delete captured images past KEEP_DAYS and log rows nothing reads."""
    with db_cursor(commit=True) as cursor:
        cursor.execute("""
            SELECT id, dataset_id, filename, waiting FROM captured_images
            WHERE created_at < UTC_TIMESTAMP() - INTERVAL %s DAY FOR UPDATE
        """, (KEEP_DAYS,))
        expired = cursor.fetchall()
        cursor.executemany("DELETE FROM captured_images WHERE id = %s", [(row[0],) for row in expired])
        cursor.execute("SELECT dataset_id FROM deployments")
        for (dataset_id,) in cursor.fetchall():
            cursor.execute("""
                SELECT id FROM monitoring_logs WHERE dataset_id = %s ORDER BY id DESC LIMIT 1 OFFSET %s
            """, (dataset_id, KEEP_LOGS))
            oldest = cursor.fetchone()
            if oldest:
                cursor.execute("DELETE FROM monitoring_logs WHERE dataset_id = %s AND id <= %s",
                               (dataset_id, oldest[0]))
    for _, dataset_id, filename, still_waiting in expired:
        if still_waiting:  # an approved image's file now belongs to the project
            _delete_file(dataset_id, filename)
    if expired:
        logger.info("Removed %d captured images past %d days", len(expired), KEEP_DAYS)
