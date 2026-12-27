from unittest.mock import Mock

from app.api.v1.endpoints import monitoring


def test_stats_and_drift_share_one_window(monkeypatch):
    monkeypatch.setattr(monitoring.DatasetService, "get_metadata", lambda ds: {"user_id": 1})
    logs = [{"confidence_scores": [0.8], "class_counts": {"cat": 1}, "num_detections": 1}] * 20
    read = Mock(return_value=logs)
    monkeypatch.setattr(monitoring, "_load_logs", read)
    result = monitoring.get_monitoring_stats("ds", {"id": 1}, include_drift=True)
    read.assert_called_once_with("ds")
    assert result["total_inferences"] == 20
    assert result["drift"]["drift_detected"] is False
    assert "drift" not in monitoring.get_monitoring_stats("ds", {"id": 1})
