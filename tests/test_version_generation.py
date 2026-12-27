"""Freezing a version: numbering, and cleanup when the build fails partway."""

import datetime

import pytest

from app.services import versioning
from app.services import dataset_manifest


@pytest.fixture
def engine(monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    state = {"created": [], "deleted": [], "existing": [], "create_ok": True}

    monkeypatch.setattr(dataset_manifest, "compute_manifest", lambda _d, **kw: {"manifest_hash": "h", "images": [{"id": "i", "annotated": True, "boxes": [{"class_id": 0}]}]})
    monkeypatch.setattr(
        dataset_manifest.PreflightResultService, "get_latest",
        staticmethod(lambda _d: {"manifest_hash": "h",
                                 "computed_at": datetime.datetime.now().isoformat()}),
    )
    monkeypatch.setattr(
        versioning.DatasetService, "get_metadata",
        staticmethod(lambda _d: {"images": [{"id": "i", "annotated": True}], "classes": ["a"]}),
    )
    svc = versioning.DatasetVersionService
    monkeypatch.setattr(svc, "list_dataset_versions", staticmethod(lambda _d: state["existing"]))

    def create_version(**kw):
        state["created"].append(kw)
        return state["create_ok"]

    monkeypatch.setattr(svc, "create_version", staticmethod(create_version))
    monkeypatch.setattr(svc, "delete_version", staticmethod(lambda v: state["deleted"].append(v)))
    eng = versioning.VersioningEngine()
    eng.state = state
    return eng


def test_a_failed_build_removes_the_version_row_and_directory(engine, monkeypatch):
    def explode(self, dataset_id, dataset, version_id, version_dir, *rest):
        (version_dir / "train").mkdir(parents=True)
        raise versioning.DatasetDriftError("degenerate box", {})

    monkeypatch.setattr(versioning.VersioningEngine, "_build_version", explode)
    with pytest.raises(versioning.DatasetDriftError):
        engine.generate_version("d", "v", {}, {})

    created_id = engine.state["created"][0]["version_id"]
    assert engine.state["deleted"] == [created_id]
    assert not (engine.versions_dir / created_id).exists()


def test_a_failed_insert_raises_instead_of_returning_a_ghost_id(engine, monkeypatch):
    engine.state["create_ok"] = False
    monkeypatch.setattr(versioning.VersioningEngine, "_build_version",
                        lambda *a: pytest.fail("built a version that was never registered"))
    with pytest.raises(RuntimeError):
        engine.generate_version("d", "v", {}, {})


def test_numbers_follow_the_highest_existing_version(engine, monkeypatch):
    """count + 1 would reuse 3 here, after v2 was removed."""
    engine.state["existing"] = [{"version_number": 1}, {"version_number": 3}]
    monkeypatch.setattr(versioning.VersioningEngine, "_build_version", lambda *a: None)
    engine.generate_version("d", "v", {}, {})
    assert engine.state["created"][0]["version_number"] == 4


def test_a_version_without_val_images_is_flagged():
    import inspect

    source = inspect.getsource(versioning.VersioningEngine._build_version)
    flag = source.index('augmentations["_val_is_train"] = True')
    assert source.index("if not val_has_images:") < flag
    # Written in the same UPDATE as yaml_path, so the flag reaches the DB.
    assert "augmentations = %s" in source[flag:]
