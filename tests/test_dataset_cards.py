from unittest.mock import MagicMock

from app.api.v1.endpoints import annotations


def test_dataset_cards_share_a_scoped_query(monkeypatch):
    context = MagicMock()
    monkeypatch.setattr(annotations, "db_cursor", context)
    cursor = context.return_value.__enter__.return_value
    cursor.fetchall.return_value = [{
        "id": "d", "user_id": 9, "role": None, "preview": "cat.jpg", "classes": '["cat"]', "total_images": 3, "annotated_images": 2, "reviewed_images": 1,
    }]
    result = annotations.dataset_cards({"id": 9})["datasets"]
    cursor.execute.assert_called_once()
    query, args = cursor.execute.call_args.args
    assert "project_members" in query and "boxes" not in query and args == (9, 9)
    assert "LIMIT 1" in query
    assert result[0]["your_role"] == "owner"
    assert result[0]["preview"] == "cat.jpg"
    assert result[0]["classes"] == ["cat"]
    assert result[0]["stats"] == {"total_images": 3, "annotated_images": 2, "reviewed_images": 1}


def test_detailed_stats_count_unsplit_and_stream_boxes(monkeypatch):
    from app.services import database

    conn = MagicMock()
    monkeypatch.setattr(database, "get_db_connection", lambda: conn)
    cursor = conn.cursor.return_value
    cursor.fetchone.return_value = {"name": "d", "classes": '["cat"]'}
    cursor.fetchall.return_value = [
        {"split": "train", "total": 2, "labeled": 1},
        {"split": None, "total": 3, "labeled": 2},
    ]
    cursor.__iter__.return_value = [{"boxes": '[{"class_name":"cat"}]'}]
    result = database.AnnotationService.get_dataset_stats("d")
    assert result["split_counts"] == {"train": 2}
    assert result["class_counts"] == {"cat": 1}
    assert result["completion_percentage"] == 60
    cursor.fetchall.assert_called_once()
