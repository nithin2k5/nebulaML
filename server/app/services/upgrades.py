"""Is a new model safe to put behind the live address?

A check runs the new model and the live one over the same labeled images and
compares them class by class, at the confidence the project's apps use. Only
images that neither model trained on count: a model does better on what it has
already seen, so counting those would favor one side.

Checks wait in the `upgrade_checks` table, one row per pair of models, and the
API process runs them one at a time (see `run_forever`). A check whose process
died is picked up again.
"""

import asyncio
import gc
import hashlib
import json
import time
import uuid
from math import comb
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

from PIL import Image, ImageOps

from app.core.logging import logger
from app.db.session import db_cursor
from app.services import deployments, notifications, webhooks
from app.services import error_analysis as ea
from app.services.database import DatasetService
from app.services.detection_metrics import evaluate_detections

MAX_IMAGES = 500
# With fewer labeled images of a class, one or two objects decide the outcome.
ENOUGH_IMAGES = 20
SIGNIFICANT = 0.05
# A drop this large is worth a warning even when it could still be chance.
NOTICEABLE = 0.05
SHOWN_IMAGES = 12
SCORE_FLOOR = 0.01  # mAP needs the weak detections too
IOU = 0.5
MAX_ATTEMPTS = 3
STALE_MINUTES = 5


# ── The decision ─────────────────────────────────────────────────────────────

def _chance(worse: int, better: int) -> float:
    """How likely at least this many of the changed images got worse by luck alone."""
    changed = worse + better
    return sum(comb(changed, k) for k in range(worse, changed + 1)) / 2 ** changed


def compare_class(name: str, images: Iterable[Tuple[int, int, int, int, int]],
                  live_knows: bool = True, new_knows: bool = True) -> Dict[str, Any]:
    """Count one class for both models.

    Each image is (labeled, found by live, found by new, false alarms by live,
    false alarms by new). `fewer` and the like count images rather than objects,
    because the objects in one image tend to be found or missed together.
    """
    images = list(images)
    columns = zip(*images) if images else ((0,),) * 5
    labeled, live_found, new_found, live_false, new_false = (sum(column) for column in columns)
    return {
        "name": name, "labeled": labeled, "images": sum(1 for image in images if image[0]),
        "live_found": live_found, "new_found": new_found, "live_false": live_false, "new_false": new_false,
        "fewer": sum(1 for _, live, new, _, _ in images if new < live),
        "more": sum(1 for _, live, new, _, _ in images if new > live),
        "noisier": sum(1 for *_, live, new in images if new > live),
        "quieter": sum(1 for *_, live, new in images if new < live),
        "live_knows": live_knows, "new_knows": new_knows,
    }


def judge(result: Dict[str, Any], ignored: Iterable[str] = ()) -> Tuple[str, List[Dict[str, Any]]]:
    """The verdict, and the classes with a `status` each.

    "worse" and "better" need evidence that holds up however many classes are
    tested: with ten classes, one of them often looks worse by luck. Evidence
    that falls short of that makes the verdict "unclear", never a clean pass.
    """
    ignored = set(ignored)
    classes = [{**c, "ignored": c["name"] in ignored} for c in result["classes"]]
    compared = [c for c in classes if not c["ignored"] and c["live_knows"] and c["new_knows"]]
    strict = SIGNIFICANT / (2 * len(compared) + 2)  # found and false alarms, per class and overall
    pooled = {key: sum(c[key] for c in compared) for key in ("fewer", "more", "noisier", "quieter")}

    def drop(c: Dict[str, Any]) -> float:
        return min(_chance(c["fewer"], c["more"]), _chance(c["noisier"], c["quieter"]))

    def gain(c: Dict[str, Any]) -> float:
        return min(_chance(c["more"], c["fewer"]), _chance(c["quieter"], c["noisier"]))

    for c in classes:
        lost = max(c["live_found"] - c["new_found"], c["new_false"] - c["live_false"])
        if not c["live_knows"]:
            c["status"] = "new"
        elif not c["new_knows"]:
            c["status"] = "missing"
        elif drop(c) < strict:
            c["status"] = "worse"
        elif c["images"] < ENOUGH_IMAGES:
            c["status"] = "few"
        elif drop(c) < SIGNIFICANT or lost > NOTICEABLE * c["labeled"]:
            c["status"] = "maybe"
        else:
            c["status"] = "better" if gain(c) < strict else "same"

    statuses = {c["status"] for c in classes if not c["ignored"]}
    if statuses & {"worse", "missing"} or drop(pooled) < strict:
        return "worse", classes
    if result["tuned"] or result["unknown_history"] or not compared or statuses & {"few", "maybe"}:
        return "unclear", classes
    return ("better" if "better" in statuses or gain(pooled) < strict else "same"), classes


# ── The images ───────────────────────────────────────────────────────────────

def _seen(cursor, version_id: Optional[str]) -> Optional[Tuple[set, set]]:
    """Ids of the project images a version trained on, and of those that tuned it.

    None if the version is gone, so what the model saw cannot be known.
    """
    cursor.execute("SELECT 1 FROM dataset_versions WHERE id = %s", (version_id,))
    if not cursor.fetchone():
        return None
    cursor.execute("SELECT DISTINCT original_image_id, split FROM dataset_version_images WHERE version_id = %s", (version_id,))
    rows = cursor.fetchall()
    if not rows:
        return None
    # Anything not marked as test or validation is counted as trained on.
    return ({r["original_image_id"] for r in rows if r["split"] not in ("val", "valid", "test")},
            {r["original_image_id"] for r in rows if r["split"] in ("val", "valid")})


def pick_images(dataset_id: str, versions: Iterable[Optional[str]]) -> Dict[str, Any]:
    """The labeled images to compare on, and how far they can be trusted.

    Test images that neither model trained on or was tuned with. If there are
    none, any labeled image that neither trained on, which is `tuned` because
    validation images helped choose the weights. Labels are the current ones.
    Predictions nobody has checked are left out: they repeat a model's mistakes.
    """
    with db_cursor(dictionary=True) as cursor:
        seen = [_seen(cursor, version_id) for version_id in versions]
        cursor.execute("""
            SELECT i.id, i.filename, i.original_name, i.path, i.split, a.boxes
            FROM dataset_images i JOIN annotations a ON a.dataset_id = i.dataset_id AND a.image_id = i.id
            WHERE i.dataset_id = %s AND a.status IN ('annotated', 'reviewed')
        """, (dataset_id,))
        images = cursor.fetchall()
    for image in images:
        image["boxes"] = json.loads(image["boxes"] or "[]")
    trained = set().union(*(s[0] for s in seen if s))
    tuned = set().union(*(s[1] for s in seen if s))

    unseen = [i for i in images if i["id"] not in trained]
    fair = [i for i in unseen if i["split"] == "test" and i["id"] not in tuned]
    chosen = fair or unseen
    # The same images each time, spread over the whole project.
    chosen.sort(key=lambda i: hashlib.sha1(i["id"].encode()).digest())
    return {"images": chosen[:MAX_IMAGES], "available": len(chosen), "tuned": not fair,
            "unknown_history": None in seen,
            "left_out": sum(1 for i in images if i["split"] == "test") - len(fair)}


# ── The comparison ───────────────────────────────────────────────────────────

def _load(job_id: str) -> Any:
    """The model as the live address loads it, but not shared with requests."""
    from app.api.v1.endpoints import inference
    from app.services.trainer_factory import create_inference

    return create_inference(inference._resolve_job_weights(job_id), inference._get_job_model_type(job_id))


def _class_names(engine: Any) -> set:
    names = getattr(engine, "class_names", None) or getattr(getattr(engine, "model", None), "names", None) or []
    return {str(name).lower() for name in (names.values() if isinstance(names, dict) else names)}


def _boxes(image: Dict, classes: int) -> List[Dict]:
    return [b for b in image["boxes"] if 0 <= int(b.get("class_id", 0)) < classes]


def _fractions(bbox: List[float], width: int, height: int) -> List[float]:
    x1, y1, x2, y2 = bbox
    return [round(v, 5) for v in (x1 / width, y1 / height, (x2 - x1) / width, (y2 - y1) / height)]


def compare(images: List[Dict], classes: List[str], live: Any, new: Any, confidence: float, progress=None) -> Dict[str, Any]:
    """Run both models over *images*. `progress(done)` is called after each one."""
    ids = {name.lower(): i for i, name in enumerate(classes)}
    names = dict(enumerate(classes))
    rows: Dict[int, List[tuple]] = {i: [] for i in names}
    predictions: Tuple[List, List] = ([], [])
    targets, regressions, unreadable = [], [], 0

    for done, item in enumerate(images, 1):
        try:
            with Image.open(Path(item["path"])) as original:
                image = ImageOps.exif_transpose(original).convert("RGB")
        except Exception as exc:
            logger.warning("Upgrade check: skipped image %s: %s", item["id"], exc)
            unreadable += 1
            continue
        target = ea.gt_boxes_to_xyxy(_boxes(item, len(classes)))
        details = []
        for side, model in enumerate((live, new)):
            found = model.predict(image, conf_threshold=min(SCORE_FLOOR, confidence), iou_threshold=0.45)
            # A model's class numbers are those of its own version. Match by name.
            found = [{**d, "class_id": ids[str(d["class_name"]).lower()]} for d in found if str(d["class_name"]).lower() in ids]
            arrays = ea.detections_to_arrays(found)
            predictions[side].append(arrays)
            details.append(ea.classify_image_errors(arrays, target, IOU, confidence, names))
        targets.append(target)

        labeled = [int(label) for label in target["labels"]]
        hits = [{tp["gt_index"] for tp in detail["true_positives"]} for detail in details]
        for class_id in names:
            rows[class_id].append((
                labeled.count(class_id),
                *(sum(1 for g in hit if labeled[g] == class_id) for hit in hits),
                *(sum(1 for fp in detail["false_positives"] if fp["class_id"] == class_id) for detail in details),
            ))

        lost = [{"class_name": names[labeled[g]], "box": _fractions([float(v) for v in target["boxes"][g]], *image.size)}
                for g in sorted(hits[0] - hits[1])]
        known = [{"class_name": fp["class_name"], "box": _fractions(fp["bbox"], *image.size)} for fp in details[0]["false_positives"]]
        added = [{"class_name": fp["class_name"], "box": _fractions(fp["bbox"], *image.size)} for fp in details[1]["false_positives"]]
        added = [a for a in added if not deployments._already_seen([a], known)]
        if lost or added:
            regressions.append({"image_id": item["id"], "filename": item["filename"], "name": item["original_name"] or item["filename"],
                                "lost": lost, "added": added})
        if progress:
            progress(done)

    knows = [_class_names(model) for model in (live, new)]
    scores = [evaluate_detections(side, targets, names)["metrics"]["map50"] for side in predictions]
    regressions.sort(key=lambda r: (-len(r["lost"]), -len(r["added"])))
    return {
        "images": len(targets), "unreadable": unreadable, "confidence": confidence,
        "live_map50": round(float(scores[0]), 4), "new_map50": round(float(scores[1]), 4),
        "classes": [compare_class(name, rows[i], *(not known or name.lower() in known for known in knows))
                    for i, name in names.items()],
        "regressions": regressions[:SHOWN_IMAGES], "regressed_images": len(regressions),
    }


# ── The queue ────────────────────────────────────────────────────────────────

class Superseded(Exception):
    """The check was deleted, or another process took it over."""


def request_check(dataset_id: str, job_id: str, notify: bool = False) -> bool:
    """Queue a check of *job_id* against the live model. False if there is none to beat."""
    live = deployments.get(dataset_id)
    if not live or not live["job_id"] or live["job_id"] == job_id:
        return False
    with db_cursor(commit=True) as cursor:
        cursor.execute("""
            INSERT INTO upgrade_checks (id, dataset_id, job_id, live_job_id, notify, created_at)
            VALUES (%s, %s, %s, %s, %s, UTC_TIMESTAMP())
            ON DUPLICATE KEY UPDATE
                notify = notify OR VALUES(notify),
                created_at = IF(status IN ('done', 'failed'), VALUES(created_at), created_at),
                attempts = IF(status IN ('done', 'failed'), 0, attempts),
                progress = IF(status IN ('done', 'failed'), 0, progress),
                error = IF(status IN ('done', 'failed'), NULL, error),
                status = IF(status IN ('done', 'failed'), 'queued', status)
        """, (str(uuid.uuid4()), dataset_id, job_id, live["job_id"], notify))
    return True


def after_training(job_id: str, job: Dict) -> bool:
    """Check a run that just completed. True if its result will be emailed."""
    from app.api.v1.endpoints.inference import _get_job_model_type

    try:
        if not job.get("dataset_id") or _get_job_model_type(job_id) == "ocr":
            return False
        return request_check(job["dataset_id"], job_id, notify=True)
    except Exception:
        logger.exception("Could not queue an upgrade check for run %s", job_id)
        return False


def get(dataset_id: str, job_id: str) -> Optional[Dict]:
    """The check of *job_id* against the model that is live now, judged."""
    with db_cursor(dictionary=True) as cursor:
        cursor.execute("""
            SELECT c.*, d.ignored_classes FROM upgrade_checks c
            JOIN deployments d ON d.dataset_id = c.dataset_id AND d.job_id = c.live_job_id
            WHERE c.dataset_id = %s AND c.job_id = %s
        """, (dataset_id, job_id))
        row = cursor.fetchone()
    if not row:
        return None
    check = {key: row[key] for key in ("job_id", "live_job_id", "status", "progress", "total", "error")}
    check["finished_at"] = f"{row['finished_at'].isoformat()}Z" if row["finished_at"] else None
    if row["status"] == "done":
        result = json.loads(row["result"])
        check["verdict"], classes = judge(result, json.loads(row["ignored_classes"] or "[]"))
        check["result"] = {**result, "classes": classes}
    return check


def _claim() -> Optional[Dict]:
    with db_cursor(dictionary=True, commit=True) as cursor:
        cursor.execute("""
            SELECT id, dataset_id, job_id, live_job_id, notify, attempts FROM upgrade_checks
            WHERE status = 'queued' OR (status = 'running' AND heartbeat < UTC_TIMESTAMP() - INTERVAL %s MINUTE)
            ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED
        """, (STALE_MINUTES,))
        check = cursor.fetchone()
        if check:
            check["attempts"] += 1
            cursor.execute("""
                UPDATE upgrade_checks SET status = 'running', attempts = %s, progress = 0, total = 0,
                       heartbeat = UTC_TIMESTAMP() WHERE id = %s
            """, (check["attempts"], check["id"]))
    return check


def _update(check: Dict, **values: Any) -> None:
    """Write to a check this process still holds."""
    columns = ", ".join(f"{key} = %s" for key in values)
    with db_cursor(commit=True) as cursor:
        # attempts changes when another process takes over, so it doubles as the claim.
        # beat makes every update change the row, which is what rowcount reports.
        cursor.execute(f"""
            UPDATE upgrade_checks SET {columns}, heartbeat = UTC_TIMESTAMP(), beat = beat + 1
            WHERE id = %s AND attempts = %s AND status = 'running'
        """, (*values.values(), check["id"], check["attempts"]))
        if not cursor.rowcount:
            raise Superseded


def _finish(check: Dict, error: Optional[str] = None, result: Optional[Dict] = None) -> None:
    with db_cursor(commit=True) as cursor:
        cursor.execute("""
            UPDATE upgrade_checks SET status = %s, error = %s, result = %s, notify = FALSE, finished_at = UTC_TIMESTAMP()
            WHERE id = %s AND attempts = %s AND status = 'running'
        """, ("failed" if error else "done", error, json.dumps(result) if result else None, check["id"], check["attempts"]))
        if not cursor.rowcount:
            raise Superseded
    current = None if error else get(check["dataset_id"], check["job_id"])
    if current:
        counts = ("name", "status", "labeled", "live_found", "new_found", "live_false", "new_false")
        webhooks.emit(check["dataset_id"], "model.checked", {
            "job_id": check["job_id"], "live_job_id": check["live_job_id"], "verdict": current["verdict"],
            "images": result["images"], "classes": [{key: c[key] for key in counts} for c in current["result"]["classes"]],
        })
    if check["notify"]:
        if current:
            notifications.upgrade_checked(check["job_id"], current)
        else:  # nothing to report, but the run itself still finished
            notifications.training_ended(check["job_id"])


def _version_of(job_id: str) -> Optional[str]:
    from app.api.v1.endpoints.training import job_snapshot

    return job_snapshot(job_id=job_id).get(job_id, {}).get("version_id")


def _run(check: Dict) -> None:
    live = new = None
    try:
        if check["attempts"] > MAX_ATTEMPTS:
            return _finish(check, error="The server stopped during each attempt.")
        dataset_id = check["dataset_id"]
        picked = pick_images(dataset_id, [_version_of(check["live_job_id"]), _version_of(check["job_id"])])
        images = picked.pop("images")
        if not images:
            return _finish(check, error="There are no labeled images that both models have not trained on. "
                                        "Label some new images, put them in the test set and check again.")
        _update(check, total=len(images))
        classes = DatasetService.get_metadata(dataset_id)["classes"]
        confidence = deployments.get(dataset_id)["check_confidence"]
        live, new = _load(check["live_job_id"]), _load(check["job_id"])

        saved = time.monotonic()

        def progress(done: int) -> None:
            nonlocal saved
            if time.monotonic() - saved > 2:
                saved = time.monotonic()
                _update(check, progress=done)

        result = compare(images, classes, live, new, round(confidence, 2), progress)
        if not result["images"]:
            return _finish(check, error="The test images could not be read.")
        _finish(check, result={**picked, **result})
    except Superseded:
        logger.info("Upgrade check %s was superseded", check["id"])
    except Exception as exc:
        logger.exception("Upgrade check %s failed", check["id"])
        detail = getattr(exc, "detail", None)  # an HTTPException already says what is wrong
        try:
            _finish(check, error=str(detail)[:500] if detail else "One of the models could not be run.")
        except Superseded:
            pass
    finally:
        del live, new
        gc.collect()


def run_next() -> bool:
    """Run the next check, if one is waiting."""
    check = _claim()
    if check:
        _run(check)
    return bool(check)


async def run_forever() -> None:
    while True:
        try:
            busy = await asyncio.to_thread(run_next)
        except Exception:
            logger.exception("Upgrade checks are unavailable, trying again")
            busy = False
        await asyncio.sleep(0 if busy else 5)
