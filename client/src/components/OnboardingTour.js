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
      <DialogContent className="gap-0">
        <DialogTitle>Getting started</DialogTitle>
        <DialogDescription className="mb-7">Follow a project from the first upload to a prediction.</DialogDescription>
        {steps.map(([id, Icon, title, description]) => (
          <button key={id} className="group flex items-start gap-4 border-t py-5 text-left hover:text-primary"
            onClick={() => { setOpen(false); onNavigate(id); }}>
            <Icon className="shrink-0 text-primary" size={19} />
            <span className="flex-1 text-lg font-medium leading-tight tracking-[-.02em]">{title}
              <span className="mt-1.5 block text-[15px] font-normal leading-relaxed tracking-normal text-muted-foreground">{description}</span>
            </span>
            <ArrowRight size={18} className="mt-0.5 transition-transform group-hover:translate-x-1" />
          </button>
        ))}
      </DialogContent>
    </Dialog>
  );
}
