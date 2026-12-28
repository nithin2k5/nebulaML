"use client";

import { useState } from "react";
import { ArrowRight, CircleHelp, Database, Cpu, ScanLine } from "lucide-react";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "./ui/dialog";

const steps = [
  ["datasets", Database, "Create a project", "Upload images, define classes and label the objects you want to detect."],
  ["training", Cpu, "Train a model", "Freeze a version in your project and start a run. Monitor all runs from Training."],
  ["test", ScanLine, "Test predictions", "Choose a trained model and try an image or webcam feed."],
];

export default function OnboardingTour({ onNavigate }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" title="Getting started" aria-label="Getting started"><CircleHelp /></Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Getting started</DialogTitle>
        <DialogDescription>Follow a project from the first upload to a prediction.</DialogDescription>
        {steps.map(([id, Icon, title, description]) => (
          <button key={id} className="flex items-start gap-3 rounded-lg border p-4 text-left hover:bg-accent"
            onClick={() => { setOpen(false); onNavigate(id); }}>
            <Icon className="shrink-0 text-primary" size={19} />
            <span className="flex-1 text-sm font-semibold">{title}
              <span className="mt-1 block font-normal leading-relaxed text-muted-foreground">{description}</span>
            </span>
            <ArrowRight size={17} />
          </button>
        ))}
      </DialogContent>
    </Dialog>
  );
}
