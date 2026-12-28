"""Root pytest configuration.

Puts `server/` on sys.path so tests can `import app...` and `import utils...`
regardless of the directory pytest was invoked from. This replaces the
per-file `sys.path.insert` blocks the test modules used to carry.
"""

import sys
from pathlib import Path

import pytest

# The supported floor is 3.9 (config.py evaluates `-> list[str]` at import, a
# PEP 585 generic). CI pins 3.11, so syntax newer than the floor — a PEP 604
# `X | None` annotation, say — passes there and then hard-fails at import for
# anyone whose venv was built from an older interpreter. Fail loudly here
# instead of collecting six cryptic TypeErrors.
MIN_PYTHON = (3, 9)
if sys.version_info < MIN_PYTHON:
    raise RuntimeError(
        f"Seefold needs Python {'.'.join(map(str, MIN_PYTHON))}+, "
        f"got {sys.version.split()[0]}. Rebuild server/venv with a newer interpreter."
    )

SERVER_ROOT = Path(__file__).resolve().parent / "server"
if str(SERVER_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVER_ROOT))


@pytest.fixture(autouse=True)
def alerts(monkeypatch):
    """Collect email alerts instead of sending them from a background thread."""
    from app.services import notifications

    queued = []
    monkeypatch.setattr(notifications, "_submit", lambda send, *args: queued.append((send, *args)))
    return queued


@pytest.fixture
def isolated_mysql(monkeypatch, tmp_path):
    """Provision an isolated schema for local socket integration tests."""
    import os
    import uuid

    import mysql.connector
    from mysql.connector.pooling import MySQLConnectionPool

    from app.db import session

    monkeypatch.chdir(tmp_path)
    socket = os.getenv("SEEFOLD_TEST_MYSQL_SOCKET")
    host = os.getenv("SEEFOLD_TEST_MYSQL_HOST")
    if not socket and not host:
        pytest.skip("Set SEEFOLD_TEST_MYSQL_SOCKET or SEEFOLD_TEST_MYSQL_HOST to an isolated MySQL")
    db = "seefold_test_" + uuid.uuid4().hex[:16]  # MySQL pool names, which include this, stop at 64
    where = {"unix_socket": socket} if socket else {
        "host": host, "port": int(os.getenv("SEEFOLD_TEST_MYSQL_PORT", "3306"))
    }
    options = {**where, "user": "root"}
    if password := os.getenv("SEEFOLD_TEST_MYSQL_PASSWORD"):
        options["password"] = password
    with mysql.connector.connect(**options, autocommit=True) as conn, conn.cursor() as cursor:
        cursor.execute(f"CREATE DATABASE {db}")
        try:
            cursor.execute(f"USE {db}")
            pool = MySQLConnectionPool(pool_size=6, database=db, **options)
            monkeypatch.setattr(session, "_pool", pool)
            assert session.create_tables()
            assert session.create_tables()
            cursor.execute("INSERT INTO users(username, email, password_hash) VALUES ('x','x@test','-')")
            cursor.execute("INSERT INTO datasets(id,user_id,name,classes) VALUES ('d',1,'demo','[]')")
            yield cursor
        finally:
            cursor.execute(f"DROP DATABASE {db}")
