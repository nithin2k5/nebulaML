# Seefold

A self-hosted platform for the full object-detection lifecycle: upload, annotate,
version, train, evaluate, deploy and monitor — with its own detector, YOLO, Hugging Face transformer
detectors (RT-DETR, D-FINE, DETR and more) and torchvision backends behind one workflow.

## 🚀 Features

- **Projects**: Each dataset is a project with its own images, annotations,
  versions, models and team
- **Annotation**: Boxes and polygons with zoom, resizing and undo; one-click
  outlines (SAM 2.1); auto-labelling by class name without training (Grounding
  DINO) or from an existing model, with suggestions to accept or reject; and
  propagation across images
- **Dataset versioning**: Immutable snapshots with their own preprocessing and
  augmentation settings, so a training run is reproducible
- **Training**: Seefold Detect, YOLO, transformer and torchvision backends, with preflight checks,
  a job queue, live metrics, confusion matrices and per-class breakdowns
- **Model catalogue**: Picking a model fills in its recommended learning rate,
  epochs and batch size. The catalogue:

  | Family | Licence | Backend |
  |---|---|---|
  | Seefold Detect N / S / M | MIT | seefold (this repository) |
  | YOLOv8 / v9 / v10 / 11 (detect, segment) | AGPL-3.0 | ultralytics |
  | RT-DETR, RT-DETRv2, D-FINE | Apache-2.0 | transformers |
  | DETR, Conditional DETR, Deformable DETR, YOLOS | Apache-2.0 | transformers |
  | Faster R-CNN, RetinaNet, FCOS, SSD | BSD-3-Clause | torchvision |
  | TrOCR Base handwritten (text recognition) | MIT | transformers |
  | TrOCR Small handwritten (text recognition) | not declared on its model card | transformers |

  Every transformer detector trains and serves through one
  `AutoModelForObjectDetection` path. A model whose architecture the installed
  `transformers` doesn't support (D-FINE and RT-DETRv2 are recent additions)
  is greyed out and refused up front, instead of failing mid-run.
- **Seefold Detect**: This project's own anchor-free detector, in three sizes
  (4.5M, 13.9M and 30.5M parameters). It is written from published papers with
  no Ultralytics code, so it is MIT like the rest of the repository. Training
  starts from torchvision's ImageNet backbones, downloaded on first use. It
  ships without COCO weights, so it predicts only after a project has trained
  it or `server/scripts/pretrain_seefold.py` has been run, and it has no file
  export yet. See [docs/seefold-detect.md](docs/seefold-detect.md)
- **Commercial-safe projects**: A project admin can switch a project to
  *commercial-safe models only* (`license_policy: "permissive"`). AGPL models
  are then hidden and refused for training, testing, deployment, export,
  auto-labelling and active learning. Auto-retrain switches to RT-DETR R18,
  or to Faster R-CNN if `transformers` is missing. Runs trained before the
  switch are kept and can still be evaluated. The check uses the base model a
  run was fine-tuned from, since the weights inherit its licence. Licence data
  comes from each model's published licence. It is not legal advice
- **Text recognition (OCR)**: Reads markings such as handwritten heat numbers.
  Type the text of each box in the annotator, freeze an `ocr` version, then
  train a detector (to find the marking) and a TrOCR recognizer (to read it)
  on that same version. `POST /api/inference/read` runs both over several
  frames and returns match, mismatch or unreadable against the expected heat
  numbers. See [docs/heat-number-ocr.md](docs/heat-number-ocr.md)
- **Instance segmentation**: Freeze a version as `detect` or `segment`. A
  segment version writes polygon labels and trains on YOLO `-seg` checkpoints,
  reporting mask metrics alongside box metrics. A model and a version that
  disagree on the task are refused rather than trained
- **Dataset health**: Class balance, blur and corruption checks, scored and
  tracked over time, plus two independent duplicate passes — perceptual hash
  for re-saves and re-crops, and embedding similarity for the same subject shot
  twice, which a hash scores as unrelated
- **Evaluation**: Scores a finished model against a split through one shared
  metric path, so runs from different backends are comparable. Per-class
  table, class confusion, a full confusion matrix, a confidence sweep, and a
  per-image error browser that says *how* each box is wrong
- **Active learning**: Surfaces low-confidence predictions for review and can
  retrain automatically once enough new annotations land
- **Monitoring**: Inference logging and drift detection per project
- **Assistant**: An in-app assistant grounded in the project you are asking
  from — its class balance, health findings, latest run metrics and weakest
  classes go into the prompt, so "why is my mAP low" is answered with your
  numbers. Optional: with no API key it falls back to canned answers and says so
- **Webhooks**: A signed POST when training finishes or fails, drift appears or
  auto-retrain starts — the three things that previously happened where nobody
  could see them. HMAC-SHA256 over the delivered body, bounded retries, and a
  hook that keeps failing switches itself off
- **Class management**: Rename, add, merge or remove a class after the fact.
  A merge retargets every box rather than dropping it, and frozen versions keep
  the names they were created with, so finished runs stay reproducible
- **Collaboration**: Per-project roles (admin / annotator / viewer), email
  invitations and an activity log
- **Export**: YOLO, COCO and Pascal VOC, plus model export for deployment
- **Publishing**: Share a frozen version on a public, revocable link
  (`/d/<slug>`) — a dataset card with classes, counts and samples, plus YOLO
  and COCO downloads. No account needed to view it; downloads can be turned
  off without taking the link down, and revoking is immediate and permanent

## 🛠️ Tech Stack

### Client (Frontend)
- Next.js 15 (App Router)
- React 19
- Tailwind CSS
- shadcn/ui components (Radix primitives)
- Recharts, framer-motion, lucide-react

### Server (Backend)
- Python 3.11+
- FastAPI
- MySQL 8 (via mysql-connector, pooled)
- Ultralytics YOLO (detection and segmentation), Hugging Face transformers
  (RT-DETR, RT-DETRv2, D-FINE, DETR family, YOLOS), torchvision
- PyTorch
- OpenCV, albumentations

## 📦 Installation

### Prerequisites
- Node.js 18+ and npm
- Python 3.11+
- pip

### Quick Start

1. Clone the repository:
```bash
git clone https://github.com/nithin2k5/nebulaML.git
cd nebulaML
```

2. Run the startup script:
```bash
chmod +x start.sh
./start.sh
```

This will:
- Set up Python virtual environment
- Install backend dependencies
- Install frontend dependencies
- Start both servers

### Manual Setup

#### Server Setup
```bash
cd server
python -m venv venv
source venv/bin/activate  # On Windows: venv\Scripts\activate
pip install -r requirements.txt
python main.py
```

The server will run on `http://localhost:8000`

#### Client Setup
```bash
cd client
npm install
npm run dev
```

The client will run on `http://localhost:3000`

## 📖 Usage

The website has a guide at `/docs`. Its text is in `client/src/app/docs/page.js`;
update it when a limit, a role or the prediction API changes.

Sign-in is passwordless: enter your email and the server sends a one-time code.

Work happens inside a **project** (`/project/<id>`), whose tabs follow the
pipeline left to right. Each is also reachable directly via `?tab=<name>`.

1. **Upload** — drag in images, import a ZIP, or extract frames from a video
2. **Images** — browse, filter and delete what you uploaded
3. **Annotate** — draw boxes by hand, or auto-label by class name or from an
   existing model and correct the results; `propagate` copies boxes across images, rescaled to
   each target's dimensions
4. **Health** — class balance, blur and corruption, scored and tracked across
   snapshots. Duplicates are found two ways, because they are different
   problems: perceptual hash catches a re-saved or re-cropped file, embedding
   similarity catches the same subject photographed twice. The second needs the
   search index built from the Images tab
5. **Generate** — freeze a version with its own preprocessing and augmentation
   settings; training always runs against a version, not the live dataset.
   Pick the task here: detection freezes box labels, segmentation freezes
   polygon labels drawn from your polygons (a box comes through as its four
   corners). The choice is fixed at freeze time because it decides what the
   label files contain, and a version is immutable
6. **Train** — pick a backend and version, run preflight, start the job.
   Progress, metrics, confusion matrix and per-class results stream live.
   The model list is filtered to the selected version's task, since a
   segmentation checkpoint trained on box labels does not fail — it quietly
   learns rectangles
7. **Registry** — every version and run, with its metrics
8. **Evaluate** — score a finished model and browse what it got wrong. Every
   prediction is classed as hallucinated, wrong-class, loose-box, duplicate or
   missed, because the fixes differ; a confidence sweep says where to set the
   deployment threshold, and two runs can be diffed per class. Score against
   the current labels, or against a frozen version's snapshot — the data
   training actually consumed, which is the only ground truth that stays put.
   mAP is measured across the whole curve, so it does not move with the
   confidence setting; precision, recall and the error mix do
9. **Test** — run the trained model against new images or a webcam
10. **Deploy** — make a model live behind the project's permanent address, call
    it with an API key, or export it (`pt`, `onnx`, `engine`, `coreml`)
11. **Active Learning** — review low-confidence predictions; optionally retrain
    automatically once enough new annotations accumulate
12. **Monitoring** — inference volume, confidence distribution and drift
13. **Publish** — put a frozen version on a public link anyone can open
    without an account. Admin only, since it exposes project data; the link is
    an unguessable token rather than the version id, the project's own name
    never leaves (only the title you choose), and revoking both kills the link
    and deletes the prepared downloads
14. **Classes** — edit the label taxonomy: rename a class, add one, fold two
    that turned out to mean the same thing into one, or delete one along with
    its boxes. Each class shows how many boxes use it, because that is what
    makes "was this class a mistake?" answerable. Admin only, and the index
    rewrite runs in one transaction so the dataset is never half-reindexed
15. **Team** — invite collaborators as admin, annotator or viewer
16. **Webhooks** — subscribe an endpoint to project events. Each delivery is
    signed with HMAC-SHA256 over the exact body sent, in
    `X-Seefold-Signature`; the secret is shown once at creation because
    signing needs the original key. Admin only, https and public addresses
    only — the server fetches whatever URL is registered, so a private or
    link-local target is refused

## 🎨 Theme

The platform features a sleek dark theme with violet accents:
- Background: Pure black (#000000)
- Primary: Violet (#a78bfa)
- Accent: Light violet
- All components use shadcn/ui for consistency

## 📁 Project Structure

```
NebulaML/
├── server/
│   ├── app/
│   │   ├── api/v1/endpoints/   # auth, annotations, training, inference,
│   │   │                       # models, active_learning, monitoring,
│   │   │                       # collaboration, smart_annotation, video, chat
│   │   ├── core/               # config, rbac, access, logging, email, headers
│   │   ├── db/session.py       # schema, migrations, connection pool
│   │   └── services/           # trainers, inference, dataset analysis,
│   │                           # versioning, export, model registry
│   ├── scripts/
│   ├── main.py
│   └── requirements.txt
├── client/
│   └── src/
│       ├── app/                # routes: home, dashboard, project/[id], annotate
│       ├── components/project/ # one component per project tab
│       ├── context/            # AuthContext
│       └── lib/                # config (endpoint map), usePolling, utils
├── tests/                      # unit suite (pytest)
└── start.sh
```

## 🔧 API Endpoints

Full interactive reference at `http://localhost:8000/docs`. Every route below
requires either a `Bearer` access token or an `X-API-Key` header — except the
plan list (`GET /api/plans`) and `/api/public`, which is anonymous by design:
the slug in the URL is the whole credential, and those routes are rate limited
per IP.

| Prefix | Covers |
| --- | --- |
| `/api/auth` | OTP sign-in, refresh/rotate, profile, API keys, user admin |
| `/api/annotations` | Datasets, images, annotations, classes, splits, export, image serving |
| `/api/training` | Jobs, queue, versions, preflight, metrics, auto-retrain config |
| `/api/inference` | Single and batch prediction, text reading, model listing |
| `/api/live` | A project's live model, its permanent prediction address and image capture |
| `/api/models` | List, info, download, export, delete |
| `/api/smart` | Segment-assisted and zero-shot annotation |
| `/api/active-learning` | Uncertainty collection, review, approve/reject |
| `/api/evaluation` | Score a model on a split, error browser, confidence sweep, run diff |
| `/api/plans` | Plan list (no auth), your plan and usage, assigning a plan (admin) |
| `/api/publish` | Publish a version, list links, edit a card, revoke |
| `/api/public` | **Unauthenticated.** Dataset card, previews and downloads by slug |
| `/api/monitoring` | Inference logging, stats, drift |
| `/api/webhooks` | Event subscriptions, test delivery |
| `/api/datasets` | Project members, invitations, activity log |
| `/api/video` | Frame extraction |
| `/api/chat` | In-app assistant, grounded in a project's own data |

A few of the most used:

- `POST /api/live/{project_id}/predict` — run the project's live model on an image
- `POST /api/inference/predict` — run a specific run or stock model on an image
- `POST /api/inference/read` — read a heat number from one or more frames and
  validate it against the expected list
- `GET  /api/training/jobs` — list training jobs
- `GET  /api/training/status/{job_id}` — poll one job
- `POST /api/training/start-from-dataset` — train from a dataset version
- `GET  /api/models/export/{model_name}?format=onnx` — export a trained model
- `POST /api/publish` — publish a frozen version behind a public link
- `GET  /api/public/datasets/{slug}` — the public dataset card (no auth)

## 📡 Live model

Each project has one prediction address, `POST /api/live/{project_id}/predict`.
Send `file`, and optionally `confidence` and `iou`, with an `X-API-Key` header.
A project admin chooses the model behind it under Deploy and can go back to the
previous one there. The caller needs at least the viewer role in the project.
The address accepts 120 requests a minute from one IP address. Every prediction
is logged for Monitoring, which keeps the newest 10,000 for these projects.

**Safe upgrades.** When a detection run completes in a project with a live model,
the two are compared on the same images (`server/app/services/upgrades.py`), and
the result replaces the "training finished" email. Only labeled test images that
neither model trained on or was tuned with count, at most 500, with their current
labels. If there are none, other labeled images neither trained on are used and
the verdict cannot be better than `unclear`.

- `GET /api/live/{project_id}/check/{job_id}` returns the comparison with the
  current live model, with a `verdict` of `better`, `same`, `worse` or `unclear`.
- `POST /api/live/{project_id}/check` with `job_id` starts one (admin).
- `PUT /api/live/{project_id}/check` sets the `confidence` to compare at and the
  `ignored_classes` that may get worse (admin).
- `PUT /api/live/{project_id}` answers 409 for a run that did worse, unless
  `accept_worse` is true. The activity log records that choice.

A class counts as worse or better when an exact sign test over images says so at
5%, corrected for the number of classes. Fewer than 20 images of a class, or a
drop that could be chance, gives `unclear`. Checks wait in `upgrade_checks` and
the API process runs them one at a time, also when training runs in workers.

**Saving uncertain images** is off until an admin turns it on. The server then
keeps a copy of an image when a detection scores below the chosen threshold and
at least 15%. Tell the people whose images you process. Saved images wait under
Active learning, do not count towards the plan, and join the project only when
somebody approves or corrects them. At most 200 wait at a time, repeats of the
same scene with the same detections are skipped, and images are deleted after 30
days.

## 💳 Plans and limits

Accounts are on the Free, Pro or Team plan. Each plan limits projects, images,
training runs per month and teammates per project, and the limits of a project
are its owner's. New and existing accounts start on Free. Administrators have
no limits.

- **Prices and limits** are defined in `server/app/core/plans.py`. The pricing
  page shows a copy from `client/src/lib/plans.json`; change both, and
  `tests/test_plans.py` fails if they differ.
- **Changing an account's plan:** there is no online payment. An administrator
  sets the plan under Settings, or with `PUT /api/plans/assign`.
- **Email alerts:** the owner is emailed once 80% of a limit is used, at most
  once a month for each limit. See below.
- **Your own server:** set `ENFORCE_PLAN_LIMITS=false` in `server/.env` to
  remove every limit.

## ✉️ Email alerts

Seefold emails whoever started a training run when it finishes or fails (with
the comparison, if the project has a live model), and
a project owner when 80% of a plan limit is used. Alerts use the same `SMTP_*`
settings as sign-in codes, and link to `FRONTEND_URL`. Without `SMTP_HOST` they
are only written to the server log. Each account can turn them off in its
profile.

## 🤖 Assistant configuration

The in-app assistant calls the Claude API. Set a key in `server/.env` (or the
environment) to enable it:

```bash
ANTHROPIC_API_KEY=sk-ant-...
# Optional; defaults to claude-opus-5
ASSISTANT_MODEL=claude-opus-5
```

With no key set the assistant still answers the handful of questions its
rule-based fallback covers, and each reply says that is what happened rather
than implying a model was consulted. When you ask from inside a project, that
project's facts are read fresh and put in the prompt — but only if your role
lets you read the project, so the assistant cannot be used to read one you have
no access to.

## 🧪 Development

```bash
make test         # unit suite
make test-integration   # needs a live MySQL
make lint         # ruff + eslint
make check        # format, lint, test
```

CI runs the backend lint gate, the unit tests and the integration tests (against
MySQL 8.4) on Python 3.11, and lints and
builds the client on Node 20.

## 🤝 Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## 📄 License

This project is licensed under the MIT License.

## 🙏 Acknowledgments

- Ultralytics for YOLOv8
- shadcn/ui for beautiful components
- FastAPI for the backend framework

## Last Updated
- 2026-09-25

## Optional MySQL training workers

By default the API runs training locally in a single API process. For durable
training, finish existing runs before switching modes. Set `TRAINING_QUEUE=true`
in the environment of the API and every training worker. Start the API once
to initialize the MySQL schema, then launch a worker from the same working
directory and Python environment as the API.

```sh
python -m app.training_worker --slot 1
```

A second process can use `--slot 2`. Each slot runs one job at a time. To
pin a worker, add `--device cpu`, `--device mps` or `--device cuda`. Pinned
workers accept automatic device selection and jobs requesting that exact
device. An unpinned worker accepts all jobs and uses the trainer's device
selection. Keep an unpinned worker available for other device strings.
Use one slot on a GPU until memory headroom has been measured.

All processes need the same MySQL database, model dependencies, dataset paths
and run directories. Allow for a connection pool per process. The backlog
limit is 64 outstanding runs including running jobs. Submissions stay pending
when no compatible worker is running. Cancellation removes pending work or
signals the trainer at a batch boundary. When a worker polls it marks runs
with a heartbeat older than two minutes failed. Inspect the run and resubmit
if needed. Drain the queue before switching back to in-process training.

Multiple API processes can share training state with this option. Configure
a common `SECRET_KEY` for those processes. Other background work including
exports and embedding builds still keeps process-local state, so keep one API
process for those workflows. Training workers scale independently.

For integration tests, point `SEEFOLD_TEST_MYSQL_SOCKET` at an isolated MySQL
test socket with local root access, or set `SEEFOLD_TEST_MYSQL_HOST` and
`SEEFOLD_TEST_MYSQL_PORT`. Set `SEEFOLD_TEST_MYSQL_PASSWORD` if the
test account requires a password. Run `pytest -m integration` at the repository
root. Each database fixture creates and removes its own schema.

See [local validation and profiling](docs/local-validation.md) for the workspace
load test, training sample and inference benchmark.
