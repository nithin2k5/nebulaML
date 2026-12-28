"use client";

import { useState } from "react";
import WorkspaceImage from "@/components/WorkspaceImage";

/** A thumbnail with the model's boxes, sized from the image itself. */
export default function ReviewImage({ src, uncertain, confident }) {
  const [size, setSize] = useState(null);
  const draw = (detections, color) => detections.filter(item => item.box).map((item, i) => {
    const [x, y, width, height] = item.box;
    return <rect key={color + i} x={x * size.width} y={y * size.height} width={width * size.width} height={height * size.height}
      fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />;
  });
  return (
    <>
      <WorkspaceImage src={src} alt="" className="absolute inset-0 h-full w-full object-contain"
        onLoad={event => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} />
      {size && (
        <svg aria-hidden="true" viewBox={`0 0 ${size.width} ${size.height}`} className="absolute inset-0 h-full w-full">
          {draw(confident, "#2254ed")}
          {draw(uncertain, "#d97706")}
        </svg>
      )}
    </>
  );
}
