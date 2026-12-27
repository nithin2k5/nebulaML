"""Bounded local cache keyed by the committed embedding revision."""

import sys
import threading
import uuid
from collections import OrderedDict

from app.core.config import settings


def invalidate(cursor, dataset_id):
    """Use the same transaction as the vector upsert or image cascade."""
    cursor.execute("""
        INSERT INTO embedding_revisions (dataset_id, revision) VALUES (%s, %s)
        ON DUPLICATE KEY UPDATE revision=VALUES(revision)
    """, (dataset_id, uuid.uuid4().hex))


def _size(value):
    if hasattr(value, "nbytes"):
        return value.nbytes + 128
    if isinstance(value, (list, tuple)):
        return sys.getsizeof(value) + sum(_size(item) for item in value)
    if isinstance(value, dict):
        return sys.getsizeof(value) + sum(_size(item) for item in value.values())
    return sys.getsizeof(value)


class EmbeddingCache:
    def __init__(self):
        self.entries = OrderedDict()
        self.size = 0
        self.lock = threading.Lock()
        self.stripes = [threading.Lock() for _ in range(16)]

    def get(self, key, compute):
        budget = settings.embedding_cache_mb * 1024 * 1024
        if budget <= 0:
            return compute()
        # Coalesce concurrent cold requests for the same result without
        # holding the eviction lock during I/O or matrix operations.
        with self.stripes[hash(key) % len(self.stripes)]:
            with self.lock:
                if key in self.entries:
                    self.entries.move_to_end(key)
                    return self.entries[key][0]
            value = compute()
            size = _size(key) + _size(value)
            if size <= budget:
                with self.lock:
                    while self.entries and self.size + size > budget:
                        _, (_, removed) = self.entries.popitem(last=False)
                        self.size -= removed
                    self.entries[key] = (value, size)
                    self.size += size
            return value


cache = EmbeddingCache()
