import json
import math
import shutil
import tempfile
import uuid
import zipfile
from pathlib import Path
from typing import Dict, Iterator, List, Optional, Tuple

import yaml
from PIL import Image as PILImage

from app.core import plans
from app.services import class_manager
from app.services.database import DatasetService

# An uploaded archive is attacker-controlled, and extractall() will happily
# write whatever the central directory claims. Modern Python strips ".."
# components on extract, so traversal is handled — but nothing bounds the
# *size*, and a few-hundred-KB zip can declare terabytes of output. These caps
# are checked against the header before a single byte is written.
MAX_UNCOMPRESSED_BYTES = 5 * 1024 * 1024 * 1024   # 5 GiB
MAX_MEMBERS = 50_000
MAX_COMPRESSION_RATIO = 200                        # flags the classic flat bomb


class ZipTooLarge(ValueError):
    """The archive declares more output than we are willing to extract."""


class ClassesNeeded(ValueError):
    """The project has no classes yet, and the archive does not name any."""


def _assert_archive_is_sane(zip_ref: zipfile.ZipFile) -> None:
    """Reject decompression bombs using the header, before extracting."""
    infos = zip_ref.infolist()
    if len(infos) > MAX_MEMBERS:
        raise ZipTooLarge(
            f"Archive contains {len(infos)} entries; the limit is {MAX_MEMBERS}"
        )

    total_uncompressed = sum(i.file_size for i in infos)
    if total_uncompressed > MAX_UNCOMPRESSED_BYTES:
        raise ZipTooLarge(
            f"Archive expands to {total_uncompressed / 1024 ** 3:.1f} GiB; "
            f"the limit is {MAX_UNCOMPRESSED_BYTES / 1024 ** 3:.0f} GiB"
        )

    total_compressed = sum(i.compress_size for i in infos)
    if total_compressed > 0:
        ratio = total_uncompressed / total_compressed
        if ratio > MAX_COMPRESSION_RATIO and total_uncompressed > 100 * 1024 * 1024:
            raise ZipTooLarge(
                f"Archive compression ratio is {ratio:.0f}:1, which looks like a "
                "decompression bomb rather than a dataset"
            )


def _read_coco(root: Path) -> List[Dict]:
    """Every COCO file in the archive. There is often one for each split."""
    found = []
    for path in sorted(root.rglob("*.json")):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(data, dict) and "images" in data and "annotations" in data:
            found.append(data)
    return found


def _coco_names(files: List[Dict]) -> List[str]:
    """The categories that label something. Exports often add an unused parent category."""
    names = {}
    for data in files:
        used = {a.get("category_id") for a in data["annotations"]}
        for category in sorted(data.get("categories", []), key=lambda c: c["id"]):
            if category["id"] in used:
                names[str(category["name"])] = True
    return list(names)


def _yolo_names(root: Path) -> List[str]:
    """Class names in the order of their numbers, from data.yaml, classes.txt or obj.names."""
    for path in sorted((*root.rglob("*.yaml"), *root.rglob("*.yml")), key=lambda p: len(p.parts)):
        try:
            data = yaml.safe_load(path.read_text(encoding="utf-8"))
        except (OSError, ValueError, yaml.YAMLError):
            continue
        names = data.get("names") if isinstance(data, dict) else None
        if isinstance(names, dict):
            try:
                numbered = {int(k): v for k, v in names.items()}
            except (TypeError, ValueError):
                continue
            # A gap in the numbers would shift every class after it.
            names = [numbered.get(i, f"class {i}") for i in range(max(numbered) + 1)] if 0 <= max(numbered, default=-1) < 10_000 else None
        if isinstance(names, list) and names:
            return [str(name).strip() for name in names]
    for path in sorted((*root.rglob("classes.txt"), *root.rglob("*.names")), key=lambda p: len(p.parts)):
        names = [line.strip() for line in path.read_text(encoding="utf-8", errors="replace").splitlines()]
        while names and not names[-1]:
            names.pop()
        if names:
            return names
    return []


def _yolo_labels(root: Path) -> Dict:
    """Label files by path, and by file name for archives with a layout of their own."""
    paths = [p for p in root.rglob("*.txt") if p.name != "classes.txt"]
    return {"paths": set(paths), "stems": {p.stem: p for p in paths}}


def _label_file(image: Path, labels: Dict) -> Optional[Path]:
    # images/train/a.jpg goes with labels/train/a.txt. The same file name can
    # appear in several splits, so the exact place comes before the name alone.
    parts = list(image.with_suffix(".txt").parts)
    folders = [i for i, part in enumerate(parts[:-1]) if part.lower() == "images"]
    if folders:
        parts[folders[-1]] = "labels"
        if Path(*parts) in labels["paths"]:
            return Path(*parts)
    beside = image.with_suffix(".txt")
    return beside if beside in labels["paths"] else labels["stems"].get(image.stem)


def _yolo_lines(path: Optional[Path]) -> Iterator[Tuple[int, List[float]]]:
    """The class number and coordinates on each line that has them."""
    if path is None:
        return
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        try:
            number, *values = [float(part) for part in line.split()]
        except ValueError:
            continue
        if len(values) >= 4 and number >= 0 and number.is_integer() and all(map(math.isfinite, values)):
            yield int(number), values


def _yolo_shape(values: List[float], width: int, height: int) -> Optional[Dict]:
    """A box from `cx cy w h`, or a polygon from `x1 y1 x2 y2 x3 y3 …`, in pixels."""
    if len(values) >= 6 and len(values) % 2 == 0:
        points = [{"x": x * width, "y": y * height} for x, y in zip(values[::2], values[1::2])]
        xs, ys = [p["x"] for p in points], [p["y"] for p in points]
        # Detection versions read the box, segmentation versions the points.
        shape = {"type": "polygon", "points": points, "x": min(xs), "y": min(ys),
                 "width": max(xs) - min(xs), "height": max(ys) - min(ys)}
    else:
        # A fifth number is the confidence of a predicted box.
        cx, cy, w, h = values[:4]
        shape = {"x": (cx - w / 2) * width, "y": (cy - h / 2) * height, "width": w * width, "height": h * height}
    return shape if shape["width"] > 0 and shape["height"] > 0 else None


def _clean_names(names: List[str]) -> List[str]:
    """Class names from an archive, checked like the ones people type."""
    try:
        return class_manager.clean_list(names)
    except class_manager.ClassOperationError as exc:
        raise ValueError(f"The class names in this ZIP can’t be used. {exc}.") from exc


class DatasetImporter:
    """Service to import COCO/YOLO format datasets from a zip file."""

    @staticmethod
    def import_zip(dataset_id: str, zip_path: str, format_type: str) -> Dict:
        """
        Extracts zip, parses annotations, saves images, and writes to database.
        format_type is 'yolo', 'coco' or 'auto', which looks at the files.

        A project without classes takes them from the archive.
        """
        db_dataset = DatasetService.get_metadata(dataset_id)
        if not db_dataset:
            raise ValueError("Dataset not found")

        classes = db_dataset.get("classes") or []
        fmt = format_type.lower()

        dataset_dir = Path(f"datasets/{dataset_id}/images")
        dataset_dir.mkdir(parents=True, exist_ok=True)


        with tempfile.TemporaryDirectory() as tmpdir:
            try:
                with zipfile.ZipFile(zip_path, 'r') as zip_ref:
                    _assert_archive_is_sane(zip_ref)
                    zip_ref.extractall(tmpdir)
            except ZipTooLarge as e:
                return {"success": False, "detail": str(e)}
            except zipfile.BadZipFile:
                return {"success": False, "detail": "That file is not a valid zip archive"}
            except Exception as e:
                return {"success": False, "detail": f"Failed to extract zip: {str(e)}"}

            tmp_path = Path(tmpdir)

            # Find all images
            image_extensions = {'.jpg', '.jpeg', '.png', '.bmp', '.webp'}
            all_images = [p for p in tmp_path.rglob('*') if p.is_file() and p.suffix.lower() in image_extensions]

            if not all_images:
                return {"success": False, "detail": "No valid images found in the zip file"}

            if fmt not in ("yolo", "coco", "auto"):
                return {"success": False, "detail": f"Unsupported format type: {format_type}"}
            coco = _read_coco(tmp_path) if fmt != "yolo" else []
            if fmt == "coco" and not coco:
                return {"success": False, "detail": "No COCO annotation file was found in the ZIP file"}

            names = _coco_names(coco) if coco else _yolo_names(tmp_path)
            adopted = not classes
            if adopted:
                if not names:
                    numbers = {n for p in _yolo_labels(tmp_path)["paths"] for n, _ in _yolo_lines(p)}
                    raise ClassesNeeded(
                        f"This ZIP has labels for {max(numbers) + 1} {'class' if max(numbers) == 0 else 'classes'}, but not their names."
                        if numbers else "This ZIP has no labels and no class names.")
                classes = _clean_names(names)
                if not DatasetService.update_dataset(dataset_id, classes=classes):
                    raise RuntimeError("The classes could not be saved")
            try:
                if coco:
                    results = DatasetImporter._import_coco(dataset_id, dataset_dir, all_images, coco, classes)
                else:
                    # Names are safer than numbers, if the project has all of them.
                    known = {name.casefold(): i for i, name in enumerate(classes)}
                    named = names and all(name.casefold() in known for name in names)
                    results = DatasetImporter._import_yolo(
                        dataset_id, dataset_dir, all_images, tmp_path, classes,
                        {i: known[name.casefold()] for i, name in enumerate(names)} if named else None)
            except Exception:
                if adopted:  # another archive may name different ones
                    DatasetService.update_dataset(dataset_id, classes=[])
                raise
            return {**results, "classes": classes}

    @staticmethod
    def _import_coco(dataset_id: str, dest_dir: Path, images: List[Path], coco_data_list: List[Dict], dataset_classes: List[str]) -> Dict:
        rows, skipped = [], 0
        known = {name.casefold(): i for i, name in enumerate(dataset_classes)}

        # Build map of filename to image path
        img_name_to_path = {img.name: img for img in images}

        for coco_data in coco_data_list:
            categories = {cat['id']: cat['name'] for cat in coco_data.get('categories', [])}

            # Map COCO categories to Dataset classes
            cat_to_class_id = {}
            for cat_id, cat_name in categories.items():
                cat_to_class_id[cat_id] = known.get(str(cat_name).strip().casefold(), -1)  # -1: not in the project

            # Group annotations by image_id
            ann_by_image = {}
            for ann in coco_data.get('annotations', []):
                img_id = ann['image_id']
                if img_id not in ann_by_image:
                    ann_by_image[img_id] = []
                ann_by_image[img_id].append(ann)

            for img_info in coco_data.get('images', []):
                file_name = img_info['file_name'].split('/')[-1] # Handle nested paths in json
                if file_name not in img_name_to_path:
                    continue

                src_path = img_name_to_path[file_name]
                img_w = img_info.get('width')
                img_h = img_info.get('height')

                if not img_w or not img_h:
                    try:
                        with PILImage.open(src_path) as pil_img:
                            img_w, img_h = pil_img.size
                    except Exception:
                        continue

                boxes = []
                for ann in ann_by_image.get(img_info['id'], []):
                    cat_id = ann.get('category_id')
                    class_id = cat_to_class_id.get(cat_id, -1)
                    if class_id == -1:
                        skipped += 1
                        continue

                    bbox = ann.get('bbox') # [x_min, y_min, width, height]
                    if not bbox or len(bbox) != 4:
                        continue

                    boxes.append({
                        "x": float(bbox[0]),
                        "y": float(bbox[1]),
                        "width": float(bbox[2]),
                        "height": float(bbox[3]),
                        "class_id": class_id,
                        "class_name": dataset_classes[class_id]
                    })

                rows.append({
                    "source": src_path, "original_name": file_name,
                    "width": img_w, "height": img_h, "boxes": boxes,
                })

        return DatasetImporter._store(dataset_id, dest_dir, rows, skipped)

    @staticmethod
    def _import_yolo(dataset_id: str, dest_dir: Path, images: List[Path], root_dir: Path, dataset_classes: List[str],
                     mapping: Optional[Dict[int, int]] = None) -> Dict:
        """*mapping* turns the archive's class numbers into the project's. Without it they are the same."""
        labels = _yolo_labels(root_dir)
        rows, skipped = [], 0
        for src_path in images:
            try:
                with PILImage.open(src_path) as pil_img:
                    img_w, img_h = pil_img.size
            except Exception:
                continue
            boxes = []
            for number, values in _yolo_lines(_label_file(src_path, labels)):
                class_id = number if mapping is None else mapping.get(number, -1)
                shape = _yolo_shape(values, img_w, img_h)
                if shape is None or not 0 <= class_id < len(dataset_classes):
                    skipped += 1
                    continue
                boxes.append({**shape, "class_id": class_id, "class_name": dataset_classes[class_id]})
            rows.append({
                "source": src_path, "original_name": src_path.name,
                "width": img_w, "height": img_h, "boxes": boxes,
            })

        return DatasetImporter._store(dataset_id, dest_dir, rows, skipped)

    @staticmethod
    def _store(dataset_id, dest_dir, rows, skipped):
        plans.require_image_room(dataset_id, len(rows))
        staged = []
        try:
            for row in rows:
                source = row.pop("source")
                image_id = str(uuid.uuid4())
                dest = dest_dir / f"{image_id}{source.suffix.lower()}"
                staged.append(dest)
                shutil.copy2(source, dest)
                row.update(id=image_id, filename=dest.name, path=str(dest))
            DatasetService.insert_images(dataset_id, rows)
        except Exception:
            for path in staged:
                path.unlink(missing_ok=True)
            raise
        return {
            "success": True,
            "images_imported": len(rows),
            "annotations_imported": sum(len(row["boxes"]) for row in rows),
            "annotations_skipped": skipped,
        }
