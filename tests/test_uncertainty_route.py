"""Route-wiring tests for the active-learning uncertainty endpoint.

These assert the route is registered and guarded — not that it returns data.
TestClient is constructed without a `with` block on purpose: that skips the
lifespan handler, so the tests do not need a live database to start the app.

Registration is checked against the OpenAPI schema rather than `app.routes`.
FastAPI 0.141+ keeps included routers as `_IncludedRouter` entries instead of
flattening them, so walking `app.routes` for paths is version-fragile.
"""

from fastapi.testclient import TestClient

from main import app

client = TestClient(app, raise_server_exceptions=False)

UNCERTAINTY_PATH = "/api/annotations/datasets/{dataset_id}/uncertainty"


def test_uncertainty_endpoint_is_registered():
    assert UNCERTAINTY_PATH in app.openapi()["paths"]


def test_uncertainty_endpoint_requires_auth():
    """Unauthenticated calls are rejected by the auth dependency, not by routing.

    A 401/403 proves the path matched a handler; a 404 would mean it did not.
    """
    response = client.get("/api/annotations/datasets/fake-id/uncertainty")
    assert response.status_code in (401, 403), response.text


def test_uncertainty_limits_reads_and_reports_total(monkeypatch, tmp_path):
    import json
    from unittest.mock import MagicMock

    from app.api.v1.endpoints import annotations_analyze as routes
    from app.db import session
    from app.services import inference

    monkeypatch.chdir(tmp_path)
    project = {"user_id": 1, "total_images": 300, "annotated_images": 100}
    monkeypatch.setattr(routes.DatasetService, "get_metadata", lambda ds: project)
    context = MagicMock()
    cursor = context.return_value.__enter__.return_value
    cursor.fetchall.return_value = [{"filename": "missing.jpg"}]
    monkeypatch.setattr(session, "db_cursor", context)
    monkeypatch.setattr(inference, "YOLOInference", MagicMock())
    result = json.loads(routes.analyze_uncertainty("d", {"id": 1}).body)
    assert result["total_unlabeled"] == 200
    assert result["analyzed_count"] == 0
    assert "LIMIT 50" in cursor.execute.call_args.args[0]
