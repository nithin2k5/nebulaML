"""Finds the text in screenshots and scanned pages, for Smart select.

The outline model knows objects, not writing. In a table it answers a click
with the whole page or with a single digit. On flat pages like these, letters
are easy to find without a model: they are the small marks that differ from the
plain color around them.
"""
import os
import threading
from collections import OrderedDict
from typing import List, NamedTuple, Optional, Sequence, Tuple

import cv2
import numpy as np

Rect = Tuple[int, int, int, int]  # left, top, right, bottom

_CONTRAST = 40  # how much a mark differs from what is around it, of 255
_TALLEST = 140  # of a letter, in pixels
_MOST_MARKS = 20_000  # a page of text has fewer
_MOST_CELLS = 500  # to take a closer look at, as that is slow
_KEEP = 32  # pages


class Page(NamedTuple):
    """The letters on a page, and which line and block each one is in."""
    letters: np.ndarray = np.zeros((0, 4), int)  # a row for each: left, top, right, bottom
    line: np.ndarray = np.zeros(0, int)
    block: np.ndarray = np.zeros(0, int)
    width: int = 0  # both 0 for a photo
    height: int = 0


_PHOTO = Page()
_lock = threading.Lock()
_pages: "OrderedDict[tuple, Page]" = OrderedDict()


def _surroundings(pixels: np.ndarray) -> np.ndarray:
    """The color around each pixel, without the letters on it."""
    small = min(pixels.shape[:2])
    return cv2.medianBlur(pixels, min(41, small - 1 + small % 2))


def _sample(pixels: np.ndarray, side: int = 400) -> np.ndarray:
    """Nine parts of a large picture next to each other, as they are: making it smaller would blur the letters."""
    high, wide = pixels.shape[:2]
    if high * wide <= 9 * side * side:
        return pixels
    tile_h, tile_w = min(side, high // 3), min(side, wide // 3)
    return np.vstack([np.hstack([pixels[y:y + tile_h, x:x + tile_w] for x in np.linspace(0, wide - tile_w, 3, dtype=int)])
                      for y in np.linspace(0, high - tile_h, 3, dtype=int)])


def is_page(pixels: np.ndarray) -> bool:
    """Whether this is a screenshot or a scan, and not a photo."""
    pixels = _sample(pixels)
    gray = cv2.cvtColor(pixels, cv2.COLOR_BGR2GRAY)
    if all(float((cv2.absdiff(a, b) <= 1).mean()) > 0.8 for a, b in ((gray[:, 1:], gray[:, :-1]), (gray[1:], gray[:-1]))):
        return True  # a screenshot: nearly all neighbors are alike, and a photo has grain
    # After saving as JPEG: what stands out on a page does so clearly, like ink on paper. A photo is full of halftones.
    apart = cv2.absdiff(pixels, _surroundings(pixels)).max(axis=2)
    marked = apart > 12
    return float(marked.mean()) < 0.5 and bool(marked.any()) and float((apart[marked] < 60).mean()) < 0.5


def _around(rects: np.ndarray) -> Rect:
    return tuple(int(v) for v in (*rects[:, :2].min(0), *rects[:, 2:].max(0)))


def _groups(count: int, pairs: Sequence[Tuple[int, int]]) -> np.ndarray:
    """A group number for each item, the same for items joined by pairs."""
    parent = list(range(count))

    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for a, b in pairs:
        parent[root(a)] = root(b)
    return np.unique([root(i) for i in range(count)], return_inverse=True)[1].reshape(-1)


def _marks(pixels: np.ndarray):
    """Marks the size of letters, and a mask of the ruled lines."""
    around = _surroundings(pixels)
    ink = (cv2.absdiff(pixels, around).max(axis=2) > _CONTRAST).astype(np.uint8)
    ruled = np.zeros_like(ink)
    for shape in ((1, 45), (45, 1)):
        ruled |= cv2.morphologyEx(ink, cv2.MORPH_OPEN, np.ones(shape, np.uint8))
    ink[cv2.dilate(ruled, np.ones((3, 3), np.uint8)) > 0] = 0
    _, which, stats, _ = cv2.connectedComponentsWithStats(ink, connectivity=8)
    left, top, wide, high, area = stats.T
    fits = (high <= _TALLEST) & (wide <= 4 * _TALLEST) & (area >= 3)
    fits[0] = False  # what is not ink
    # Near the end of a colored cell, the color around is the one outside it. There, the end of
    # the cell looks like ink too, and sticks to the letters on it. All of a small cell does.
    step = cv2.morphologyEx(around, cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)).max(axis=2) > _CONTRAST
    at_end = fits & (np.bincount(which[step], minlength=len(stats)) > np.minimum(0.1 * area, 0.5 * np.minimum(wide, high)))
    solid = fits & (np.minimum(wide, high) >= 10) & (area > 0.6 * wide * high)
    marks = np.stack([left, top, left + wide, top + high], axis=1)
    unsure, freed = np.flatnonzero(at_end | solid)[:_MOST_CELLS], []
    for n in unsure:
        letters = _off_the_cell(pixels, which, n, marks[n])
        if solid[n] and not at_end[n]:
            letters = [rect for rect in letters if rect[2] - rect[0] < 0.9 * wide[n] or rect[3] - rect[1] < 0.9 * high[n]]
            written = any(rect[3] - rect[1] >= max(6, 0.3 * high[n]) for rect in letters)
            if not (written and _is_cell(which, n, marks[n])):
                letters = [marks[n]]  # a bold letter
        freed += letters
    fits[unsure] = False
    return np.concatenate([marks[fits], np.array(freed, int).reshape(-1, 4)]), ruled


def _is_cell(which: np.ndarray, n: int, rect: np.ndarray) -> bool:
    """Whether a mark fills the edges of its frame. Only the ends of a long one may be round."""
    mark = which[rect[1]:rect[3], rect[0]:rect[2]] == n
    edge = np.concatenate([mark[0], mark[-1], mark[:, 0], mark[:, -1]])
    return bool(edge.mean() > (0.6 if mark.shape[1] > 2 * mark.shape[0] else 0.8))


def _off_the_cell(pixels: np.ndarray, which: np.ndarray, n: int, rect: np.ndarray) -> List[Rect]:
    """The letters in a mark that may have a piece of a colored cell in it."""
    x0, y0 = max(0, rect[0] - 1), max(0, rect[1] - 1)
    part = pixels[y0:rect[3] + 1, x0:rect[2] + 1]
    mark = which[y0:rect[3] + 1, x0:rect[2] + 1] == n
    gray = cv2.cvtColor(part, cv2.COLOR_BGR2GRAY)

    def shades(where):
        middle, _ = cv2.threshold(gray[where].reshape(-1, 1), 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        return where & (gray > middle), where & (gray <= middle)

    letters = []
    # White letters on a cell on white paper are not in the mark, but have the cell all around them.
    layers = [(shade, False) for shade in shades(mark)] + [(shade, True) for shade in shades(np.ones_like(mark))]
    for shade, enclosed in layers:
        _, pieces, stats, _ = cv2.connectedComponentsWithStats(shade.astype(np.uint8), connectivity=8)
        edge, goes_on = np.zeros(len(stats)), np.zeros(len(stats))
        for here, there in ((np.s_[:, 1:], np.s_[:, :-1]), (np.s_[1:], np.s_[:-1])):
            ends = pieces[here] != pieces[there]
            alike = ends & (cv2.absdiff(part[here], part[there]).max(axis=2) <= 6)
            for side in (here, there):
                edge += np.bincount(pieces[side][ends], minlength=len(stats))
                goes_on += np.bincount(pieces[side][alike], minlength=len(stats))
        # The color of a cell goes on beside the piece. That of a letter ends with it.
        for (left, top, wide, high, area), ended in zip(stats[1:], (goes_on <= np.minimum(0.1 * edge, 0.3 * stats[:, 2:4].max(axis=1)))[1:]):
            inside = left > 0 and top > 0 and left + wide < part.shape[1] and top + high < part.shape[0]
            if min(wide, high) >= 2 and area >= 3 and ended and (inside or not enclosed):
                letters.append((x0 + left, y0 + top, x0 + left + wide, y0 + top + high))
    return letters


def _steps(letters: np.ndarray) -> Tuple[float, float, float]:
    """The step from letter to letter, and the middle of the first and last one.

    The step is -1 if the letters are not equally wide, and 0 if there are too few to tell.
    """
    middles = np.sort(letters[:, 0] + letters[:, 2]) / 2
    steps = np.diff(middles)
    steps = steps[steps > 0.3 * (letters[:, 3] - letters[:, 1]).max()]  # the dot of an i is no step
    if len(steps) < 2:
        return 0, middles[0], middles[-1]
    step = float(np.median(steps))
    even = np.abs(steps / step - np.round(steps / step)) <= 0.15
    return step if even.mean() > 0.8 else -1, middles[0], middles[-1]


def read(pixels: np.ndarray) -> Page:
    """The text on a page. Nothing for a photo."""
    if min(pixels.shape[:2]) < 8 or not is_page(pixels):
        return _PHOTO
    empty = Page(width=pixels.shape[1], height=pixels.shape[0])
    marks, ruled = _marks(pixels)
    if not 0 < len(marks) <= _MOST_MARKS:
        return empty
    total = cv2.integral(ruled)

    def divided(x0, y0, x1, y1) -> bool:
        """Whether a ruled line runs through this part."""
        return x1 > x0 and y1 > y0 and bool(total[y1, x1] - total[y0, x1] - total[y1, x0] + total[y0, x0])

    def side_by_side(rects, is_near) -> np.ndarray:
        """Group what is at one height and near each other. The rects are sorted by their left side."""
        left, top, right, bottom = rects.T
        high, middle = bottom - top, (top + bottom) / 2
        pairs = []
        for i in range(len(rects)):
            others = np.arange(i + 1, np.searchsorted(left, right[i] + _TALLEST, side="right"))
            level = np.where(high[others] >= high[i],
                             (middle[i] >= top[others]) & (middle[i] <= bottom[others]),
                             (middle[others] >= top[i]) & (middle[others] <= bottom[i]))
            for j in others[level & is_near(i, others)]:
                y = int(middle[i] if high[i] <= high[j] else middle[j])
                if not divided(right[i], y, left[j], y + 1):
                    pairs.append((i, j))
        return _groups(len(rects), pairs)

    # Letters near each other make a line.
    marks = marks[np.argsort(marks[:, 0])]
    left, top, right, bottom = marks.T
    high = bottom - top
    line = side_by_side(marks, lambda i, others: left[others] - right[i] <= 0.9 * np.maximum(high[others], high[i]))

    # Some gaps in a line are wider: after a dot or a colon, which is not as tall as the letters,
    # and where all letters are equally wide, as in code. There the next word starts two steps on,
    # if one letter to the next is a step.
    rects = np.array([_around(marks[line == n]) for n in range(line.max() + 1)])
    order = np.argsort(rects[:, 0])
    size = np.array([np.median(high[line == n]) for n in order])
    step, first, last = np.array([_steps(marks[line == n]) for n in order]).T

    def near(i, others) -> np.ndarray:
        even = (np.maximum(step[others], step[i]) > 0) & (np.minimum(step[others], step[i]) >= 0)
        two_on = first[others] - last[i] <= 2.3 * np.maximum(step[others], step[i])
        gap = rects[order[others], 0] - rects[order[i], 2]
        return (gap <= 0.9 * np.maximum(size[others], size[i])) | (even & two_on)

    joined = np.empty(len(rects), int)
    joined[order] = side_by_side(rects[order], near)
    line = joined[line]
    rects = np.array([_around(marks[line == n]) for n in range(line.max() + 1)])
    tall = rects[:, 3] - rects[:, 1] >= 6  # anything lower is a dash or a speck
    marks, line = marks[tall[line]], (np.cumsum(tall) - 1)[line[tall[line]]]
    rects = rects[tall]
    if not len(rects):
        return empty

    # Lines of about one size, close under each other, make a block.
    pairs = []
    left, top, right, bottom = rects.T
    high = bottom - top
    for i in range(len(rects)):
        gap, shared = top - bottom[i], np.minimum(right, right[i]) - np.maximum(left, left[i])
        smaller, larger = np.minimum(high, high[i]), np.maximum(high, high[i])
        near = (top > top[i]) & (gap <= 0.8 * larger) & (larger <= 2.2 * smaller)
        for j in np.flatnonzero(near & (shared >= 0.3 * np.minimum(right - left, right[i] - left[i]))):
            x = int(max(left[i], left[j]) + shared[j] // 2)
            if not divided(x, bottom[i], x + 1, top[j]):
                pairs.append((i, j))
    return empty._replace(letters=marks, line=line, block=_groups(len(rects), pairs)[line])


def page_of(path: str) -> Page:
    """The text on this page, read once."""
    key = (path, os.stat(path).st_mtime_ns)
    with _lock:
        if key not in _pages:
            pixels = cv2.imread(path)
            _pages[key] = _PHOTO if pixels is None else read(pixels)
            while len(_pages) > _KEEP:
                _pages.popitem(last=False)
        _pages.move_to_end(key)
        return _pages[key]


def _under(page: Page, x: float, y: float) -> Optional[int]:
    """The letter nearest to this spot, if the spot is on its block or just beside it."""
    left, top, right, bottom = page.letters.T
    away = np.maximum.reduce([left - x, x - right, top - y, y - bottom, np.zeros(len(left))])
    letter = int(np.argmin(away))
    rect = _around(page.letters[page.block == page.block[letter]])
    line = _around(page.letters[page.line == page.line[letter]])
    outside = max(rect[0] - x, x - rect[2], rect[1] - y, y - rect[3])
    return letter if outside <= 0.5 * (line[3] - line[1]) else None


def select(page: Page, box: Optional[Rect], on: List[List[float]], beside: List[List[float]]) -> List[Rect]:
    """The text that was clicked or boxed, as frames with a little room around the letters.

    One click gets its line and then its whole block. More clicks and a box get
    one frame, without the lines that were left out. Nothing if this is not
    about text.
    """
    if not len(page.letters):
        return []
    chosen = np.zeros(len(page.letters), bool)
    if box is not None:
        middle = (page.letters[:, :2] + page.letters[:, 2:]) / 2
        chosen |= ((middle >= box[:2]) & (middle <= box[2:])).all(axis=1)
        if not chosen.any():
            return []
        left, top, right, bottom = _around(page.letters[chosen])
        # A box around something that only has a little text on it is not about the text.
        if (right - left) * (bottom - top) < 0.25 * (box[2] - box[0]) * (box[3] - box[1]):
            return []
    for x, y in on:
        letter = _under(page, x, y)
        if letter is None:
            return []
        chosen |= page.block == page.block[letter]
    picks = [chosen]
    if box is None and len(on) == 1 and not beside:
        line = page.line == page.line[letter]
        if (line != chosen).any():
            picks = [line, chosen]
    for x, y in beside:
        letter = _under(page, x, y)
        if letter is not None:
            chosen &= page.line != page.line[letter]
    return [_with_room(page, pick) for pick in picks if pick.any()]


def _with_room(page: Page, pick: np.ndarray) -> Rect:
    left, top, right, bottom = _around(page.letters[pick])
    first = _around(page.letters[pick & (page.line == page.line[pick][0])])
    room = max(1, round(0.12 * (first[3] - first[1])))
    return max(0, left - room), max(0, top - room), min(page.width, right + room), min(page.height, bottom + room)
