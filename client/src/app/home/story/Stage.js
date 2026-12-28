"use client";

import Photo from "../shared/Photo";
import { CLASSES, FULL, broadway, hongKongResponse, iou, sanFrancisco, sanFranciscoFound, score, taxis } from "../data/samples";
import s from "./stage.module.css";

const CLOSE = [0, 624, 600, 400];
const clamp = n => Math.min(1, Math.max(0, n));
const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const smooth = t => t * t * (3 - 2 * t);
const percent = n => (n * 100).toFixed(1) + "%";

// The photo on each stage.
const photos = [
  ["barcelona", "Taxis on a square in Barcelona, next to the other photos of the dataset"],
  ["broadway", "Taxis on Broadway in New York, being labeled"],
  ["brooklyn", "Taxi on the Brooklyn Bridge, in a training batch"],
  ["san-francisco", "Street in San Francisco, with predictions compared to labels"],
  ["hong-kong", "Taxi in Hong Kong, with the returned detections"],
];
const source = name => `/samples/${name}.webp`;
const others = taxis.slice(1);

// Where the shared photo sits in each stage: [x, y, scale] in percent of the frame.
const places = [[0, 0, .49], [0, 0, 1], [0, 0, .235], [0, 0, 1], [0, 0, .56]];

function Box({ item, view = FULL, kind, label, below, grow = 1 }) {
  const [x, y, w, h] = item.box;
  const place = {
    left: (x - view[0]) / view[2] * 100 + "%", top: (y - view[1]) / view[3] * 100 + "%",
    width: w * grow / view[2] * 100 + "%", height: h * grow / view[3] * 100 + "%",
  };
  return <div className={s.box} data-kind={kind} data-below={below} style={place}>{label && <span>{label}</span>}</div>;
}

function Dataset({ progress }) {
  const shown = Math.round(clamp(progress * 1.5) * others.length);
  const totals = CLASSES.map((_, c) => taxis.slice(0, shown + 1).reduce((sum, { counts }) => sum + counts[c], 0));
  const splits = ["train", "val", "test"].map(name => [name, taxis.slice(0, shown + 1).filter(t => t.split === name).length]);
  return (
    <>
      <div className={s.sheet}>
        {others.map(({ name, split }, i) => (
          <div key={name} data-shown={i < shown}><Photo src={source(name)} /><span>{split}</span></div>
        ))}
      </div>
      <div className={s.deck} style={{ "--top": 54 }}>
        <div className={s.dataset}>
          <div>
            <p><b>{shown + 1}</b> images</p>
            <div className={s.splits}>{splits.map(([name, n]) => <span key={name} style={{ flexGrow: n }} data-empty={!n}>{name} {n}</span>)}</div>
          </div>
          <dl>
            {CLASSES.map((name, c) => (
              <div key={name}><dt>{name}</dt><dd><i style={{ transform: `scaleX(${totals[c] / 64})` }} /></dd><dd>{totals[c]}</dd></div>
            ))}
          </dl>
        </div>
      </div>
    </>
  );
}

function annotate(progress) {
  const drawing = clamp(progress / .5) * broadway.length;
  const zoom = smooth(clamp((progress - .5) / .14));
  const trace = clamp((progress - .64) / .3);
  return { drawing, zoom, trace, view: lerp(FULL, CLOSE, zoom) };
}

function Annotation({ progress }) {
  const { drawing, zoom, trace, view } = annotate(progress);
  const last = Math.min(broadway.length - 1, Math.floor(drawing));
  return (
    <>
      {zoom < 1 && broadway.slice(0, last + 1).map((item, i) => {
        const grow = i === last ? smooth(clamp(drawing - i)) : 1;
        return grow > .02 && <Box key={i} item={item} view={view} grow={grow} kind={i === last && drawing < broadway.length ? "active" : undefined}
          label={item.box[2] > 200 || i === last ? CLASSES[item.cls] : null} />;
      })}
      {zoom > 0 && (
        <svg viewBox={view.join(" ")} className={s.mask}>
          <path d={broadway[0].mask} pathLength="1" strokeDasharray="1" strokeDashoffset={1 - trace} fillOpacity={clamp((trace - .9) * 10) * .6} />
        </svg>
      )}
    </>
  );
}

function AnnotationDeck({ progress }) {
  const { drawing, zoom } = annotate(progress);
  const item = zoom > 0 ? broadway[0] : broadway[Math.min(broadway.length - 1, Math.floor(drawing))];
  const [x, y, w, h] = item.box;
  return (
    <div className={s.deck} style={{ "--top": 69 }}>
      <div className={s.annotate}>
        <ul>{CLASSES.map((name, c) => <li key={name} data-on={item.cls === c}><kbd>{c + 1}</kbd>{name}</li>)}</ul>
        <p>{zoom > 0 ? "polygon" : "box"}<span>x {x}</span><span>y {y}</span><span>w {w}</span><span>h {h}</span></p>
      </div>
    </div>
  );
}

const augmented = [["flip", "london", "scaleX(-1)"], ["brightness", "toronto", "none", "brightness(1.6)"], ["blur", "bangkok", "none", "blur(1.6px)"]];
const EPOCHS = 100;
const history = Array.from({ length: EPOCHS + 1 }, (_, i) => {
  const t = i / EPOCHS, noise = Math.sin(i * 1.7) * Math.cos(i * .61) * (1 - t);
  return { loss: .34 + 2.3 * Math.exp(-t * 4.6) + noise * .13, map: .944 * (1 - Math.exp(-t * 5.4)) + noise * .035 };
});

function Training({ progress, narrow }) {
  const epoch = Math.round(clamp(progress * 1.12) * EPOCHS);
  const now = history[epoch];
  const w = narrow ? 340 : 640, h = narrow ? 190 : 410;
  const X = i => 4 + i / EPOCHS * (w - 8);
  const line = (key, max) => history.slice(0, epoch + 1).map((p, i) => X(i).toFixed(1) + "," + (h - 6 - p[key] / max * (h - 22)).toFixed(1)).join(" ");
  return (
    <>
      <div className={s.batch}>
        {augmented.map(([name, photo, transform, filter]) => (
          <div key={name}><Photo src={source(photo)} style={{ transform, filter }} /><span>{name}</span></div>
        ))}
      </div>
      <div className={s.deck} style={{ "--top": narrow ? 22 : 24 }}>
        <div className={s.train}>
          <dl>
            {[["model_name", "yolo11n.pt"], ["epochs", "100"], ["batch_size", "16"], ["img_size", "640"], ...(narrow ? [] : [["optimizer", "auto"], ["seed", "0"]])].map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          </dl>
          <div>
            <p><span>epoch <b>{epoch}</b></span><span data-line="loss">box loss <b>{now.loss.toFixed(2)}</b></span><span data-line="map">mAP50 <b>{Math.max(0, now.map).toFixed(2)}</b></span></p>
            <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Simulated run: loss falls while validation mAP50 rises over 100 epochs">
              {[0, 1, 2, 3, 4].map(i => <line key={i} x1="0" x2={w} y1={h - 6 - i * (h - 22) / 4} y2={h - 6 - i * (h - 22) / 4} />)}
              <polyline data-line="loss" points={line("loss", 2.8)} />
              <polyline data-line="map" points={line("map", 1)} />
              <circle cx={X(epoch)} cy={h - 6 - now.map * (h - 22)} r="4.5" />
            </svg>
          </div>
        </div>
      </div>
    </>
  );
}

const verdict = score(sanFranciscoFound, sanFrancisco, .25);
const overlaps = (a, b) => iou(a.box, b.box) > .5;
const mistake = item => sanFrancisco.some(label => overlaps(label, item)) ? "wrong class" : "background";
const missed = verdict.missed.filter(item => !verdict.results.some(found => overlaps(found, item)));
function Evaluation({ progress }) {
  const wipe = smooth(clamp(progress / .42)) * 100;
  const errors = progress > .52;
  return (
    <>
      <div className={s.layer} style={{ clipPath: `inset(0 0 0 ${wipe}%)` }}>
        {sanFrancisco.map((item, i) => <Box key={i} item={item} kind="truth" label={item.cls === 0 && "label"} />)}
      </div>
      <div className={s.layer} style={{ clipPath: `inset(0 ${100 - wipe}% 0 0)` }}>
        {verdict.results.map((item, i) => (
          <Box key={i} item={item} below={mistake(item) === "wrong class" && !item.correct} kind={errors ? item.correct ? "quiet" : "error" : undefined}
            label={errors ? !item.correct && mistake(item) : item.cls === 0 && "Taxi " + item.score.toFixed(2)} />
        ))}
        {errors && missed.map((item, i) => <Box key={i} item={item} kind="error" label="missed" />)}
      </div>
      {wipe > 0 && wipe < 100 && <i className={s.divider} style={{ left: wipe + "%" }} />}
    </>
  );
}

function EvaluationDeck({ progress }) {
  const t = smooth(clamp(progress / .42));
  return (
    <div className={s.deck} style={{ "--top": 69 }}>
      <dl className={s.metrics}>
        {[["Precision", verdict.precision], ["Recall", verdict.recall], ["mAP50", verdict.map50]].map(([name, value]) => (
          <div key={name}><dt>{name}</dt><dd>{percent(value * t)}</dd></div>
        ))}
      </dl>
    </div>
  );
}

const result = hongKongResponse.detections;
const formats = ["ONNX", "TensorRT", "Core ML", "OpenVINO", "TorchScript", "TFLite", "Paddle", "NCNN"];
const active = progress => Math.min(result.length - 1, Math.floor(clamp((progress - .08) / .75) * result.length));

function Deployment({ progress, narrow }) {
  return result.slice(0, active(progress) + 1).map((d, i) => {
    const [x, y, x2, y2] = d.bbox;
    const on = i === active(progress);
    return <Box key={i} item={{ box: [x, y, x2 - x, y2 - y] }} kind={on ? "active" : undefined} label={narrow && on && d.class_name} />;
  });
}

function DeploymentDeck({ progress }) {
  const index = active(progress);
  const d = result[index];
  return (
    <>
      <div className={s.response}>
        <p><b>POST</b> /api/inference/predict</p>
        <pre>{"{\n"}  <i>&quot;class_name&quot;</i>: <b>&quot;{d.class_name}&quot;</b>,{"\n"}  <i>&quot;confidence&quot;</i>: <b>{d.confidence}</b>,{"\n"}  <i>&quot;bbox&quot;</i>: [<b>{d.bbox.join(", ")}</b>]{"\n}"}</pre>
        <p>detection {index + 1} of {result.length}</p>
      </div>
      <div className={s.exports}>
        <p>best.pt</p>
        <ul>{formats.map((name, i) => <li key={name} data-on={progress > .12 + i * .09}>{name}</li>)}</ul>
      </div>
    </>
  );
}

export default function Stage({ index, progress, narrow = false }) {
  const [x, y, scale] = narrow && index === 4 ? [0, 0, 1] : places[index];
  const view = index === 1 ? annotate(progress).view : FULL;
  return (
    <div className={s.stage} data-narrow={narrow}>
      <div className={s.photo} style={{ transform: `translate(${x}%, ${y}%) scale(${scale})` }}>
        {/* All of them are loaded with the first, so that no stage opens on an empty frame. */}
        {photos.map(([name, alt], i) => (i === index || !narrow) && (
          <div key={name} className={s.shot} data-on={i === index}><Photo src={source(name)} view={i === index ? view : FULL} alt={i === index ? alt : ""} /></div>
        ))}
        {index === 1 && <Annotation progress={progress} />}
        {index === 3 && <Evaluation progress={progress} />}
        {index === 4 && <Deployment progress={progress} narrow={narrow} />}
      </div>
      <div key={index} className={s.scene}>
        {index === 0 && <Dataset progress={progress} />}
        {index === 1 && <AnnotationDeck progress={progress} />}
        {index === 2 && <Training progress={progress} narrow={narrow} />}
        {index === 3 && <EvaluationDeck progress={progress} />}
        {index === 4 && <DeploymentDeck progress={progress} />}
      </div>
    </div>
  );
}
