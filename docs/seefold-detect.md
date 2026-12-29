# Seefold Detect: state of the work

Seefold Detect is this project's own object detector. This note is for whoever
continues the work, on any machine. Last updated 29 December 2026.

**Goal:** make it as good as the best real-time detectors. RF-DETR, D-FINE and
DEIMv2 reach about 58 to 60 mAP50-95 on COCO with their largest models. They
get there with strong backbones and very large pretraining runs, so good code
alone will not close the gap. COCO pretraining is the step that matters most.

## What exists

| File | What it holds |
|---|---|
| `server/app/services/seefold_model.py` | Network, training targets, loss, NMS, checkpoints |
| `server/app/services/seefold_data.py` | Resizing, augmentation, batching |
| `server/app/services/seefold_trainer.py` | Training loop, evaluation, resuming |
| `server/app/services/seefold_inference.py` | Prediction behind the shared interface |
| `server/scripts/pretrain_seefold.py` | COCO pretraining |
| `server/scripts/seefold_experiments/` | Datasets and scripts for comparing variants |
| `tests/test_seefold_detect.py` | Tests; they download nothing |

It is registered as `seefold-n`, `seefold-s` and `seefold-m`, and works in the
Train tab, prediction, evaluation and auto-labelling like any other backend.

**Rule: never copy from Ultralytics code.** It is AGPL-3.0, and this model is
MIT. Work from papers, or from code under a permissive licence with credit. Check
a backbone's weights too: DINOv3 has its own licence, and some timm weights are
for non-commercial use only.

## Results so far

All runs: 25 epochs, 416 px, batch 8, one seed, on an Apple M1. BCCD is a public
set of blood-cell photos (205 training images, 3 classes, none of them in COCO).

| Model | Parameters | Val mAP50-95 | Test mAP50 | Test mAP50-95 | Predict |
|---|---|---|---|---|---|
| Seefold Detect S, as committed (ResNet-18) | 13.9M | 0.601 | 0.896 | 0.594 | 25 ms |
| Variant `b2` (HGNetV2-B2) | 8.9M | 0.615 | not scored yet | not scored yet | |
| YOLOv8 S, pretrained on COCO | 11.2M | not comparable | 0.908 | 0.630 | 19 ms |

One small dataset and one seed: treat differences under about 0.01 as noise.
Ultralytics measures validation its own way, so compare with YOLO on test only.

## In progress: a better backbone

`variants.patch` adds two changes to try. Neither is in the committed model.

- `b0`, `b2`, `b4`: HGNetV2 backbones (Apache-2.0, through timm, which is
  already a dependency), meant to replace the backbones of N, S and M.
- `EXP_BINS=16`: predicts each box side as a distribution instead of one number
  (from the Generalized Focal Loss paper).

These runs were unfinished when this note was written:

| Dataset | Model | Why |
|---|---|---|
| cppe | `b2` | Does the gain hold on a very different dataset? |
| cppe | `seefold-s` | The baseline for that |
| cppe | `b2` with `EXP_BINS=16` | Does the box distribution help? |
| bccd | `b2` with `EXP_BINS=16` | The same |
| cppe | `yolov8s.pt` | Reference |

To run them, from `server/` with its virtual environment active:

```bash
# Get the data: the commands are at the top of prepare_data.py
python scripts/seefold_experiments/prepare_data.py WORK

(cd .. && git apply server/scripts/seefold_experiments/variants.patch)
python scripts/seefold_experiments/compare.py WORK train cppe b2
EXP_BINS=16 python scripts/seefold_experiments/compare.py WORK train cppe b2 --name b2_dfl
```

`EXP_BINS` changes the network, so score a run with the same value it was
trained with.

## Next steps

1. Finish the runs above. If `b2` also wins on cppe, make HGNetV2 the backbone
   of all three sizes. Then update the parameter counts in `model_registry.py`,
   `client/src/app/home/data/registry.js` and the README; tests check the first
   two. Drop the environment variable and the patch.
2. Pretrain on COCO (about 20 GB to download):

   ```bash
   python scripts/pretrain_seefold.py /data/coco --size s
   ```

   It saves after every 20,000 images and continues when run again. The
   finished weights go to `server/weights/`, where training and prediction pick
   them up. Settle the backbone first, because a change makes the weights
   useless. Git ignores that folder, so the weights need a home of their own.
3. Compare again with YOLOv8 S on both datasets.
4. After that: ONNX export, longer pretraining, and Objects365.

**Time:** the M1 took about 0.7 s per batch of 8 at 416 px with `b2`. One pass
over COCO is about 14,800 such batches, close to 3 hours, and more at 640 px.
Use an NVIDIA GPU if there is one.

## Not tested yet

- The pretraining script has only been tested in parts, never as a whole run.
- Nothing has run on an NVIDIA GPU, including mixed precision, which is on there.
- Only S has had a full training run. N and M have not.
- No run has been started from the browser. The server's job code was run
  directly, with the database replaced by a stub.

## On a new machine

Git does not carry `server/.env`, the MySQL database, project images, or
trained weights. `tests/test_ocr_backend.py::test_the_vocabulary_readers_are_installed`
fails until `sentencepiece` from `requirements.txt` is installed; that is not
related to this work.
