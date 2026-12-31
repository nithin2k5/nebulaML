"""Smart select and find-by-text answer only for people who can label the project."""

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import smart_annotation as smart


async def segment(user):
    return smart.segment_object(dataset_id="d", image_id="i", x=0.5, y=0.5, box=None,
                                fg_points=None, bg_points=None, preview=False, current_user=user)


async def find(user):
    return smart.zero_shot_annotation(dataset_id="d", image_id="i", text_prompt="bus", current_user=user)


async def prepare(user):
    return smart.prepare_image(dataset_id="d", image_id="i", current_user=user)


@pytest.fixture
def project(monkeypatch):
    from app.core import access

    roles = {2: "viewer", 3: "annotator"}
    opened = []
    monkeypatch.setattr(smart.DatasetService, "get_metadata", lambda d: {"id": d, "user_id": 1} if d == "d" else None)
    monkeypatch.setattr(smart.DatasetService, "get_image", lambda d, i: opened.append(d))
    monkeypatch.setattr(access, "effective_role", lambda d, user, owner: "owner" if user == owner else roles.get(user))
    return opened


@pytest.mark.parametrize("call", [segment, find, prepare])
@pytest.mark.parametrize("user", [9, 2])
async def test_strangers_and_viewers_are_refused_before_any_image_is_read(project, call, user):
    with pytest.raises(HTTPException) as refused:
        await call({"id": user})
    assert refused.value.status_code == 403
    assert project == []


@pytest.mark.parametrize("call", [segment, find, prepare])
@pytest.mark.parametrize("user", [1, 3])
async def test_people_who_label_get_past_the_check(project, call, user):
    with pytest.raises(HTTPException) as missing:
        await call({"id": user})
    assert missing.value.status_code == 404  # no such image
    assert project == ["d"]


async def test_an_unknown_project_is_not_found(project, monkeypatch):
    monkeypatch.setattr(smart.DatasetService, "get_metadata", lambda d: None)
    with pytest.raises(HTTPException) as missing:
        await find({"id": 1})
    assert missing.value.status_code == 404


@pytest.mark.integration
def test_an_image_is_only_found_in_its_own_project(isolated_mysql):
    isolated_mysql.execute("INSERT INTO dataset_images(id, dataset_id, filename, original_name, path) "
                           "VALUES ('i', 'd', 'i.jpg', 'i.jpg', 'photos/i.jpg')")
    assert smart.DatasetService.get_image("d", "i")["path"] == "photos/i.jpg"
    assert smart.DatasetService.get_image("other", "i") is None
