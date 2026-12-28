import assert from "node:assert/strict";
import { test } from "node:test";
import { colorOfClass, labelsFromText } from "./boxes.js";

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
