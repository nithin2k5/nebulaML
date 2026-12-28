// The sample photos in /public/samples and their labels. Every photo is 3:2 and its labels use
// a 1536 × 1024 pixel frame. Boxes are [x, y, width, height]. Sources: /public/samples/SOURCES.md.
export const FRAME = [1536, 1024];
export const FULL = [0, 0, ...FRAME];

const box = (cls, x, y, w, h, extra) => ({ cls, box: [x, y, w, h], ...extra });

/* Street taxis: the dataset that the product story follows. */
export const CLASSES = ["Taxi", "Car", "Person"];

// How many labels of each class a photo has.
export const taxis = [
  { name: "barcelona", split: "train", counts: [8, 2, 22] },
  { name: "broadway", split: "train", counts: [5, 2, 4] },
  { name: "san-francisco", split: "val", counts: [1, 11, 1] },
  { name: "london", split: "train", counts: [3, 0, 1] },
  { name: "brooklyn", split: "train", counts: [1, 0, 0] },
  { name: "bangkok", split: "train", counts: [1, 0, 0] },
  { name: "regent-street", split: "val", counts: [0, 2, 24] },
  { name: "toronto", split: "train", counts: [11, 0, 2] },
  { name: "hong-kong", split: "test", counts: [2, 4, 5] },
];

export const broadway = [
  box(0, 28, 657, 422, 366, { mask: "M370 749L356 740L335 736L326 730L311 737L295 735L284 700L272 676L259 666L239 661L218 664L206 686L206 709L198 713L196 724L189 732L132 732L102 747L72 782L72 788L64 794L53 811L38 843L37 898L25 946L40 1023L90 1023L98 997L128 995L134 990L149 990L158 995L259 992L266 995L266 1005L279 1005L292 997L300 997L302 1004L307 1005L313 994L339 996L347 1001L347 1016L362 1018L364 1023L383 1023L390 988L410 973L422 972L430 956L434 937L441 932L443 888L438 868L419 841L416 825L406 810L400 792Z" }),
  box(0, 436, 711, 658, 312),
  box(0, 843, 652, 293, 371),
  box(0, 1283, 690, 252, 184),
  box(0, 1201, 723, 106, 94),
  box(1, 282, 673, 317, 173),
  box(1, 602, 698, 92, 47),
  box(2, 1136, 695, 69, 117),
  box(2, 1109, 679, 39, 66),
  box(2, 127, 682, 32, 50),
  box(2, 1, 716, 15, 209),
];

export const sanFrancisco = [
  box(0, 651, 694, 242, 308),
  box(1, 453, 681, 171, 139), // yellow, but not a taxi
  box(1, 540, 631, 121, 106),
  box(1, 1123, 679, 210, 129),
  box(1, 1011, 597, 137, 100),
  box(1, 979, 591, 78, 67),
  box(1, 950, 580, 74, 53),
  box(1, 907, 558, 53, 39),
  box(1, 649, 565, 64, 57),
  box(1, 891, 543, 55, 44),
  box(1, 696, 539, 43, 32),
  box(1, 766, 528, 34, 29),
  box(2, 829, 522, 14, 23),
];

// What a detector might return for it: the yellow car is taken for a taxi, two
// parked scooters for a car, and two cars are missed.
export const sanFranciscoFound = [
  box(0, 648, 690, 248, 314, { score: 0.96 }),
  box(1, 1126, 677, 205, 133, { score: 0.93 }),
  box(1, 1014, 599, 133, 97, { score: 0.9 }),
  box(1, 543, 628, 117, 109, { score: 0.88 }),
  box(1, 952, 578, 71, 56, { score: 0.84 }),
  box(1, 650, 567, 62, 54, { score: 0.82 }),
  box(1, 908, 559, 51, 37, { score: 0.79 }),
  box(1, 697, 540, 41, 31, { score: 0.71 }),
  box(1, 892, 544, 53, 42, { score: 0.66 }),
  box(2, 829, 521, 14, 24, { score: 0.62 }),
  box(0, 455, 683, 167, 135, { score: 0.58 }),
  box(1, 614, 606, 65, 49, { score: 0.44 }),
];

const hongKong = [
  box(0, 108, 666, 651, 357, { score: 0.94 }),
  box(1, 712, 664, 106, 89, { score: 0.92 }),
  box(0, 965, 680, 74, 61, { score: 0.9 }),
  box(1, 834, 668, 69, 62, { score: 0.89 }),
  box(1, 807, 683, 40, 62, { score: 0.85 }),
  box(1, 1208, 657, 104, 171, { score: 0.82 }),
  box(2, 1142, 675, 28, 84, { score: 0.76 }),
];

/* A flock of sheep: the photo in the API example. */
const flock = [
  box(0, 946, 368, 220, 331, { score: 0.96 }),
  box(0, 1187, 275, 233, 437, { score: 0.95 }),
  box(0, 100, 364, 269, 422, { score: 0.95 }),
  box(0, 661, 342, 272, 382, { score: 0.95 }),
  box(0, 388, 352, 249, 453, { score: 0.92 }),
  box(0, 1072, 273, 145, 260, { score: 0.9 }),
  box(0, 841, 365, 167, 347, { score: 0.56 }),
];

export function iou([ax, ay, aw, ah], [bx, by, bw, bh]) {
  const w = Math.min(ax + aw, bx + bw) - Math.max(ax, bx);
  const h = Math.min(ay + ah, by + bh) - Math.max(ay, by);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (aw * ah + bw * bh - w * h);
}

// Greedy matching at IoU 0.5, highest score first: the usual detection protocol.
export function match(found, labels) {
  const used = new Set();
  const results = [...found].sort((a, b) => b.score - a.score).map(item => {
    let best = -1, overlap = 0.5;
    labels.forEach((label, i) => {
      const value = iou(item.box, label.box);
      if (label.cls === item.cls && !used.has(i) && value >= overlap) { best = i; overlap = value; }
    });
    if (best >= 0) used.add(best);
    return { ...item, correct: best >= 0, iou: best >= 0 ? overlap : 0 };
  });
  return { results, missed: labels.filter((_, i) => !used.has(i)) };
}

function averagePrecision(found, labels, cls) {
  const total = labels.filter(l => l.cls === cls).length;
  const { results } = match(found.filter(f => f.cls === cls), labels);
  let hits = 0;
  const curve = results.map((r, i) => { hits += r.correct; return [hits / total, hits / (i + 1)]; });
  return curve.reduce((sum, [recall], i) => {
    const step = recall - (i ? curve[i - 1][0] : 0);
    return sum + step * Math.max(...curve.slice(i).map(p => p[1]));
  }, 0);
}

export function score(found, labels, threshold) {
  const kept = found.filter(f => f.score >= threshold);
  const { results, missed } = match(kept, labels);
  const correct = results.filter(r => r.correct).length;
  const present = [...new Set(labels.map(l => l.cls))];
  return {
    results, missed, correct,
    precision: kept.length ? correct / kept.length : 0,
    recall: labels.length ? correct / labels.length : 0,
    // mAP summarises every threshold, so it does not move with the slider.
    map50: present.length ? present.reduce((sum, c) => sum + averagePrecision(found, labels, c), 0) / present.length : 0,
  };
}

// The exact response shape of POST /api/inference/predict.
function response(name, classes, found, threshold) {
  const detections = found.filter(p => p.score >= threshold).map(({ cls, score: confidence, box: [x, y, w, h] }) => ({
    class_id: cls,
    class_name: classes[cls],
    confidence,
    bbox: [x, y, x + w, y + h],
    bbox_normalized: [(x + w / 2) / 1536, (y + h / 2) / 1024, w / 1536, h / 1024].map(n => +n.toFixed(4)),
  }));
  return { success: true, detections, image_name: name + ".jpg", num_detections: detections.length };
}
export const hongKongResponse = response("hong-kong", CLASSES, hongKong, .5);
export const flockResponse = threshold => response("flock", ["Sheep"], flock, threshold);
