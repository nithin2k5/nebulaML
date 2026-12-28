"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import { depthAt, lift } from "./sample";
import s from "./hero.module.css";

const views = [
  ["original", "Original", "Original"],
  ["cloud", "Point cloud", "Points"],
  ["detection", "Detection", "Detect"],
  ["segmentation", "Segmentation", "Segment"],
  ["features", "Feature points", "Features"],
];

// Illustrative classes and scores. The boxes themselves are fitted to the
// projected points on every frame, so they track the model as it turns.
const detections = [
  { name: "falcon", score: "0.98", parts: [0, 1, 2, 3, 4, 5] },
  { name: "head", score: "0.96", parts: [0] },
  { name: "talons", score: "0.91", parts: [4] },
];

const at = (text, x, y) => ({ text, p: lift(x, y, depthAt(x, y)) });
const labels = {
  segmentation: [at("head", 292, 560), at("near wing", 900, 380), at("far wing", 172, 250), at("body", 500, 690), at("talons", 330, 850), at("tail", 850, 860)],
  features: [at("eye", 263, 566), at("beak", 172, 660), at("wrist", 700, 318), at("primary", 1222, 112), at("talon", 372, 972), at("tail tip", 935, 970)],
};

const flat = ([x, y, z]) => {
  const scale = 2600 / (2600 - z);
  return [768 + x * scale, 512 - y * scale];
};
const percent = (el, x, y) => { el.style.left = x / 15.36 + "%"; el.style.top = y / 10.24 + "%"; };

export default function FalconLab() {
  const image = useRef(null);
  const canvas = useRef(null);
  const overlay = useRef(null);
  const readout = useRef(null);
  const engine = useRef(null);
  const data = useRef(null);
  const [view, setView] = useState("cloud");
  const [status, setStatus] = useState("loading");
  const current = useRef(view);

  const paint = useCallback(({ project, progress, yaw, pitch }) => {
    const root = overlay.current;
    if (!root || !data.current) return;
    const mode = current.current;
    const scan = root.querySelector("[data-scan]");
    scan.style.opacity = mode === "cloud" && progress > 0 && progress < .9 ? 1 : 0;
    scan.style.left = Math.min(100, progress * 118) + "%";
    if (mode === "detection") {
      root.querySelectorAll("[data-box]").forEach((el, i) => {
        let x0 = 1e4, y0 = 1e4, x1 = -1e4, y1 = -1e4;
        for (const part of detections[i].parts) for (const point of data.current.extents[part]) {
          const [x, y] = project(point);
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
        percent(el, x0 - 6, y0 - 6);
        el.style.width = (x1 - x0 + 12) / 15.36 + "%";
        el.style.height = (y1 - y0 + 12) / 10.24 + "%";
      });
    }
    if (mode === "features") {
      let marks = "", trails = "";
      for (const { x, y, p } of data.current.corners) {
        const [u, v] = project(p).map(n => +n.toFixed(1));
        marks += `M${u - 7} ${v}h14M${u} ${v - 7}v14`;
        if (Math.hypot(u - x, v - y) > 3) trails += `M${x | 0} ${y | 0}L${u} ${v}`;
      }
      root.querySelector("[data-marks]").setAttribute("d", marks);
      root.querySelector("[data-trails]").setAttribute("d", trails);
    }
    if (labels[mode]) root.querySelectorAll("[data-label]").forEach((el, i) => percent(el, ...project(labels[mode][i].p)));
    if (mode === "cloud" && !root.dataset.pointing) {
      const degrees = n => (n * 57.2958).toFixed(1).replace("-", "−") + "°";
      readout.current.textContent = data.current.count.toLocaleString("en-US") + " points   yaw " + degrees(yaw) + "   pitch " + degrees(pitch);
    }
  }, []);

  useEffect(() => {
    let disposed = false, idle;
    async function start() {
      try {
        await image.current.decode();
        const small = matchMedia("(max-width: 700px)").matches;
        const modest = (navigator.hardwareConcurrency || 4) <= 4;
        const { sampleFalcon } = await import("./sample");
        const sampled = await sampleFalcon(image.current, small ? 46000 : modest ? 80000 : 170000);
        if (disposed) return;
        data.current = sampled;
        try {
          const { createScene } = await import("./scene");
          if (disposed) return;
          engine.current = createScene(canvas.current, sampled, {
            onFrame: paint,
            onLost: () => { if (!disposed) { engine.current?.destroy(); engine.current = null; setStatus("static"); } },
          });
          engine.current.setView(current.current);
          setStatus("live");
        } catch { if (!disposed) setStatus("static"); }
      } catch { if (!disposed) setStatus("failed"); }
    }
    // The engraving is the first paint; the cloud waits until the page has settled.
    const queue = () => { idle = window.requestIdleCallback ? requestIdleCallback(start, { timeout: 1200 }) : setTimeout(start, 200); };
    if (document.readyState === "complete") queue();
    else window.addEventListener("load", queue, { once: true });
    return () => {
      disposed = true;
      window.removeEventListener("load", queue);
      if (window.cancelIdleCallback) cancelIdleCallback(idle); else clearTimeout(idle);
      engine.current?.destroy();
      engine.current = null;
    };
  }, [paint]);

  useEffect(() => {
    current.current = view;
    const count = data.current?.corners.length;
    const text = {
      original: "1536 × 1024 px, single channel",
      cloud: status === "live" ? readout.current.textContent : "1536 × 1024 px",
      detection: "3 boxes fitted to the points, sample scores",
      segmentation: "6 masks, one per part",
      features: (count ? count + " " : "") + "Harris corners, found in your browser",
    };
    readout.current.textContent = text[view];
    if (status === "live") engine.current?.setView(view);
    if (status === "static" && data.current) {
      const target = canvas.current;
      import("./scene").then(({ drawStatic }) => {
        // A lost WebGL canvas cannot provide a 2D context, so use the spare one.
        if (target?.isConnected) drawStatic(target, data.current, view);
        paint({ project: flat, progress: 1, yaw: 0, pitch: 0 });
      });
    }
  }, [view, status, paint]);

  const relative = event => {
    const box = event.currentTarget.getBoundingClientRect();
    return [(event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height];
  };
  function move(event) {
    const [x, y] = relative(event);
    if (event.pointerType !== "touch") engine.current?.hover(x - .5, y - .5);
    engine.current?.pull(x, y);
    if (view === "cloud" && x >= 0 && x <= 1 && y >= 0 && y <= 1 && status === "live") {
      const px = Math.round(x * 1536), py = Math.round(y * 1024);
      overlay.current.dataset.pointing = "true";
      readout.current.textContent = `x ${px}   y ${py}   z ${Math.round(depthAt(px, py))}`.replace("-", "−");
    }
  }
  function leave() {
    delete overlay.current.dataset.pointing;
    engine.current?.leave();
  }

  const ready = status === "live" || status === "static";
  return (
    <div className={s.lab} data-view={view} data-ready={ready}>
      <div className={s.stage}
        onPointerMove={move} onPointerLeave={leave}
        onPointerDown={event => {
          if (!engine.current || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          engine.current.grab(...relative(event));
        }}
        onPointerUp={() => engine.current?.release()} onPointerCancel={() => engine.current?.release()}>
        <Image ref={image} src="/falcon.webp" alt="A peregrine falcon in flight, engraved in cobalt blue" draggable={false}
          width={1536} height={1024} priority sizes="(max-width: 1023px) 100vw, 75vw" />
        <canvas key={status === "static" ? "static" : "live"} ref={canvas} className={s.canvas} aria-hidden="true" />
        <div ref={overlay} className={s.overlay} aria-hidden="true">
          <i data-scan className={s.scan} />
          {ready && view === "detection" && detections.map(({ name, score }) => (
            <div key={name} data-box data-whole={name === "falcon"} className={s.box}><span>{name} <b>{score}</b></span></div>
          ))}
          {ready && view === "features" && (
            <svg viewBox="0 0 1536 1024"><path data-trails /><path data-marks /></svg>
          )}
          {ready && labels[view]?.map(({ text }) => <span key={view + text} data-label className={s.label}>{text}</span>)}
        </div>
      </div>
      <div className={s.controls}>
        <div role="group" aria-label="Falcon view" className={s.views}>
          {views.map(([id, name, brief]) => (
            <button key={id} aria-pressed={view === id} onClick={() => setView(id)}><span>{name}</span><span>{brief}</span></button>
          ))}
        </div>
        <p className={s.readout}>
          <span ref={readout}>1536 × 1024 px</span>
          {status === "failed" && <span role="status">Interactive view unavailable</span>}
          {status === "live" && view === "cloud" && (
            <button onClick={() => engine.current?.replay()}><RotateCcw size={13} aria-hidden="true" /> Rebuild</button>
          )}
        </p>
      </div>
    </div>
  );
}
