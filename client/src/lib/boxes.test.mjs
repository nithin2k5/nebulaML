import assert from "node:assert/strict";
import { test } from "node:test";
import { colorOfClass, fitBox, labelsFromText, labelsToSave } from "./boxes.js";

const found = [{ bbox: [50, 60, 250, 160], box_width: 200, box_height: 100 }];

test("found objects are complete labels", () => {
  const [label] = labelsFromText(found, "red shirt", ["person", "bus"], 1);
  assert.deepEqual(label, { type: "box", x: 50, y: 60, width: 200, height: 100, class_id: 1, class_name: "bus", algo_version: "florence-2" });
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
