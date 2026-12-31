"use client";

import { Fragment, useState } from "react";
import { SiHuggingface, SiNvidia, SiOnnx, SiPytorch, SiUltralytics } from "react-icons/si";
import { families } from "../data/registry";
import s from "./models.module.css";

const tasks = [["detect", "Object detection"], ["segment", "Instance segmentation"], ["ocr", "Text recognition"]];

function SeefoldMark(props) {
  return <svg width="1em" height="1em" viewBox="0 0 36 36" fill="currentColor" {...props}><path d="M11 2h19l-5 9H15l15 14-5 9H6l5-9h10L6 11z" /></svg>;
}

const backends = {
  seefold: { name: "Seefold", Icon: SeefoldMark },
  ultralytics: { name: "Ultralytics", Icon: SiUltralytics },
  transformers: { name: "Hugging Face Transformers", Icon: SiHuggingface },
  torchvision: { name: "torchvision", Icon: SiPytorch },
};
const labelled = { detect: "Boxes", segment: "Polygons", ocr: "Boxes with text" };
const returned = { detect: "Class, box, confidence", segment: "Class, box, polygon", ocr: "Text and match status" };
const endpoints = { detect: "/api/inference/predict", segment: "/api/inference/predict", ocr: "/api/inference/read" };

const all = families.flatMap(f => f.models.map(([key, name, params, size, licence]) => ({ key, name, params, size, licence, family: f })));

// A logarithmic parameter axis for each task, in millions: [low, high, ticks].
const axes = { detect: [1.95, 92, [2, 5, 10, 20, 50]], segment: [1.95, 92, [2, 5, 10, 20, 50]], ocr: [40, 460, [50, 100, 200, 400]] };

function short(name) {
  const known = [[/ResNet-(\d+)/, m => "R" + m[1]], [/MobileNet/, () => "MB"], [/VGG/, () => "VGG"], [/Tiny/, () => "T"], [/Small/, () => "S"], [/Base/, () => "B"], [/ ([A-Z])\b/, m => m[1]]];
  for (const [pattern, write] of known) { const m = name.match(pattern); if (m) return write(m); }
  return name;
}

export default function ModelMap() {
  const [task, setTask] = useState("detect");
  const [key, setKey] = useState("yolo11s.pt");
  const model = all.find(m => m.key === key);
  const { name: backend, Icon } = backends[model.family.backend];
  const yolo = model.family.backend === "ultralytics";
  const [low, high, ticks] = axes[task];
  const place = params => Math.log(params / low) / Math.log(high / low) * 100;
  const shown = families.filter(f => f.task === task);

  function pick(next) {
    setTask(next);
    if (model.family.task !== next) setKey({ detect: "yolo11s.pt", segment: "yolo11s-seg.pt", ocr: "trocr-base-handwritten" }[next]);
  }
  const flow = [["You label", labelled[model.family.task]], ["Trained through", backend, Icon], ["Served at", endpoints[model.family.task]], ["Returns", returned[model.family.task]]];

  return (
    <div className={s.map}>
      <div role="group" aria-label="Task" className={s.tasks}>
        {tasks.map(([id, name]) => (
          <button key={id} aria-pressed={task === id} onClick={() => pick(id)}>
            {name}<span>{all.filter(m => m.family.task === id).length}</span>
          </button>
        ))}
      </div>
      <div className={s.body}>
        <div className={s.chart}>
          {Object.keys(backends).filter(id => shown.some(f => f.backend === id)).map(id => (
            <Fragment key={id}>
              <h3>{backends[id].name}</h3>
              {shown.filter(f => f.backend === id).map(f => (
                <div key={f.name} className={s.row} role="group" aria-label={f.name}>
                  <span>{f.name}</span>
                  <div>
                    {f.models.map(([id, name, params]) => (
                      <button key={id} aria-pressed={key === id} aria-label={`${short(name)}: ${name}, ${params} million parameters`} title={`${name} · ${params}M`}
                        style={{ "--x": place(params) + "%" }} onClick={() => setKey(id)}>{short(name)}</button>
                    ))}
                  </div>
                </div>
              ))}
            </Fragment>
          ))}
          <div className={s.axis} aria-hidden="true"><span>Parameters</span><div>{ticks.map(n => <i key={n} style={{ "--x": place(n) + "%" }}>{n}M</i>)}</div></div>
        </div>
        <div className={s.detail} aria-live="polite">
          <h3>{model.name}</h3>
          <dl>
            <div><dt>Parameters</dt><dd>{model.params}M</dd></div>
            <div><dt>Default image size</dt><dd>{model.size} px</dd></div>
            <div><dt>License</dt><dd>{model.licence === "Unspecified" ? "Not declared" : model.licence}</dd></div>
            <div><dt>Commercial-safe projects</dt><dd>{/AGPL|Unspecified/.test(model.licence) ? "Blocked" : "Allowed"}</dd></div>
          </dl>
          <p>{yolo ? "Exports to ONNX, TensorRT, Core ML, OpenVINO, TorchScript, TFLite, Paddle and NCNN." : "Runs on your Seefold server. File export covers YOLO runs only."}</p>
        </div>
      </div>
      <ol className={s.flow} key={model.family.backend + model.family.task}>
        {flow.map(([caption, value, Logo], i) => (
          <li key={caption} style={{ "--i": i }}><span>{caption}</span><strong>{Logo && <Logo aria-hidden="true" />}{value}</strong></li>
        ))}
      </ol>
      <p className={s.stack}>
        Built on <b><SiPytorch aria-hidden="true" />PyTorch</b>, with <b><SiUltralytics aria-hidden="true" />Ultralytics</b>, <b><SiHuggingface aria-hidden="true" />Hugging Face</b> and torchvision
        for training, <b><SiNvidia aria-hidden="true" />NVIDIA</b> CUDA when a GPU is present, and <b><SiOnnx aria-hidden="true" />ONNX</b> on the way out.
      </p>
    </div>
  );
}
