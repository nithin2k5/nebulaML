"use client";

import { useEffect, useRef } from "react";
import { Maximize2, Terminal } from "lucide-react";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "./ui/dialog";

function Output({ text, expanded = false }) {
  const log = useRef(null);
  const follow = useRef(true);
  useEffect(() => {
    if (follow.current) log.current.scrollTop = log.current.scrollHeight;
  }, [text]);
  return (
    <pre ref={log} tabIndex={0} aria-label="Training output"
      onScroll={({ currentTarget: el }) => { follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}
      className={`overflow-auto whitespace-pre-wrap break-words bg-navy p-4 font-mono text-xs leading-6 text-blue-50 ${expanded ? "h-[65dvh]" : "h-64"}`}>
      {text}
    </pre>
  );
}

export default function GamifiedTerminal({ output, isRunning = false }) {
  const text = (typeof output === "string" ? output : JSON.stringify(output, null, 2)) ||
    (isRunning ? "Waiting for training output…" : "No output recorded.");
  return (
    <section className="overflow-hidden rounded border border-navy bg-navy text-white">
      <div className="flex items-center gap-2 border-b border-white/15 py-1.5 pl-4 pr-1.5 text-sm font-medium">
        <Terminal size={16} /> Training log
        <Dialog>
          <DialogTrigger asChild>
            <Button size="icon" variant="ghost" className="ml-auto text-sky hover:bg-white/10 hover:text-white" aria-label="Expand training log"><Maximize2 /></Button>
          </DialogTrigger>
          <DialogContent className="max-w-5xl" aria-describedby={undefined}>
            <DialogTitle>Training log</DialogTitle>
            <Output text={text} expanded />
          </DialogContent>
        </Dialog>
      </div>
      <Output text={text} />
    </section>
  );
}
