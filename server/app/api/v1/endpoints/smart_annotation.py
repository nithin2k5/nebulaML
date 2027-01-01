import json
import logging
from pathlib import Path
from typing import List, Optional

import cv2
import numpy as np
from fastapi import APIRouter, Depends, Form, HTTPException

from app.api.v1.endpoints.auth import get_current_user
from app.core.access import require_role
from app.services import smart_select, text_select
from app.services.database import DatasetService
from app.services.zero_shot import DEFAULT_CONFIDENCE, MAX_PHRASE, find_by_name

router = APIRouter()
logger = logging.getLogger(__name__)

# ── Polygon helpers ───────────────────────────────────────────────────────────

def _smooth_pts(pts, sigma: float = 1.0):
    """Circular Gaussian smooth over polygon vertex coordinates."""
    n = len(pts)
    if n < 8:
        return pts
    xs = np.array([p[0] for p in pts], dtype=np.float64)
    ys = np.array([p[1] for p in pts], dtype=np.float64)
    ksize = max(3, int(sigma * 3) | 1)
    half  = ksize // 2
    k     = np.exp(-np.arange(-half, half + 1, dtype=np.float64) ** 2 / (2 * sigma ** 2))
    k    /= k.sum()

    def _circ(arr):
        padded = np.concatenate([arr[-half:], arr, arr[:half]])
        return np.convolve(padded, k, mode='valid')

    return list(zip(_circ(xs).astype(int), _circ(ys).astype(int)))


def _contour_to_polygon(contour, max_pts: int = 200, smooth: bool = True):
    """Convert an OpenCV contour to a simplified polygon point list.

    For SAM masks (already clean), pass smooth=False to skip Gaussian
    blurring which would destroy edge detail. GrabCut masks benefit from
    smoothing to remove pixel-level noise.
    """
    peri = cv2.arcLength(contour, True)
    epsilon_factor = 0.001

    while True:
        epsilon = epsilon_factor * peri
        approx = cv2.approxPolyDP(contour, epsilon, True)
        if len(approx) <= max_pts or epsilon_factor > 0.05:
            break
        epsilon_factor *= 1.5

    pts = approx.reshape(-1, 2).tolist()

    if smooth:
        pts = _smooth_pts(pts, sigma=1.5)
    return [{"x": int(p[0]), "y": int(p[1])} for p in pts]


def _mask_to_response(binary_mask, orig_w, orig_h, algo, smooth_polygon: bool = True, confidence=None):
    # Only the part with the object: following outlines through a whole large photo is slow.
    left, top, wide, high = cv2.boundingRect(binary_mask)
    contours, _ = cv2.findContours(
        binary_mask[top:top + high, left:left + wide], cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE, offset=(left, top))
    if not contours:
        return None
    largest  = max(contours, key=cv2.contourArea)
    bx, by, bw_c, bh_c = cv2.boundingRect(largest)
    polygon  = _contour_to_polygon(largest, smooth=smooth_polygon)
    area_px  = int(cv2.contourArea(largest))
    if len(polygon) < 3 or not area_px:
        return None  # a speck or a line is no outline
    return {
        "success":      True,
        "polygon":      polygon,
        "box":          {"x": bx, "y": by, "width": bw_c, "height": bh_c},
        "image_width":  orig_w,
        "image_height": orig_h,
        "algo_version": algo,
        "area":         area_px,
        "confidence":   confidence,
    }


# ── GrabCut fallback ──────────────────────────────────────────────────────────

_GRABCUT_ITER_PASS1 = 6
_GRABCUT_ITER_PASS2 = 5
_BOX_INNER_MARGIN   = 0.04
_POINT_RADIUS_FRAC  = 0.012
_MAX_GRABCUT_DIM    = 800


def _grabcut_fg_mask(mask):
    return np.where(
        (mask == cv2.GC_FGD) | (mask == cv2.GC_PR_FGD), 255, 0
    ).astype("uint8")


def _preprocess(img):
    filtered = cv2.bilateralFilter(img, d=7, sigmaColor=50, sigmaSpace=50)
    lab = cv2.cvtColor(filtered, cv2.COLOR_BGR2LAB)
    lightness, a, b = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    lightness = clahe.apply(lightness)
    return cv2.cvtColor(cv2.merge([lightness, a, b]), cv2.COLOR_LAB2BGR)


def _two_pass_grabcut(img, seed_mask):
    mask = seed_mask.copy()
    bgd1 = np.zeros((1, 65), np.float64)
    fgd1 = np.zeros((1, 65), np.float64)
    cv2.grabCut(img, mask, None, bgd1, fgd1,
                _GRABCUT_ITER_PASS1, cv2.GC_INIT_WITH_MASK)
    fg1 = _grabcut_fg_mask(mask)

    if cv2.countNonZero(fg1) < 50:
        return fg1

    k_e = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    k_d = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    definite_fg = cv2.erode(fg1, k_e, iterations=2)
    definite_bg = cv2.bitwise_not(cv2.dilate(fg1, k_d, iterations=3))

    mask2 = np.full(img.shape[:2], cv2.GC_PR_BGD, dtype=np.uint8)
    mask2[fg1 == 255]      = cv2.GC_PR_FGD
    mask2[definite_fg > 0] = cv2.GC_FGD
    mask2[definite_bg > 0] = cv2.GC_BGD
    mask2[seed_mask == cv2.GC_FGD] = cv2.GC_FGD
    mask2[seed_mask == cv2.GC_BGD] = cv2.GC_BGD

    bgd2 = np.zeros((1, 65), np.float64)
    fgd2 = np.zeros((1, 65), np.float64)
    cv2.grabCut(img, mask2, None, bgd2, fgd2,
                _GRABCUT_ITER_PASS2, cv2.GC_INIT_WITH_MASK)
    fg2 = _grabcut_fg_mask(mask2)

    area1, area2 = cv2.countNonZero(fg1), cv2.countNonZero(fg2)
    if area2 < 50 or area2 > area1 * 3:
        return fg1
    return fg2


def _segment_grabcut(img_path, orig_w, orig_h, box_norm,
                     fg_pts_norm, bg_pts_norm, x, y):
    """Two-pass GrabCut — used when SAM is unavailable."""
    img = cv2.imread(str(img_path))
    scale = 1.0
    if max(orig_w, orig_h) > _MAX_GRABCUT_DIM:
        scale = _MAX_GRABCUT_DIM / max(orig_w, orig_h)
        img = cv2.resize(img,
                         (int(orig_w * scale), int(orig_h * scale)),
                         interpolation=cv2.INTER_AREA)
    img = _preprocess(img)
    h, w = img.shape[:2]
    min_dim = min(w, h)
    pt_r = max(3, int(min_dim * _POINT_RADIUS_FRAC))

    px = max(0, min(int(x * w), w - 1))
    py = max(0, min(int(y * h), h - 1))

    seed_mask = np.full((h, w), cv2.GC_BGD, dtype=np.uint8)
    bx1 = by1 = bx2 = by2 = 0

    if box_norm:
        bx1 = max(0, min(int(box_norm["x1"] * w), w - 1))
        by1 = max(0, min(int(box_norm["y1"] * h), h - 1))
        bx2 = max(0, min(int(box_norm["x2"] * w), w - 1))
        by2 = max(0, min(int(box_norm["y2"] * h), h - 1))
        if bx2 > bx1 and by2 > by1:
            bw_b = bx2 - bx1
            bh_b = by2 - by1
            mx = max(1, int(bw_b * _BOX_INNER_MARGIN))
            my = max(1, int(bh_b * _BOX_INNER_MARGIN))
            seed_mask[by1:by2, bx1:bx2] = cv2.GC_PR_FGD
            seed_mask[by1:by1+my, bx1:bx2] = cv2.GC_PR_BGD
            seed_mask[by2-my:by2, bx1:bx2] = cv2.GC_PR_BGD
            seed_mask[by1:by2, bx1:bx1+mx] = cv2.GC_PR_BGD
            seed_mask[by1:by2, bx2-mx:bx2] = cv2.GC_PR_BGD
            cx, cy = (bx1+bx2)//2, (by1+by2)//2
            sr = max(pt_r, int(min(bw_b, bh_b) * 0.04))
            seed_mask[max(0,cy-sr):min(h,cy+sr),
                      max(0,cx-sr):min(w,cx+sr)] = cv2.GC_FGD
            px, py = cx, cy
    else:
        ff_mask = np.zeros((h+2, w+2), np.uint8)
        flags = (4 | (255 << 8) | cv2.FLOODFILL_FIXED_RANGE | cv2.FLOODFILL_MASK_ONLY)
        cv2.floodFill(img, ff_mask, (px, py),
                      (255,255,255), (20,20,20), (20,20,20), flags)
        ff_mask = ff_mask[1:-1, 1:-1]
        ys, xs = np.where(ff_mask == 255)
        if len(xs):
            pad = max(4, min_dim // 30)
            fx1,fy1 = max(0,int(xs.min())-pad), max(0,int(ys.min())-pad)
            fx2,fy2 = min(w-1,int(xs.max())+pad), min(h-1,int(ys.max())+pad)
            seed_mask[fy1:fy2, fx1:fx2] = cv2.GC_PR_FGD
            seed_mask[ff_mask == 255] = cv2.GC_PR_FGD
        seed_mask[max(0,py-pt_r):min(h,py+pt_r),
                  max(0,px-pt_r):min(w,px+pt_r)] = cv2.GC_FGD

    for pt in fg_pts_norm:
        fpx = max(0, min(int(pt["x"]*w), w-1))
        fpy = max(0, min(int(pt["y"]*h), h-1))
        seed_mask[max(0,fpy-pt_r):min(h,fpy+pt_r),
                  max(0,fpx-pt_r):min(w,fpx+pt_r)] = cv2.GC_FGD

    for pt in bg_pts_norm:
        bpx = max(0, min(int(pt["x"]*w), w-1))
        bpy = max(0, min(int(pt["y"]*h), h-1))
        r_bg = pt_r * 2
        seed_mask[max(0,bpy-r_bg):min(h,bpy+r_bg),
                  max(0,bpx-r_bg):min(w,bpx+r_bg)] = cv2.GC_BGD

    has_fg = np.any((seed_mask==cv2.GC_FGD)|(seed_mask==cv2.GC_PR_FGD))
    has_bg = np.any((seed_mask==cv2.GC_BGD)|(seed_mask==cv2.GC_PR_BGD))
    if not has_fg or not has_bg:
        raise ValueError("Degenerate seed mask")

    fg_mask = _two_pass_grabcut(img, seed_mask)
    k_o = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3,3))
    k_c = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5,5))
    fg_mask = cv2.morphologyEx(fg_mask, cv2.MORPH_OPEN,  k_o)
    fg_mask = cv2.morphologyEx(fg_mask, cv2.MORPH_CLOSE, k_c)

    # Clip to box
    if box_norm and bx2 > bx1:
        clip = np.zeros_like(fg_mask)
        clip[by1:by2, bx1:bx2] = 255
        fg_mask = cv2.bitwise_and(fg_mask, clip)

    # Scale back to original coords
    if scale != 1.0:
        fg_mask = cv2.resize(fg_mask, (orig_w, orig_h),
                             interpolation=cv2.INTER_NEAREST)

    return fg_mask


# ── Endpoints ─────────────────────────────────────────────────────────────────
# Plain functions, so that FastAPI runs them on worker threads. As coroutines
# they held up every other request while a model was working.

def _photo(dataset_id: str, image_id: str, user: dict) -> Path:
    """The photo's file, for people who may label this project."""
    dataset = DatasetService.get_metadata(dataset_id)
    if not dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")
    require_role(dataset_id, user["id"], dataset["user_id"], "annotator")
    image = DatasetService.get_image(dataset_id, image_id)
    if not image:
        raise HTTPException(status_code=404, detail="Image not found")
    path = Path(image["path"])
    if not path.exists():
        raise HTTPException(status_code=404, detail="Image file missing")
    return path


def _fractions(text: Optional[str], keys: tuple, many: bool):
    """Positions sent as JSON, each a part of the image's width or height."""
    if not text:
        return [] if many else None
    try:
        sent = json.loads(text)
        rows = [{key: min(1.0, max(0.0, float(row[key]))) for key in keys} for row in (sent if many else [sent])]
    except (ValueError, TypeError, KeyError) as e:
        raise HTTPException(status_code=400, detail="A point or box could not be read") from e
    return rows if many else rows[0]


@router.post("/prepare")
def prepare_image(
    dataset_id: str = Form(...),
    image_id: str = Form(...),
    current_user: dict = Depends(get_current_user),
):
    """Read a photo before the first click on it, so that click is quick too."""
    path = _photo(dataset_id, image_id, current_user)
    has_text = len(_text_on(path).letters) > 0
    try:
        smart_select.prepare(str(path))
    except Exception as e:
        # The click itself has a fallback, so this is no error for the person.
        logger.error("Smart select could not read the image: %s", e)
        return {"ready": has_text}
    return {"ready": True}


def _text_on(path: Path) -> text_select.Page:
    try:
        return text_select.page_of(str(path))
    except Exception as e:
        logger.error("Could not look for text: %s", e)
        return text_select.Page()


def _frame(rect: text_select.Rect, page: text_select.Page) -> dict:
    """Text as an answer: a frame, and no confidence, as no model was asked."""
    left, top, right, bottom = rect
    return {
        "success": True,
        "shape": "box",
        "polygon": [{"x": x, "y": y} for x, y in ((left, top), (right, top), (right, bottom), (left, bottom))],
        "box": {"x": left, "y": top, "width": right - left, "height": bottom - top},
        "image_width": page.width,
        "image_height": page.height,
        "algo_version": "text_v1",
        "area": (right - left) * (bottom - top),
        "confidence": None,
    }


def _holds(size: dict, text: dict) -> bool:
    """Whether this outline is of something larger that the text is on, such as a button."""
    outer, inner = size["box"], text["box"]
    wide = min(outer["x"] + outer["width"], inner["x"] + inner["width"]) - max(outer["x"], inner["x"])
    high = min(outer["y"] + outer["height"], inner["y"] + inner["height"]) - max(outer["y"], inner["y"])
    return max(0, wide) * max(0, high) > 0.9 * text["area"] and size["area"] > 1.3 * text["area"]


def _is_all(size: dict) -> bool:
    """Whether this outline reaches all four sides of the picture."""
    box, wide, high = size["box"], size["image_width"], size["image_height"]
    return (box["x"] <= 0.01 * wide and box["x"] + box["width"] >= 0.99 * wide
            and box["y"] <= 0.01 * high and box["y"] + box["height"] >= 0.99 * high)


def _answer(sizes: List[dict], best: Optional[int] = None) -> dict:
    """The surest outline, or this one, together with all of them from small to large."""
    if best is None:
        best = max(range(len(sizes)), key=lambda i: sizes[i]["confidence"] or 0)
    return {**sizes[best], "sizes": sizes, "size": best}


@router.post("/segment")
def segment_object(
    dataset_id: str       = Form(...),
    image_id:   str       = Form(...),
    x:          float     = Form(0.5),
    y:          float     = Form(0.5),
    box:        Optional[str] = Form(None),
    fg_points:  Optional[str] = Form(None),
    bg_points:  Optional[str] = Form(None),
    preview:    bool      = Form(False),
    current_user: dict    = Depends(get_current_user)
):
    """The outline of what was clicked or boxed, and for one click also its other sizes.

    On a screenshot or a scan, a click on text selects that text. A preview, for
    where the pointer rests, never falls back to the slow GrabCut.
    """
    img_path = _photo(dataset_id, image_id, current_user)
    corners = _fractions(box, ("x1", "y1", "x2", "y2"), many=False)
    on = _fractions(fg_points, ("x", "y"), many=True)
    beside = _fractions(bg_points, ("x", "y"), many=True)

    if not on and not corners:
        on = [{"x": x, "y": y}]

    page = _text_on(img_path)
    has_text = len(page.letters) > 0
    spots = [[[point["x"] * page.width, point["y"] * page.height] for point in points] for points in (on, beside)]
    frame = corners and (corners["x1"] * page.width, corners["y1"] * page.height, corners["x2"] * page.width, corners["y2"] * page.height)
    text = [_frame(rect, page) for rect in text_select.select(page, frame, *spots)]
    one_click = not corners and len(on) == 1 and not beside
    if text and not one_click:
        return _answer(text)

    try:
        found = smart_select.outlines(
            str(img_path), [corners[key] for key in ("x1", "y1", "x2", "y2")] if corners else None,
            [[point["x"], point["y"]] for point in on + beside], [1] * len(on) + [0] * len(beside))
        sizes = []
        for mask, score in found:
            height, width = mask.shape
            mask = mask.astype(np.uint8) * 255
            size = _mask_to_response(mask, width, height, "sam2.1_b", smooth_polygon=False, confidence=score)
            if size:
                sizes.append(size)
        if has_text and not corners:
            # To the model, the paper is a thing too. Nobody clicks to select that.
            sizes = [size for size in sizes if not _is_all(size)]
        if text:
            return _answer(text + [size for size in sizes if _holds(size, text[-1])], best=len(text) - 1)
        if sizes:
            return _answer(sizes)
    except Exception as e:
        logger.error("Smart select failed: %s", e)
        if text:
            return _answer(text, best=len(text) - 1)
        if preview:
            raise HTTPException(status_code=503, detail="Smart select is not available") from e

    if not preview and not (has_text and not corners):
        photo = cv2.imread(str(img_path))
        if photo is None:
            raise HTTPException(status_code=500, detail="Failed to load image")
        height, width = photo.shape[:2]
        try:
            mask = _segment_grabcut(img_path, width, height, corners, on, beside, x, y)
            size = _mask_to_response(mask, width, height, "grabcut_v5")
            if size:
                return _answer([size])
        except Exception as e:
            logger.error("GrabCut failed: %s", e)

    # Say so. A made-up square around the click used to come back as a result.
    raise HTTPException(status_code=422, detail="No object found there. Try another spot, or draw a box around it.")


@router.post("/zero-shot")
def zero_shot_annotation(
    dataset_id: str = Form(...),
    image_id: str = Form(...),
    text_prompt: str = Form(..., max_length=MAX_PHRASE),
    current_user: dict = Depends(get_current_user)
):
    """Find what a text such as "car" or "red shirt" describes, as boxes with a confidence."""
    path = _photo(dataset_id, image_id, current_user)
    try:
        detections = find_by_name(str(path), {text_prompt: text_prompt}, DEFAULT_CONFIDENCE)
    except Exception as e:
        logger.error("Find by text failed: %s", e)
        return {"success": False, "detail": "The search did not work", "detections": []}
    return {"success": True, "detections": detections, "prompt": text_prompt}
