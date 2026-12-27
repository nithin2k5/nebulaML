from fastapi import BackgroundTasks

from app.api.v1.endpoints import annotations_analyze as health


def test_polls_never_enqueue_scans_or_return_stale_results(monkeypatch):
    monkeypatch.setattr(health, "_scans", {})
    monkeypatch.setattr(health.DatasetService, "get_metadata", lambda ds: {"user_id": 1})
    monkeypatch.setattr(health.QualitySnapshotService, "get_latest_snapshot", lambda ds: {"revision": "old"})
    tasks = BackgroundTasks()

    def request(**kwargs):
        return health.analyze_dataset("d", tasks, current_user={"id": 1}, **kwargs)

    first = request(force_refresh=True)
    assert first == request() == request(job_id=first["job_id"])
    assert len(tasks.tasks) == 1
    health._scans["d"]["status"] = "failed"
    assert request(job_id=first["job_id"])["status"] == "failed"
    assert len(tasks.tasks) == 1


def test_analyzer_reads_annotation_dimensions_in_bulk(monkeypatch):
    from unittest.mock import MagicMock

    from app.services import database
    conn = MagicMock()
    monkeypatch.setattr(database, "get_db_connection", lambda: conn)
    cursor = conn.cursor.return_value
    cursor.fetchall.return_value = [{"image_id": "i", "boxes": "[]", "width": 10, "height": 20}]
    assert database.AnnotationService.get_all_dataset_annotations("d")[0]["boxes"] == []
    assert "width, height" in cursor.execute.call_args.args[0]
