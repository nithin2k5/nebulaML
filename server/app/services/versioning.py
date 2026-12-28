import json
import logging
import shutil
import threading
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

import albumentations as A
import cv2
import yaml

from app.services import segmentation_labels as seglabels
from app.services.database import DatasetService, DatasetVersionService

logger = logging.getLogger(__name__)

# What a version's labels are for. "ocr" is "detect" plus a text-recognition set.
VERSION_TASKS = ("detect", "segment", "ocr")

# Context kept around an OCR crop. At inference the crop comes from a detector's
# box, which is never exactly the annotated one; training on tight crops only
# would teach the recognizer that the text always touches the edge.
OCR_CROP_MARGIN = 0.08


def count_text_boxes(annotations) -> int:
    """Boxes across the given annotations that carry a transcription."""
    count = 0
    for annotation in annotations or []:
        for box in annotation.get("boxes") or []:
            if (box.get("text") or "").strip():
                count += 1
    return count


def crop_with_margin(image, yolo_bbox, margin: float = OCR_CROP_MARGIN):
    """Crop a normalised cx,cy,w,h box out of *image*, padded by *margin*.

    Returns None for a crop too small to hold readable text.
    """
    h, w = image.shape[:2]
    cx, cy, bw, bh = yolo_bbox
    pad_w, pad_h = bw * margin, bh * margin
    x1 = int(max(0, (cx - bw / 2 - pad_w) * w))
    y1 = int(max(0, (cy - bh / 2 - pad_h) * h))
    x2 = int(min(w, (cx + bw / 2 + pad_w) * w))
    y2 = int(min(h, (cy + bh / 2 + pad_h) * h))
    if x2 - x1 < 4 or y2 - y1 < 4:
        return None
    return image[y1:y2, x1:x2]


def write_ocr_label_files(version_dir: Path, samples: Dict[str, List[Dict[str, str]]]) -> Dict[str, str]:
    """Write ocr/<split>/labels.jsonl and return the data.yaml `ocr` section.

    A split with no samples is left out; val falls back to train so a trainer
    always has something to validate on (flagged on the version, as for boxes).
    """
    section: Dict[str, str] = {}
    for split, rows in samples.items():
        if not rows:
            continue
        split_dir = version_dir / "ocr" / split
        split_dir.mkdir(parents=True, exist_ok=True)
        with open(split_dir / "labels.jsonl", "w", encoding="utf-8") as f:
            for row in rows:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")
        section[split] = f"ocr/{split}/labels.jsonl"
    if "val" not in section and "train" in section:
        section["val"] = section["train"]
    chars = sorted({c for rows in samples.values() for row in rows for c in row["text"]})
    section["charset"] = "".join(chars)
    return section


class DatasetDriftError(Exception):
    def __init__(self, message: str, diff_summary: Dict[str, Any]):
        super().__init__(message)
        self.diff_summary = diff_summary

PREFLIGHT_TTL_SECONDS = 3600  # 1 hour

# Serialises version-number allocation. Numbers were len(existing) + 1, read and
# inserted with nothing in between, so two versions frozen at once (a manual
# one racing an auto-retrain) could both become "v3". The API is single-process
# by design (see training.py), so a process lock is enough.
_VERSION_NUMBER_LOCK = threading.Lock()

class VersioningEngine:
    """
    Engine to handle generation of Roboflow-style dataset versions,
    including preprocessing, augmentations, and generation of YOLO yaml configs.
    """

    def __init__(self):
        self.base_dir = Path("uploads/datasets")
        self.versions_dir = Path("uploads/versions")
        self.versions_dir.mkdir(parents=True, exist_ok=True)

    def _build_augmentation_pipeline(
        self, preprocessing: Dict, augmentations: Dict, task: str = "detect"
    ) -> A.Compose:
        """Builds an Albumentations pipeline from requested config.

        A segmentation version transforms polygon *vertices*, so the pipeline
        is declared with keypoint params instead of bbox params. The transforms
        themselves are identical — what differs is what albumentations is asked
        to carry through them.
        """
        transforms = []

        # Preprocessing operations
        if "resize" in preprocessing:
            width, height = preprocessing["resize"].get("width", 640), preprocessing["resize"].get("height", 640)
            transforms.append(A.Resize(height=height, width=width))

        # Optional Augmentations — accepts both frontend keys and legacy keys
        if augmentations.get("blur", False):
            transforms.append(A.Blur(blur_limit=3, p=0.5))
        # A mirrored or upside-down "1234" is not "1234": an OCR version
        # never flips, whatever was asked for.
        flips_allowed = task != "ocr"
        if flips_allowed and (augmentations.get("flipHorizontal", False) or augmentations.get("flip", False)):
            transforms.append(A.HorizontalFlip(p=0.5))
        if flips_allowed and augmentations.get("flipVertical", False):
            transforms.append(A.VerticalFlip(p=0.5))
        if augmentations.get("rotate", False):
            transforms.append(A.Rotate(limit=15, p=0.5))
        if augmentations.get("brightness", False):
            transforms.append(A.RandomBrightnessContrast(p=0.5))
        if augmentations.get("grayscale", False) or augmentations.get("noise", False):
            transforms.append(A.ToGray(p=0.5))

        if task == "segment":
            # remove_invisible=False keeps a vertex that a rotation pushed off
            # the canvas, so the polygon survives with its shape intact and is
            # clamped back to the frame on the way out. Dropping it instead
            # would silently deform the mask.
            return A.Compose(
                transforms,
                keypoint_params=A.KeypointParams(
                    format='xy',
                    label_fields=['kp_instance'],
                    remove_invisible=False,
                ),
            )

        # box_index lets an OCR version find each surviving box's text again
        # after the transform has dropped or reordered boxes.
        label_fields = ['class_labels', 'box_index'] if task == "ocr" else ['class_labels']
        return A.Compose(transforms, bbox_params=A.BboxParams(format='yolo', label_fields=label_fields))

    def generate_version(self, dataset_id: str, name: str, preprocessing: Dict, augmentations: Dict, split_ratio: Dict = None, force: bool = False, task: str = "detect") -> Optional[str]:
        """
        Takes the base dataset, applies preprocessing and augmentations,
        and saves an immutable YOLO-format folder for training.

        `task` fixes what the label files contain: "detect" writes one
        `class cx cy w h` line per instance, "segment" writes
        `class x1 y1 x2 y2 …` polygons. "ocr" writes the same box labels as
        "detect" (so a detector that finds the text can train on it) plus an
        `ocr/` set: a crop of every box that has a transcription, listed with
        its text in `ocr/<split>/labels.jsonl`, for a text recognizer.
        It is recorded on the version because
        a run has to be refused if its model trains the other one — a
        segmentation checkpoint pointed at box labels does not error, it just
        learns rectangles and reports metrics that look fine.
        """
        if task not in VERSION_TASKS:
            raise ValueError(f"Unsupported task '{task}' (expected one of {', '.join(VERSION_TASKS)})")
        import datetime
        import logging

        from app.services.dataset_manifest import PreflightResultService, compute_manifest
        logger = logging.getLogger(__name__)

        current_manifest = compute_manifest(dataset_id, include_images=True)
        last_result = PreflightResultService.get_latest(dataset_id)

        exported_without_current_preflight = False

        if not last_result:
            raise ValueError("No preflight on record, run preflight before exporting.")

        computed_at = datetime.datetime.fromisoformat(last_result.get("computed_at"))
        now = datetime.datetime.now()
        age_seconds = (now - computed_at).total_seconds()

        is_stale = age_seconds > PREFLIGHT_TTL_SECONDS
        is_drifted = last_result.get("manifest_hash") != current_manifest["manifest_hash"]

        if is_stale or is_drifted:
            if not force:
                diff_summary = {
                    "is_stale": is_stale,
                    "is_drifted": is_drifted,
                    "age_seconds": age_seconds,
                    "last_hash": last_result.get("manifest_hash"),
                    "current_hash": current_manifest["manifest_hash"]
                }
                msg = "Dataset drift detected: data has changed since last preflight." if is_drifted else "Preflight result is stale (older than 1 hour)."
                raise DatasetDriftError(msg, diff_summary)
            else:
                logger.warning(f"Forcing export for {dataset_id} despite drift/staleness.")
                exported_without_current_preflight = True

        dataset = DatasetService.get_metadata(dataset_id)
        if not dataset:
            return None

        # Ensure there are annotated images before generating
        annotated_images = dataset['images'] = current_manifest['images']
        if not annotated_images:
            raise ValueError("No annotated images found in the dataset. Please annotate some images before generating a version.")

        if task == "segment":
            # Boxes do become 4-point polygons below, so a segment version is
            # technically producible from a box-only dataset — but it would
            # train masks that are all rectangles, which is worse than
            # detection at the same cost. Refuse it rather than let someone
            # discover that from the metrics.
            all_annotations = annotated_images
            polygon_count = seglabels.count_polygon_instances(all_annotations)
            if polygon_count == 0:
                raise ValueError(
                    "This dataset has no polygon annotations, so a segmentation "
                    "version would contain nothing but rectangular masks. Draw "
                    "polygons in the annotator, or generate a detection version."
                )
            logger.info(
                "Generating segment version for %s from %d polygon instances",
                dataset_id, polygon_count,
            )

        if task == "ocr":
            all_annotations = annotated_images
            text_count = count_text_boxes(all_annotations)
            if text_count == 0:
                raise ValueError(
                    "No box in this dataset has text, so an OCR version would have "
                    "nothing to train a recognizer on. Type what is written in each "
                    "box in the annotator's box list, or generate a detection version."
                )
            logger.info("Generating OCR version for %s from %d transcribed boxes", dataset_id, text_count)

        if exported_without_current_preflight:
            augmentations["_exported_without_current_preflight"] = True

        # 1. Register Version in DB
        version_id = str(uuid.uuid4())
        with _VERSION_NUMBER_LOCK:
            versions_list = DatasetVersionService.list_dataset_versions(dataset_id)
            # max + 1 rather than count + 1, so a removed version's number is
            # never handed out a second time.
            version_num = max((v.get('version_number') or 0 for v in versions_list), default=0) + 1
            created = DatasetVersionService.create_version(
                version_id=version_id,
                dataset_id=dataset_id,
                version_number=version_num,
                name=name,
                preprocessing=preprocessing,
                augmentations=augmentations,
                task=task
            )
        if not created:
            # The return value used to be ignored: generation carried on, every
            # snapshot insert failed its foreign key, and the caller got back
            # the id of a version that did not exist.
            raise RuntimeError("Could not register the dataset version in the database")

        version_dir = self.versions_dir / version_id
        try:
            self._build_version(
                dataset_id, dataset, version_id, version_dir, preprocessing, augmentations, task
            )
        except BaseException:
            # The row was written before any image was processed, so a failure
            # partway (a degenerate box after augmentation, a disk error) used
            # to leave a version with no data.yaml that still held a version
            # number and showed up in every list. Nothing references it yet.
            logger.warning(f"Version {version_id} failed to build; removing it")
            DatasetVersionService.delete_version(version_id)
            shutil.rmtree(version_dir, ignore_errors=True)
            raise

        return version_id

    def _build_version(self, dataset_id: str, dataset: Dict, version_id: str, version_dir: Path,
                       preprocessing: Dict, augmentations: Dict, task: str) -> None:
        """Write the snapshot's images, labels and data.yaml. Raises on failure."""
        # 2. Setup Version Output Directory (YOLO format)
        for split in ['train', 'val', 'test']:
            (version_dir / split / 'images').mkdir(parents=True, exist_ok=True)
            (version_dir / split / 'labels').mkdir(parents=True, exist_ok=True)
        ocr_samples: Dict[str, List[Dict[str, str]]] = {"train": [], "val": [], "test": []}

        # 3. Apply Transformations & Save
        # Only training images are augmented. Validation and test images are what
        # a run is scored on, so they stay as photographed: a flipped or blurred
        # one measures the augmentation, and differs from one version to the next.
        augmented = self._build_augmentation_pipeline(preprocessing, augmentations, task)
        unaltered = self._build_augmentation_pipeline(preprocessing, {}, task)
        images = dataset['images']

        snapshot_rows = []
        # We now rely entirely on the DB's explicitly assigned splits
        splits = [img.get('split', 'train') for img in images]


        aug_data = {
            "min_box_fraction": 1e-6,
            "corrupt_images": [],
            "annotations": {},
            "image_dims": {}
        }

        for img_data, split in zip(images, splits):
            # Only process images that are actually annotated
            if not img_data['annotated']:
                continue

            orig_path = img_data['path']
            annotation = img_data

            # Skip images whose annotation has no bounding boxes — they produce empty YOLO labels
            if not annotation.get('boxes'):
                continue

            # Read image
            image = cv2.imread(orig_path)
            if image is None:
                continue

            img_w = annotation.get('width', 1)
            img_h = annotation.get('height', 1)
            if img_w <= 0 or img_h <= 0:
                continue

            # Prepare the instances for Albumentations. Detection carries
            # boxes in YOLO format; segmentation carries polygon vertices as
            # keypoints, since that is the only way albumentations will apply
            # a geometric transform to a shape with more than four corners.
            bboxes = []
            class_labels = []
            box_texts = []
            instances = []

            if task == "segment":
                for box in annotation['boxes']:
                    polygon = seglabels.instance_polygon(box, img_w, img_h)
                    if polygon is None:
                        continue
                    instances.append((int(box.get('class_id', 0)), polygon))
                if not instances:
                    continue
            else:
                for box in annotation['boxes']:
                    # First calculate min/max coordinates
                    x_min = box.get("x", 0) / img_w
                    y_min = box.get("y", 0) / img_h
                    x_max = (box.get("x", 0) + box.get("width", 0)) / img_w
                    y_max = (box.get("y", 0) + box.get("height", 0)) / img_h

                    # Clamp strict bounds [0, 1]
                    x_min = max(0.0, min(1.0, x_min))
                    y_min = max(0.0, min(1.0, y_min))
                    x_max = max(0.0, min(1.0, x_max))
                    y_max = max(0.0, min(1.0, y_max))

                    # Re-calculate YOLO format
                    norm_width = x_max - x_min
                    norm_height = y_max - y_min
                    center_x = x_min + (norm_width / 2.0)
                    center_y = y_min + (norm_height / 2.0)

                    # Skip invalid tiny boxes
                    if norm_width < 0.001 or norm_height < 0.001:
                        continue

                    bboxes.append([center_x, center_y, norm_width, norm_height])
                    class_labels.append(box.get('class_id', 0))
                    box_texts.append((box.get('text') or '').strip())

            # Apply Transformation
            pipeline = augmented if split == 'train' else unaltered
            try:
                if task == "segment":
                    # Vertices go in as pixels against the image actually on
                    # disk, not the dimensions recorded on the annotation, so
                    # a row whose stored size drifted cannot shift the mask.
                    in_h, in_w = image.shape[:2]
                    keypoints = []
                    kp_instance = []
                    for idx, (_cid, polygon) in enumerate(instances):
                        for nx, ny in polygon:
                            keypoints.append((nx * in_w, ny * in_h))
                            kp_instance.append(idx)

                    transformed = pipeline(
                        image=image, keypoints=keypoints, kp_instance=kp_instance
                    )
                    processed_image = transformed['image']
                    h, w = processed_image.shape[:2]

                    # Regroup by instance label rather than by original order:
                    # a transform is free to reorder what it returns.
                    regrouped = {}
                    for (kx, ky), idx in zip(
                        transformed['keypoints'], transformed['kp_instance']
                    ):
                        regrouped.setdefault(int(idx), []).append(
                            (float(kx) / w, float(ky) / h)
                        )

                    processed_instances = []
                    for idx, (class_id, _original) in enumerate(instances):
                        points = regrouped.get(idx) or []
                        if len(points) < 3:
                            continue
                        clamped = [
                            (max(0.0, min(1.0, x)), max(0.0, min(1.0, y)))
                            for x, y in points
                        ]
                        bx, by, bw, bh = seglabels.polygon_bbox(clamped)
                        if bw < seglabels.MIN_EXTENT or bh < seglabels.MIN_EXTENT:
                            # The transform flattened it out of the frame.
                            continue
                        processed_instances.append((class_id, clamped, (bx, by, bw, bh)))

                    if not processed_instances:
                        continue
                elif task == "ocr":
                    transformed = pipeline(
                        image=image, bboxes=bboxes, class_labels=class_labels,
                        box_index=list(range(len(bboxes))),
                    )
                    processed_image = transformed['image']
                    processed_bboxes = transformed['bboxes']
                    processed_labels = transformed['class_labels']
                    processed_texts = [box_texts[int(i)] for i in transformed['box_index']]
                    h, w = processed_image.shape[:2]
                else:
                    transformed = pipeline(image=image, bboxes=bboxes, class_labels=class_labels)
                    processed_image = transformed['image']
                    processed_bboxes = transformed['bboxes']
                    processed_labels = transformed['class_labels']
                    h, w = processed_image.shape[:2]

                # Save Image
                out_img_name = f"{img_data['id']}_{uuid.uuid4().hex[:6]}.jpg"
                out_img_path = version_dir / split / 'images' / out_img_name
                cv2.imwrite(str(out_img_path), processed_image)

                # Save YOLO Label TXT
                out_lbl_path = version_dir / split / 'labels' / out_img_name.replace('.jpg', '.txt')

                db_boxes = []
                # Reconstruct pixel coords for Stage A validation
                pixel_boxes = []
                with open(out_lbl_path, 'w') as f:
                    if task == "segment":
                        for class_id, points, (bx, by, bw, bh) in processed_instances:
                            f.write(seglabels.format_segment_line(class_id, points) + "\n")
                            # The snapshot keeps a box alongside the polygon:
                            # preflight and the evaluation workbench both read
                            # boxes, and deriving it here means the two cannot
                            # drift apart.
                            db_boxes.append({
                                "class_id": class_id,
                                "bbox_normalized": [bx + bw / 2.0, by + bh / 2.0, bw, bh],
                                "polygon_normalized": [coord for p in points for coord in p],
                            })
                            pixel_boxes.append({
                                "x": bx * w, "y": by * h, "width": bw * w, "height": bh * h
                            })
                    else:
                        for bbox, label in zip(processed_bboxes, processed_labels):
                            f.write(f"{label} {bbox[0]:.6f} {bbox[1]:.6f} {bbox[2]:.6f} {bbox[3]:.6f}\n")
                            db_boxes.append({
                                "class_id": label,
                                "bbox_normalized": [bbox[0], bbox[1], bbox[2], bbox[3]]
                            })
                            # Convert YOLO normalized back to top-left pixel format
                            cx, cy, bw, bh = bbox[0], bbox[1], bbox[2], bbox[3]
                            px = (cx - bw / 2.0) * w
                            py = (cy - bh / 2.0) * h
                            pixel_boxes.append({
                                "x": px, "y": py, "width": bw * w, "height": bh * h
                            })

                if task == "ocr":
                    stem = out_img_name[:-len('.jpg')]
                    for k, (bbox, text) in enumerate(zip(processed_bboxes, processed_texts)):
                        if not text:
                            continue
                        crop = crop_with_margin(processed_image, bbox)
                        if crop is None:
                            continue
                        crop_name = f"{stem}_{k}.png"
                        (version_dir / 'ocr' / split).mkdir(parents=True, exist_ok=True)
                        cv2.imwrite(str(version_dir / 'ocr' / split / crop_name), crop)
                        ocr_samples[split].append({"image": crop_name, "text": text})

                # Store Processed Image record in immutable DB snapshot
                unique_img_id = str(uuid.uuid4())
                snapshot_rows.append((
                    unique_img_id, version_id, img_data["id"], out_img_name,
                    str(out_img_path), split, w, h, json.dumps(db_boxes),
                ))

                # Record for post-aug validation
                aug_data["image_dims"][unique_img_id] = (w, h)
                aug_data["annotations"][unique_img_id] = pixel_boxes

            except Exception as e:
                logger.error(f"Error processing image {img_data['id']}: {e}")
                continue

        if not snapshot_rows:
            raise ValueError("No usable images after preprocessing")

        # Post-augmentation re-validation (Stage A)
        from app.services.preflight import PreflightPipeline
        aug_reports = PreflightPipeline._stage_a_structural(aug_data)
        aug_blockers = [r for r in aug_reports if r['severity'] == 'blocking']
        if aug_blockers:
            raise DatasetDriftError("Post-augmentation structural validation failed (e.g., degenerate box created).", {"blockers": aug_blockers})

        # 4. Generate data.yaml for this specific version
        yaml_path = version_dir / 'data.yaml'
        classes = dataset['classes']

        val_has_images = len(list((version_dir / 'val' / 'images').glob('*.jpg'))) > 0
        test_has_images = len(list((version_dir / 'test' / 'images').glob('*.jpg'))) > 0

        yaml_data = {
            'path': str(version_dir.absolute()),
            'train': 'train/images',
            'val': 'val/images' if val_has_images else 'train/images',
            'test': 'test/images' if test_has_images else '',
            'names': dict(enumerate(classes)),
            'nc': len(classes)
        }

        if task == "ocr":
            yaml_data['ocr'] = write_ocr_label_files(version_dir, ocr_samples)
            if not ocr_samples['val']:
                augmentations["_ocr_val_is_train"] = True

        with open(yaml_path, 'w') as f:
            yaml.dump(yaml_data, f, sort_keys=False)

        if not val_has_images:
            # YOLO needs a val set, so train/images stands in for it — which
            # means every metric this version's runs report is measured on the
            # images the model trained on. That used to happen silently; it is
            # now recorded on the version so the Train and Registry tabs can say
            # so next to the numbers.
            augmentations["_val_is_train"] = True
            logger.warning(
                f"Version {version_id} has no val images; validating on train. "
                "Its metrics will overstate accuracy."
            )

        # Register yaml path. Without it the version cannot be trained, so a
        # failure here fails the build instead of leaving it half-registered.
        from app.db.session import db_cursor
        with db_cursor(commit=True) as cur:
            for start in range(0, len(snapshot_rows), 100):
                cur.executemany("""
                    INSERT INTO dataset_version_images
                        (id, version_id, original_image_id, filename, path, split, width, height, boxes)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                """, snapshot_rows[start:start + 100])
            cur.execute(
                "UPDATE dataset_versions SET yaml_path = %s, augmentations = %s, total_images = %s WHERE id = %s",
                (str(yaml_path), json.dumps(augmentations), len(snapshot_rows), version_id),
            )
