"""Boxes can carry the text written inside them."""

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints.annotations import BoundingBox, normalise_box_text


def test_text_is_trimmed_and_collapsed_to_one_line():
    assert normalise_box_text("  C 1234\n5 ") == "C 1234 5"


def test_empty_text_means_no_text():
    assert normalise_box_text(None) is None
    assert normalise_box_text("   ") is None


def test_text_that_is_not_a_short_string_is_refused():
    with pytest.raises(HTTPException):
        normalise_box_text(12345)
    with pytest.raises(HTTPException):
        normalise_box_text("x" * 65)


def test_the_box_model_keeps_text():
    box = BoundingBox(x=0, y=0, width=1, height=1, class_id=0, class_name="heat", text="A123")
    assert box.text == "A123"
