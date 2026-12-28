// Illustrative annotations for /track.webp, in the photograph's own 1536 × 1024
// pixel coordinates. Boxes are [x, y, width, height].
export const FRAME = [1536, 1024];
export const CLASSES = ["Runner", "Shoe", "Shadow"];

const masks = [
  "M315 288 L305 273 Q296 229 336 236 L351 243 353 255 361 279 356 288 371 302 382 339 390 311 401 312 403 337 396 351 Q382 389 363 355 L355 339 320 406 363 437 Q384 458 357 475 L282 532 280 552 282 572 Q252 576 254 514 L274 507 320 461 280 450 218 487 160 538 148 567 148 579 Q124 581 130 547 L133 518 139 511 155 513 184 471 221 450 249 408 256 382 271 360 270 333 226 324 202 363 196 398 180 409 170 390 183 368 196 319 210 301 255 295 281 299 Z",
  "M741 510 Q713 468 757 458 Q790 455 792 479 L798 506 790 513 791 529 802 570 815 545 827 550 829 571 806 603 Q789 614 775 577 L730 651 780 684 Q809 710 769 731 L705 775 714 815 Q692 832 681 793 L671 770 676 758 698 750 734 712 690 692 676 713 648 736 604 775 555 813 541 843 542 854 Q518 864 520 831 L525 797 541 791 574 751 617 711 651 645 660 620 678 603 690 558 650 550 619 593 614 624 598 633 589 616 602 591 620 542 633 527 680 519 705 522 Z",
  "M1207 251 L1199 232 1163 226 1183 212 1168 199 1203 204 Q1242 183 1253 225 L1258 245 1251 261 1264 302 1278 273 1290 277 1293 294 1271 323 Q1248 348 1236 304 L1207 365 1263 404 Q1286 431 1244 449 L1181 484 1184 520 Q1174 539 1158 510 L1149 469 1159 463 1178 461 1223 425 1170 410 1122 452 1057 491 1029 523 1031 551 Q1014 568 1008 535 L1011 516 1008 495 1018 489 1035 486 1066 449 1101 427 1132 380 1136 351 1156 333 1162 298 1122 294 1093 335 1090 362 1071 376 1064 356 1077 334 1093 291 1109 272 1150 263 1177 264 Z",
];

const box = (cls, x, y, w, h, extra) => ({ cls, box: [x, y, w, h], ...extra });

export const truth = [
  box(0, 124, 232, 282, 350, { mask: masks[0] }),
  box(0, 517, 455, 316, 406, { mask: masks[1] }),
  box(0, 1005, 190, 291, 370, { mask: masks[2] }),
  box(1, 128, 508, 36, 73),
  box(1, 251, 505, 35, 69),
  box(1, 517, 788, 38, 74),
  box(1, 668, 753, 51, 70),
  box(1, 1005, 485, 38, 75),
  box(1, 1147, 460, 41, 69),
  box(2, 148, 521, 398, 97),
  box(2, 545, 765, 466, 116),
  box(2, 1031, 505, 466, 93),
];

// What a detector might plausibly return for the same frame: eleven correct boxes,
// one missed shoe, a shoe found in a hand and a runner found in a shadow.
export const predictions = [
  box(0, 520, 452, 312, 412, { score: 0.98, mask: masks[1] }),
  box(0, 121, 235, 287, 345, { score: 0.97, mask: masks[0] }),
  box(0, 1009, 187, 285, 376, { score: 0.95, mask: masks[2] }),
  box(1, 520, 790, 37, 71, { score: 0.93 }),
  box(1, 670, 756, 48, 68, { score: 0.9 }),
  box(1, 1007, 488, 37, 70, { score: 0.88 }),
  box(2, 551, 770, 455, 108, { score: 0.86 }),
  box(1, 130, 511, 35, 68, { score: 0.81 }),
  box(2, 1040, 509, 452, 87, { score: 0.78 }),
  box(2, 156, 525, 384, 90, { score: 0.71 }),
  box(1, 1146, 463, 42, 64, { score: 0.64 }),
  box(1, 384, 306, 24, 38, { score: 0.41 }),
  box(0, 1190, 507, 300, 90, { score: 0.33 }),
];

// Crops of the same photo, used as the sample dataset.
export const crops = [
  { name: "lane-1.jpg", view: [0, 130, 690, 460], split: "train" },
  { name: "lane-2.jpg", view: [330, 410, 720, 480], split: "train" },
  { name: "lane-3.jpg", view: [860, 110, 676, 451], split: "val" },
  { name: "start.jpg", view: [0, 0, 840, 560], split: "train" },
  { name: "bend.jpg", view: [696, 60, 840, 560], split: "train" },
  { name: "stride.jpg", view: [420, 410, 540, 360], split: "test" },
  { name: "shadow.jpg", view: [880, 400, 656, 437], split: "train" },
  { name: "arms.jpg", view: [60, 210, 480, 320], split: "val" },
];

// An object belongs to a crop when its centre is inside it.
export const inside = ({ box: [x, y, w, h] }, [vx, vy, vw, vh]) =>
  x + w / 2 > vx && x + w / 2 < vx + vw && y + h / 2 > vy && y + h / 2 < vy + vh;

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
  const present = CLASSES.map((_, i) => i).filter(i => labels.some(l => l.cls === i));
  return {
    results, missed, correct,
    precision: kept.length ? correct / kept.length : 0,
    recall: labels.length ? correct / labels.length : 0,
    // mAP summarises every threshold, so it does not move with the slider.
    map50: present.length ? present.reduce((sum, c) => sum + averagePrecision(found, labels, c), 0) / present.length : 0,
  };
}

// The exact response shape of POST /api/inference/predict.
export function response(threshold) {
  const detections = predictions.filter(p => p.score >= threshold).map(({ cls, score: confidence, box: [x, y, w, h] }) => ({
    class_id: cls,
    class_name: CLASSES[cls],
    confidence,
    bbox: [x, y, x + w, y + h],
    bbox_normalized: [(x + w / 2) / 1536, (y + h / 2) / 1024, w / 1536, h / 1024].map(n => +n.toFixed(4)),
  }));
  return { success: true, detections, image_name: "race.jpg", num_detections: detections.length };
}
