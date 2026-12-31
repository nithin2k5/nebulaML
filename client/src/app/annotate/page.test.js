import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import AnnotatePage from "./page";

// The real page, in front of a server that remembers what it was sent.

const { auth, router, said } = vi.hoisted(() => ({
  auth: { token: "token", user: { id: 1 }, loading: false, hasPermission: () => true },
  router: { push: () => {}, replace: () => {} },
  said: [],
}));
vi.mock("next/navigation", () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams("dataset=d1") }));
vi.mock("@/context/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("sonner", () => {
  const say = message => { said.push(message); };
  return { toast: Object.assign(say, { success: say, error: say, info: say, warning: say, loading: say, dismiss: () => {} }) };
});

const copy = value => JSON.parse(JSON.stringify(value));
const box = (x, y, width = 100, height = 50, more) => ({ type: "box", x, y, width, height, class_id: 0, class_name: "person", ...more });

let server;
function startServer(images) {
  server = {
    images: images.map(({ boxes = [], status = "unlabeled" }, i) => ({ id: `i${i + 1}`, filename: `${i + 1}.jpg`, status, boxes })),
    saves: [],
    failing: null,     // "save" or "load"
    held: null,        // answers that wait for release()
    of: id => server.images.find(image => image.id === id),
    hold: () => { server.held = []; },
    release: () => { server.held.splice(0).forEach(answer => answer()); server.held = null; },
  };
  const answer = (data, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => copy(data) });
  vi.stubGlobal("fetch", async (url, { body } = {}) => {
    const path = new URL(url).pathname.replace("/api/annotations/", "");
    if (path === "datasets/d1") {
      return answer({ id: "d1", name: "Street", classes: ["person", "car"], images: server.images.map(({ boxes, ...image }) => image) });
    }
    if (path === "datasets/d1/progress") return answer({ annotated_images: 0, total_images: server.images.length });
    if (path.startsWith("annotations/d1/")) {
      const { boxes, status } = server.of(path.split("/").pop());
      const reply = answer({ boxes, status }, server.failing !== "load");
      if (server.held) await new Promise(resolve => server.held.push(resolve));
      return reply;
    }
    if (path === "save") {
      const sent = JSON.parse(body);
      const ok = server.failing !== "save";
      if (server.held) await new Promise(resolve => server.held.push(resolve));
      if (!ok) return answer({}, false);
      server.saves.push(sent);
      Object.assign(server.of(sent.image_id), { boxes: sent.boxes, status: sent.status });
      return answer({ success: true });
    }
    if (path === "/api/smart/prepare") return answer({ ready: true });
    if (path === "/api/smart/segment") {
      if (server.held) await new Promise(resolve => server.held.push(resolve));
      const [x, y, width, height] = [600, 100, 100, 100];
      const polygon = [[x, y], [x + width, y], [x + width, y + height], [x, y + height]].map(([x, y]) => ({ x, y }));
      return answer({ sizes: [{ polygon, box: { x, y, width, height } }], size: 0 });
    }
    throw new Error(`The page asked for something this server does not know: ${url}`);
  });
}

/** Let this much time pass, in small steps: React only draws between them, as it would in a browser. */
async function pass(ms = 60) {
  for (let gone = 0; gone < ms; gone += 20) await act(() => vi.advanceTimersByTimeAsync(20));
}
const AUTOSAVE = 1100;

async function open(...images) {
  startServer(images);
  render(<AnnotatePage />);
  await pass();
}

// The stage is 32 pixels larger than the photo, so a pixel of the photo is a pixel of the screen, 16 further in.
const PHOTO = { width: 968, height: 668 };
const pointer = (type, x, y) =>
  fireEvent[type](screen.getByLabelText(/^Photo /), { clientX: x + 16, clientY: y + 16, isPrimary: true, pointerId: 1, button: 0 });

async function drag(x1, y1, x2, y2, steps = 4) {
  pointer("pointerDown", x1, y1);
  for (let i = 1; i <= steps; i++) pointer("pointerMove", x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps);
  pointer("pointerUp", x2, y2);
  await pass();
}
const press = async (key, more) => { fireEvent.keyDown(document.body, { key, ...more }); await pass(); };
const undo = () => press("z", { ctrlKey: true });
const redo = () => press("z", { ctrlKey: true, shiftKey: true });
const button = name => screen.getByRole("button", { name });
const click = async name => { fireEvent.click(button(name)); await pass(); };

/** The labels in the list, such as "person 100 × 50", with a "?" after one that nobody has checked. */
const labels = () => screen.queryAllByRole("button", { name: /^Select .+ label \d+$/ }).map(select => {
  const row = select.closest("li"), chosen = within(row).getByRole("combobox");
  const size = row.textContent.match(/\d+ × \d+|\d+%/)[0];
  return `${chosen.selectedOptions[0].textContent} ${size}${within(row).queryByRole("button", { name: "Accept" }) ? "?" : ""}`;
});
const photo = () => screen.getByLabelText(/^Photo /).getAttribute("aria-label").replace("Photo ", "");
const stored = id => server.of(id).boxes.map(({ x, y, width, height }) => [x, y, width, height]);

beforeEach(() => {
  vi.useFakeTimers();
  said.length = 0;
  // What jsdom leaves out: the size of things, and drawing.
  const size = (type, values) => Object.entries(values).forEach(([name, value]) => vi.spyOn(type.prototype, name, "get").mockReturnValue(value));
  size(HTMLImageElement, { naturalWidth: PHOTO.width, naturalHeight: PHOTO.height, complete: true });
  size(Element, { clientWidth: PHOTO.width + 32, clientHeight: PHOTO.height + 32 });
  const pen = new Proxy({}, { get: (set, name) => set[name] ?? (() => ({ width: 40 })), set: (set, name, value) => { set[name] = value; return true; } });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(pen);
  Element.prototype.setPointerCapture = Element.prototype.scrollTo = () => {};
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("PointerEvent", class extends MouseEvent {
    constructor(type, { isPrimary, pointerId, ...rest }) { Object.assign(super(type, rest), { isPrimary, pointerId }); }
  });
  vi.spyOn(console, "error");
});

afterEach(() => {
  const errors = console.error.mock.calls.map(String);
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  expect(errors).toEqual([]);
});

// Saving

test("a drawn box is saved by itself, once, for the image it was drawn on", async () => {
  await open({}, {});
  await drag(100, 80, 300, 200);
  expect(labels()).toEqual(["person 200 × 120"]);
  expect(server.saves).toEqual([]);
  await pass(AUTOSAVE);
  await pass(10 * AUTOSAVE);
  expect(server.saves).toHaveLength(1);
  expect(server.saves[0]).toMatchObject({
    dataset_id: "d1", image_id: "i1", image_name: "1.jpg", ...PHOTO, status: "annotated", annotation_type: "detection",
    boxes: [{ type: "box", x: 100, y: 80, width: 200, height: 120, class_id: 0, class_name: "person" }],
  });
  expect(screen.getByText("Saved")).toBeTruthy();
});

test("looking at images saves nothing", async () => {
  await open({ boxes: [box(10, 10)], status: "annotated" }, { boxes: [box(10, 10)], status: "predicted" }, { status: "reviewed" });
  for (const file of ["1.jpg", "2.jpg", "3.jpg"]) {
    expect(photo()).toBe(file);
    await pass(3 * AUTOSAVE);
    await press("ArrowRight");
  }
  expect(server.saves).toEqual([]);
});

test("moving on at once saves first, and each label stays with its image", async () => {
  await open({}, { boxes: [box(5, 5)], status: "annotated" });
  await drag(100, 80, 300, 200);
  await press("ArrowRight");
  expect(photo()).toBe("2.jpg");
  expect(labels()).toEqual(["person 100 × 50"]);
  await drag(400, 300, 450, 340);
  await press("ArrowLeft");
  expect(labels()).toEqual(["person 200 × 120"]);
  expect([stored("i1"), stored("i2")]).toEqual([[[100, 80, 200, 120]], [[5, 5, 100, 50], [400, 300, 50, 40]]]);
});

test("a change made while a save is under way is saved too", async () => {
  await open({});
  await drag(100, 80, 300, 200);
  server.hold();
  await pass(AUTOSAVE);
  expect(screen.getByText("Saving…")).toBeTruthy();
  await drag(400, 300, 450, 340);
  server.release();
  await pass(AUTOSAVE);
  expect(stored("i1")).toEqual([[100, 80, 200, 120], [400, 300, 50, 40]]);
});

test("a failed save keeps the image open until it worked", async () => {
  await open({}, {});
  server.failing = "save";
  await drag(100, 80, 300, 200);
  await pass(AUTOSAVE);
  await press("ArrowRight");
  expect(photo()).toBe("1.jpg");
  expect(labels()).toEqual(["person 200 × 120"]);
  expect(said).toContain("The last change is not saved yet. Retry saving first.");

  server.failing = null;
  await click("Retry save");
  expect(stored("i1")).toEqual([[100, 80, 200, 120]]);
  await press("ArrowRight");
  expect(photo()).toBe("2.jpg");
});

test("labels that could not be loaded are never overwritten", async () => {
  startServer([{ boxes: [box(10, 10)], status: "annotated" }]);
  server.failing = "load";
  render(<AnnotatePage />);
  await pass();
  await drag(100, 80, 300, 200);
  await press("s");
  await press("a");
  await pass(AUTOSAVE);
  expect(server.saves).toEqual([]);

  server.failing = null;
  await click("Retry loading");
  expect(labels()).toEqual(["person 100 × 50"]);
});

test("nothing can be drawn or saved before the stored labels arrive", async () => {
  await open({}, { boxes: [box(10, 10)], status: "annotated" });
  server.hold();
  await press("ArrowRight");
  await drag(100, 80, 300, 200);
  await press("a");
  await press("s");
  await pass(AUTOSAVE);
  server.release();
  await pass(AUTOSAVE);
  expect(labels()).toEqual(["person 100 × 50"]);
  expect(server.saves).toEqual([]);
});

test("labels that arrive after their image was left do not show on the next one", async () => {
  await open({}, { boxes: [box(10, 10, 11, 11)], status: "annotated" }, { boxes: [box(10, 10, 33, 33)], status: "annotated" });
  server.hold();
  await press("ArrowRight");
  await press("ArrowRight");
  expect(photo()).toBe("3.jpg");
  const [second, third] = server.held;
  third();
  await pass();
  second();
  await pass(AUTOSAVE);
  expect(labels()).toEqual(["person 33 × 33"]);
  expect(server.saves).toEqual([]);
});

test("an image without its last label counts as unlabeled, but an approved empty one stays approved", async () => {
  await open({ boxes: [box(10, 10)], status: "annotated" }, {});
  await press("Delete");
  await pass(AUTOSAVE);
  expect(server.of("i1")).toMatchObject({ boxes: [], status: "unlabeled" });

  await press("a");
  await press("ArrowLeft");
  expect(server.of("i1").status).toBe("reviewed");
  await press("s");
  expect(server.of("i1").status).toBe("reviewed");
});

// Undo

test("changes are undone and redone one by one, and the result is saved", async () => {
  await open({ boxes: [box(10, 10)], status: "annotated" });
  await drag(100, 80, 300, 200);
  await press("v");
  await drag(200, 140, 210, 150);   // moves the new box
  await press("2");                 // and makes it a car
  expect(labels()).toEqual(["person 100 × 50", "car 200 × 120"]);
  await undo();
  expect(labels()).toEqual(["person 100 × 50", "person 200 × 120"]);
  await undo();
  await pass(AUTOSAVE);
  expect(stored("i1")).toEqual([[10, 10, 100, 50], [100, 80, 200, 120]]);
  await undo();
  expect(labels()).toEqual(["person 100 × 50"]);
  expect(button("Undo").disabled).toBe(true);

  for (let i = 0; i < 3; i++) await redo();
  expect(button("Redo").disabled).toBe(true);
  await pass(AUTOSAVE);
  expect(stored("i1")).toEqual([[10, 10, 100, 50], [110, 90, 200, 120]]);
  expect(server.of("i1").boxes[1].class_name).toBe("car");
});

test("a new change after an undo leaves nothing to redo", async () => {
  await open({});
  await drag(100, 80, 300, 200);
  await undo();
  await drag(400, 300, 450, 340);
  expect(button("Redo").disabled).toBe(true);
  await redo();
  expect(labels()).toEqual(["person 50 × 40"]);
});

test("a deleted label and a cleared image come back", async () => {
  await open({ boxes: [box(10, 10, 11, 11), box(200, 200, 22, 22)], status: "annotated" });
  await click("Delete person label 1");
  expect(labels()).toEqual(["person 22 × 22"]);
  await undo();
  await click("Clear this image");
  expect(labels()).toEqual([]);
  await undo();
  expect(labels()).toEqual(["person 11 × 11", "person 22 × 22"]);
});

test("a long drag and a typed word are one step each", async () => {
  await open({ boxes: [box(100, 100)], status: "annotated" });
  await press("v");
  await drag(150, 125, 350, 325, 25);
  const field = () => screen.getByLabelText("Text written in person box");
  fireEvent.focus(field());
  for (const text of ["A", "AB", "AB1"]) fireEvent.change(field(), { target: { value: text } });
  await undo();
  expect(field().value).toBe("");
  await undo();
  expect(button("Undo").disabled).toBe(true);
  await pass(AUTOSAVE);
  expect(server.saves).toEqual([]); // it is as it was stored
});

test("undo takes back the last corner of a shape being drawn, not a label", async () => {
  await open({ boxes: [box(10, 10)], status: "annotated" });
  await press("p");
  for (const [x, y] of [[300, 300], [400, 300], [400, 400], [900, 600]]) await drag(x, y, x, y);
  await undo();
  await press("Enter");
  await pass(AUTOSAVE);
  expect(server.of("i1").boxes[1].points).toEqual([{ x: 300, y: 300 }, { x: 400, y: 300 }, { x: 400, y: 400 }]);
  expect(labels()).toHaveLength(2);
});

test("undo never reaches into another image", async () => {
  await open({}, { boxes: [box(5, 5)], status: "annotated" });
  await drag(100, 80, 300, 200);
  await press("ArrowRight");
  expect(button("Undo").disabled).toBe(true);
  await undo();
  expect(labels()).toEqual(["person 100 × 50"]);
});

// Suggestions

const suggested = () => ({ boxes: [box(10, 10, 11, 11), box(200, 200, 22, 22), box(400, 400, 33, 33)], status: "predicted" });

test("suggestions are accepted and rejected one by one, and the rest stay suggestions", async () => {
  await open(suggested(), {});
  expect(labels()).toEqual(["person 11 × 11?", "person 22 × 22?", "person 33 × 33?"]);
  await press("n");
  await press("Enter");
  await press("Delete");
  expect(labels()).toEqual(["person 11 × 11", "person 33 × 33?"]);
  expect(screen.getByText("1 to check")).toBeTruthy();
  await press("ArrowRight");
  expect(server.of("i1").status).toBe("annotated");
  await press("ArrowLeft");
  expect(labels()).toEqual(["person 11 × 11", "person 33 × 33?"]);
});

test("suggestions can be checked with the keyboard alone", async () => {
  await open(suggested());
  for (const key of ["n", "Enter", "Delete", "Enter"]) await press(key);
  expect(labels()).toEqual(["person 11 × 11", "person 33 × 33"]);
});

test("an accepted or rejected suggestion can be undone", async () => {
  await open(suggested());
  await press("n");
  await press("Enter");
  await press("Delete");
  await undo();
  await undo();
  expect(labels()).toEqual(["person 11 × 11?", "person 22 × 22?", "person 33 × 33?"]);
  await click("Accept all");
  expect(labels()).toEqual(["person 11 × 11", "person 22 × 22", "person 33 × 33"]);
  await undo();
  expect(screen.getByText("3 to check")).toBeTruthy();
});

test("changing a suggestion accepts it", async () => {
  await open(suggested());
  await press("n");
  await press("2");
  expect(labels()).toEqual(["car 11 × 11", "person 22 × 22?", "person 33 × 33?"]);
});

test("approving accepts what is left, saves it as reviewed and opens the next image", async () => {
  await open(suggested(), suggested());
  await press("a");
  expect(server.of("i1").status).toBe("reviewed");
  expect(server.of("i1").boxes.some(label => label.suggested)).toBe(false);
  expect(photo()).toBe("2.jpg");
  expect(screen.getByText("3 to check")).toBeTruthy();
  await pass(3 * AUTOSAVE);
  expect(server.saves).toHaveLength(1);
});

test("an approval that could not be saved stays open, and retrying still approves", async () => {
  await open(suggested(), {});
  server.failing = "save";
  await press("a");
  expect(photo()).toBe("1.jpg");
  expect(server.of("i1").status).toBe("predicted");
  server.failing = null;
  await click("Retry save");
  expect(server.of("i1").status).toBe("reviewed");
});

test.each([["a", "shift"], ["a", "pop"], ["s", "shift"], ["s", "pop"]])("A and at once %s does not approve the next image unseen (answers: %s)", async (key, take) => {
  await open(suggested(), suggested(), {});
  server.hold();
  await press("a");
  await press(key);
  while (server.held.length) {
    server.held[take]()();
    await pass();
  }
  server.held = null;
  await pass(3 * AUTOSAVE);
  expect(server.of("i1").status).toBe("reviewed");
  expect(server.of("i2")).toMatchObject({ status: "predicted", boxes: suggested().boxes });
  expect(photo()).toBe("2.jpg");
  expect(screen.getByText("3 to check")).toBeTruthy();
});

test.each([
  ["drawn", "b", async () => { await drag(600, 100, 700, 200); server.release(); }],
  ["half drawn", "b", async () => {
    pointer("pointerDown", 600, 100);
    server.release();
    await pass();
    pointer("pointerMove", 700, 200);
    pointer("pointerUp", 700, 200);
  }],
  ["clicked with Smart select", "w", async () => {
    await drag(650, 150, 650, 150);
    server.held.shift()(); // the approval is saved before the outline is found
    await pass();
    server.release();
  }],
])("a label %s while an approval is being saved is not lost", async (_, tool, label) => {
  await open(suggested(), {});
  server.hold();
  await press("a");
  await press(tool);
  await label();
  await pass(3 * AUTOSAVE);
  expect(stored("i1")).toContainEqual([600, 100, 100, 100]);
  expect(server.of("i1").status).toBe("reviewed");
  expect(photo()).toBe("1.jpg");
  await press("a");
  expect(photo()).toBe("2.jpg");
});

test("approving also goes on when a box had to be cut at the edge of the photo", async () => {
  await open({ boxes: [box(900, 10)], status: "predicted" }, {});
  await press("a");
  expect(stored("i1")).toEqual([[900, 10, 68, 50]]);
  expect(photo()).toBe("2.jpg");
});

test("pressing A again during an approval changes nothing", async () => {
  await open(suggested(), suggested());
  server.hold();
  for (let i = 0; i < 3; i++) await press("a");
  server.release();
  await pass(3 * AUTOSAVE);
  expect(server.saves).toHaveLength(1);
  expect(said).toEqual([]);
});

test("a save that fails after its image was left does not stop the next one from saving", async () => {
  await open(suggested(), {});
  server.hold();
  await press("a");
  await press("s");
  server.failing = "save";
  server.held.shift()(); // approved, and the second save is on its way
  await pass();
  server.held.pop()();   // the next image is loaded
  await pass();
  server.release();      // the second save fails
  await pass();
  server.failing = null;
  expect(photo()).toBe("2.jpg");
  await drag(100, 80, 300, 200);
  await pass(AUTOSAVE);
  expect(stored("i2")).toEqual([[100, 80, 200, 120]]);
});
