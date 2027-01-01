"""Smart select finds the text in screenshots and scans, and leaves photos to the model."""
import json

import cv2
import numpy as np
import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import smart_annotation as smart
from app.services import smart_select, text_select

WHITE, BLACK, RED, GREEN = (255, 255, 255), (30, 30, 30), (70, 80, 220), (90, 210, 180)


def write(page, text, x, y, color=BLACK, size=0.6):
    """Write with the letters standing on y. Returns the frame around them."""
    before = page.copy()
    cv2.putText(page, text, (x, y), cv2.FONT_HERSHEY_SIMPLEX, size, color, 1, cv2.LINE_AA)
    rows, columns = np.nonzero((page != before).any(axis=2))
    return columns.min(), rows.min(), columns.max() + 1, rows.max() + 1


@pytest.fixture
def table():
    """Two columns without lines between them, under a red heading."""
    page = np.full((300, 600, 3), WHITE, np.uint8)
    page[20:70] = RED
    at = {"heading": write(page, "Category", 30, 52, WHITE), "code": write(page, "Course Code", 180, 52, WHITE),
          "basic": write(page, "Basic", 30, 110), "sciences": write(page, "Sciences", 30, 132),
          "first": write(page, "Any course from list", 180, 110), "open": write(page, "Open", 30, 200)}
    return page, at


def near(rect, expected, room=5):
    return all(abs(int(a) - int(b)) <= room for a, b in zip(rect, expected))


def around(*rects):
    rects = np.array(rects)
    return *rects[:, :2].min(0), *rects[:, 2:].max(0)


def middle(rect):
    return [(rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2]


def test_a_click_selects_the_line_and_then_the_whole_text(table):
    page, at = table
    line, block = text_select.select(text_select.read(page), None, [middle(at["basic"])], [])
    assert near(line, at["basic"])
    assert near(block, around(at["basic"], at["sciences"]))


@pytest.mark.parametrize("name", ["heading", "code", "first", "open"])
def test_text_in_the_next_column_or_row_is_not_taken_along(table, name):
    page, at = table
    [found] = text_select.select(text_select.read(page), None, [middle(at[name])], [])
    assert near(found, at[name])


@pytest.mark.parametrize("quality", [90, 50])
def test_a_page_saved_as_jpeg_is_read_as_well(table, quality):
    page, at = table
    page = cv2.imdecode(cv2.imencode(".jpg", page, [cv2.IMWRITE_JPEG_QUALITY, quality])[1], cv2.IMREAD_COLOR)
    assert near(text_select.select(text_select.read(page), None, [middle(at["first"])], [])[-1], at["first"])


def test_a_ruled_line_keeps_text_apart():
    page = np.full((200, 400, 3), WHITE, np.uint8)
    left = write(page, "12", 100, 100)
    write(page, "34", left[2] + 9, 100)
    joined = text_select.select(text_select.read(page), None, [middle(left)], [])[-1]
    page[40:160, left[2] + 4] = 0
    [apart] = text_select.select(text_select.read(page), None, [middle(left)], [])
    assert joined[2] > left[2] + 15 and near(apart, left)


@pytest.mark.parametrize("cell, ink, high", [(GREEN, BLACK, 22)] + [
    (cell, ink, high) for cell, ink in ((GREEN, BLACK), (RED, WHITE), (BLACK, WHITE)) for high in (26, 30, 36, 60)])
def test_all_of_a_number_on_a_colored_cell_is_found(cell, ink, high):
    page = np.full((200, 400, 3), WHITE, np.uint8)
    page[96 - high // 2:96 + high // 2, 98:222] = cell
    number = write(page, "2300031401", 101, 103, ink)
    [found] = text_select.select(text_select.read(page), None, [[150, 96]], [])
    assert near(found, number)


def test_past_the_limit_for_a_closer_look_text_is_still_found(monkeypatch):
    page = np.full((200, 400, 3), WHITE, np.uint8)
    for x in range(100, 220, 20):
        page[90:106, x:x + 14] = BLACK  # as solid as bold letters get
    monkeypatch.setattr(text_select, "_MOST_CELLS", 2)
    assert near(text_select.select(text_select.read(page), None, [[150, 98]], [])[-1], (100, 90, 214, 106))


def test_a_box_closes_in_on_the_text_in_it(table):
    page, at = table
    text = around(at["basic"], at["sciences"])
    found = text_select.select(text_select.read(page), (text[0] - 15, text[1] - 10, text[2] + 20, text[3] + 9), [], [])
    assert len(found) == 1 and near(found[0], text)


def test_a_box_that_is_not_about_the_text_is_left_to_the_model(table):
    page, at = table
    assert text_select.select(text_select.read(page), (10, 160, 500, 290), [], []) == []
    assert text_select.select(text_select.read(page), (300, 220, 500, 290), [], []) == []


def test_more_clicks_add_text_and_leave_lines_out(table):
    page, at = table
    read = text_select.read(page)
    basic, sciences, first = (middle(at[name]) for name in ("basic", "sciences", "first"))
    assert near(text_select.select(read, None, [basic, first], [])[0], around(at["basic"], at["sciences"], at["first"]))
    assert near(text_select.select(read, None, [basic], [sciences])[0], at["basic"])
    assert text_select.select(read, None, [basic], [basic, sciences]) == []


def test_a_click_beside_all_text_selects_none(table):
    page, _ = table
    assert text_select.select(text_select.read(page), None, [[500, 250]], []) == []


def test_a_photo_has_no_text(table):
    page, _ = table
    grain = np.random.default_rng(0).normal(0, 12, page.shape)
    photo = text_select.read(np.clip(page + grain, 0, 255).astype(np.uint8))
    assert len(photo.letters) == photo.width == 0


@pytest.mark.parametrize("shape", [(1, 1, 3), (5, 400, 3), (40, 40, 3), (3000, 9, 3)])
def test_a_page_of_any_shape_can_be_empty(shape):
    assert len(text_select.read(np.full(shape, 255, np.uint8)).letters) == 0


def test_a_page_is_read_once_until_it_changes(table, tmp_path, monkeypatch):
    import os

    reads, path = [], str(tmp_path / "a.png")
    cv2.imwrite(path, table[0])
    monkeypatch.setattr(text_select, "read", lambda pixels: reads.append(1) or text_select.Page())
    text_select.page_of(path)
    text_select.page_of(path)
    assert len(reads) == 1
    os.utime(path, (1, 1))
    text_select.page_of(path)
    assert len(reads) == 2


@pytest.fixture
def segment(table, tmp_path, monkeypatch):
    path = str(tmp_path / "page.png")
    cv2.imwrite(path, table[0])
    monkeypatch.setattr(smart.DatasetService, "get_metadata", lambda d: {"id": d, "user_id": 1})
    monkeypatch.setattr(smart.DatasetService, "get_image", lambda d, i: {"id": i, "path": path})

    def call(x=None, y=None, box=None, preview=False):
        points = None if x is None else json.dumps([{"x": x / 600, "y": y / 300}])
        box = box and json.dumps(dict(zip(("x1", "y1", "x2", "y2"), np.array(box) / (600, 300, 600, 300))))
        return smart.segment_object(dataset_id="d", image_id="i", x=.5, y=.5, box=box, fg_points=points, bg_points=None,
                                    preview=preview, current_user={"id": 1})
    return call


def model(monkeypatch, *rects):
    def outlines(*_):
        found = []
        for left, top, right, bottom in rects:
            mask = np.zeros((300, 600), np.uint8)
            mask[top:bottom, left:right] = 1
            found.append((mask, .9))
        return found
    monkeypatch.setattr(smart_select, "outlines", outlines)


def test_a_click_offers_the_text_first_and_then_what_it_is_on(table, segment, monkeypatch):
    at = table[1]
    model(monkeypatch, (32, 98, 40, 110), (20, 80, 170, 150), (0, 0, 600, 300))  # a letter, the cell, the paper
    answer = segment(*middle(at["basic"]))
    assert answer["shape"] == "box" and answer["size"] == 1
    assert [size["box"]["width"] for size in answer["sizes"]][2:] == [150]
    assert answer["box"]["height"] > answer["sizes"][0]["box"]["height"]


def test_text_is_found_without_the_model(table, segment, monkeypatch):
    monkeypatch.setattr(smart_select, "outlines", lambda *_: 1 / 0)
    for preview in (False, True):
        assert segment(*middle(table[1]["open"]), preview=preview)["shape"] == "box"


def test_a_box_around_text_does_not_ask_the_model(table, segment, monkeypatch):
    monkeypatch.setattr(smart_select, "outlines", lambda *_: pytest.fail("asked the model"))
    left, top, right, bottom = table[1]["open"]
    assert segment(box=(left - 8, top - 6, right + 8, bottom + 6))["box"]["width"] < right - left + 8


def test_the_paper_itself_is_no_answer(segment, monkeypatch):
    monkeypatch.setattr(smart, "_segment_grabcut", lambda *_: pytest.fail("GrabCut ran on a page"))
    model(monkeypatch, (0, 0, 600, 300))
    with pytest.raises(HTTPException) as nothing:
        segment(500, 250)
    assert nothing.value.status_code == 422
    model(monkeypatch, (400, 200, 580, 290), (0, 0, 600, 300))
    assert [size["box"]["width"] for size in segment(500, 250)["sizes"]] == [180]


def test_a_large_object_on_a_plain_background_is_still_found(table, segment, monkeypatch):
    table[0][:] = 255
    cv2.imwrite(smart.DatasetService.get_image("d", "i")["path"], table[0])
    model(monkeypatch, (0, 0, 600, 300))
    assert segment(300, 150)["box"]["width"] == 600
