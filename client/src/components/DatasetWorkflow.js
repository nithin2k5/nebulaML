"use client";

import { ArrowRight, Check, Lock } from "lucide-react";
import { visibleSteps, STATE } from "@/lib/pipeline";

const stages = ["upload", "annotate", "generate", "train", "test", "deploy"];

export default function DatasetWorkflow({ role, states, onNavigate }) {
  const steps = visibleSteps(role).filter(step => stages.includes(step.id));
  if (!steps.length) return null;

  return (
    <section className="workspace-panel">
      <h3 className="mb-3 font-semibold">Project workflow</h3>
      <ol className="divide-y">
        {steps.map(({ id, label, icon: Icon, blurb }) => {
          const { state, reason, blockedBy } = states[id];
          const locked = state === STATE.LOCKED;
          const done = state === STATE.DONE;
          const destination = steps.find(step => step.id === blockedBy);
          return (
            <li key={id}>
              <button className="flex w-full items-center gap-3 rounded-md px-1 py-4 text-left hover:bg-muted sm:px-3"
                onClick={() => onNavigate(destination?.id || id)}>
                <Icon className="shrink-0 text-primary" size={19} />
                <span className="flex-1 text-sm font-semibold">
                  {label}
                  <span className="mt-1 block text-xs font-normal leading-relaxed text-muted-foreground">{reason || blurb}</span>
                </span>
                {done ? <Check className="text-emerald-700" aria-label="Complete" size={18} />
                  : locked ? <span className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="hidden sm:inline">{destination && "Go to " + destination.label}</span><Lock size={15} /></span>
                  : <ArrowRight className="text-primary" size={17} />}
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
