"""Auto-label resolves the chosen model safely, and the task can actually run."""

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import annotations as ann
from app.api.v1.endpoints import training

USER = {"id": 1, "role": "user"}


@pytest.fixture
def run_on_disk(monkeypatch, tmp_path):
    monkeypatch.setattr(ann, "_RUNS_BASE", tmp_path)
    weights = tmp_path / "job_r1" / "weights"
    weights.mkdir(parents=True)
    (weights / "best.pt").write_bytes(b"")
    monkeypatch.setattr(training, "_jobs_loaded", True)
    monkeypatch.setitem(training.training_jobs, "r1",
                        {"user_id": 1, "config": {"model_name": "rtdetr-r50"}})
    return weights / "best.pt"


def test_a_run_name_from_the_models_list_resolves_to_its_weights(run_on_disk):
    path, backend = ann._resolve_auto_label_model("job_r1", None, USER)
    assert path == str(run_on_disk)
    # The run's own backend, not YOLO by assumption.
    assert backend == "transformers"


def test_someone_elses_run_is_refused(run_on_disk):
    with pytest.raises(HTTPException) as exc:
        ann._resolve_auto_label_model("job_r1", None, {"id": 2, "role": "user"})
    assert exc.value.status_code in (403, 404)


def test_missing_weights_is_an_error_not_a_coco_fallback(run_on_disk):
    run_on_disk.unlink()
    with pytest.raises(HTTPException) as exc:
        ann._resolve_auto_label_model("yolov8n.pt", "r1", USER)
    assert exc.value.status_code == 404


def test_a_registry_checkpoint_is_allowed():
    assert ann._resolve_auto_label_model("yolov8n.pt", None, USER) == ("yolov8n.pt", "yolo")


@pytest.mark.parametrize("name", ["../../uploads/evil.pt", "C:/x/y.pt", "/etc/model.pt"])
def test_an_arbitrary_path_is_never_loaded(name):
    with pytest.raises(HTTPException) as exc:
        ann._resolve_auto_label_model(name, None, USER)
    assert exc.value.status_code == 400


# ── the job itself ───────────────────────────────────────────────────────────

@pytest.fixture
def job(monkeypatch, tmp_path):
    """Run the job over some photos with a fake model; answers what it saved."""
    from PIL import Image

    from app.services import trainer_factory

    saved = {}
    monkeypatch.setattr(ann.AnnotationService, "save_annotation",
                        lambda **row: saved.update({row["image_id"]: row}) or True)

    async def run(predict, classes, photos=("a",), backend="yolo", exif=None, **more):
        images = []
        for name in photos:
            path = tmp_path / f"{name}.jpg"
            if name == "damaged":
                path.write_bytes(b"not a photo")
            else:
                Image.new("RGB", (200, 100)).save(path, **({"exif": exif} if exif else {}))
            images.append({"id": name, "path": str(path), "filename": path.name})
        model = type("Model", (), {"predict": staticmethod(predict)})()
        monkeypatch.setattr(trainer_factory, "create_inference", lambda path, kind: model)
        monkeypatch.setitem(ann.auto_label_jobs, "j", {"dataset_id": "d"})
        await ann._auto_label_task("j", "d", {"classes": classes}, images, "m.pt", backend, .3, **more)
        return saved, ann.auto_label_jobs["j"]
    return run


def seen(*names):
    return lambda image, conf_threshold: [
        {"class_name": name, "bbox": [1, 2, 11, 22], "confidence": .8} for name in names]


@pytest.mark.parametrize("found, classes, expected", [
    ("car", ["car"], 0),
    ("carrot", ["car"], -1),
    ("hot dog", ["dog"], -1),
    ("teddy bear", ["bear"], -1),
    ("hot dog", ["dog", "Hot_Dog"], 1),
    ("cell phone", ["phone"], 0),
    ("wine glass", ["glass", "wine-glass"], 1),
    ("person", ["Person"], 0),
    ("bus", ["car", ""], -1),
])
def test_a_name_goes_to_the_class_it_means(found, classes, expected):
    assert ann._class_for(found, classes) == expected


async def test_found_objects_are_stored_as_suggestions(job):
    saved, state = await job(seen("car", "carrot"), ["car"])
    assert saved["a"]["status"] == "predicted"
    assert saved["a"]["boxes"] == [{"x": 1, "y": 2, "width": 10, "height": 20, "class_id": 0,
                                    "class_name": "car", "confidence": .8}]
    assert (state["status"], state["labeled_count"]) == ("completed", 1)


async def test_a_turned_phone_photo_is_labeled_the_way_it_is_shown(job):
    from PIL import Image

    sizes = []

    def predict(image, conf_threshold):
        sizes.append(image.size)
        return seen("car")(image, conf_threshold)

    exif = Image.Exif()
    exif[274] = 6
    saved, _ = await job(predict, ["car"], exif=exif)
    assert sizes == [(100, 200)] and (saved["a"]["width"], saved["a"]["height"]) == (100, 200)


async def test_one_damaged_photo_does_not_stop_the_others(job):
    saved, state = await job(seen("car"), ["car"], photos=("damaged", "b"))
    assert list(saved) == ["b"]
    assert (state["status"], state["labeled_count"], state["skipped_count"]) == ("completed", 1, 1)
    _, state = await job(seen("car"), ["car"], photos=("damaged",))
    assert state["status"] == "failed" and state["error"]


async def test_finding_by_name_looks_for_the_words_given(job, monkeypatch):
    asked = []
    monkeypatch.setattr(ann.NameFinder, "predict",
                        lambda self, image, conf_threshold: asked.append(self.phrases) or seen("HN")(image, conf_threshold))
    phrases = ann._phrases('{"HN": " handwritten number ", "bus": "", "gone": "x"}', ["HN", "bus"])
    saved, _ = await job(None, ["HN", "bus"], backend=ann.BY_NAME, phrases=phrases)
    assert asked == [{"HN": "handwritten number", "bus": "bus"}]
    assert saved["a"]["boxes"][0]["class_name"] == "HN"


def test_finding_by_name_needs_no_model_and_reads_only_words():
    assert ann._resolve_auto_label_model(ann.BY_NAME, None, USER) == (ann.BY_NAME, ann.BY_NAME)
    assert ann._phrases(None, ["bus"]) == {"bus": "bus"}
    for broken in ("nonsense", "[]", '{"bus": 5}'):
        with pytest.raises(HTTPException) as refused:
            ann._phrases(broken, ["bus"])
        assert refused.value.status_code == 400


# ── which images it may touch ────────────────────────────────────────────────

IMAGES = [{"id": status, "path": status + ".jpg", "filename": status + ".jpg", "status": status}
          for status in ("unlabeled", "predicted", "annotated", "reviewed")]


async def targets(monkeypatch, image_ids):
    from fastapi import BackgroundTasks

    monkeypatch.setattr(ann.DatasetService, "get_dataset",
                        lambda d: {"id": d, "user_id": 1, "classes": ["bus"], "images": IMAGES})
    tasks = BackgroundTasks()
    await ann.auto_label_images(tasks, dataset_id="d", image_ids=image_ids, model_name="yolov8n.pt",
                                confidence=0.25, job_id=None, current_user=USER)
    return [image["id"] for image in tasks.tasks[0].args[3]]


async def test_labels_a_person_made_are_never_a_target(monkeypatch):
    assert await targets(monkeypatch, "unlabeled") == ["unlabeled"]
    assert await targets(monkeypatch, "all") == ["unlabeled", "predicted"]
    assert await targets(monkeypatch, "predicted,annotated,reviewed") == ["predicted"]
    with pytest.raises(HTTPException) as nothing_left:
        await targets(monkeypatch, "annotated")
    assert nothing_left.value.status_code == 400


@pytest.mark.integration
def test_labels_drawn_while_the_model_was_running_are_kept(isolated_mysql):
    from app.services.database import AnnotationService

    isolated_mysql.execute("INSERT INTO dataset_images(id, dataset_id, filename, original_name, path) "
                           "VALUES ('i', 'd', 'i.jpg', 'i.jpg', 'i.jpg')")

    def save(status, name):
        return AnnotationService.save_annotation("d_i", "d", "i", "i.jpg", 100, 100, [{"class_name": name}], status=status)

    assert save("predicted", "first run")
    assert save("predicted", "second run")
    for status in ("annotated", "reviewed"):
        assert save(status, "drawn")
        assert not save("predicted", "third run")
        kept = AnnotationService.get_annotation("d", "i")
        assert (kept["status"], kept["boxes"][0]["class_name"]) == (status, "drawn")
