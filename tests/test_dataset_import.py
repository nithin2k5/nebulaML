"""ZIP dataset import.

DatasetImporter was fully implemented but had no route in front of it, and the
Upload tab called a URL built from two config keys that do not exist. These
cover the archive guards the endpoint now depends on, and pin the wiring so it
cannot come apart again.
"""

import zipfile

import pytest

from app.services import dataset_importer
from app.services.dataset_importer import (
    ZipTooLarge,
    _assert_archive_is_sane,
)


def _archive(entries, path):
    """entries: {name: bytes}"""
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries.items():
            zf.writestr(name, data)
    return path

# ── Bomb guards ──────────────────────────────────────────────────────────────

def test_an_ordinary_dataset_archive_passes(tmp_path):
    path = _archive(
        {f"images/img{i}.jpg": b"\xff\xd8" + b"x" * 500 for i in range(20)},
        tmp_path / "ds.zip",
    )
    with zipfile.ZipFile(path) as zf:
        _assert_archive_is_sane(zf)  # must not raise

def test_a_flat_decompression_bomb_is_rejected(tmp_path):
    """A few KB on disk declaring hundreds of MB of zeroes."""
    path = _archive({"bomb.bin": b"\x00" * (200 * 1024 * 1024)}, tmp_path / "bomb.zip")
    assert path.stat().st_size < 1024 * 1024, "test archive should be tiny"
    with zipfile.ZipFile(path) as zf:
        with pytest.raises(ZipTooLarge) as exc:
            _assert_archive_is_sane(zf)
    assert "bomb" in str(exc.value).lower()

def test_too_many_members_is_rejected(tmp_path, monkeypatch):
    monkeypatch.setattr(dataset_importer, "MAX_MEMBERS", 5)
    path = _archive({f"f{i}.txt": b"x" for i in range(10)}, tmp_path / "many.zip")
    with zipfile.ZipFile(path) as zf:
        with pytest.raises(ZipTooLarge) as exc:
            _assert_archive_is_sane(zf)
    assert "entries" in str(exc.value)

def test_total_size_cap_is_enforced(tmp_path, monkeypatch):
    monkeypatch.setattr(dataset_importer, "MAX_UNCOMPRESSED_BYTES", 1024)
    path = _archive({"big.bin": b"x" * 8192}, tmp_path / "big.zip")
    with zipfile.ZipFile(path) as zf:
        with pytest.raises(ZipTooLarge):
            _assert_archive_is_sane(zf)

def test_a_small_but_highly_compressible_file_is_not_flagged(tmp_path):
    """The ratio rule must not reject a legitimately compressible small file."""
    path = _archive({"labels.txt": b"0 0.5 0.5 0.1 0.1\n" * 5000}, tmp_path / "s.zip")
    with zipfile.ZipFile(path) as zf:
        _assert_archive_is_sane(zf)  # under the size floor, so ratio is ignored

def test_guard_runs_before_extraction(tmp_path):
    """Checking after extractall would defeat the purpose."""
    import inspect

    source = inspect.getsource(dataset_importer.DatasetImporter.import_zip)
    assert source.index("_assert_archive_is_sane") < source.index("extractall")

def test_a_corrupt_archive_is_reported_as_such():
    """"Not a valid zip archive" beats leaking a raw exception string."""
    import inspect

    source = inspect.getsource(dataset_importer.DatasetImporter.import_zip)
    assert "zipfile.BadZipFile" in source
    assert source.index("ZipTooLarge") < source.index("except Exception")

# ── Wiring ───────────────────────────────────────────────────────────────────

def test_the_import_route_exists():
    """It did not, for the entire life of the Upload tab's import control."""
    from main import app

    # The OpenAPI schema rather than app.routes: newer FastAPI wraps included
    # routers lazily, so their paths no longer appear on app.routes.
    assert "/api/annotations/datasets/{dataset_id}/import" in app.openapi()["paths"]

def test_the_endpoint_checks_dataset_access():
    import inspect

    from app.api.v1.endpoints.annotations import import_dataset

    source = inspect.getsource(import_dataset)
    assert "require_role" in source
    assert source.index("require_role") < source.index("DatasetImporter.import_zip")

def test_the_endpoint_validates_the_format():
    import inspect

    from app.api.v1.endpoints.annotations import import_dataset

    source = inspect.getsource(import_dataset)
    assert '("yolo", "coco")' in source

def test_the_endpoint_always_removes_its_temp_file():
    import inspect

    from app.api.v1.endpoints.annotations import import_dataset

    source = inspect.getsource(import_dataset)
    assert "finally:" in source
    assert source.index("finally:") < source.index("os.unlink")

def test_the_client_url_resolves():
    """Both halves of the old `a || b` fallback were undefined."""
    from pathlib import Path

    config = Path("client/src/lib/config.js").read_text(encoding="utf-8")
    component = Path("client/src/components/project/ProjectUpload.js").read_text(encoding="utf-8")

    assert "IMPORT: (id) =>" in config
    assert "API_ENDPOINTS.DATASETS.IMPORT(dataset.id)" in component
    assert "API_ENDPOINTS.BASE_URL" not in component, "undefined key still referenced"
    assert "DATASETS.BASE " not in component


@pytest.mark.parametrize("fmt", ["coco", "yolo"])
def test_labeled_import(tmp_path, monkeypatch, fmt):
    import io
    import json

    from PIL import Image

    monkeypatch.chdir(tmp_path)
    photo = io.BytesIO()
    Image.new("RGB", (100, 100)).save(photo, format="PNG")
    files = {"example.png": photo.getvalue()}
    if fmt == "coco":
        files["annotations.json"] = json.dumps({
            "images": [{"id": 1, "file_name": "example.png"}],
            "annotations": [{"image_id": 1, "category_id": 1, "bbox": [40, 40, 20, 20]}],
            "categories": [{"id": 1, "name": "car"}],
        })
    else:
        files["example.txt"] = "0 0.5 0.5 0.2 0.2"
    path = _archive(files, tmp_path / "input.zip")
    monkeypatch.setattr(dataset_importer.plans.settings, "enforce_plan_limits", False)
    service = dataset_importer.DatasetService
    monkeypatch.setattr(service, "get_metadata", lambda ds: {"classes": ["car"]})
    rows = []
    monkeypatch.setattr(service, "insert_images", lambda ds, images: rows.extend(images))
    result = dataset_importer.DatasetImporter.import_zip("ds", path, fmt)
    assert result == {"success": True, "images_imported": 1, "annotations_imported": 1}
    assert rows[0]["boxes"][0]["x"] == 40
    assert rows[0]["boxes"][0]["class_name"] == "car"

    def fail(*args):
        raise RuntimeError("rollback")

    monkeypatch.setattr(service, "insert_images", fail)
    with pytest.raises(RuntimeError):
        dataset_importer.DatasetImporter.import_zip("ds", path, fmt)
    assert len(list((tmp_path / "datasets/ds/images").iterdir())) == 1


def test_bulk_insert_one_transaction(monkeypatch):
    from unittest.mock import MagicMock

    from app.services import database

    monkeypatch.setattr(database.plans.settings, "enforce_plan_limits", False)
    context = MagicMock()
    monkeypatch.setattr(database, "db_cursor", context)
    rows = [{"id": str(i), "filename": "x", "original_name": "x", "path": "x"} for i in range(101)]
    rows[0].update(boxes=[{"x": 0}], width=10, height=20)
    database.DatasetService.insert_images("ds", rows)
    context.assert_called_once_with(commit=True)
    cursor = context.return_value.__enter__.return_value
    assert cursor.execute.call_args.args[1] == (101, 1, "ds")
    assert [len(call.args[1]) for call in cursor.executemany.call_args_list] == [100, 1, 1]
