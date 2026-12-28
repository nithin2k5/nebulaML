"use client";

import { useLayoutEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Near, { Pending } from "../shared/Near";
import s from "./story.module.css";

const Stage = dynamic(() => import("./Stage"), { loading: Pending });

const steps = [
  { id: "raw-data", name: "Raw data", title: "Bring in the raw data.",
    text: "Upload images, pull frames from video or import a labelled dataset. Assign train, validation and test splits, and watch the class balance as it grows." },
  { id: "annotation", name: "Annotation", title: "Mark what matters.",
    text: "Draw boxes for detection and polygons for segmentation. Let an existing model label the easy ones, or find objects with a text prompt." },
  { id: "training", name: "Training", title: "Train on a frozen version.",
    text: "Each run starts from an immutable snapshot of images, labels and augmentations, so you can repeat it. Loss and validation scores stream in as it works." },
  { id: "evaluation", name: "Evaluation", title: "Find out where it fails.",
    text: "A score is only the start. Every missed object, false alarm and mixed-up class is listed with the image it came from." },
  { id: "deployment", name: "Deployment", title: "Call it like any API.",
    text: "A finished run answers at one endpoint on your own server. YOLO runs also export to eight formats for edge and mobile hardware." },
];

const clamp = n => Math.min(1, Math.max(0, n));
const round = n => Math.round(n * 80) / 80;

// Phones and tablets: every stage plays in place as it passes through the screen.
function Inline({ index }) {
  const root = useRef(null);
  const [progress, setProgress] = useState(0);
  useLayoutEffect(() => { // stops listening before the ref is cleared
    function track() {
      const box = root.current.getBoundingClientRect();
      if (box.bottom < 0 || box.top > innerHeight) return;
      setProgress(round(clamp((innerHeight * .82 - box.top) / (innerHeight * .72))));
    }
    track();
    addEventListener("scroll", track, { passive: true });
    return () => removeEventListener("scroll", track);
  }, []);
  return <div ref={root} className={s.frame}><Stage index={index} progress={progress} narrow /></div>;
}

export default function Story() {
  const list = useRef(null);
  const [{ index, progress }, setPosition] = useState({ index: 0, progress: 0 });

  useLayoutEffect(() => { // stops listening before the ref is cleared
    const wide = matchMedia("(min-width: 1024px)");
    function track() {
      if (!wide.matches) return;
      const line = innerHeight * .42;
      const boxes = [...list.current.children].map(el => el.getBoundingClientRect());
      const found = boxes.findLastIndex(box => box.top < line);
      const next = Math.max(0, found);
      // The first stage starts filling as soon as it is in view.
      const from = next ? line : innerHeight * .8;
      const value = round(clamp((from - boxes[next].top) / (boxes[next].height * .8 + from - line)));
      setPosition(old => old.index === next && old.progress === value ? old : { index: next, progress: value });
    }
    track();
    addEventListener("scroll", track, { passive: true });
    addEventListener("resize", track);
    return () => { removeEventListener("scroll", track); removeEventListener("resize", track); };
  }, []);

  return (
    <div className={s.story}>
      <ol ref={list} className={s.steps}>
        {steps.map((step, i) => (
          <li key={step.id} id={step.id}>
            <div>
              <h3><span>{step.name}</span>{step.title}</h3>
              <p>{step.text}</p>
            </div>
            <Near className={`${s.inline} ${[1, 3].includes(i) ? s.short : ""}`} margin="300px"><Inline index={i} /></Near>
          </li>
        ))}
      </ol>
      <div className={s.pinned}>
        <Near className={s.frame} margin="900px"><Stage index={index} progress={progress} /></Near>
        <nav aria-label="Pipeline stages" className={s.rail}>
          {steps.map((step, i) => (
            <a key={step.id} href={"#" + step.id} aria-current={index === i ? "step" : undefined}>
              <i style={{ transform: `scaleX(${i < index ? 1 : i === index ? progress : 0})` }} />{step.name}
            </a>
          ))}
        </nav>
      </div>
    </div>
  );
}
