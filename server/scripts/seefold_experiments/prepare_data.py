"""Make the two small public datasets the Seefold Detect comparisons use.

    git clone --depth 1 https://github.com/Shenggan/BCCD_Dataset.git WORK/bccd_raw
    curl -L -o WORK/cppe.parquet https://huggingface.co/datasets/rishitdagli/cppe-5/resolve/main/data/train-00000-of-00001.parquet
    pip install pyarrow
    python scripts/seefold_experiments/prepare_data.py WORK

Writes WORK/bccd (blood cells, 3 classes) and WORK/cppe (protective gear, 5
classes) in YOLO format, each with train, val and test splits. The splits are
the same on every machine, so results can be compared.
"""
import io
import random
import shutil
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

from PIL import Image


def label_line(label: int, box, width: int, height: int) -> str:
    """One YOLO label, clipped to the image; empty when nothing is left."""
    x1, y1, x2, y2 = max(box[0], 0), max(box[1], 0), min(box[2], width), min(box[3], height)
    if x2 - x1 <= 1 or y2 - y1 <= 1:
        return ""
    return (f"{label} {(x1 + x2) / 2 / width:.6f} {(y1 + y2) / 2 / height:.6f} "
            f"{(x2 - x1) / width:.6f} {(y2 - y1) / height:.6f}")


def folders(root: Path, split: str) -> tuple:
    images, labels = root / split / "images", root / split / "labels"
    images.mkdir(parents=True)
    labels.mkdir(parents=True)
    return images, labels


def describe(root: Path, names: list):
    (root / "data.yaml").write_text(
        f"path: {root.as_posix()}\ntrain: train/images\nval: val/images\nnames: {names}\n")


def bccd(raw: Path, out: Path):
    names = ["RBC", "WBC", "Platelets"]
    for split in ("train", "val", "test"):
        images, labels = folders(out, split)
        for stem in (raw / "ImageSets/Main" / f"{split}.txt").read_text().split():
            source = raw / "JPEGImages" / f"{stem}.jpg"
            with Image.open(source) as image:
                size = image.size
            lines = []
            for item in ET.parse(raw / "Annotations" / f"{stem}.xml").getroot().iter("object"):
                box = [float(item.find("bndbox").find(k).text) for k in ("xmin", "ymin", "xmax", "ymax")]
                lines.append(label_line(names.index(item.find("name").text), box, *size))
            shutil.copy(source, images / source.name)
            (labels / f"{stem}.txt").write_text("\n".join(filter(None, lines)))
    describe(out, names)


def cppe(parquet: Path, out: Path):
    import pyarrow.parquet as pq

    table = pq.read_table(parquet)
    order = list(range(table.num_rows))
    random.Random(0).shuffle(order)
    for split, rows in (("train", order[:300]), ("val", order[300:420]), ("test", order[420:720])):
        images, labels = folders(out, split)
        for i in rows:
            row = table.slice(i, 1).to_pylist()[0]
            image = Image.open(io.BytesIO(row["image"]["bytes"])).convert("RGB")
            lines = [label_line(label, (x, y, x + w, y + h), *image.size)
                     for (x, y, w, h), label in zip(row["objects"]["bbox"], row["objects"]["category"])]
            image.thumbnail((800, 800))
            image.save(images / f"{i}.jpg", quality=95)
            (labels / f"{i}.txt").write_text("\n".join(filter(None, lines)))
    describe(out, ["Coverall", "Face_Shield", "Gloves", "Goggles", "Mask"])


if __name__ == "__main__":
    work = Path(sys.argv[1]).resolve()
    bccd(work / "bccd_raw" / "BCCD", work / "bccd")
    cppe(work / "cppe.parquet", work / "cppe")
