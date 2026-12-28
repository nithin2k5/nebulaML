import Image from "next/image";

const FRAME = [1536, 1024];
const runners = [[124, 232, 282, 350], [517, 455, 316, 406], [1005, 190, 291, 370]]; // x, y, width, height
const percent = (value, axis) => (value / FRAME[axis]) * 100 + "%";

/**
 * The race photo with its runners outlined, scaled to cover the parent. Decorative.
 * A narrow parent crops the first runner away, so that outline only shows when there is room.
 */
export default function TrackScene({ className = "" }) {
  return (
    <div aria-hidden="true" className={"relative overflow-hidden bg-[#0047a5] [container-type:size] " + className}>
      <div className="absolute left-[68%] top-[45%] aspect-[3/2] h-[max(100cqh,66.67cqw)] -translate-x-[68%] -translate-y-[45%]">
        <Image src="/track.webp" alt="" fill priority sizes="(min-width: 900px) 150vh, 100vw" className="object-cover" />
        {runners.map(([x, y, w, h], index) => (
          <div key={x} className={(index === 0 ? "hidden [@container(min-aspect-ratio:9/8)]:block " : "") + "absolute border-2 border-white motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-110 motion-safe:duration-500 motion-safe:fill-mode-both"}
            style={{ left: percent(x, 0), top: percent(y, 1), width: percent(w, 0), height: percent(h, 1), animationDelay: 250 + index * 180 + "ms" }}>
            <span className="absolute -left-0.5 bottom-full bg-white px-1.5 py-0.5 text-xs font-medium text-deep split:px-2.5 split:py-1 split:text-sm">Runner</span>
          </div>
        ))}
      </div>
    </div>
  );
}
