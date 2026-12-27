import hashlib
import json
import threading
from pathlib import Path
from typing import Any, Dict, List

import numpy as np

from app.db.session import db_cursor
from app.services.database import DatasetService

# Fixed lock count avoids retaining datasets indefinitely in the single API process.
_build_locks = [threading.RLock() for _ in range(64)]


def build_lock(dataset_id: str):
    return _build_locks[hash(dataset_id) % len(_build_locks)]


def prepare_splits(dataset_id: str, split_ratio: Dict = None) -> None:
    """
    Assigns splits to all annotated images that currently have split=None.
    This must be run before preflight so Stage D sees real split values.
    """
    if split_ratio is None:
        split_ratio = {"train": 0.8, "val": 0.1, "test": 0.1}

    dataset = DatasetService.get_dataset(dataset_id)
    if not dataset:
        return

    images = dataset.get('images', [])
    annotated_images = [img for img in images if img.get('annotated')]

    needs_split = [img for img in annotated_images if not img.get('split')]
    if not needs_split:
        return

    # Deterministic shuffle, so the same dataset always splits the same way.
    seed = int(hashlib.md5(dataset_id.encode()).hexdigest(), 16) % (2 ** 31)
    rng = np.random.default_rng(seed)
    needs_split = list(needs_split)
    rng.shuffle(needs_split)

    assignments = assign_splits(annotated_images, needs_split, split_ratio)
    with db_cursor(commit=True) as cursor:
        for split in SPLIT_ORDER:
            ids = [img["id"] for img, value in zip(needs_split, assignments) if value == split]
            for start in range(0, len(ids), 500):
                batch = ids[start:start + 500]
                placeholders = ",".join(["%s"] * len(batch))
                cursor.execute(
                    f"UPDATE dataset_images SET split = %s WHERE dataset_id = %s "
                    f"AND split IS NULL AND annotated = TRUE AND id IN ({placeholders})",
                    (split, dataset_id, *batch),
                )
        cursor.execute("UPDATE datasets SET updated_at = CURRENT_TIMESTAMP WHERE id = %s", (dataset_id,))


SPLIT_ORDER = ("train", "val", "test")


def assign_splits(annotated_images: List[Dict], needs_split: List[Dict], split_ratio: Dict) -> List[str]:
    """Pick a split for each image in *needs_split*, in order.

    Each image goes to the split furthest below its target share, counting the
    images that already have a split. This used to size each batch on its own
    with int() and hand the rounding remainder to test — so a dataset annotated
    a few images at a time (preflight runs this on every call) sent every
    single-image batch to test and never put anything in val, and the version
    built from it validated on its own training images.
    """
    counts = dict.fromkeys(SPLIT_ORDER, 0)
    for img in annotated_images:
        if img.get('split') in counts:
            counts[img['split']] += 1
    total = sum(counts.values())

    chosen = []
    for _ in needs_split:
        total += 1
        # Ties go to the earlier split in SPLIT_ORDER (max keeps the first).
        split = max(
            SPLIT_ORDER,
            key=lambda name: float(split_ratio.get(name, 0.0)) * total - counts[name],
        )
        counts[split] += 1
        chosen.append(split)
    return chosen


def compute_manifest(dataset_id: str, *, include_images: bool = False) -> Dict[str, Any]:
    """
    Computes a content hash of the dataset's current state.
    Includes: image bytes + label bytes + split assignment.
    Fetch labels and paths in a single statement, then release the connection
    before streaming the image files.
    """
    with db_cursor(dictionary=True) as cursor:
        cursor.execute("""
            SELECT i.id, i.filename, i.path, i.split, i.annotated, a.boxes, a.width, a.height
            FROM dataset_images i LEFT JOIN annotations a
              ON a.dataset_id = i.dataset_id AND a.image_id = i.id
            WHERE i.dataset_id = %s AND i.annotated = TRUE
            ORDER BY i.uploaded_at, i.id
        """, (dataset_id,))
        images = cursor.fetchall()

    image_tuples = []
    for img in images:
        h = hashlib.sha256()
        try:
            with open(img["path"], "rb") as f:
                for chunk in iter(lambda: f.read(1024 * 1024), b""):
                    h.update(chunk)
        except OSError:
            h = hashlib.sha256()
        if img["boxes"]:
            img["boxes"] = json.loads(img["boxes"])
            h.update(json.dumps(img["boxes"], sort_keys=True).encode("utf-8"))
        image_tuples.append((img["id"], h.hexdigest(), img.get("split") or "none"))

    # Sort tuples to ensure deterministic manifest hash
    image_tuples.sort(key=lambda x: x[0])

    manifest_h = hashlib.sha256()
    for t in image_tuples:
        manifest_h.update(f"{t[0]}:{t[1]}:{t[2]}".encode("utf-8"))

    return {
        "manifest_hash": manifest_h.hexdigest(),
        "image_count": len(image_tuples),
        "tuples": image_tuples,
        **({"images": images} if include_images else {}),
    }

class PreflightResultService:
    @staticmethod
    def get_latest(dataset_id: str) -> Dict[str, Any]:
        file_path = Path(f"datasets/{dataset_id}/preflight_result.json")
        if not file_path.exists():
            return None
        try:
            with open(file_path, "r") as f:
                return json.load(f)
        except Exception:
            return None

    @staticmethod
    def save_result(dataset_id: str, result: Dict[str, Any]) -> None:
        file_path = Path(f"datasets/{dataset_id}/preflight_result.json")
        file_path.parent.mkdir(parents=True, exist_ok=True)
        with open(file_path, "w") as f:
            json.dump(result, f)

