"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Columns2, Hand, Maximize, Minus, MousePointer2, Plus, Spline, SquareDashed, Trash2, Undo2 } from "lucide-react";
import Photo from "../shared/Photo";
import { FULL } from "../data/samples";
import s from "./workspace.module.css";

const clamp = (v, low, high) => Math.min(Math.max(v, low), high);
const MINIMUM = 14;
const bounds = FULL;
const styles = [["#ffffff"], ["#8fe0ff"], ["#c3d1ff", "7 5"], ["#5aa8ff"], ["#e4f1ff", "3 4"]];
export const strokeFor = cls => styles[cls % styles.length];

const tools = [
  ["select", "Select and move", "V", MousePointer2],
  ["box", "Draw box", "D", SquareDashed],
  ["polygon", "Polygon", "L", Spline],
  ["pan", "Pan", "H", Hand],
];

export function Tool({ name, icon: Icon, ...props }) {
  return <button type="button" aria-label={name} title={name} {...props}><Icon size={17} aria-hidden="true" /></button>;
}

// Keep the view inside its image, whatever the zoom.
function fit([x, y, w], [bx, by, bw, bh]) {
  const width = clamp(w, bw / 6, bw), height = width * bh / bw;
  return [clamp(x, bx, bx + bw - width), clamp(y, by, by + bh - height), width, height];
}

export default function Canvas({ image, items, classes, hidden, selected, onSelect, edit, cls = 0, masks, label, compare, onCompare, extra }) {
  const [view, setView] = useState(bounds);
  const [tool, setTool] = useState(edit ? "select" : "pan");
  const [draft, setDraft] = useState([]);
  const [split, setSplit] = useState(50);
  const [pixels, setPixels] = useState(800);
  const [pointer, setPointer] = useState(null);
  const area = useRef(null);
  const drag = useRef(null);
  const [vx, vy, vw, vh] = view;
  const unit = vw / pixels; // one screen pixel, in image pixels

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setPixels(entry.contentRect.width || 800));
    observer.observe(area.current);
    return () => observer.disconnect();
  }, []);

  const zoom = useCallback((factor, at) => setView(([x, y, w, h]) => {
    const [px, py] = at || [x + w / 2, y + h / 2];
    const next = clamp(w * factor, bounds[2] / 6, bounds[2]);
    return fit([px - (px - x) * next / w, py - (py - y) * next / w, next], bounds);
  }), []);

  // Pinch, or hold Ctrl or Command, to zoom. A plain wheel keeps scrolling the page.
  useEffect(() => {
    const el = area.current;
    function wheel(event) {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const box = el.getBoundingClientRect();
      setView(([x, y, w, h]) => {
        const u = (event.clientX - box.left) / box.width, v = (event.clientY - box.top) / box.height;
        const next = clamp(w * Math.exp(clamp(event.deltaY, -40, 40) * .01), bounds[2] / 6, bounds[2]);
        return fit([x + u * (w - next), y + v * (h - next * h / w), next], bounds);
      });
    }
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  function choose(next) { setTool(next); setDraft([]); if (compare) onCompare(false); }
  function locate(event, base = view) {
    const box = area.current.getBoundingClientRect();
    return [
      clamp(base[0] + (event.clientX - box.left) / box.width * base[2], bounds[0], bounds[0] + bounds[2]),
      clamp(base[1] + (event.clientY - box.top) / box.height * base[3], bounds[1], bounds[1] + bounds[3]),
    ];
  }

  function down(event) {
    if (event.button !== 0 || drag.current) return;
    const point = locate(event);
    if (tool === "polygon") { setDraft([...draft, point]); return; }
    const index = event.target.closest("[data-index]")?.dataset.index;
    const corner = event.target.dataset.corner;
    const hit = index === undefined ? null : +index;
    let kind = "pan";
    if (tool === "box") kind = "box";
    else if (hit !== null && tool === "select") kind = corner ? "resize" : "move";
    if (tool !== "box" && (tool === "select" || !edit)) onSelect(hit);
    if (kind === "pan" && event.pointerType === "touch" && vw >= bounds[2]) return;
    drag.current = { kind, point, corner: +corner, index: hit, box: items[hit]?.box, view, id: event.pointerId, moved: false, client: [event.clientX, event.clientY] };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function move(event) {
    const d = drag.current;
    const [px, py] = locate(event, d?.view);
    setPointer([px - bounds[0], py - bounds[1]]);
    if (!d || d.id !== event.pointerId) return;
    if (d.kind === "pan") {
      const box = area.current.getBoundingClientRect();
      const dx = (event.clientX - d.client[0]) / box.width * d.view[2], dy = (event.clientY - d.client[1]) / box.height * d.view[3];
      setView(fit([d.view[0] - dx, d.view[1] - dy, d.view[2]], bounds));
      return;
    }
    if (d.kind === "box") { setDraft([d.point, [px, py]]); return; }
    const [x, y, w, h] = d.box, dx = px - d.point[0], dy = py - d.point[1];
    let next;
    if (d.kind === "move") next = [clamp(x + dx, bounds[0], bounds[0] + bounds[2] - w), clamp(y + dy, bounds[1], bounds[1] + bounds[3] - h), w, h];
    else {
      let l = x, t = y, r = x + w, b = y + h;
      if (d.corner % 2) r = Math.max(l + MINIMUM, px); else l = Math.min(r - MINIMUM, px);
      if (d.corner > 1) b = Math.max(t + MINIMUM, py); else t = Math.min(b - MINIMUM, py);
      next = [l, t, r - l, b - t];
    }
    edit.change(d.index, { box: next }, !d.moved);
    d.moved = true;
  }

  function add(points, polygon) {
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
    setDraft([]);
    if (box[2] < 6 || box[3] < 6) return;
    edit.add({ cls, box, ...(polygon && { mask: "M" + points.map(p => p.map(Math.round).join(" ")).join("L") + "Z", drawn: box }) });
  }
  function up() {
    if (drag.current?.kind === "box" && draft.length === 2) add(draft);
    drag.current = null;
  }

  function key(event) {
    if (event.key === "Escape") { setDraft([]); onSelect(null); return; }
    if (event.key === "Enter" && tool === "polygon" && draft.length > 2) { event.preventDefault(); add(draft, true); return; }
    if (event.metaKey || event.ctrlKey || event.altKey) {
      if (event.key === "z" && edit) { event.preventDefault(); edit.undo(); }
      return;
    }
    const shortcut = edit && tools.find(t => t[2].toLowerCase() === event.key.toLowerCase());
    if (shortcut) { choose(shortcut[0]); return; }
    if (!edit || selected === null || !items[selected]) return;
    if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); edit.remove(selected); return; }
    const step = { ArrowLeft: [-4, 0], ArrowRight: [4, 0], ArrowUp: [0, -4], ArrowDown: [0, 4] }[event.key];
    if (!step) return;
    event.preventDefault();
    const [x, y, w, h] = items[selected].box;
    edit.change(selected, { box: event.shiftKey
      ? [x, y, clamp(w + step[0], MINIMUM, bounds[0] + bounds[2] - x), clamp(h + step[1], MINIMUM, bounds[1] + bounds[3] - y)]
      : [clamp(x + step[0], bounds[0], bounds[0] + bounds[2] - w), clamp(y + step[1], bounds[1], bounds[1] + bounds[3] - h), w, h] }, true);
  }

  // Paint the selected object last, so its handles stay reachable where boxes overlap.
  const order = items.map((_, i) => i).sort((a, b) => (a === selected) - (b === selected));
  const zoomed = Math.round(bounds[2] / vw * 100);
  const hint = tool === "polygon" ? draft.length ? draft.length + " points. Finish needs three." : "Click around an object, then finish."
    : tool === "box" ? "Drag across an object to box it."
    : edit ? "Drag a box to move it, or a corner to resize." : "Select a box to inspect it.";

  return (
    <div className={s.editor}>
      <div className={s.toolbar}>
        <div role="group" aria-label="Tools">
          {edit && tools.map(([id, name, shortcut, icon]) => (
            <Tool key={id} name={`${name} (${shortcut})`} icon={icon} aria-pressed={tool === id} onClick={() => choose(id)} />
          ))}
          {edit && <Tool name="Undo" icon={Undo2} disabled={!edit.canUndo} onClick={() => { setDraft([]); edit.undo(); }} />}
          {edit && <Tool name="Delete selected" icon={Trash2} disabled={selected === null} onClick={() => edit.remove(selected)} />}
          {extra}
        </div>
        <div role="group" aria-label="View">
          {tool === "polygon" && draft.length > 2 && <button className={s.finish} onClick={() => add(draft, true)}>Finish</button>}
          {onCompare && <Tool name="Compare with original" icon={Columns2} aria-pressed={compare} onClick={() => onCompare(!compare)} />}
          <Tool name="Zoom out" icon={Minus} disabled={zoomed <= 100} onClick={() => zoom(1.4)} />
          <output>{zoomed}%</output>
          <Tool name="Zoom in" icon={Plus} disabled={zoomed >= 600} onClick={() => zoom(1 / 1.4)} />
          <Tool name="Fit image" icon={Maximize} disabled={zoomed <= 100} onClick={() => setView(bounds)} />
        </div>
      </div>
      <div ref={area} className={s.canvas} data-tool={tool} data-zoomed={zoomed > 100}>
        <Photo src={image.src} view={view} alt={"Sample image " + image.name} />
        <svg viewBox={view.join(" ")} preserveAspectRatio="none" tabIndex={0} role="application"
          aria-label={edit ? "Annotation canvas. V, D, L and H switch tools. Arrow keys move the selected box, Shift and arrow keys resize it, Delete removes it."
            : "Prediction canvas"}
          style={compare ? { clipPath: `inset(0 0 0 ${split}%)` } : undefined}
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={() => setPointer(null)}
          onPointerCancel={() => { drag.current = null; if (tool === "box") setDraft([]); }} onKeyDown={key}>
          {order.map(i => {
            const item = items[i];
            if (hidden?.includes(item.cls)) return null;
            const [x, y, w, h] = item.box, on = selected === i;
            const [color, dash] = strokeFor(item.cls);
            const from = item.drawn || item.box;
            const text = label(item), up = y - 21 * unit > vy;
            return (
              <g key={i} data-index={i} data-on={on} data-quiet={item.quiet} stroke={color}>
                {masks !== false && item.mask && (
                  <path d={item.mask} strokeWidth={1.6 * unit} fill={color} fillOpacity={on ? .5 : .34}
                    transform={`translate(${x} ${y}) scale(${w / from[2]} ${h / from[3]}) translate(${-from[0]} ${-from[1]})`} />
                )}
                <rect x={x} y={y} width={w} height={h} fill={color} fillOpacity={on ? .12 : 0} pointerEvents="all"
                  strokeWidth={(on ? 2.6 : 1.7) * unit} strokeDasharray={dash?.split(" ").map(n => n * unit).join(" ")} />
                {(on || item.cls === 0 || item.cls > 2 || item.correct === false) && (
                  <g transform={`translate(${x - .8 * unit} ${up ? y - 20 * unit : y}) scale(${unit})`} stroke="none">
                    <rect width={text.length * 7.3 + 12} height="20" fill={on ? "#2254ed" : color} />
                    <text x="6" y="14" fill={on ? "#fff" : "#0a1743"}>{text}</text>
                  </g>
                )}
                {on && edit && tool === "select" && [0, 1, 2, 3].map(c => (
                  <g key={c}>
                    <rect data-corner={c} x={x + (c % 2) * w - 11 * unit} y={y + (c > 1) * h - 11 * unit} width={22 * unit} height={22 * unit} fill="transparent" stroke="none" />
                    <rect pointerEvents="none" x={x + (c % 2) * w - 4.5 * unit} y={y + (c > 1) * h - 4.5 * unit} width={9 * unit} height={9 * unit} fill="#fff" stroke="#2254ed" strokeWidth={2 * unit} />
                  </g>
                ))}
              </g>
            );
          })}
          {draft.length > 0 && (
            <g stroke="#fff" strokeWidth={2 * unit} fill="#8fb0ff" fillOpacity=".35" pointerEvents="none">
              {tool === "box" && draft.length === 2
                ? <rect x={Math.min(draft[0][0], draft[1][0])} y={Math.min(draft[0][1], draft[1][1])} width={Math.abs(draft[0][0] - draft[1][0])} height={Math.abs(draft[0][1] - draft[1][1])} />
                : <><polygon points={draft.map(p => p.join(",")).join(" ")} />{draft.map(([x, y], i) => <circle key={i} cx={x} cy={y} r={3.5 * unit} fill="#fff" fillOpacity="1" />)}</>}
            </g>
          )}
        </svg>
        {compare && <>
          <i className={s.split} style={{ left: split + "%" }} />
          <input type="range" min="0" max="100" value={split} aria-label="Reveal the original image" onChange={event => setSplit(+event.target.value)} />
        </>}
      </div>
      <p className={s.status}>
        <span>{compare ? "Drag to compare the original with the predictions." : hint}</span>
        <span>{pointer ? `x ${Math.round(pointer[0])}  y ${Math.round(pointer[1])}` : `${Math.round(bounds[2])} × ${Math.round(bounds[3])}`}</span>
      </p>
    </div>
  );
}
