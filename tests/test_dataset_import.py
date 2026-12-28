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
    assert '("yolo", "coco", "auto")' in source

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
    component = Path("client/src/lib/addFiles.js").read_text(encoding="utf-8")

    assert "IMPORT: (id) =>" in config
    assert "API_ENDPOINTS.DATASETS.IMPORT(id)" in component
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
    assert result == {"success": True, "images_imported": 1, "annotations_imported": 1,
                      "annotations_skipped": 0, "classes": ["car"]}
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


# ── Classes from the archive ─────────────────────────────────────────────────

def _png(size=(100, 100)):
    import io

    from PIL import Image

    data = io.BytesIO()
    Image.new("RGB", size).save(data, format="PNG")
    return data.getvalue()


@pytest.fixture
def project(tmp_path, monkeypatch):
    """A project held in memory. `load` imports files into it."""
    class Project:
        classes, rows, broken = [], [], False

        def load(self, files, fmt="auto"):
            return dataset_importer.DatasetImporter.import_zip("ds", _archive(files, tmp_path / "input.zip"), fmt)

    state = Project()
    state.classes, state.rows = [], []
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(dataset_importer.plans.settings, "enforce_plan_limits", False)
    service = dataset_importer.DatasetService

    def insert(ds, images):
        if state.broken:
            raise RuntimeError("no room")
        state.rows.extend(images)

    def update(ds, classes):
        state.classes = classes
        return True

    monkeypatch.setattr(service, "get_metadata", lambda ds: {"classes": state.classes})
    monkeypatch.setattr(service, "insert_images", insert)
    monkeypatch.setattr(service, "update_dataset", update)
    return state


@pytest.mark.parametrize("name, text", [
    ("data.yaml", "names: [car, 'stop sign']\nnc: 2"),
    ("set/data.yml", "train: images\nnames:\n  0: car\n  1: stop sign\n"),
    ("classes.txt", "car\r\nstop sign\r\n\r\n"),
    ("obj.names", "car\nstop sign"),
])
def test_yolo_names_become_the_project_classes(project, name, text):
    result = project.load({"images/a.png": _png(), "labels/a.txt": "1 0.5 0.5 0.2 0.2", name: text})
    assert result["classes"] == project.classes == ["car", "stop sign"]
    assert project.rows[0]["boxes"] == [
        {"x": 40, "y": 40, "width": 20, "height": 20, "class_id": 1, "class_name": "stop sign"}]


def test_a_missing_class_number_does_not_shift_the_others(project):
    project.load({"a.png": _png(), "a.txt": "2 .5 .5 .2 .2", "data.yaml": "names: {0: car, 2: bus}"})
    assert project.rows[0]["boxes"][0]["class_name"] == "bus" and project.classes == ["car", "class 1", "bus"]


def test_coco_is_recognized_and_unused_categories_are_left_out(project):
    import json

    result = project.load({"train/a.png": _png(), "train/_annotations.coco.json": json.dumps({
        "images": [{"id": 1, "file_name": "a.png"}],
        "annotations": [{"image_id": 1, "category_id": 2, "bbox": [1, 2, 3, 4]}],
        "categories": [{"id": 2, "name": "bus"}, {"id": 0, "name": "vehicles"}]})})
    assert result["classes"] == ["bus"] and result["annotations_imported"] == 1


def test_labels_without_names_ask_for_them(project):
    files = {"a.png": _png(), "a.txt": "2 .5 .5 .2 .2"}
    with pytest.raises(dataset_importer.ClassesNeeded, match="labels for 3 classes"):
        project.load(files)
    with pytest.raises(dataset_importer.ClassesNeeded, match="no labels"):
        project.load({"a.png": _png()})
    assert not project.rows
    project.classes = ["car", "bus"]
    result = project.load({**files, "a.txt": "2 .5 .5 .2 .2\n1 .5 .5 .2 .2"})
    assert (result["annotations_imported"], result["annotations_skipped"]) == (1, 1)


def test_names_decide_when_the_project_has_them_all(project):
    files = {"a.png": _png(), "a.txt": "0 .5 .5 .2 .2", "data.yaml": "names: [bus, car]"}
    project.classes = ["Car", "Bus", "van"]
    project.load(files)
    project.classes = ["sedan", "coach"]  # renamed here, so the numbers are all there is
    project.load(files)
    assert [row["boxes"][0]["class_name"] for row in project.rows] == ["Bus", "sedan"]


def test_unusable_names_and_failed_imports_leave_no_classes(project):
    files = {"a.png": _png(), "a.txt": "0 .5 .5 .2 .2"}
    with pytest.raises(ValueError, match="twice"):
        project.load({**files, "classes.txt": "car\nCar"})
    project.broken = True
    with pytest.raises(RuntimeError):
        project.load({**files, "classes.txt": "car"})
    assert project.classes == []


def test_outlines_and_repeated_file_names(project):
    project.load({
        "train/images/1.png": _png(), "train/labels/1.txt": "0 .1 .1 .5 .1 .5 .4",
        "valid/images/1.png": _png((200, 100)), "valid/labels/1.txt": "0 .5 .5 .1 .2 .93",
        "data.yaml": "names: [car]"})
    first, second = sorted(project.rows, key=lambda row: row["width"])
    (outline,), (box,) = first["boxes"], second["boxes"]
    assert outline["type"] == "polygon" and len(outline["points"]) == 3
    assert (outline["x"], outline["y"], outline["width"], round(outline["height"])) == (10, 10, 40, 30)
    assert "points" not in box and (round(box["width"]), round(box["height"])) == (20, 20)


def test_a_new_project_checks_its_classes():
    from pydantic import ValidationError

    from app.api.v1.endpoints.annotations import Dataset

    assert Dataset(name="A", classes=[" car ", "bus"]).classes == ["car", "bus"]
    assert Dataset(name="A", classes=[]).classes == []
    for classes in (["car", "CAR"], ["car", " "], ["x" * 101]):
        with pytest.raises(ValidationError):
            Dataset(name="A", classes=classes)
