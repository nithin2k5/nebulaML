"""Profile a local YOLO checkpoint with the application's inference engine."""

import argparse
import statistics
import time
from pathlib import Path

import torch
from PIL import Image
from ultralytics.utils import LOGGER

from app.services.inference import YOLOInference


def synchronize(device):
    if device == "cuda":
        torch.cuda.synchronize()
    elif device == "mps":
        torch.mps.synchronize()


def profile(weights, images, device, repeats):
    engine = YOLOInference(str(weights.resolve(strict=True)))
    engine.device = device
    for size in (1, 2, 4, 8):
        batch = [images[i % len(images)] for i in range(size)]
        engine.predict_batch(batch)
        synchronize(device)
        if device == "cuda":
            torch.cuda.reset_peak_memory_stats()
        samples = []
        for _ in range(repeats):
            start = time.perf_counter()
            predictions = engine.predict_batch(batch)
            synchronize(device)
            samples.append((time.perf_counter() - start) * 1000)
            if len(predictions) != size:
                raise RuntimeError("Unexpected result count")
        median = statistics.median(samples)
        memory = ""
        if device == "cuda":
            memory = f" peak={torch.cuda.max_memory_allocated() / 2**20:.1f}MiB"
        elif device == "mps":
            memory = f" allocated={torch.mps.current_allocated_memory() / 2**20:.1f}MiB"
        print(f"{device} batch={size} median={median:.1f}ms per_image={median / size:.1f}ms{memory}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("weights", type=Path)
    parser.add_argument("images", type=Path, nargs="+")
    parser.add_argument("--device", choices=("cpu", "cuda", "mps"), default="cpu")
    parser.add_argument("--repeats", type=int, default=10)
    args = parser.parse_args()
    LOGGER.setLevel("WARNING")
    inputs = []
    for path in args.images:
        with Image.open(path) as image:
            inputs.append(image.convert("RGB"))
    profile(args.weights, inputs, args.device, args.repeats)
