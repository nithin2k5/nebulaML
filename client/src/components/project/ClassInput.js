"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/**
 * A list of class names. Enter or a comma adds one, and a pasted list adds all of them.
 * `draft` is the text not added yet, held by the parent so that submitting can include it.
 */
export default function ClassInput({ value, onChange, draft, onDraft, label = "Classes", hint, numbered = false }) {
  const [problem, setProblem] = useState("");
  const add = text => {
    const result = addClasses(value, text);
    onChange(result.classes);
    onDraft("");
    setProblem(result.problem);
  };
  return (
    <div>
      <Label htmlFor="class-name">{label}</Label>
      {hint && <p id="class-hint" className="mt-1.5 text-[15px] leading-relaxed text-muted-foreground">{hint}</p>}
      <div className="mt-2.5 flex gap-2.5">
        <Input id="class-name" className="h-12 flex-1" autoComplete="off" autoCapitalize="none" enterKeyHint="enter" maxLength={5000}
          placeholder={value.length ? "Add another" : "Forklift"} value={draft}
          aria-describedby={[hint && "class-hint", problem && "class-problem"].filter(Boolean).join(" ") || undefined} aria-invalid={!!problem}
          onChange={event => {
            const text = event.target.value;
            setProblem("");
            if (/[,;\n]/.test(text)) add(text);
            else onDraft(text);
          }}
          onPaste={event => {
            // A text field drops line breaks, which would join the names together.
            const text = event.clipboardData.getData("text");
            if (/[\n\t]/.test(text.trim())) { event.preventDefault(); add(text); }
          }}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); if (draft.trim()) add(draft); }
            if (event.key === "Backspace" && !draft && value.length) onChange(value.slice(0, -1));
          }} />
        <Button type="button" variant="outline" className="h-12" disabled={!draft.trim()} onClick={() => { add(draft); document.getElementById("class-name").focus(); }}>Add</Button>
      </div>
      {problem && <p id="class-problem" role="alert" className="mt-2 text-[15px] text-destructive">{problem}</p>}
      {value.length > 0 && (
        <ul aria-label="Added classes" className="mt-4 flex max-h-72 flex-wrap gap-2 overflow-y-auto">
          {value.map((name, index) => (
            <li key={name} className="flex min-w-0 max-w-full items-center rounded bg-ice pl-3.5 text-[15px] font-medium text-deep">
              {numbered && <span className="mr-2 font-normal tabular-nums">{index}</span>}
              <span className="truncate" title={name}>{name}</span>
              <button type="button" aria-label={`Remove ${name}`} className="grid h-11 w-10 shrink-0 place-items-center rounded hover:bg-[#cbdaff]"
                onClick={() => { onChange(value.filter(item => item !== name)); document.getElementById("class-name").focus(); }}><X size={15} /></button>
            </li>
          ))}
        </ul>
      )}
      <p role="status" className="sr-only">{value.length} {value.length === 1 ? "class" : "classes"} added</p>
    </div>
  );
}

/** The list with every new name in *text* added, and what was wrong with the others. */
export function addClasses(classes, text) {
  const result = [...classes], repeated = [], long = [];
  for (const name of text.split(/[,;\n\t]/).map(part => part.trim()).filter(Boolean)) {
    if (name.length > 100) long.push(name);
    else if (result.some(other => other.toLowerCase() === name.toLowerCase())) repeated.push(name);
    else result.push(name);
  }
  const problem = long.length ? "A class name can have up to 100 characters."
    : repeated.length ? `${repeated.slice(0, 3).join(", ")} ${repeated.length === 1 ? "is" : "are"} already on the list.` : "";
  return { classes: result, problem };
}
