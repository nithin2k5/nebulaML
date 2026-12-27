"use client";

import Image from "next/image";
import { useRef, useState } from "react";
import { ImageIcon, Maximize2, Scan, Spline, X } from "lucide-react";
import styles from "./preview.module.css";

const modes = [
  { name: "Detection", icon: Scan },
  { name: "Segmentation", icon: Spline },
  { name: "Original", icon: ImageIcon },
];

// Illustrative annotations in the photograph's original 1536 × 1024 coordinates.
// Keep the full aspect ratio so the masks stay aligned at every viewport size.
const runners = [
  {
    box: [114, 222, 302, 370],
    score: 98,
    mask: "M315 288 L305 273 Q296 229 336 236 L351 243 353 255 361 279 356 288 371 302 382 339 390 311 401 312 403 337 396 351 Q382 389 363 355 L355 339 320 406 363 437 Q384 458 357 475 L282 532 280 552 282 572 Q252 576 254 514 L274 507 320 461 280 450 218 487 160 538 148 567 148 579 Q124 581 130 547 L133 518 139 511 155 513 184 471 221 450 249 408 256 382 271 360 270 333 226 324 202 363 196 398 180 409 170 390 183 368 196 319 210 301 255 295 281 299 Z",
  },
  {
    box: [507, 445, 336, 426],
    score: 99,
    mask: "M741 510 Q713 468 757 458 Q790 455 792 479 L798 506 790 513 791 529 802 570 815 545 827 550 829 571 806 603 Q789 614 775 577 L730 651 780 684 Q809 710 769 731 L705 775 714 815 Q692 832 681 793 L671 770 676 758 698 750 734 712 685 687 630 730 553 814 541 843 542 854 Q518 864 520 831 L525 797 541 791 574 751 617 711 651 645 660 620 678 603 690 558 650 550 619 593 614 624 598 633 589 616 602 591 620 542 633 527 680 519 705 522 Z",
  },
  {
    box: [995, 180, 310, 390],
    score: 97,
    mask: "M1207 251 L1199 232 1163 226 1183 212 1168 199 1203 204 Q1242 183 1253 225 L1258 245 1251 261 1264 302 1278 273 1290 277 1293 294 1271 323 Q1248 348 1236 304 L1207 365 1263 404 Q1286 431 1244 449 L1181 484 1184 520 Q1174 539 1158 510 L1149 469 1159 463 1178 461 1223 425 1170 410 1122 452 1057 491 1029 523 1031 551 Q1014 568 1008 535 L1011 516 1008 495 1018 489 1035 486 1066 449 1101 427 1132 380 1136 351 1156 333 1162 298 1122 294 1093 335 1090 362 1071 376 1064 356 1077 334 1093 291 1109 272 1150 263 1177 264 Z",
  },
];

function Sample({ mode, setMode, expanded, onToggle }) {
  const segment = mode === "Segmentation";
  return (
    <div className={styles.preview}>
      <div className={styles.photo}>
        <Image src="/track.webp" width={1536} height={1024} priority={!expanded}
          sizes={expanded ? "100vw" : "(max-width: 900px) 94vw, (max-width: 1440px) 48vw, 690px"}
          quality={86} alt="Three sprinters racing on a blue track" />
        {mode !== "Original" && (
          <svg viewBox="0 0 1536 1024" aria-hidden="true" className={styles.overlay}>
            {runners.map(({ box: [x, y, width, height], mask, score }) => (
              <g key={score}>
                {segment ? (
                  <path d={mask} stroke="currentColor" strokeWidth="4" strokeLinejoin="round"
                    fill="currentColor" fillOpacity=".55" />
                ) : (
                  <rect x={x} y={y} width={width} height={height} fill="none" stroke="currentColor"
                    strokeWidth="2" vectorEffect="non-scaling-stroke" />
                )}
                <g transform={`translate(${x - 2}, ${y - 53})`}>
                  <rect width="195" height="54" rx="4" fill="currentColor" />
                  <text x="13" y="36" fontSize="29" fontWeight="700" fill="#10220c">Person {score}%</text>
                </g>
              </g>
            ))}
          </svg>
        )}
      </div>
      <div className={styles.toolbar}>
        <div role="group" aria-label="Preview mode" className={styles.modes}>
          {modes.map(({ name, icon: Icon }) => (
            <button key={name} aria-pressed={mode === name} onClick={() => setMode(name)}>
              <Icon size={16} aria-hidden="true" />{name}
            </button>
          ))}
        </div>
        <button aria-label={expanded ? "Close preview" : "Expand preview"} onClick={onToggle}>
          {expanded ? <X size={19} /> : <Maximize2 size={17} />}
        </button>
      </div>
    </div>
  );
}

export default function VisionPreview() {
  const [mode, setMode] = useState("Detection");
  const dialog = useRef(null);
  const [expanded, setExpanded] = useState(false);
  return (
    <figure className={styles.frame}>
      <figcaption className="sr-only">Interactive example with illustrative labels and confidence scores.</figcaption>
      <Sample mode={mode} setMode={setMode} onToggle={() => {
        setExpanded(true);
        dialog.current.showModal();
      }} />
      <dialog ref={dialog} className={styles.dialog} aria-label="Expanded computer vision example"
        onClose={() => setExpanded(false)}
        onClick={event => { if (event.target === dialog.current) dialog.current.close(); }}>
        {expanded && <Sample mode={mode} setMode={setMode} expanded onToggle={() => dialog.current.close()} />}
      </dialog>
    </figure>
  );
}
