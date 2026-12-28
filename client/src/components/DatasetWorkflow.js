"use client";

import { ArrowRight, Check, Lock } from "lucide-react";
import { visibleSteps, STATE } from "@/lib/pipeline";

const stages = ["upload", "annotate", "generate", "train", "test", "deploy"];

export default function DatasetWorkflow({ role, states, onNavigate }) {
  const steps = visibleSteps(role).filter(step => stages.includes(step.id));
  if (!steps.length) return null;

  return (
    <section className="min-w-0">
      <h3 className="section-heading border-b border-input pb-4">Project workflow</h3>
      <ol className="divide-y">
        {steps.map(({ id, label, icon: Icon, blurb }) => {
          const { state, reason, blockedBy } = states[id];
          const locked = state === STATE.LOCKED;
          const done = state === STATE.DONE;
          const destination = steps.find(step => step.id === blockedBy);
          return (
            <li key={id}>
              <button className="group flex w-full items-center gap-4 py-4 text-left hover:text-primary sm:gap-6"
                onClick={() => onNavigate(destination?.id || id)}>
                <Icon className="shrink-0 text-primary" size={19} />
                <span className="flex-1 text-lg font-medium tracking-[-.02em]">
                  {label}
                  <span className="mt-0.5 block text-[15px] font-normal leading-relaxed tracking-normal text-muted-foreground">{reason || blurb}</span>
                </span>
                {done ? <Check className="text-primary" aria-label="Complete" size={18} />
                  : locked ? <span className="flex items-center gap-2 text-sm text-muted-foreground">
                    <span className="hidden sm:inline">{destination && "Go to " + destination.label}</span><Lock size={15} /></span>
                  : <ArrowRight className="text-primary transition-transform group-hover:translate-x-1" size={18} />}
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
