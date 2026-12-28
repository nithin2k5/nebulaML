// The rules for labels in the annotator, kept apart from the page so they can be tested.

const COLORS = ["#6366f1", "#f43f5e", "#10b981", "#f59e0b", "#8b5cf6", "#06b6d4", "#ec4899", "#84cc16", "#ef4444", "#3b82f6"]
  .map(stroke => {
    const [red, green, blue] = [1, 3, 5].map(at => parseInt(stroke.slice(at, at + 2), 16));
    return { stroke, fill: `rgba(${red},${green},${blue},0.35)` };
  });

/** A label without a usable class still gets a color, or it would take the whole page down. */
export const colorOfClass = classId => COLORS[Math.abs(Math.trunc(classId)) % COLORS.length] || COLORS[0];

/** Boxes from "Find by text": their class is the one with the typed name, or else the one chosen. */
export function labelsFromText(detections, text, classes, selected) {
  const named = classes.findIndex(name => name.toLowerCase() === text.trim().toLowerCase());
  const classId = named >= 0 ? named : selected;
  return detections.map(({ bbox, box_width, box_height }) => ({
    type: "box", x: bbox[0], y: bbox[1], width: box_width, height: box_height,
    class_id: classId, class_name: classes[classId], algo_version: "florence-2",
  }));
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
