"""Splits assigned to newly annotated images track the target ratio overall.

Each preflight run assigns splits to whatever was annotated since the last
one. Sizing every batch on its own with int() sent the rounding remainder to
test, so one-image batches all landed in test and val stayed empty.
"""

from collections import Counter

from app.services.dataset_manifest import assign_splits

RATIO = {"train": 0.8, "val": 0.1, "test": 0.1}


def _grow(batches):
    """Annotate in batches of the given sizes, assigning splits each time."""
    images = []
    for size in batches:
        new = [{"id": f"i{len(images) + k}"} for k in range(size)]
        for img, split in zip(new, assign_splits(images + new, new, RATIO)):
            img["split"] = split
        images += new
    return Counter(img["split"] for img in images)


def test_one_image_at_a_time_matches_the_ratio():
    counts = _grow([1] * 100)
    assert counts == {"train": 80, "val": 10, "test": 10}


def test_one_image_at_a_time_reaches_val_early():
    assert _grow([1] * 10)["val"] >= 1


def test_a_single_batch_matches_the_ratio():
    assert _grow([10]) == {"train": 8, "val": 1, "test": 1}


def test_uneven_batches_stay_close_to_the_ratio():
    counts = _grow([3, 1, 7, 2, 1, 1, 5, 20])  # 40 images
    assert counts == {"train": 32, "val": 4, "test": 4}


def test_existing_splits_are_counted():
    """A dataset already heavy on train gets its new images in val and test."""
    existing = [{"id": f"t{k}", "split": "train"} for k in range(18)]
    new = [{"id": "a"}, {"id": "b"}]
    assert sorted(assign_splits(existing + new, new, RATIO)) == ["test", "val"]


def test_a_ratio_without_test_never_assigns_test():
    new = [{"id": f"n{k}"} for k in range(10)]
    assert set(assign_splits(new, new, {"train": 0.5, "val": 0.5})) == {"train", "val"}
