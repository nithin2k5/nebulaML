"""Train a detector on a comparison dataset, or score finished runs on its test images.

Run from server/, after prepare_data.py:

    python scripts/seefold_experiments/compare.py WORK train bccd seefold-s
    python scripts/seefold_experiments/compare.py WORK train bccd yolov8s.pt
    python scripts/seefold_experiments/compare.py WORK test bccd

Choose between variants on the validation score that `train` prints. Use `test`
only for the final comparison: picking by it would make it another
validation set.
"""
import argparse
import logging
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

import numpy as np  # noqa: E402
import yaml  # noqa: E402
from PIL import Image  # noqa: E402


def train(work: Path, dataset: str, model: str, name: str, epochs: int, imgsz: int, batch: int):
    data, runs = str(work / dataset / "data.yaml"), str(work / "runs" / dataset)
    start = time.time()
    if model.startswith("yolo"):
        from ultralytics import YOLO

        from app.services.seefold_trainer import pick_device
        YOLO(model).train(data=data, epochs=epochs, imgsz=imgsz, batch=batch, device=str(pick_device()), name=name,
                          project=runs, seed=0, close_mosaic=10, workers=0, plots=False, exist_ok=True)
    else:
        from app.services.seefold_trainer import SeefoldTrainer
        result = SeefoldTrainer(model).train(data, epochs=epochs, imgsz=imgsz, batch=batch, name=name,
                                             project=runs, close_mosaic=10, cache=True, lr0=1e-3)
        print("VAL", dataset, name, {k: round(v, 3) for k, v in result["metrics"].items()})
    print(f"{name}: {time.time() - start:.0f}s")


def test(work: Path, dataset: str):
    """Every run goes through the app's own engine and metric, so they compare."""
    from app.services.detection_metrics import evaluate_detections
    from app.services.trainer_factory import create_inference

    root, truths = work / dataset, []
    names = dict(enumerate(yaml.safe_load((root / "data.yaml").read_text())["names"]))
    images = sorted((root / "test" / "images").iterdir())
    for path in images:
        with Image.open(path) as image:
            width, height = image.size
        rows = [line.split() for line in (root / "test" / "labels" / f"{path.stem}.txt").read_text().splitlines()]
        table = np.array(rows, dtype=float).reshape(-1, 5)
        centre, half = table[:, 1:3] * (width, height), table[:, 3:] * (width, height) / 2
        truths.append({"boxes": np.hstack((centre - half, centre + half)), "labels": table[:, 0].astype(int)})
    for run in sorted((work / "runs" / dataset).iterdir()):
        weights = run / "weights" / "best.pt"
        if not weights.is_file():
            continue
        engine = create_inference(str(weights), "yolo" if "yolo" in run.name else "seefold")
        engine.predict(str(images[0]))  # the first call includes setup
        start = time.time()
        found = [engine.predict(str(path), conf_threshold=0.001, iou_threshold=0.65) for path in images]
        each = (time.time() - start) / len(images) * 1000
        scores = evaluate_detections([
            {"boxes": [d["bbox"] for d in one], "scores": [d["confidence"] for d in one],
             "labels": [d["class_id"] for d in one]} for one in found
        ], truths, names)["metrics"]
        print("TEST", dataset, run.name, {k: round(v, 3) for k, v in scores.items()}, f"{each:.0f} ms/image")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Compare detectors on a small public dataset")
    parser.add_argument("work", type=Path)
    parser.add_argument("action", choices=("train", "test"))
    parser.add_argument("dataset", choices=("bccd", "cppe"))
    parser.add_argument("model", nargs="?", default="seefold-s")
    parser.add_argument("--name", help="run name; a YOLO run needs 'yolo' in it")
    parser.add_argument("--epochs", type=int, default=25)
    parser.add_argument("--imgsz", type=int, default=416)
    parser.add_argument("--batch", type=int, default=8)
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    if args.action == "train":
        train(args.work.resolve(), args.dataset, args.model, args.name or args.model.removesuffix(".pt"),
              args.epochs, args.imgsz, args.batch)
    else:
        test(args.work.resolve(), args.dataset)
