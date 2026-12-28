"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Cpu, Eye, EyeOff, Images, Pause, Play, Plus, RotateCcw, SquareDashedMousePointer, TestTube2, Upload, X } from "lucide-react";
import Photo from "../shared/Photo";
import { families } from "../data/registry";
import { CLASSES, FRAME, crops, inside, predictions, score, truth } from "../data/samples";
import Canvas, { strokeFor } from "./Canvas";
import s from "./workspace.module.css";

const images = [{ name: "race.jpg", view: [0, 0, ...FRAME], split: "train" }, ...crops];
const start = images.map(({ view }) => truth.filter(item => inside(item, view)).map(item => ({ ...item, drawn: item.box })));
const tabs = [["images", "Images", Images], ["annotate", "Annotate", SquareDashedMousePointer], ["train", "Train", Cpu], ["test", "Test", TestTube2]];
const trainable = families.filter(f => f.task !== "ocr");
const plural = (n, word) => n + " " + word + (n === 1 ? "" : "s");
const percent = n => Math.round(n * 100) + "%";

function ImagesView({ count, setCount, splits, setSplit, labels, open, current }) {
  return (
    <div className={s.browser}>
      <header>
        <p><b>{plural(count, "image")}</b> {plural(labels.slice(0, count).flat().length, "label")}</p>
        <button className={s.solid} disabled={count === images.length} onClick={() => setCount(images.length)}>
          {count === images.length ? <><Check size={16} aria-hidden="true" /> All samples added</> : <><Upload size={16} aria-hidden="true" /> Add 4 samples</>}
        </button>
      </header>
      <ul>
        {images.slice(0, count).map((image, i) => (
          <li key={image.name} data-current={current === i}>
            <button aria-label={"Annotate " + image.name} onClick={() => open(i)}>
              <Photo view={image.view} />
              <span>{labels[i].map((item, n) => {
                const [x, y, w, h] = item.box, [vx, vy, vw, vh] = image.view;
                return item.cls === 0 && <i key={n} style={{ left: (x - vx) / vw * 100 + "%", top: (y - vy) / vh * 100 + "%", width: w / vw * 100 + "%", height: h / vh * 100 + "%" }} />;
              })}</span>
            </button>
            <div>
              <span>{image.name}</span>
              <select aria-label={"Split for " + image.name} value={splits[i]} onChange={event => setSplit(i, event.target.value)}>
                <option>train</option><option>val</option><option>test</option>
              </select>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Classes({ classes, setClasses, items, all, cls, setCls, hidden, setHidden, selected, assign }) {
  const [name, setName] = useState("");
  const clean = name.trim();
  const taken = classes.some(c => c.toLowerCase() === clean.toLowerCase());
  return (
    <section>
      <h3>Classes</h3>
      <ul className={s.classes}>
        {classes.map((label, i) => {
          const off = hidden.includes(i), used = all.some(item => item.cls === i);
          return (
            <li key={label}>
              <button aria-pressed={(selected ? selected.cls : cls) === i} onClick={() => { setCls(i); if (selected) assign(i); }}>
                <i style={{ background: strokeFor(i)[0] }} />{label}<span>{items.filter(item => item.cls === i).length}</span>
              </button>
              {!used && i === classes.length - 1 && i > 2
                ? <button aria-label={"Remove class " + label} onClick={() => { setClasses(classes.slice(0, -1)); if (cls === i) setCls(0); }}><X size={15} /></button>
                : <button aria-label={(off ? "Show " : "Hide ") + label} onClick={() => setHidden(off ? hidden.filter(h => h !== i) : [...hidden, i])}>{off ? <EyeOff size={15} /> : <Eye size={15} />}</button>}
            </li>
          );
        })}
      </ul>
      <form className={s.add} onSubmit={event => {
        event.preventDefault();
        if (!clean || taken || classes.length >= 5) return;
        setClasses([...classes, clean]);
        setCls(classes.length);
        setName("");
      }}>
        <input aria-label="New class name" placeholder={classes.length >= 5 ? "Five classes is the demo limit" : "Add a class"} maxLength={18}
          disabled={classes.length >= 5} value={name} onChange={event => setName(event.target.value)} />
        <button aria-label="Add class" disabled={!clean || taken || classes.length >= 5}><Plus size={16} /></button>
      </form>
      {clean && taken && <p role="status" className={s.note}>That class already exists.</p>}
    </section>
  );
}

// A made-up but well-behaved run: bigger models score higher, and all of it is labelled simulated.
function simulate(params, epochs) {
  const ceiling = .84 + .035 * Math.log10(params);
  return Array.from({ length: epochs + 1 }, (_, i) => {
    const t = i / epochs, noise = Math.sin(i * 1.9 + params) * Math.cos(i * .7) * (1 - t);
    const map = ceiling * (1 - Math.exp(-t * 4.8)) + noise * .035;
    return { loss: .3 + 2.2 * Math.exp(-t * 4.4) + noise * .12, map: Math.max(0, map), precision: Math.max(0, map * 1.03), recall: Math.max(0, map * .97) };
  });
}

function Curve({ points, epochs, field, max, title, format }) {
  const [hover, setHover] = useState(null);
  const W = 520, H = 150, shown = points[hover !== null && hover < points.length ? hover : points.length - 1];
  const X = i => i / epochs * W, Y = v => H - 4 - v / max * (H - 14);
  return (
    <figure className={s.curve}>
      <figcaption><span>{title}</span><b>{format(shown[field])}</b></figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Simulated ${title} at epoch ${points.length - 1}: ${format(points.at(-1)[field])}`}
        onPointerMove={event => { const box = event.currentTarget.getBoundingClientRect(); setHover(Math.round((event.clientX - box.left) / box.width * epochs)); }}
        onPointerLeave={() => setHover(null)}>
        {[0, .5, 1].map(v => <line key={v} x1="0" x2={W} y1={Y(v * max)} y2={Y(v * max)} />)}
        {hover !== null && hover < points.length && <line data-cursor x1={X(hover)} x2={X(hover)} y1="0" y2={H} />}
        <polyline points={points.map((p, i) => X(i).toFixed(1) + "," + Y(p[field]).toFixed(1)).join(" ")} />
      </svg>
      <div><span>0</span><span>epoch {hover !== null && hover < points.length ? hover : epochs}</span></div>
    </figure>
  );
}

function TrainView({ config, setConfig, run, setRun, labels, test }) {
  const model = trainable.flatMap(f => f.models.map(m => ({ key: m[0], name: m[1], params: m[2], size: m[3], licence: m[4], family: f }))).find(m => m.key === config.model);
  const history = useMemo(() => simulate(model.params, config.epochs), [model.params, config.epochs]);
  const root = useRef(null);
  const [visible, setVisible] = useState(true);
  const done = run.epoch >= config.epochs;

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!run.playing || !visible) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { setRun({ playing: false, epoch: config.epochs }); return; }
    const timer = setInterval(() => setRun(old => {
      const epoch = Math.min(config.epochs, old.epoch + 1);
      return { epoch, playing: epoch < config.epochs };
    }), 9000 / config.epochs);
    return () => clearInterval(timer);
  }, [run.playing, visible, config.epochs, setRun]);

  const change = (key, value) => { setConfig({ ...config, [key]: value }); setRun({ epoch: 0, playing: false }); };
  const now = history[Math.min(run.epoch, config.epochs)];
  const points = history.slice(0, run.epoch + 1);
  return (
    <div ref={root} className={s.trainer}>
      <div className={s.form}>
        <label>Model
          <select value={config.model} onChange={event => change("model", event.target.value)}>
            {trainable.map(f => <optgroup key={f.name} label={f.name}>{f.models.map(m => <option key={m[0]} value={m[0]}>{m[1]}</option>)}</optgroup>)}
          </select>
        </label>
        <label>Epochs
          <select value={config.epochs} onChange={event => change("epochs", +event.target.value)}>{[25, 50, 100, 300].map(n => <option key={n}>{n}</option>)}</select>
        </label>
        <label>Batch size
          <select value={config.batch} onChange={event => change("batch", +event.target.value)}>{[8, 16, 32].map(n => <option key={n}>{n}</option>)}</select>
        </label>
        <dl>
          <div><dt>Labels</dt><dd>{model.family.task === "segment" ? "polygons" : "boxes"}</dd></div>
          <div><dt>Backend</dt><dd>{model.family.backend}</dd></div>
          <div><dt>Parameters</dt><dd>{model.params}M</dd></div>
          <div><dt>Image size</dt><dd>{model.size}</dd></div>
          <div><dt>Licence</dt><dd>{model.licence}</dd></div>
        </dl>
      </div>
      <div className={s.progress}>
        <header>
          <p>Epoch <b>{run.epoch}</b> of {config.epochs}</p>
          <button className={s.solid} disabled={!labels} onClick={() => setRun(done ? { epoch: 0, playing: true } : { ...run, playing: !run.playing })}>
            {run.playing ? <><Pause size={15} aria-hidden="true" /> Pause</> : done ? <><RotateCcw size={15} aria-hidden="true" /> Run again</> : <><Play size={15} aria-hidden="true" /> {run.epoch ? "Resume" : "Start simulated run"}</>}
          </button>
        </header>
        <i className={s.bar}><i style={{ transform: `scaleX(${run.epoch / config.epochs})` }} /></i>
        {labels ? <div className={s.curves}>
          <Curve points={points} epochs={config.epochs} field="loss" max={2.8} title="Box loss" format={n => n.toFixed(3)} />
          <Curve points={points} epochs={config.epochs} field="map" max={1} title="Validation mAP50" format={percent} />
        </div> : <p role="status">Label at least one image before training.</p>}
        <footer>
          <dl>
            <div><dt>Precision</dt><dd>{run.epoch ? percent(now.precision) : "–"}</dd></div>
            <div><dt>Recall</dt><dd>{run.epoch ? percent(now.recall) : "–"}</dd></div>
            <div><dt>mAP50</dt><dd>{run.epoch ? percent(now.map) : "–"}</dd></div>
          </dl>
          <button className={s.text} onClick={test}>Test on an image</button>
        </footer>
      </div>
    </div>
  );
}

export default function Workspace() {
  const [tab, setTab] = useState("annotate");
  const [count, setCount] = useState(5);
  const [splits, setSplits] = useState(images.map(i => i.split));
  const [current, setCurrent] = useState(0);
  const [labels, setLabels] = useState(start);
  const [past, setPast] = useState([]);
  const [classes, setClasses] = useState(CLASSES);
  const [cls, setCls] = useState(0);
  const [hidden, setHidden] = useState([]);
  const [selected, setSelected] = useState(1);
  const [config, setConfig] = useState({ model: "yolo11n.pt", epochs: 50, batch: 16 });
  const [run, setRun] = useState({ epoch: 0, playing: false });
  const [threshold, setThreshold] = useState(.25);
  const [masks, setMasks] = useState(false);
  const [compare, setCompare] = useState(false);
  const [pick, setPick] = useState(null);

  const image = images[current];
  const items = labels[current];
  const chosen = selected === null ? null : items[selected] || null;

  function write(next, remember = true) {
    if (remember) setPast(old => [...old.slice(-40), { labels, current }]);
    setLabels(old => old.map((row, i) => i === current ? next(row) : row));
  }
  const edit = {
    canUndo: past.length > 0,
    add(item) { write(row => [...row, item]); setSelected(items.length); if (hidden.includes(item.cls)) setHidden(hidden.filter(h => h !== item.cls)); },
    change(i, patch, remember) { write(row => row.map((item, n) => n === i ? { ...item, ...patch } : item), remember); },
    remove(i) { write(row => row.filter((_, n) => n !== i)); setSelected(null); },
    undo() {
      const last = past.at(-1);
      if (!last) return;
      setLabels(last.labels);
      setCurrent(last.current);
      setPast(past.slice(0, -1));
      setSelected(null);
    },
  };

  const found = useMemo(() => {
    const local = truth.filter(item => inside(item, image.view));
    const output = predictions.filter(item => inside(item, image.view));
    return { ...score(output, local, threshold), labels: local.length };
  }, [image, threshold]);
  const shown = masks ? found.results.filter(r => r.mask) : found.results;

  function openImage(i) { setCurrent(i); setSelected(null); setPick(null); setCompare(false); }
  const strip = (
    <div className={s.strip} role="group" aria-label="Sample images">
      {images.slice(0, count).map((item, i) => (
        <button key={item.name} aria-label={item.name} aria-pressed={current === i} onClick={() => openImage(i)}><Photo view={item.view} /></button>
      ))}
    </div>
  );

  return (
    <div className={s.app}>
      <aside className={s.side}>
        <p><b>Track meet</b><span>Sample project</span></p>
        <nav aria-label="Sample project">
          {tabs.map(([id, name, Icon]) => (
            <button key={id} aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>
              <Icon size={17} aria-hidden="true" />{name}
              {id === "images" && <span>{count}</span>}
              {id === "train" && run.epoch > 0 && <span>{percent(run.epoch / config.epochs)}</span>}
            </button>
          ))}
        </nav>
        <p className={s.disclosure}>Edits stay in this browser tab. Training and predictions here are simulated.</p>
      </aside>
      <div className={s.main} data-tab={tab}>
        {tab === "images" && <ImagesView {...{ count, setCount, splits, labels, current }}
          setSplit={(i, value) => setSplits(splits.map((old, n) => n === i ? value : old))}
          open={i => { openImage(i); setTab("annotate"); }} />}
        {tab === "annotate" && <>
          <div className={s.work}>
            <Canvas key={image.name} {...{ image, items, classes, hidden, selected, cls, edit }} onSelect={setSelected} label={item => classes[item.cls]} />
            {strip}
          </div>
          <div className={s.inspector}>
            <Classes {...{ classes, setClasses, items, cls, setCls, hidden, setHidden }} all={labels.flat()} selected={chosen}
              assign={i => edit.change(selected, { cls: i }, true)} />
            <section>
              <h3>{plural(items.length, "label")}</h3>
              <ul className={s.list}>
                {items.map((item, i) => (
                  <li key={i}><button aria-pressed={selected === i} onClick={() => setSelected(selected === i ? null : i)}>
                    <span>{classes[item.cls]}</span><code>{item.box.slice(2).map(Math.round).join(" × ")}</code>
                  </button></li>
                ))}
                {!items.length && <li className={s.note}>Nothing labelled yet. Draw a box to begin.</li>}
              </ul>
            </section>
          </div>
        </>}
        {tab === "train" && <TrainView {...{ config, setConfig, run, setRun }} labels={labels.some(row => row.length)} test={() => setTab("test")} />}
        {tab === "test" && <>
          <div className={s.work}>
            <Canvas key={image.name} image={image} items={shown.map(r => ({ ...r, origin: r.box }))} classes={CLASSES} masks={masks}
              selected={pick} onSelect={setPick} label={item => CLASSES[item.cls] + " " + item.score.toFixed(2)} compare={compare} onCompare={setCompare}
              extra={[["Detection", false], ["Segmentation", true]].map(([name, value]) => (
                <button key={name} className={s.mode} aria-pressed={masks === value} onClick={() => { setMasks(value); setPick(null); }}>{name}</button>
              ))} />
            {strip}
          </div>
          <div className={s.inspector}>
            <section>
              <label className={s.slider}><span>Confidence <b>{threshold.toFixed(2)}</b></span>
                <input type="range" min="0.05" max="0.99" step="0.01" value={threshold} onChange={event => { setThreshold(+event.target.value); setPick(null); }} />
              </label>
              <dl className={s.scores}>
                <div><dt>Precision</dt><dd>{found.results.length ? percent(found.precision) : "–"}</dd></div>
                <div><dt>Recall</dt><dd>{found.labels ? percent(found.recall) : "–"}</dd></div>
                <div><dt>Missed</dt><dd>{found.missed.length}</dd></div>
              </dl>
            </section>
            <section>
              <h3>{plural(shown.length, "prediction")}</h3>
              <ul className={s.list}>
                {shown.map((item, i) => (
                  <li key={i}><button aria-pressed={pick === i} onClick={() => setPick(pick === i ? null : i)}>
                    <span>{CLASSES[item.cls]}{!item.correct && <em>wrong</em>}</span><i><i style={{ transform: `scaleX(${item.score})` }} /></i><code>{item.score.toFixed(2)}</code>
                  </button></li>
                ))}
                {!shown.length && <li className={s.note}>No predictions at this confidence.</li>}
              </ul>
            </section>
          </div>
        </>}
      </div>
    </div>
  );
}
