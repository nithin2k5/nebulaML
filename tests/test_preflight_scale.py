import hashlib
from unittest.mock import MagicMock

import imagehash
import numpy as np

from app.services import dataset_manifest, preflight


def test_blocked_comparisons_match_original_threshold():
    hashes = [(str(i), imagehash.ImageHash(np.arange(64).reshape(8, 8) < i % 64)) for i in range(535)]
    splits = {str(i): "val" if i % 21 == 0 else "train" for i in range(len(hashes))}
    expected = [a for i, (a, h) in enumerate(hashes)
                if any(splits[a] != splits[b] and h - other <= 10 for b, other in hashes[i+1:])]
    assert preflight._cross_split_matches(hashes, splits) == expected


def test_manifest_streams_files_and_preserves_digest(tmp_path, monkeypatch):
    photo = tmp_path / "photo"
    photo.write_bytes(b"x" * 1200000)
    context = MagicMock()
    cursor = context.return_value.__enter__.return_value
    cursor.fetchall.return_value = [{"id": "i", "path": photo, "boxes": '[{"x":1}]', "split": "val"}]
    monkeypatch.setattr(dataset_manifest, "db_cursor", context)
    result = dataset_manifest.compute_manifest("d", include_images=True)
    cursor.execute.assert_called_once()
    digest = hashlib.sha256(photo.read_bytes() + b'[{"x": 1}]').hexdigest()
    assert result["tuples"] == [("i", digest, "val")]
    assert result["images"][0]["boxes"] == [{"x": 1}]
