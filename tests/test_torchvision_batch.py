from unittest.mock import Mock

import torch
from PIL import Image

from app.services.torchvision_inference import TorchVisionInference


def test_mixed_sizes_use_bounded_batches():
    engine = TorchVisionInference.__new__(TorchVisionInference)
    engine.device = "cpu"
    engine.transforms = lambda img: torch.zeros(3, img.height, img.width)
    engine.class_names = ["background", "cat"]
    prediction = {"boxes": torch.tensor([[0, 0, 10, 10]]),
                  "labels": torch.tensor([1]), "scores": torch.tensor([0.9])}
    engine.model = Mock(side_effect=lambda tensors: [prediction] * len(tensors))
    images = [Image.new("RGB", (w, 10)) for w in (10, 20, 30, 40, 50)]
    results = engine.predict_batch(images)
    assert engine.model.call_count == 2
    assert [row[0]["bbox_normalized"][2] for row in results] == [1, 0.5, 0.333333, 0.25, 0.2]
    assert engine.predict(images[0], conf_threshold=0.95) == []
