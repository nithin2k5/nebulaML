"""Exercise read-only workspace routes against an isolated local API.

From server/ run python -m scripts.benchmark_workspace DATASET_ID TOKENS_JSON.
Use a private JSON array of temporary access tokens, one per test account.
Each account needs viewer access to the same test project.
"""

import argparse
import asyncio
import json
import math
import time
from collections import Counter
from pathlib import Path
from uuid import UUID

import httpx


async def benchmark(dataset_id, tokens, iterations, port):
    datasets = "annotations/datasets"
    project = f"{datasets}/{dataset_id}"
    workload = [
        ("cards", f"{datasets}/cards", None),
        ("overview", f"{project}/overview", None),
        ("progress", f"{project}/progress", None),
        ("jobs", f"training/jobs?dataset_id={dataset_id}", None),
        ("gallery", f"{project}/gallery", {"page": 0}),
    ]
    failures = Counter()
    elapsed = []

    async def session(client, token):
        headers = {"Authorization": f"Bearer {token}"}
        for _ in range(iterations):
            for name, path, payload in workload:
                start = time.perf_counter()
                try:
                    response = await client.request(
                        "POST" if payload else "GET", path, headers=headers, json=payload
                    )
                except httpx.RequestError as exc:
                    failures[name, type(exc).__name__] += 1
                    continue
                if response.status_code != 200:
                    failures[name, response.status_code] += 1
                    continue
                elapsed.append((time.perf_counter() - start) * 1000)

    async with httpx.AsyncClient(
        base_url=f"http://127.0.0.1:{port}/api/",
        trust_env=False,
        timeout=20,
        limits=httpx.Limits(max_connections=len(tokens), max_keepalive_connections=len(tokens)),
    ) as client:
        start = time.perf_counter()
        await asyncio.gather(*(session(client, token) for token in tokens))
        duration = time.perf_counter() - start

    elapsed.sort()
    print(f"clients={len(tokens)} successful={len(elapsed)} failures={sum(failures.values())}")
    print(f"successful requests/s={len(elapsed) / duration:.1f}")
    if elapsed:
        for percentile in (50, 95, 99):
            index = math.ceil(len(elapsed) * percentile / 100) - 1
            print(f"p{percentile}={elapsed[index]:.1f}ms")
    for (name, status), count in failures.items():
        print(f"{name} {status}: {count}")
    return not failures


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset_id", type=UUID)
    parser.add_argument("tokens_json", type=Path)
    parser.add_argument("--iterations", type=int, default=4)
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    credentials = json.loads(args.tokens_json.read_text())
    if (
        not isinstance(credentials, list)
        or not credentials
        or not all(isinstance(t, str) and t.strip() for t in credentials)
        or len(set(credentials)) != len(credentials)
    ):
        parser.error("Supply a nonempty JSON array of distinct access tokens")
    if args.iterations < 1:
        parser.error("Iterations must be positive")
    passed = asyncio.run(benchmark(args.dataset_id, credentials, args.iterations, args.port))
    raise SystemExit(0 if passed else 1)
