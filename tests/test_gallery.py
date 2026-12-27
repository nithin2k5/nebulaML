import zipfile
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import annotations as api


@pytest.fixture
def cursor(monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(api.DatasetService, "get_metadata", lambda ds: {"user_id": 4})
    context = MagicMock()
    monkeypatch.setattr(api, "db_cursor", context)
    return context.return_value.__enter__.return_value


def test_gallery_bounds_page_and_orders_search_hits(cursor):
    cursor.fetchone.return_value = {"total": 2}
    cursor.fetchall.return_value = []
    filters = api.GalleryFilter(status="annotated", split="val", hits=["b", "a"], page=10)
    assert api.gallery("d", filters, {"id": 4})["page"] == 0
    query, args = cursor.execute.call_args.args
    assert "ORDER BY FIELD(id" in query and "LIMIT 60" in query
    assert args == ("d", True, "val", "b", "a", "b", "a", 0)
    assert "FALSE" in api.GalleryFilter(hits=[]).where("d")[0]


def test_gallery_delete_checks_role_and_scope(cursor, monkeypatch):
    monkeypatch.setattr("app.core.access.effective_role", lambda ds, user, owner: "owner" if user == owner else "viewer")
    with pytest.raises(HTTPException) as denied:
        api.delete_images("d", ["a"], {"id": 3})
    assert denied.value.status_code == 403
    cursor.execute.assert_not_called()
    cursor.fetchall.return_value = [{"id": "a", "annotated": True, "filename": "a.jpg"}]
    assert api.delete_images("d", ["a", "b"], {"id": 4})["deleted"] == ["a"]
    query, args = cursor.execute.call_args_list[1].args
    assert "DELETE FROM dataset_images WHERE dataset_id = %s" in query
    assert args == ("d", "a", "b")
    assert cursor.execute.call_args.args[1] == (1, 1, "d")


async def test_gallery_zip_is_cleaned_after_delivery(cursor, tmp_path):
    photo = tmp_path / "datasets/d/images/a.jpg"
    photo.parent.mkdir(parents=True)
    photo.write_bytes(b"image")
    cursor.fetchall.return_value = [("a.jpg",)]
    response = api.gallery_archive("d", api.GalleryFilter(split="train"), {"id": 4})
    assert cursor.execute.call_args.args[1] == ("d", "train")
    with zipfile.ZipFile(response.path) as archive:
        assert archive.read("images/a.jpg") == b"image"
    await response.background()
    assert not response.path.exists()
