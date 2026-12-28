import Image from "next/image";
import { FRAME } from "../data/samples";
import s from "./photo.module.css";

// The race photo, cropped to a [x, y, width, height] view in image pixels.
export default function Photo({ view = [0, 0, ...FRAME], alt = "", children, className = "", style }) {
  const [x, y, w, h] = view;
  return (
    <div className={s.photo + " " + className} style={style}>
      <Image src="/track.webp" alt={alt} width={FRAME[0]} height={FRAME[1]} draggable={false}
        sizes="(max-width: 1023px) 100vw, 1000px"
        style={{ transform: `translate(${-x / w * 100}%, ${-y / h * 100}%) scale(${FRAME[0] / w}, ${FRAME[1] / h})` }} />
      {children}
    </div>
  );
}
