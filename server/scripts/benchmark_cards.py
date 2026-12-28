"""Run from server/ with PYTHONPATH=. python scripts/benchmark_cards.py /path/to/test.sock.

Uses a unique disposable schema on a local test MySQL server only.
"""
import argparse
import statistics
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import mysql.connector
from mysql.connector.pooling import MySQLConnectionPool

from app.api.v1.endpoints.annotations import dataset_cards
from app.db import session


def measure(size, label):
    def sample(_):
        start = time.perf_counter()
        row, = dataset_cards({"id": 1})["datasets"]
        elapsed = 1000 * (time.perf_counter() - start)
        assert row["stats"]["reviewed_images"] == size // 4
        assert row["preview"] == f"{size:05d}.jpg"
        return elapsed

    sample(None)
    for workers in (1, 4):
        with ThreadPoolExecutor(workers) as executor:
            times = sorted(executor.map(sample, range(80)))
        print(f"{size:5d} {label} clients={workers} median={statistics.median(times):.2f}ms "
              f"p95={times[75]:.2f}ms", flush=True)


def benchmark(cursor):
    cursor.execute("INSERT INTO users(username, email, password_hash) VALUES ('sample','sample@test','-')")
    cursor.execute("INSERT INTO datasets(id,user_id,name,classes) VALUES ('d',1,'demo','[]')")
    previous = 0
    for size in (100, 1000, 10000):
        for offset in range(previous, size, 500):
            ids = [f"{i:05d}" for i in range(offset + 1, min(size, offset + 500) + 1)]
            cursor.executemany(
                "INSERT INTO dataset_images(id,dataset_id,filename,path) VALUES (%s,'d',%s,'-')",
                [(i, i + ".jpg") for i in ids],
            )
            cursor.executemany(
                "INSERT INTO annotations(id,dataset_id,image_id,image_name,width,height,boxes,status) "
                "VALUES (%s,'d',%s,'-',256,256,'[]',%s)",
                [(i, i, "reviewed" if int(i) % 4 == 0 else "annotated") for i in ids],
            )
        previous = size
        for label in ("baseline", "indexed"):
            for table, index, _ in session.PROJECT_INDEXES:
                visibility = "INVISIBLE" if label == "baseline" else "VISIBLE"
                cursor.execute(f"ALTER TABLE {table} ALTER INDEX {index} {visibility}")
            cursor.execute("ANALYZE TABLE annotations, dataset_images")
            cursor.fetchall()
            measure(size, label)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("socket")
    args = parser.parse_args()
    db = "seefold_benchmark_" + uuid.uuid4().hex
    options = {"unix_socket": args.socket, "user": "root"}
    with mysql.connector.connect(**options, autocommit=True) as connection, connection.cursor() as cursor:
        cursor.execute(f"CREATE DATABASE {db}")
        try:
            cursor.execute(f"USE {db}")
            pool = MySQLConnectionPool(pool_size=5, database=db, **options)
            with patch.object(session, "_pool", pool):
                if not session.create_tables():
                    raise RuntimeError("Could not create benchmark tables")
                benchmark(cursor)
        finally:
            cursor.execute(f"DROP DATABASE {db}")
