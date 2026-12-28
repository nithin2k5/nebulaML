"""Every address needs a signed-in caller, apart from a short list that is public on purpose."""

import pytest
from fastapi import HTTPException

import main
from app.api.v1.endpoints import annotations as ann

PUBLIC = {
    "GET /", "GET /health", "GET /api/plans",
    "POST /api/auth/register", "POST /api/auth/login", "POST /api/auth/verify",
    "POST /api/auth/resend-otp", "POST /api/auth/refresh",
    "GET /api/public/datasets/{slug}", "GET /api/public/datasets/{slug}/image/{index}",
    "GET /api/public/datasets/{slug}/download",
    # Reads the token itself, because an <img> cannot send a header.
    "GET /api/annotations/image/{dataset_id}/{image_filename}",
}


def test_no_route_is_public_by_accident():
    open_routes = {f"{method.upper()} {path}" for path, operations in main.app.openapi()["paths"].items()
                   for method, operation in operations.items() if not operation.get("security")}
    assert open_routes == PUBLIC


@pytest.fixture
def job(monkeypatch):
    from app.core import access

    monkeypatch.setattr(ann.DatasetService, "get_metadata", lambda d: {"id": d, "user_id": 1})
    monkeypatch.setattr(access, "effective_role", lambda d, user, owner: "owner" if user == owner else None)
    monkeypatch.setitem(ann.auto_label_jobs, "j", {"dataset_id": "d", "status": "running", "progress": 40})


async def test_auto_label_progress_is_for_people_in_the_project(job):
    assert (await ann.get_auto_label_status("d", "j", {"id": 1}))["progress"] == 40
    for dataset, user, status in [("d", 2, 403), ("another", 1, 404)]:
        with pytest.raises(HTTPException) as refused:
            await ann.get_auto_label_status(dataset, "j", {"id": user})
        assert refused.value.status_code == status
