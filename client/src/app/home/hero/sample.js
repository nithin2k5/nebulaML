// Turns the falcon engraving into data: a point cloud with depth, a part label
// for every point, tracked corners, and extents for the live detection boxes.
// Nothing here touches WebGL, so the static fallback uses the same results.

export const WIDTH = 1536;
export const HEIGHT = 1024;
export const DISTANCE = 2600; // camera distance, in image pixels
export const PARTS = ["head", "near wing", "far wing", "body", "talons", "tail"];

const ellipse = (x, y, cx, cy, rx, ry) => 1 - ((x - cx) / rx) ** 2 - ((y - cy) / ry) ** 2;
const dome = (...args) => Math.sqrt(Math.max(0, ellipse(...args)));

// Depth in image pixels, positive towards the viewer. The wings lie in separate
// planes with feather relief; head and chest are rounded volumes.
export function depthAt(x, y) {
  const head = dome(x, y, 296, 590, 182, 154);
  const chest = dome(x, y, 447, 654, 263, 211);
  const span = Math.min(1, Math.hypot(x - 490, y - 520) / 1080);
  const feather = Math.cos(Math.atan2(y - 550, x - 460) * 86) * span * 8;
  const part = partAt(x, y);
  // Every part meets the body at depth 26, so no seam opens when the cloud turns.
  const base = part === 1 ? 26 + 124 * Math.sin(span * 3.8) + feather
    : part === 5 ? 26 - span * 300 + feather
    : part === 2 ? 26 - Math.min(1, Math.max(0, (490 - y) / 400)) ** .8 * 430 + feather : 26;
  return Math.max(base, 26 + head * 250, 26 + chest * 195);
}

export function partAt(x, y) {
  if (x < 500 && y < 474 + Math.max(0, 200 - x) * .4) return 2;
  if (ellipse(x, y, 285, 582, 156, 122) > 0 || (x < 226 && y > 560 && y < 694)) return 0;
  const root = 482 + (x - 450) * .72;
  if (x > 450 && y < Math.min(root, 700)) return 1;
  const thigh = 752 - 46 * Math.max(0, 1 - ((x - 535) / 92) ** 2);
  if (y > thigh && x < 652 - Math.abs(y - 740) * .5 && y < 1010 - Math.max(0, x - 480) * .8) return 4;
  if (x > 590 && y > 690 + Math.max(0, 760 - x) * .55) return 5;
  if (y > 880) return 5;
  return 3;
}

// Move a point along its viewing ray to depth z. Seen head-on, the cloud then
// matches the engraving exactly; any rotation reveals the depth.
export function lift(x, y, z) {
  const scale = (DISTANCE - z) / DISTANCE;
  return [(x - WIDTH / 2) * scale, (HEIGHT / 2 - y) * scale, z];
}

const pause = () => new Promise(resolve => setTimeout(resolve));

function generator(seed) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}

// Harris corner response on a reduced greyscale copy, with non-maximum suppression.
function corners(pixels, w, h, limit) {
  const step = 3, gw = Math.floor(w / step), gh = Math.floor(h / step);
  const grey = new Float32Array(gw * gh);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) grey[y * gw + x] = pixels[(y * step * w + x * step) * 4] / 255;
  const xx = new Float32Array(gw * gh), yy = new Float32Array(gw * gh), xy = new Float32Array(gw * gh);
  for (let y = 1; y < gh - 1; y++) for (let x = 1; x < gw - 1; x++) {
    const i = y * gw + x, dx = grey[i + 1] - grey[i - 1], dy = grey[i + gw] - grey[i - gw];
    xx[i] = dx * dx; yy[i] = dy * dy; xy[i] = dx * dy;
  }
  const found = [];
  for (let y = 4; y < gh - 4; y += 2) for (let x = 4; x < gw - 4; x += 2) {
    let a = 0, b = 0, c = 0;
    for (let v = -2; v <= 2; v++) for (let u = -2; u <= 2; u++) {
      const i = (y + v) * gw + x + u;
      a += xx[i]; b += yy[i]; c += xy[i];
    }
    const response = a * b - c * c - .05 * (a + b) ** 2;
    if (response > .02) found.push([x * step * WIDTH / w, y * step * HEIGHT / h, response]);
  }
  found.sort((p, q) => q[2] - p[2]);
  const kept = [];
  for (const p of found) {
    if (kept.length === limit) break;
    if (kept.every(k => Math.hypot(k[0] - p[0], k[1] - p[1]) > 44)) kept.push(p);
  }
  return kept.map(([x, y]) => ({ x, y, p: lift(x, y, depthAt(x, y)) }));
}

export async function sampleFalcon(image, budget) {
  const w = 1152, h = 768;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, w, h);
  const pixels = ctx.getImageData(0, 0, w, h).data;
  await pause();

  const positions = new Float32Array(budget * 3);
  const traits = new Float32Array(budget * 3); // ink, seed, part
  const extents = PARTS.map(() => []);
  const random = generator(913);
  let n = 0, started = performance.now();
  for (let attempt = 0; attempt < budget * 7 && n < budget; attempt++) {
    // Yield often enough that building the cloud never blocks input.
    if (attempt % 2048 === 0 && performance.now() - started > 8) {
      await pause();
      started = performance.now();
    }
    const u = random(), v = random();
    const ink = 1 - pixels[(Math.floor(v * h) * w + Math.floor(u * w)) * 4] / 255;
    if (ink < .095 || ink + .13 < random()) continue;
    const x = u * WIDTH, y = v * HEIGHT;
    if (x > 1125 && y > 690) continue; // stray specks behind the view controls
    const part = partAt(x + (random() - .5) * 9, y + (random() - .5) * 9);
    const point = lift(x, y, depthAt(x, y) + (random() - .5) * 18);
    positions.set(point, n * 3);
    traits.set([ink, random(), part], n * 3);
    if (ink > .4 && n % 7 === 0 && extents[part].length < 420) extents[part].push(point);
    n++;
  }
  if (!n) throw new Error("No point samples");
  await pause();
  return { count: n, positions: positions.subarray(0, n * 3), traits: traits.subarray(0, n * 3), extents, corners: corners(pixels, w, h, 150) };
}
