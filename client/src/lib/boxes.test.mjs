import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FIT, checked, colorOfClass, cornerAt, fitBox, handleAt, labelAt, labelsFromServer, labelsFromText, labelsToSave,
  moveCorner, moveLabel, nextSuggestion, panBy, placePhoto, polygonLabel, resizeBox, spacedOut, withClass, withOutline, isLabeled, zoomAt,
} from "./boxes.js";

const found = [{ bbox: [50, 60, 250, 160], box_width: 200, box_height: 100, confidence: 0.8 }];

test("found objects are complete labels", () => {
  const [label] = labelsFromText(found, "red shirt", ["person", "bus"], 1);
  assert.deepEqual(label, { type: "box", x: 50, y: 60, width: 200, height: 100, class_id: 1, class_name: "bus", confidence: 0.8, suggested: true });
});

test("text that names a class picks that class", () => {
  assert.equal(labelsFromText(found, " Person ", ["person", "bus"], 1)[0].class_id, 0);
});

test("every class has a color, even a missing or broken one", () => {
  assert.equal(colorOfClass(0).fill, "rgba(99,102,241,0.35)");
  assert.equal(colorOfClass(12), colorOfClass(2));
  for (const broken of [undefined, null, NaN, -1, 1.5, "x"]) assert.match(colorOfClass(broken).stroke, /^#/);
});

test("small, thin and whole-image boxes are kept exactly as they are", () => {
  const boxes = [[10, 10, 60, 40], [5, 5, 3, 2], [0, 100, 3000, 4], [0, 0, 3000, 2000]]
    .map(([x, y, width, height]) => ({ type: "box", x, y, width, height, class_id: 0 }));
  const saved = labelsToSave(boxes, "detection", 3000, 2000);
  assert.deepEqual(saved, boxes);
  saved.forEach((box, index) => assert.equal(box, boxes[index]));
});

test("a box that sticks out is cut at the edge of the image", () => {
  const at = (x, y, width, height) => fitBox({ x, y, width, height, class_id: 2 }, 100, 80);
  assert.deepEqual(at(-10, 5, 30, 10), { x: 0, y: 5, width: 20, height: 10, class_id: 2 });
  assert.deepEqual(at(90, 70, 30, 30), { x: 90, y: 70, width: 10, height: 10, class_id: 2 });
  for (const gone of [[200, 5, 10, 10], [-20, 5, 10, 10], [5, 5, 0, 10], [undefined, 5, 10, 10]]) assert.equal(at(...gone), null);
});

test("other shapes and image labels are not touched", () => {
  const shapes = [{ type: "polygon", x: 0, y: 0, width: 1, height: 0 }, { type: "joint", x: 1, y: 1, width: 10, height: 10 }];
  assert.deepEqual(labelsToSave(shapes, "detection", 5, 5), shapes);
  const label = [{ x: 50, y: 50, width: 200, height: 50, class_id: 1 }];
  assert.equal(labelsToSave(label, "classification", 20, 20), label);
});

const box = (x, y, width, height, more) => ({ type: "box", x, y, width, height, class_id: 0, class_name: "person", ...more });

test("finding the same object again adds nothing", () => {
  const first = labelsFromText(found, "bus", ["person", "bus"], 0);
  assert.equal(labelsFromText(found, "bus", ["person", "bus"], 0, first).length, 0);
  assert.equal(labelsFromText(found, "person", ["person", "bus"], 0, first).length, 1);
});

test("a predicted image holds suggestions until a person changes them", () => {
  const stored = [box(0, 0, 10, 10), box(20, 20, 10, 10)];
  assert.equal(labelsFromServer(stored, "annotated"), stored);
  const labels = labelsFromServer(stored, "predicted");
  assert.ok(labels.every(label => label.suggested));
  for (const changed of [checked(labels[0]), withClass(labels[0], 1, ["a", "b"]), moveLabel(labels[0], 1, 1, 99, 99), resizeBox(labels[0], "e", 1, 0, 99, 99)])
    assert.ok(!("suggested" in changed));
  assert.deepEqual(checked(labels[0]), stored[0]);
});

test("suggestions are visited in turn", () => {
  const labels = [box(0, 0, 1, 1), box(0, 0, 1, 1, { suggested: true }), box(0, 0, 1, 1), box(0, 0, 1, 1, { suggested: true })];
  assert.deepEqual([nextSuggestion(labels), nextSuggestion(labels, 1), nextSuggestion(labels, 3)], [1, 3, 1]);
  assert.deepEqual([nextSuggestion([labels[1]], 0), nextSuggestion([labels[0]]), nextSuggestion([])], [0, -1, -1]);
});

test("the smallest label under the pointer is picked", () => {
  const labels = [box(40, 40, 10, 10), box(0, 0, 100, 100), polygonLabel([{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 0, y: 30 }], 1, ["a", "b"])];
  assert.equal(labelAt(labels, 45, 45, 3), 0);
  assert.equal(labelAt(labels, 80, 80, 3), 1);
  assert.equal(labelAt(labels, 8, 8, 3), 2);
  assert.equal(labelAt(labels, 28, 28, 3), 1); // in the polygon's frame, but not in its shape
  assert.equal(labelAt(labels, 150, 50, 3), -1);
});

test("sides and corners can be grabbed, and the middle still moves the box", () => {
  const at = (x, y, of = box(100, 100, 60, 60)) => handleAt(of, x, y, 8);
  assert.deepEqual([at(98, 97), at(130, 104), at(162, 130), at(155, 163), at(130, 130), at(80, 130)], ["nw", "n", "e", "se", null, null]);
  assert.equal(at(106, 106, box(100, 100, 12, 12)), null);
  assert.equal(cornerAt([{ x: 0, y: 0 }, { x: 9, y: 0 }], 7, 0, 8), 1);
});

test("resizing stays on the image and never turns a box inside out", () => {
  const start = box(10, 10, 20, 20);
  const { x, y, width, height } = resizeBox(start, "se", 15, -5, 100, 100);
  assert.deepEqual([x, y, width, height], [10, 10, 35, 15]);
  assert.deepEqual(resizeBox(start, "nw", -50, 99, 100, 100), { ...start, x: 0, y: 29, width: 30, height: 1 });
  assert.deepEqual(resizeBox(start, "e", 999, 40, 100, 100), { ...start, width: 90 });
});

test("moving stops at the edge and keeps the shape", () => {
  const { x, y, width } = moveLabel(box(10, 10, 20, 20), 500, -500, 100, 100);
  assert.deepEqual([x, y, width], [80, 0, 20]);
  const shape = moveLabel(polygonLabel([{ x: 10, y: 10 }, { x: 20, y: 10 }, { x: 10, y: 30 }], 0, ["a"]), -50, 5, 100, 100);
  assert.deepEqual(shape.points, [{ x: 0, y: 15 }, { x: 10, y: 15 }, { x: 0, y: 35 }]);
  assert.deepEqual([shape.x, shape.y, shape.width, shape.height], [0, 15, 10, 20]);
  assert.equal(moveCorner(shape, 1, 40, 15).width, 40);
});

test("zooming keeps the spot under the pointer, and the photo cannot be lost", () => {
  const stage = { width: 800, height: 600 }, photo = { width: 4000, height: 2000 };
  const spot = (view, at) => {
    const { size, left, top } = placePhoto(view, photo, stage);
    return [(at.x + stage.width / 2 - left) / size, (at.y + stage.height / 2 - top) / size];
  };
  const at = { x: 120, y: -60 };
  const near = zoomAt(FIT, 5, at, stage);
  spot(near, at).forEach((value, i) => assert.ok(Math.abs(value - spot(FIT, at)[i]) < 1e-6));
  assert.deepEqual(zoomAt(near, 0.001, at, stage), FIT);
  assert.equal(zoomAt(near, 1e9, at, stage).zoom, 30);
  const { left } = placePhoto(panBy(near, 1e9, 0, stage), photo, stage);
  assert.ok(left > 0 && left < stage.width / 2 + 100); // its left edge is in sight, not beyond the stage
});

test("handles on a dense outline are spaced out", () => {
  const points = Array.from({ length: 100 }, (_, x) => ({ x, y: 0 }));
  assert.deepEqual(spacedOut(points, 40).map(point => point.x), [0, 40, 80]);
  assert.deepEqual(spacedOut([], 40), []);
});

const outlined = { polygon: [{ x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 40 }], box: { x: 10, y: 10, width: 40, height: 30 }, algo_version: "m", area: 600, confidence: 0.9 };

test("an outline becomes a polygon or the box around it, and keeps what the label had", () => {
  const label = { class_id: 2, class_name: "car", text: "AB12" };
  const shape = withOutline(label, outlined, "polygon");
  assert.equal(shape.type, "polygon");
  assert.equal(shape.points.length, 3);
  assert.equal(shape.text, "AB12");
  const box = withOutline(shape, outlined, "box");
  assert.deepEqual([box.type, box.points, box.x, box.y, box.width, box.height], ["box", undefined, 10, 10, 40, 30]);
  assert.equal(box.ai_metadata.confidence, 0.9);
});

test("text gets a box, also where an outline was asked for", () => {
  const label = withOutline({ class_id: 0 }, { ...outlined, shape: "box", confidence: null }, "polygon");
  assert.deepEqual([label.type, label.points, label.x, label.width], ["box", undefined, 10, 40]);
});

test("an object is labeled when any of its sizes has a label of the class", () => {
  const whole = { box: { x: 0, y: 0, width: 200, height: 100 } };
  const labels = [{ type: "box", x: 0, y: 1, width: 200, height: 99, class_id: 1 }];
  assert.equal(isLabeled([outlined, whole], 1, labels), true);
  assert.equal(isLabeled([outlined], 1, labels), false);
  assert.equal(isLabeled([outlined, whole], 0, labels), false);
});
