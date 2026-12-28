import { API_BASE_URL } from "@/lib/config";
import { REPOSITORY } from "../home/data/links";

const live = API_BASE_URL + "/api/live/PROJECT_ID/predict";

export const predict = {
  cURL: `curl "${live}" \\
  -H "X-API-Key: $NEBULAML_API_KEY" \\
  -F "confidence=0.4" \\
  -F "file=@image.jpg"`,
  Python: `import os
import requests

with open("image.jpg", "rb") as image:
    response = requests.post(
        "${live}",
        headers={"X-API-Key": os.environ["NEBULAML_API_KEY"]},
        data={"confidence": 0.4},
        files={"file": image},
        timeout=60,
    )

response.raise_for_status()
for found in response.json()["detections"]:
    print(found["class_name"], found["confidence"], found["bbox"])`,
  JavaScript: `import { openAsBlob } from "node:fs";

const form = new FormData();
form.append("file", await openAsBlob("image.jpg"), "image.jpg");
form.append("confidence", "0.4");

const response = await fetch("${live}", {
  method: "POST",
  headers: { "X-API-Key": process.env.NEBULAML_API_KEY },
  body: form,
});

if (!response.ok) throw new Error(await response.text());
const { detections } = await response.json();
console.log(detections);`,
};

export const readText = { cURL: `curl "${API_BASE_URL}/api/inference/read" \\
  -H "X-API-Key: $NEBULAML_API_KEY" \\
  -F "recognizer_job_id=OCR_RUN_ID" \\
  -F "detector_job_id=DETECTOR_RUN_ID" \\
  -F "expected=C24-1187,C24-1188" \\
  -F "files=@photo1.jpg" \\
  -F "files=@photo2.jpg"` };

export const event = { "Request body": `{
  "event": "training.completed",
  "delivery_id": "0b8f6c1e-6f0e-4a0e-9d55-1c2f5f0f7a31",
  "dataset_id": "PROJECT_ID",
  "sent_at": "2026-12-28T09:30:00+00:00",
  "data": {
    "job_id": "RUN_ID",
    "model_name": "yolov8s.pt",
    "epochs_completed": 100,
    ...
  }
}` };

export const verify = { Python: `import hashlib
import hmac

def is_genuine(body: bytes, signature: str, secret: str) -> bool:
    digest = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest("sha256=" + digest, signature)` };

export const install = { Terminal: `git clone ${REPOSITORY}.git
cd nebulaML
cp server/.env.example server/.env
# Edit server/.env before you continue
./start.sh` };
