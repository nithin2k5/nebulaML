"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/** A code sample, or the same sample in several languages: { name: source }. The label is for screen readers. */
export default function Code({ label, samples }) {
  const names = Object.keys(samples);
  const [name, setName] = useState(names[0]);
  const [copied, setCopied] = useState("");
  const code = useRef(null);

  useEffect(() => {
    if (!copied) return;
    const reset = setTimeout(() => setCopied(""), 2200);
    return () => clearTimeout(reset);
  }, [copied]);

  async function copy() {
    try { await navigator.clipboard.writeText(samples[name]); setCopied("Copied"); }
    catch { getSelection()?.selectAllChildren(code.current); setCopied("Selected, press copy"); }
  }

  return (
    <div className="mt-6 min-w-0 overflow-hidden rounded bg-navy text-white [&_:focus-visible]:!-outline-offset-4 [&_:focus-visible]:!outline-sky">
      <div className="flex min-h-12 items-center justify-between gap-2 border-b border-[#26376f] px-2 text-sm">
        {names.length > 1 ? (
          <div role="group" aria-label="Language" className="flex">
            {names.map(item => (
              <button key={item} type="button" aria-pressed={item === name} onClick={() => setName(item)}
                className="min-h-12 px-3 text-[#a9b9e6] hover:text-white aria-pressed:text-white aria-pressed:shadow-[inset_0_-2px_#8fb0ff]">{item}</button>
            ))}
          </div>
        ) : <span className="px-3">{name}</span>}
        <button type="button" onClick={copy} aria-label={copied || "Copy " + label} className="grid h-12 w-11 shrink-0 place-items-center text-[#a9b9e6] hover:text-white">
          {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
        </button>
      </div>
      <pre tabIndex={0} role="region" aria-label={label + ", " + name} className="overflow-x-auto p-5 font-mono text-[13px] leading-relaxed text-ice"><code ref={code}>{samples[name]}</code></pre>
      <p role="status" className={copied.startsWith("Selected") ? "border-t border-[#26376f] px-5 py-3 text-sm" : "sr-only"}>{copied}</p>
    </div>
  );
}
