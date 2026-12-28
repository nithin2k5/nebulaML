"use client";

import Image from "next/image";
import { useState } from "react";
import styles from "./falcon.module.css";

// Hotspots are anchored to the original illustration's 1536 × 1024 view.
const features = [
  { label: "Falcon", x: 265, y: 565, frame: [117, 448, 362, 290] },
  { label: "Wing", x: 990, y: 338, frame: [732, 168, 500, 350] },
  { label: "Talons", x: 410, y: 908, frame: [172, 812, 380, 185] },
];

export default function Falcon({ interactive = false, priority = false, sizes }) {
  const [current, setCurrent] = useState(0);
  const { label, frame: [left, top, width, height] } = features[current];
  return (
    <figure className={styles.art}>
      <Image src="/falcon.webp" alt="A peregrine falcon in flight rendered in cobalt blue points"
        width={1536} height={1024} sizes={sizes} priority={priority} />
      {interactive && (
        <div className={styles.annotations} role="group" aria-label="Explore the illustrated annotations">
          <div key={label} className={styles.frame} aria-hidden="true"
            style={{ left: left / 15.36 + "%", top: top / 10.24 + "%", width: width / 15.36 + "%", height: height / 10.24 + "%" }}>
            <span>{label}</span>
          </div>
          {features.map(({ label: name, x, y }, i) => (
            <button type="button" key={name} aria-label={name} aria-pressed={current === i}
              style={{ left: x / 15.36 + "%", top: y / 10.24 + "%" }}
              onClick={() => setCurrent(i)}>
              <span />
            </button>
          ))}
        </div>
      )}
    </figure>
  );
}
