// The rules for labels in the annotator, kept apart from the page so they can be tested.

const COLORS = ["#6366f1", "#f43f5e", "#10b981", "#f59e0b", "#8b5cf6", "#06b6d4", "#ec4899", "#84cc16", "#ef4444", "#3b82f6"]
  .map(stroke => {
    const [red, green, blue] = [1, 3, 5].map(at => parseInt(stroke.slice(at, at + 2), 16));
    return { stroke, fill: `rgba(${red},${green},${blue},0.35)` };
  });

/** A label without a usable class still gets a color, or it would take the whole page down. */
export const colorOfClass = classId => COLORS[Math.abs(Math.trunc(classId)) % COLORS.length] || COLORS[0];

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const isShape = label => label.type === "polygon" || label.type === "line";
export const isBox = label => !label.type || label.type === "box";

/** A model's proposal that nobody has checked yet. */
export const isSuggestion = label => Boolean(label.suggested);

/** The label once a person has accepted or changed it. */
export function checked(label) {
  if (!label.suggested) return label;
  const { suggested, ...rest } = label;
  return rest;
}

/** Labels as they come from the server. On a predicted image nobody has checked any of them. */
export const labelsFromServer = (labels, status) =>
  status === "predicted" ? labels.map(label => ({ ...label, suggested: true })) : labels;

/** The next suggestion after this position, going round to the start; -1 when all are checked. */
export function nextSuggestion(labels, after = -1) {
  for (let step = 1; step <= labels.length; step++) {
    const at = (Math.max(-1, after) + step) % labels.length;
    if (isSuggestion(labels[at])) return at;
  }
  return -1;
}

export const withClass = (label, classId, classes) => ({ ...checked(label), class_id: classId, class_name: classes[classId] });

export function boundsOf(label) {
  if (!isShape(label) || !label.points?.length) return { x: label.x, y: label.y, width: label.width, height: label.height };
  const xs = label.points.map(point => point.x), ys = label.points.map(point => point.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

const withPoints = (label, points) => ({ ...label, points, ...boundsOf({ ...label, points }) });

export const polygonLabel = (points, classId, classes) =>
  withPoints({ type: "polygon", class_id: classId, class_name: classes?.[classId] || `class_${classId}` }, [...points]);

function overlap(a, b) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (!(width > 0 && height > 0)) return 0;
  return width * height / (a.width * a.height + b.width * b.height - width * height);
}

/**
 * Boxes from "Find by text", as suggestions. Their class is the one with the typed name, or
 * else the one chosen. What already has a label of that class is left out.
 */
export function labelsFromText(detections, text, classes, selected, labels = []) {
  const named = classes.findIndex(name => name.toLowerCase() === text.trim().toLowerCase());
  const classId = named >= 0 ? named : selected;
  const same = labels.filter(label => label.class_id === classId && label.type !== "joint").map(boundsOf);
  return detections.map(({ bbox, box_width, box_height, confidence }) => ({
    type: "box", x: bbox[0], y: bbox[1], width: box_width, height: box_height,
    class_id: classId, class_name: classes[classId], confidence, suggested: true,
  })).filter(box => !same.some(other => overlap(box, other) > 0.7));
}

/** The label in the shape that was found, as its outline or as the box around it. Text only has a box. */
export function withOutline(label, found, as) {
  const { points, ...frame } = withPoints({ ...label, type: "polygon" }, found.polygon);
  const { algo_version, area, confidence } = found;
  return { ...frame, ...(as === "box" || found.shape === "box" ? { type: "box" } : { points }), ai_metadata: { algo_version, area, confidence } };
}

/** Whether an object already has a label of this class. A click can mean several sizes; any of them counts. */
export const isLabeled = (sizes, classId, labels) => sizes.some(size => labels.some(label =>
  label.class_id === classId && label.type !== "joint" && overlap(size.box, boundsOf(label)) > 0.9));

export function isInside(x, y, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i], b = points[j];
    if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function distanceToSide(x, y, a, b) {
  const length = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  const along = length && clamp(((x - a.x) * (b.x - a.x) + (y - a.y) * (b.y - a.y)) / length, 0, 1);
  return Math.hypot(x - a.x - along * (b.x - a.x), y - a.y - along * (b.y - a.y));
}

function touches(label, x, y, reach) {
  if (label.type === "joint") return Math.hypot(x - label.x, y - label.y) <= 2 * reach;
  if (isShape(label)) {
    const points = label.points || [];
    const closed = label.type === "polygon";
    return (closed && isInside(x, y, points)) || points.some((point, i) =>
      (closed || i > 0) && distanceToSide(x, y, points[(i || points.length) - 1], point) <= reach);
  }
  return x >= label.x - reach && x <= label.x + label.width + reach && y >= label.y - reach && y <= label.y + label.height + reach;
}

/** Which label is under the pointer. The smallest one wins, so one inside another can be reached. */
export function labelAt(labels, x, y, reach) {
  let best = -1, smallest = Infinity;
  labels.forEach((label, index) => {
    if (!touches(label, x, y, reach)) return;
    const { width, height } = boundsOf(label);
    const size = label.type === "joint" ? 0 : width * height;
    if (size <= smallest) [best, smallest] = [index, size];
  });
  return best;
}

/** The side or corner of a box under the pointer, such as "nw" or "e". A third of the box stays free to move it. */
export function handleAt(box, x, y, reach) {
  const side = (at, start, size, first, last) => {
    const inner = Math.min(reach, size / 3);
    if (at >= start - reach && at <= start + inner) return first;
    if (at >= start + size - inner && at <= start + size + reach) return last;
    return at > start && at < start + size ? "" : null;
  };
  const across = side(x, box.x, box.width, "w", "e"), down = side(y, box.y, box.height, "n", "s");
  return across === null || down === null ? null : down + across || null;
}

/** The corner of a polygon under the pointer, or -1. */
export function cornerAt(points, x, y, reach) {
  let best = -1, nearest = reach;
  points.forEach((point, index) => {
    const distance = Math.hypot(x - point.x, y - point.y);
    if (distance <= nearest) [best, nearest] = [index, distance];
  });
  return best;
}

/** The corners to show a handle on: a dense outline would disappear under all of them. */
export function spacedOut(points, distance) {
  const shown = [];
  for (const point of points) {
    const last = shown[shown.length - 1];
    if (!last || Math.hypot(point.x - last.x, point.y - last.y) >= distance) shown.push(point);
  }
  return shown;
}

/** The box with one side or corner moved by this much. It stays on the image and at least a pixel in size. */
export function resizeBox(box, handle, dx, dy, imageWidth, imageHeight) {
  const least = 1;
  let left = box.x, top = box.y, right = box.x + box.width, bottom = box.y + box.height;
  if (handle.includes("w")) left = clamp(left + dx, 0, right - least);
  if (handle.includes("e")) right = clamp(right + dx, left + least, imageWidth);
  if (handle.includes("n")) top = clamp(top + dy, 0, bottom - least);
  if (handle.includes("s")) bottom = clamp(bottom + dy, top + least, imageHeight);
  return { ...checked(box), x: left, y: top, width: right - left, height: bottom - top };
}

/** The label moved by this much, and no further than the edge of the image. */
export function moveLabel(label, dx, dy, imageWidth, imageHeight) {
  const { x, y, width, height } = label.type === "joint" ? { x: label.x, y: label.y, width: 0, height: 0 } : boundsOf(label);
  const right = clamp(x + dx, 0, Math.max(0, imageWidth - width)) - x;
  const down = clamp(y + dy, 0, Math.max(0, imageHeight - height)) - y;
  if (!isShape(label)) return { ...checked(label), x: x + right, y: y + down };
  return withPoints(checked(label), label.points.map(point => ({ x: point.x + right, y: point.y + down })));
}

export const moveCorner = (label, corner, x, y) =>
  withPoints(checked(label), label.points.map((point, index) => index === corner ? { x, y } : point));

export const FIT = { zoom: 1, x: 0, y: 0 };
const MAX_ZOOM = 30;

/** Shift the view, but never past the edge of the photo. */
export function panBy(view, dx, dy, stage) {
  const reach = size => (view.zoom - 1) * size / 2;
  return {
    zoom: view.zoom,
    x: clamp(view.x + dx, -reach(stage.width), reach(stage.width)),
    y: clamp(view.y + dy, -reach(stage.height), reach(stage.height)),
  };
}

/** Zoom while what is under the pointer stays there. `at` is measured from the middle of the stage. */
export function zoomAt(view, factor, at, stage) {
  const zoom = clamp(view.zoom * factor, 1, MAX_ZOOM);
  const by = zoom / view.zoom;
  return panBy({ zoom, x: at.x - by * (at.x - view.x), y: at.y - by * (at.y - view.y) }, 0, 0, stage);
}

/** Where the photo is on the stage, in screen pixels: its top left corner and the size of one of its pixels. */
export function placePhoto(view, photo, stage, margin = 16) {
  const fit = Math.min((stage.width - 2 * margin) / photo.width, (stage.height - 2 * margin) / photo.height);
  const size = Math.max(fit, 0.001) * view.zoom;
  return { size, left: (stage.width - photo.width * size) / 2 + view.x, top: (stage.height - photo.height * size) / 2 + view.y };
}

/** The part of a box that is on the image, or null if nothing of it is. The size never matters. */
export function fitBox(box, imageWidth, imageHeight) {
  const left = Math.max(0, box.x), top = Math.max(0, box.y);
  const width = Math.min(box.x + box.width, imageWidth) - left;
  const height = Math.min(box.y + box.height, imageHeight) - top;
  if (!(width > 0 && height > 0)) return null;
  const inside = left === box.x && top === box.y && box.x + box.width <= imageWidth && box.y + box.height <= imageHeight;
  return inside ? box : { ...box, x: left, y: top, width, height };
}

/** What to save: plain boxes cut to the image, everything else as it is. */
export const labelsToSave = (labels, type, width, height) => type === "classification" ? labels
  : labels.map(label => !label.type || label.type === "box" ? fitBox(label, width, height) : label).filter(Boolean);
