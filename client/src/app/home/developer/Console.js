"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy, Play } from "lucide-react";
import { API_ENDPOINTS } from "@/lib/config";
import Photo from "../shared/Photo";
import { flockResponse } from "../data/samples";
import s from "./developer.module.css";

const url = API_ENDPOINTS.INFERENCE.PREDICT;
const examples = {
  cURL: c => `curl "${url}" \\
  -H "X-API-Key: $SEEFOLD_API_KEY" \\
  -F "job_id=$JOB_ID" \\
  -F "confidence=${c}" \\
  -F "file=@flock.jpg"`,
  Python: c => `import os
import requests

with open("flock.jpg", "rb") as image:
    response = requests.post(
        "${url}",
        headers={"X-API-Key": os.environ["SEEFOLD_API_KEY"]},
        data={"job_id": os.environ["JOB_ID"], "confidence": ${c}},
        files={"file": image},
        timeout=60,
    )

response.raise_for_status()
for found in response.json()["detections"]:
    print(found["class_name"], found["bbox"])`,
  JavaScript: c => `import { openAsBlob } from "node:fs";

const form = new FormData();
form.append("file", await openAsBlob("flock.jpg"), "flock.jpg");
form.append("job_id", process.env.JOB_ID);
form.append("confidence", "${c}");

const response = await fetch("${url}", {
  method: "POST",
  headers: { "X-API-Key": process.env.SEEFOLD_API_KEY },
  body: form,
});

if (!response.ok) throw new Error(await response.text());
const { detections } = await response.json();`,
};

function highlight(source) {
  return source.split(/("[^"\n]*"|\b(?:import|with|as|from|for|in|await|const|if|throw|new|print|curl)\b|\b\d+(?:\.\d+)?\b)/g)
    .map((part, i) => i % 2 ? <span key={i} data-kind={part[0] === '"' ? "string" : /\d/.test(part[0]) ? "number" : "word"}>{part}</span> : part);
}

export default function Console() {
  const [language, setLanguage] = useState("Python");
  const [confidence, setConfidence] = useState(.6);
  const [sent, setSent] = useState(null); // confidence of the last example run
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState(0);
  const [copied, setCopied] = useState("");
  const root = useRef(null);
  const timer = useRef(null);
  const code = examples[language](confidence.toFixed(2));
  const result = sent === null ? null : flockResponse(sent);

  function run(value) {
    clearTimeout(timer.current);
    setBusy(true);
    timer.current = setTimeout(() => { setSent(value); setActive(0); setBusy(false); }, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 900);
  }
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) { observer.disconnect(); run(.6); }
    }, { threshold: .35 });
    observer.observe(root.current);
    return () => { observer.disconnect(); clearTimeout(timer.current); };
  }, []);
  useEffect(() => {
    if (!copied) return;
    const reset = setTimeout(() => setCopied(""), 2200);
    return () => clearTimeout(reset);
  }, [copied]);

  async function copy() {
    try { await navigator.clipboard.writeText(code); setCopied("Copied"); }
    catch { getSelection()?.selectAllChildren(root.current.querySelector("code")); setCopied("Selected, press copy"); }
  }

  return (
    <div ref={root} className={s.console}>
      <div className={s.request}>
        <div className={s.bar}>
          <div role="group" aria-label="Language">
            {Object.keys(examples).map(name => <button key={name} aria-pressed={language === name} onClick={() => setLanguage(name)}>{name}</button>)}
          </div>
          <button onClick={copy} aria-live="polite">{copied === "Copied" ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}{copied || "Copy"}</button>
        </div>
        <pre tabIndex={0} aria-label={language + " request"}><code>{highlight(code)}</code></pre>
        <div className={s.send}>
          <label><span>confidence <b>{confidence.toFixed(2)}</b></span>
            <input type="range" min="0.05" max="0.99" step="0.01" value={confidence} onChange={event => setConfidence(+event.target.value)} />
          </label>
          <button onClick={() => run(confidence)} disabled={busy}><Play size={14} fill="currentColor" aria-hidden="true" />{busy ? "Running" : "Run example"}</button>
        </div>
      </div>
      <div className={s.reply}>
        <div className={s.frame} data-busy={busy}>
          <Photo src="/samples/flock.webp" alt="Seven sheep in a field, the photo sent in the request" />
          {!busy && result?.detections.map(({ bbox: [x, y, x2, y2], class_name }, i) => (
            <button key={sent + "-" + i} aria-label={`${class_name}, detection ${i + 1}`} aria-pressed={active === i} onClick={() => setActive(i)} onPointerEnter={() => setActive(i)}
              style={{ left: x / 15.36 + "%", top: y / 10.24 + "%", width: (x2 - x) / 15.36 + "%", height: (y2 - y) / 10.24 + "%", animationDelay: i * 55 + "ms", zIndex: x2 - x < 60 ? 2 : 1 }} />
          ))}
          <i />
        </div>
        <div className={s.json} data-busy={busy} role="region" aria-label="Sample response">
          <p><span role="status">{busy ? "Waiting for the sample" : result ? result.num_detections + " detections" : "Ready"}</span><span>Sample response, nothing is sent</span></p>
          {result && (
            <ol>
              {result.detections.map((d, i) => (
                <li key={i}>
                  <button aria-expanded={active === i} onClick={() => setActive(i)} onPointerEnter={() => setActive(i)}>
                    {active === i ? <>
                      {"{ "}<i>&quot;class_id&quot;</i>: {d.class_id}, <i>&quot;class_name&quot;</i>: <b>&quot;{d.class_name}&quot;</b>, <i>&quot;confidence&quot;</i>: <b>{d.confidence}</b>,{"\n  "}
                      <i>&quot;bbox&quot;</i>: [{d.bbox.join(", ")}],{"\n  "}
                      <i>&quot;bbox_normalized&quot;</i>: [{d.bbox_normalized.join(", ")}]{" }"}
                    </> : <>{"{ "}<i>&quot;class_name&quot;</i>: &quot;{d.class_name}&quot;, <i>&quot;confidence&quot;</i>: {d.confidence}, …{" }"}</>}
                  </button>
                </li>
              ))}
              {!result.num_detections && <li>[ ]  Nothing reached that confidence.</li>}
            </ol>
          )}
        </div>
      </div>
    </div>
  );
}
