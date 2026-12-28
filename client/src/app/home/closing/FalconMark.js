"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import s from "./closing.module.css";

// The hero's falcon, reassembled as the NebulaML mark while the page ends.
export default function FalconMark() {
  const image = useRef(null);
  const canvas = useRef(null);
  const [live, setLive] = useState(false);
  useEffect(() => {
    let disposed = false, destroy;
    const observer = new IntersectionObserver(async ([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      try {
        image.current.loading = "eager";
        await image.current.decode();
        const [{ sampleFalcon }, { createMorph }] = await Promise.all([import("../hero/sample"), import("./morph")]);
        const data = await sampleFalcon(image.current, matchMedia("(max-width: 700px)").matches ? 16000 : 36000);
        if (disposed) return;
        destroy = createMorph(canvas.current, data, () => setLive(false));
        setLive(true);
      } catch { /* The printed mark below stays in place. */ }
    }, { rootMargin: "600px" });
    observer.observe(canvas.current);
    return () => { disposed = true; observer.disconnect(); destroy?.(); };
  }, []);
  return (
    <div className={s.art} data-live={live} aria-hidden="true">
      <Image ref={image} src="/falcon.webp" alt="" width={1536} height={1024} sizes="640px" />
      <svg viewBox="0 0 36 36">
        <path d="M2 11 11 6v19l-9 5zM25 11l9-5v19l-9 5z" opacity=".6" /><path d="M2 11 11 6l23 19-9 5z" />
      </svg>
      <canvas ref={canvas} />
    </div>
  );
}
