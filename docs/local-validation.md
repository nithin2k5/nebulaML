# Local validation and profiling

## Workspace load

Run the API on an isolated MySQL database with test accounts. Give each account
viewer access or higher to the same project. Store a JSON array of distinct
short-lived test access tokens outside the repository in a file readable only
by the test operator. The script uses one concurrent client per token and
connects only to the loopback interface.

From the server directory, run the following command with the test project ID.

```sh
python -m scripts.benchmark_workspace "$DATASET_ID" /private/path/tokens.json --iterations 40
```

Each iteration reads project cards, overview, progress, training history and
the first gallery page in order. The gallery uses a read-only POST. Failed
HTTP requests and transport errors cause a nonzero exit. Percentiles cover
successful responses, including transfer time. This benchmark checks response
status. Verify data correctness separately.

### Local results on 2026-12-27

The API ran in one Uvicorn process on an Apple M1 with MySQL 8.4, a pool of
10 connections and a separate training worker. A burst of 64 signed-in users
initially caused 904 of 1,280 requests to fail as pool checkouts returned
immediately. The same burst passed after adding a bounded checkout wait.
The final run used 64 users, 40 iterations each and no simulated think time.

| Requests | Failures | Successful requests/s | Median | p95 | p99 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 12,800 | 0 | 345.6 | 123.1 ms | 436.7 ms | 1,133.7 ms |

The slowest 1% still took over a second. Production capacity depends on the
real database, network and workload mix. Repeat on representative infrastructure
with expected upload, write, inference and training traffic before setting
capacity targets.

## Training and inference

A local API project received the 128 images from the
[COCO128 sample](https://github.com/ultralytics/assets/releases/download/v0.0.0/coco128.zip).
Two images had no labels. The generated version contained 94 training,
16 validation and 16 test images. YOLOv8n ran for 100 epochs at 320 pixels,
batch size 4, on MPS. The validation split produced mAP50 of 0.691 and
mAP50–95 of 0.477. All 32 reported class IDs and names matched the validation
labels. ONNX Runtime produced finite outputs on all 16 test images.

This small sample exercises the pipeline. It cannot establish generalization
or full-dataset training capacity. PyTorch warned that an MPS gradient operation
can give nondeterministic results.

From the server directory, profile an existing checkpoint with local images.

```sh
python -m scripts.profile_inference "$WEIGHTS" samples/*.jpg --device mps --repeats 10
```

On the M1 the median per image was 9.7 ms at batch size 1 and 5.2 ms at
batch size 8, using eight sample images. Run the same command with
`--device cuda` on NVIDIA hardware to measure CUDA latency and peak memory.
CUDA was unavailable on this host.

## Browser checks

Chrome ran against a production Next.js build and the live local API using a
test session. The checks covered creating a project, uploading two images,
drawing and saving a box, recovering it after reload, filtering the gallery,
editing training settings, opening a completed run and displaying its confusion
matrix. At 390 pixels wide the model test page fit without horizontal scrolling,
accepted a confidence change, rendered predictions and downloaded a PNG.
