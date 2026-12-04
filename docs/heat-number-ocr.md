# Training heat-number recognition

This guide covers how to train and run the computer-vision part of the *Heat Number
Identification & Bloom Tracking System* requirement: reading the handwritten heat
number on a bloom's cross-section face. It also covers checking that reading against
the expected heat numbers.

It uses two models, trained on the same dataset version:

1. A **detector** finds the heat number on the bloom face (any detection model:
   YOLO, RT-DETR, D-FINE, Faster R-CNN, …).
2. A **recognizer** (TrOCR, fine-tuned) reads the text inside that box.

## 1. Collect and annotate

- Upload frames from the elevator and furnace-entry cameras. Use the cameras,
  mounting and lighting that will be used in production. The requirement notes
  glare, shadows and uneven lighting, so include frames with those.
- Create classes for what the detector should find. One class such as
  `heat_number` is enough. Add `bloom_face` too if you want the face located.
- Draw a box around each heat number. Then type **what is written** into the
  box's text field in the annotator's box list (for example `C24-1187`).
  Case and separators (spaces, `-`, `/`, `.`) are ignored when readings are
  scored and matched, so write the number the way operators write it.
- Leave the text empty for a marking that a person cannot read either. It still
  trains the detector, but it isn't used as a recognition sample.
- Put frames in the val and test splits as well as train. The recognizer's
  confidence threshold is calibrated on val (see §3).

## 2. Freeze an OCR version

On the **Create Version** tab, choose **Text recognition (OCR)**. The version contains:

- the usual box labels, which the detector trains on;
- `ocr/<split>/`: a crop of every box that has text, with an 8% margin, listed
  with its text in `labels.jsonl`. The recognizer trains on these.

Flips are never applied to an OCR version, because a mirrored number is a
different number. Brightness, blur and small rotations are safe and help with
the lighting conditions.

## 3. Train both models

On the **Train** tab, pick the OCR version. Both detectors and recognizers are
listed for it. Start two runs:

- **Detector**: any detection model, as for any other project.
- **Recognizer**: *TrOCR Base (handwritten)* (MIT) or *TrOCR Small
  (handwritten)*. Picking one fills in its recommended learning rate, epochs
  and batch size. Base is more accurate. Small trains faster on a CPU, but its
  model card declares no licence, so commercial-safe projects don't offer it.

The recognizer's live chart shows loss, **exact-match accuracy** and
**character error rate** on the val crops. When the run finishes it reports an
**"unreadable below"** confidence: the lowest confidence at which accepted val
readings were right 98% of the time. If no confidence reached that, the run
reports none, and the model isn't yet good enough to accept readings
unattended. Add more annotated frames and retrain.

A reading's confidence is its *least* confident character, because a single
doubtful digit makes the whole heat number wrong.

## 4. Read and validate

```bash
curl -X POST http://<server>:8000/api/inference/read \
  -H "X-API-Key: <key>" \
  -F recognizer_job_id=<OCR run id> \
  -F detector_job_id=<detector run id> \
  -F class_name=heat_number \
  -F "expected=C24-1187,C24-1188,C24-1189" \
  -F files=@frame1.jpg -F files=@frame2.jpg -F files=@frame3.jpg
```

- Send every capture of the same face (up to 10). This is the requirement's
  "repeated image capture". Each frame is read on its own, then the readings
  are combined by a confidence-weighted vote.
- `expected` is the heat-number set the SMS department supplies for the batch.
  Leave it out to read without validating.
- `threshold` overrides the confidence threshold. By default it is the one the
  recognizer's run suggested, or 0.9 if the run suggested none.

The response:

| Field | Meaning |
|---|---|
| `status` | `match`, `mismatch` or `unreadable` (`null` when no expected list was sent) |
| `matched_expected` | The expected entry it matched |
| `needs_verification` | `true` for anything but a match: route it to an operator |
| `reading` | `text`, `confidence`, `votes`, `frames`, `agreement` |
| `frames` | Per frame: each detected region, its detector confidence, text and confidence |

As the requirement asks (§3.1 and §5.3), an uncertain reading is reported as
**unreadable, never as a mismatch**. A reading counts as uncertain if it has
no text, falls below the threshold, or the frames disagree.

## 5. The operator check list

When a reading needs verification and the request names the project
(`-F dataset_id=<project id>`), it is kept for a person, together with the
capture it was read from. The response carries its `review_id`. In the app,
the list is under **Test → Read text (OCR) → To check**.

For each reading the operator does one of three things:

- **Confirm** it, when the reading was right.
- **Correct** it, by typing what the marking really says.
- **Dismiss** it, for a capture of the wrong thing.

With "Add to the project as training data" ticked (the default), a confirmed
or corrected capture goes into the project as a labelled image. It gets the
marking's box and the checked text, so the next OCR version trains on exactly
the cases the model found hard.

| Endpoint | Purpose |
|---|---|
| `GET /api/inference/reviews?dataset_id=…&status=pending` | The list (`status=all` for every reading), with counts per status |
| `GET /api/inference/reviews/{id}/image` | The capture |
| `POST /api/inference/reviews/{id}/resolve` | `{"action": "accept", "text": "C24-1187", "add_to_dataset": true}` or `{"action": "dismiss"}` |

Annotators and above can resolve; viewers can see the list. A reading that
someone else has already checked returns 409.

## What this covers, and what it doesn't

| Requirement | Status |
|---|---|
| 3.1 Identify the handwritten heat number from captured images | Detector + TrOCR recognizer, trained here |
| 3.1 Repeated capture for reliability | Multi-frame vote in `/read` |
| 3.1 / 5.3 Flag uncertain readings instead of accepting them | `unreadable` + `needs_verification`, with a threshold calibrated on val |
| 3.4 Classify as Match / Mismatch / Unreadable against the expected set | `/read` with `expected` |
| 5.3 Unreadable or unexpected readings go to an operator | The check list (§5 above). Corrections can feed back as training data |
| 4.4 Lighting, glare, shadows | Handled by training data and augmentation, not by code. Annotate frames from the real conditions |
| 3.2 Forward/backward movement and sequence tracking | **Not covered.** This needs plant-side tracking logic and possibly PLC or sensor signals (§4.3) |
| 3.3 Furnace-entry detection (the four scenarios) | **Not covered.** A detector can be trained to find a bloom at the entry boundary, but deciding "entered" depends on the boundary the client must define (§3.3) and on tracking |
| 3.5 Event history, traceability database | **Not covered.** The table structure depends on the client's existing schema, which is still to be confirmed (§3.5) |
| 5.4 Interlocks / automatic control | Out of scope, as in the requirement |

The `/read` response has the fields a traceability record needs: heat number,
confidence, classification and per-frame detail. The plant application adds
the checkpoint, camera, timestamp and movement event when it stores the record.
