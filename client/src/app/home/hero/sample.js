// Turns the street scene into data: a point cloud with depth, the object each
// point belongs to, tracked corners, and extents for the live detection boxes.
// Depth and objects come from street-map.webp, rendered with the picture itself:
// red is the distance (0 where nothing was hit), green the object.
// Nothing here touches WebGL, so the static fallback uses the same results.

export const WIDTH = 1536;
export const HEIGHT = 1024;
export const DISTANCE = 2600; // camera distance, in image pixels
export const OBJECTS = ["car", "cyclist", "person", "traffic light", "tree", "road"];
const [ROAD, FAR, STEP] = [5, -1700, 9]; // how the map encodes them

// Move a point along its viewing ray to depth z. Seen head-on, the cloud then
// matches the picture exactly; any rotation reveals the depth.
export function lift(x, y, z) {
  const scale = (DISTANCE - z) / DISTANCE;
  return [(x - WIDTH / 2) * scale, (HEIGHT / 2 - y) * scale, z];
}

const pause = () => new Promise(resolve => setTimeout(resolve));

function generator(seed) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}

// Harris corner response on a reduced greyscale copy, with non-maximum suppression.
function corners(pixels, w, h, limit, map) {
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
    // The grain of the road has corners too, but none that could be tracked.
    if (map.objectAt(p[0], p[1]) !== ROAD && kept.every(k => Math.hypot(k[0] - p[0], k[1] - p[1]) > 26)) kept.push(p);
  }
  return kept.map(([x, y]) => ({ x, y, p: lift(x, y, map.depthAt(x, y)) }));
}

function read(image, w, h) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h).data;
}

async function loadMap() {
  const image = new Image();
  image.src = "/street-map.webp";
  await image.decode();
  const w = image.naturalWidth, h = image.naturalHeight, pixels = read(image, w, h);
  const at = (x, y) => 4 * (Math.min(h - 1, Math.max(0, Math.floor(y / HEIGHT * h))) * w + Math.min(w - 1, Math.max(0, Math.floor(x / WIDTH * w))));
  return {
    seen: (x, y) => pixels[at(x, y)] > 0,
    depthAt: (x, y) => FAR + pixels[at(x, y)] * STEP, // positive towards the viewer
    objectAt: (x, y) => Math.round(pixels[at(x, y) + 1] / 40),
  };
}

export async function sampleStreet(image, budget) {
  const w = 1152, h = 768;
  const map = await loadMap();
  const pixels = read(image, w, h);
  await pause();

  const positions = new Float32Array(budget * 3);
  const traits = new Float32Array(budget * 3); // ink, seed, object
  const extents = OBJECTS.map(() => []);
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
    const x = u * WIDTH, y = v * HEIGHT;
    const part = map.objectAt(x, y), road = part === ROAD;
    // The scan rings on the road are faint, so they get more than their share.
    if (ink < (road ? .03 : .095) || (road ? ink * 2.4 : ink + .13) < random() || !map.seen(x, y)) continue;
    if (x > 1125 && y > 690) continue; // keeps the view controls clear
    const point = lift(x, y, map.depthAt(x, y) + (random() - .5) * 10);
    positions.set(point, n * 3);
    traits.set([road ? Math.min(1, ink + .25) : ink, random(), part], n * 3);
    if (n % (part === 0 ? 40 : 7) === 0 && extents[part].length < 700) extents[part].push(point);
    n++;
  }
  if (!n) throw new Error("No point samples");
  await pause();
  return { count: n, positions: positions.subarray(0, n * 3), traits: traits.subarray(0, n * 3), extents, depthAt: map.depthAt, seen: map.seen, corners: corners(pixels, w, h, 150, map) };
}
