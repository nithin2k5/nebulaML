"use client";

import { useState } from "react";
import { ArrowUp } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { droppedFiles } from "@/lib/addFiles";
import { cn } from "@/lib/utils";

/** A large area to drop files or folders on, with a button that opens the file picker. */
export default function Dropzone({ as: Title = "h3", title, browse, accept, multiple = false, disabled = false, onFiles, className, children }) {
  const [over, setOver] = useState(false);
  async function drop(event) {
    event.preventDefault();
    setOver(false);
    if (disabled) return;
    const files = await droppedFiles(event.dataTransfer);
    if (files.length) onFiles(files);
  }
  return (
    <div className={cn("brackets flex min-h-[340px] flex-col items-start justify-end p-6 transition-colors sm:p-10", over && "bg-accent", className)}
      onDragOver={event => { event.preventDefault(); setOver(!disabled); }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOver(false); }}
      onDrop={drop}>
      <Title className="text-[clamp(32px,4.6vw,64px)] font-semibold leading-[.96] tracking-[-.055em]">{over ? "Drop them here" : title}</Title>
      <div className="mt-4 max-w-[36em] text-[17px] leading-relaxed text-muted-foreground">{children}</div>
      <label className={cn(buttonVariants({ size: "lg" }), "mt-7 cursor-pointer gap-6 focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2", disabled && "pointer-events-none opacity-50")}>
        {browse} <ArrowUp />
        <input type="file" className="sr-only" multiple={multiple} accept={accept} disabled={disabled}
          onChange={event => { onFiles(Array.from(event.target.files)); event.target.value = ""; }} />
      </label>
    </div>
  );
}

/** How many frames of a video to skip between the ones that are kept. */
export function FrameGap({ value, onChange }) {
  return (
    <div>
      <p className="font-medium tabular-nums">Keep one of every {value} {value === 1 ? "frame" : "frames"}</p>
      <Slider aria-label="Frame interval" min={1} max={120} step={1} value={[value]} onValueChange={([gap]) => onChange(gap)} />
      <p className="text-[15px] tabular-nums text-muted-foreground">At 30 fps, that keeps about {Number((30 / value).toFixed(2))} per second.</p>
    </div>
  );
}
