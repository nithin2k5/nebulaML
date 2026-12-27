from unittest.mock import MagicMock

from app.api.v1.endpoints import annotations


def test_dataset_cards_share_a_scoped_query(monkeypatch):
    context = MagicMock()
    monkeypatch.setattr(annotations, "db_cursor", context)
    cursor = context.return_value.__enter__.return_value
    cursor.fetchall.return_value = [dict(
        id="d", classes='["cat"]', total_images=3, annotated_images=2, reviewed_images=1,
    )]
    result = annotations.dataset_cards({"id": 9})["datasets"]
    cursor.execute.assert_called_once()
    query, args = cursor.execute.call_args.args
    assert "project_members" in query and "boxes" not in query and args == (9, 9)
    assert result[0]["classes"] == ["cat"]
    assert result[0]["stats"] == dict(total_images=3, annotated_images=2, reviewed_images=1)
