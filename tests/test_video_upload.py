from io import BytesIO
from unittest.mock import MagicMock

from fastapi import UploadFile

from app.api.v1.endpoints import video


def test_video_upload_streams_and_batches(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(video.DatasetService, "get_metadata", lambda ds: {"user_id": 1})
    monkeypatch.setattr(video.plans.settings, "enforce_plan_limits", False)
    batch = MagicMock()
    monkeypatch.setattr(video.DatasetService, "insert_images", batch)
    capture = MagicMock()
    capture.get.return_value = 30
    capture.read.return_value = (True, object())
    monkeypatch.setattr(video.cv2, "VideoCapture", lambda path: capture)
    monkeypatch.setattr(video.cv2, "imwrite", lambda *args: True)

    class Stream(BytesIO):
        def read(self, size=-1):
            assert 0 < size <= 1024 * 1024
            return super().read(size)

    file = UploadFile(filename="demo.mp4", file=Stream(b"test"))
    response = video.extract_frames(file, "d", 3, 5, {"id": 1})
    assert response.status_code == 200
    batch.assert_called_once()
    assert len(batch.call_args.args[1]) == 5
    capture.release.assert_called_once()
