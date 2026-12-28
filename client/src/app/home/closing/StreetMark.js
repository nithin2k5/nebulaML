"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import s from "./closing.module.css";

// The hero's street, reassembled as the Seefold mark while the page ends.
export default function StreetMark() {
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
        const [{ sampleStreet }, { createMorph }] = await Promise.all([import("../hero/sample"), import("./morph")]);
        const data = await sampleStreet(image.current, matchMedia("(max-width: 700px)").matches ? 16000 : 36000);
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
      <Image ref={image} src="/street.webp" alt="" width={1536} height={1024} sizes="640px" />
      <svg viewBox="0 0 36 36">
        <path d="M11 2h19l-5 9H6zM11 25h19l-5 9H6z" opacity=".6" /><path d="M11 2 6 11l19 23 5-9z" />
      </svg>
      <canvas ref={canvas} />
    </div>
  );
}
