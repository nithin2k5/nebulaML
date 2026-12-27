from concurrent.futures import ThreadPoolExecutor
from unittest.mock import Mock

import numpy as np
import pytest

from app.services import embedding_cache, embeddings


def test_concurrent_reads_share_one_matrix_and_evict_lru(monkeypatch):
    cache = embedding_cache.EmbeddingCache()
    monkeypatch.setattr(embedding_cache.settings, "embedding_cache_mb", 1)
    read = Mock(side_effect=lambda: np.zeros(160000, dtype=np.float32))
    with ThreadPoolExecutor(4) as clients:
        results = list(clients.map(lambda _: cache.get("first", read), range(8)))
    assert all(result is results[0] for result in results)
    read.assert_called_once()
    cache.get("other", read)
    cache.get("first", read)
    assert read.call_count == 3
    assert cache.size <= 1024 * 1024


def test_duplicates_within_later_blocks():
    matrix = np.eye(530, dtype=np.float32)
    matrix[529] = matrix[520]
    pairs = embeddings.find_near_duplicates(matrix, list(range(len(matrix))))
    assert pairs == [{"image_a": 520, "image_b": 529, "similarity": 1.0}]


@pytest.mark.integration
def test_cached_results_track_rebuild_deletes_and_live_labels(isolated_mysql, monkeypatch):
    from app.api.v1.endpoints import annotations, search

    cursor = isolated_mysql
    user = {"id": 1}
    monkeypatch.setattr(embedding_cache, "cache", embedding_cache.EmbeddingCache())
    for image_id, vector in (("a", [1, 0]), ("b", [1, 0]), ("c", [0, 1])):
        cursor.execute("INSERT INTO dataset_images(id,dataset_id,filename,path) VALUES (%s,'d',%s,'-')",
                       (image_id, image_id + ".jpg"))
        cursor.execute("INSERT INTO image_embeddings(image_id,dataset_id,model,dim,vector) "
                       "VALUES (%s,'d',%s,2,%s)",
                       (image_id, embeddings.DEFAULT_MODEL, embeddings.vector_to_blob(vector)))
    read = Mock(wraps=embeddings.stack_vectors)
    cluster = Mock(wraps=embeddings.kmeans)
    monkeypatch.setattr(embeddings, "stack_vectors", read)
    monkeypatch.setattr(embeddings, "kmeans", cluster)
    assert search.embedding_duplicates("d", current_user=user)["count"] == 1
    search.embedding_clusters("d", 2, user)
    cursor.execute("UPDATE dataset_images SET annotated=TRUE WHERE id='b'")
    result = search.embedding_clusters("d", 2, user)
    assert sum(row["annotated"] for row in result["clusters"]) == 1
    request = search.SimilarSearchRequest(dataset_id="d", image_id="a", limit=1)
    assert search.search_similar(request, user)["results"][0]["annotated"]
    cluster.assert_called_once()
    read.assert_called_once()

    cursor.execute("UPDATE image_embeddings SET vector=%s WHERE image_id='b'",
                   (embeddings.vector_to_blob([0, -1]),))
    embedding_cache.invalidate(cursor, "d")
    assert search.embedding_duplicates("d", current_user=user)["count"] == 0
    annotations.delete_images("d", ["c"], user)
    assert set(search._load_dataset_vectors("d")[0]) == {"a", "b"}
    assert read.call_count == 3
