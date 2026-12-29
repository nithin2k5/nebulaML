"""Pretrain Seefold Detect on COCO, so projects start from a detector.

Needs the COCO 2017 images and annotations (about 20 GB) from cocodataset.org,
unpacked as:

    <coco>/annotations/instances_train2017.json, instances_val2017.json
    <coco>/train2017/, <coco>/val2017/

Run from server/:

    python scripts/pretrain_seefold.py /data/coco --size s

It saves its state after every round and continues where it stopped when run
again with the same options. When it finishes, the weights are placed in
server/weights/, where training and prediction pick them up.
"""
import argparse
import json
import logging
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from torch.utils.data import DataLoader  # noqa: E402

from app.services.seefold_data import DetectionData, collate  # noqa: E402
from app.services.seefold_model import WEIGHTS_DIR, load_checkpoint  # noqa: E402
from app.services.seefold_trainer import SeefoldTrainer, evaluate, pick_device  # noqa: E402


def convert(annotations: Path, images: Path, out: Path, limit: int = 0) -> str:
    """COCO's own JSON as the trainer reads it: absolute paths, class ids from 0.

    Crowd regions cover many objects with one box and are left out.
    """
    with open(annotations) as f:
        coco = json.load(f)
    order = {c["id"]: i for i, c in enumerate(sorted(coco["categories"], key=lambda c: c["id"]))}
    names = {c["id"]: c["name"] for c in coco["categories"]}
    chosen = coco["images"][:limit or None]
    ids = {image["id"] for image in chosen}
    missing = [i["file_name"] for i in chosen if not (images / i["file_name"]).is_file()]
    if missing:
        raise SystemExit(f"{len(missing)} images are missing from {images}, the first is {missing[0]}")
    out.parent.mkdir(parents=True, exist_ok=True)
    with open(out, "w") as f:
        json.dump({
            "images": [{"id": i["id"], "file_name": str(images / i["file_name"])} for i in chosen],
            "annotations": [
                {"image_id": a["image_id"], "category_id": order[a["category_id"]], "bbox": a["bbox"]}
                for a in coco["annotations"] if a["image_id"] in ids and not a.get("iscrowd")
            ],
            "categories": [{"id": new, "name": names[old]} for old, new in order.items()],
        }, f)
    return str(out)


def main():
    parser = argparse.ArgumentParser(description="Pretrain Seefold Detect on COCO")
    parser.add_argument("coco", type=Path)
    parser.add_argument("--size", choices=("n", "s", "m"), default="s")
    parser.add_argument("--passes", type=float, default=12, help="times to go over the training images")
    parser.add_argument("--round-images", type=int, default=20000, help="images between saves")
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--batch", type=int, default=16)
    parser.add_argument("--lr", type=float, default=1e-3)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--train-split", default="train2017")
    parser.add_argument("--out", type=Path, default=Path("runs/pretrain"))
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")

    coco, size = args.coco.resolve(), f"seefold-{args.size}"
    run = args.out.resolve() / size

    def split(name: str, limit: int = 0) -> str:
        return convert(coco / "annotations" / f"instances_{name}.json", coco / name,
                       run / f"{name}_{limit or 'all'}.json", limit)

    train = split(args.train_split)
    with open(train) as f:
        images = len(json.load(f)["images"])
    round_images = min(args.round_images, images)
    result = SeefoldTrainer(size).train(
        # A fifth of the validation images is enough to compare rounds.
        splits={"train": train, "val": split("val2017", 1000)},
        epochs=max(1, round(args.passes * images / round_images)), epoch_images=round_images,
        imgsz=args.imgsz, batch=args.batch, lr0=args.lr, workers=args.workers, cos_lr=True,
        warmup_epochs=0.5, close_mosaic=max(1, round(images / round_images)), strict_epochs=True,
        name=size, project=str(args.out.resolve()), resumable=True,
    )

    device = pick_device()
    model, saved = load_checkpoint(result["model_path"], device)
    loader = DataLoader(DetectionData(split("val2017"), args.imgsz), args.batch, collate_fn=collate,
                        num_workers=args.workers)
    scores = evaluate(model, loader, device, dict(enumerate(saved["class_names"])))["metrics"]
    logging.info("COCO val2017, all images: mAP50-95 %.3f, mAP50 %.3f", scores["map50-95"], scores["map50"])
    WEIGHTS_DIR.mkdir(exist_ok=True)
    shutil.copy(result["model_path"], WEIGHTS_DIR / f"{size}.pt")
    logging.info("Saved %s", WEIGHTS_DIR / f"{size}.pt")


if __name__ == "__main__":
    main()
