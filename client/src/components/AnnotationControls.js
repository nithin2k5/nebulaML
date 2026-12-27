"use client";

import { Keyboard, PanelLeft, PanelRight, Scan, SlidersHorizontal } from "lucide-react";
import { AssistantLauncher } from "@/context/AssistantLauncher";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogTrigger } from "@/components/ui/dialog";

export default function AnnotationControls({ focus, setFocus, panel, setPanel, help, setHelp, display, setDisplay }) {
  return (
    <div className="flex items-center gap-1">
      {[["tools", "Tools and classes", PanelLeft], ["actions", "Review and actions", PanelRight]].map(([id, label, Icon]) => (
        <Button key={id} className="lg:hidden" variant="ghost" size="icon" aria-label={label} aria-expanded={panel === id}
          onClick={() => setPanel(panel === id ? null : id)}><Icon /></Button>
      ))}
      <Button variant="outline" className="hidden lg:flex" size="sm" aria-pressed={focus}
        onClick={() => { setPanel(null); setFocus(!focus); }}><Scan /> {focus ? "Show panels" : "Focus"}</Button>
      <Dialog>
        <DialogTrigger asChild><Button size="icon" variant="ghost" aria-label="Image adjustments" title="Image adjustments">
          <SlidersHorizontal />
        </Button></DialogTrigger>
        <DialogContent>
          <DialogTitle>Image adjustments</DialogTitle>
          <DialogDescription>These settings only change how images appear on the canvas.</DialogDescription>
          {["brightness", "contrast"].map(key => (
            <label key={key} className="space-y-2 text-sm capitalize">
              {key} {display[key]}%
              <input className="block w-full accent-violet-500" type="range" min="25" max="200" value={display[key]}
                onChange={e => setDisplay({ ...display, [key]: Number(e.target.value) })} />
            </label>
          ))}
          <Button variant="outline" onClick={() => setDisplay({ brightness: 100, contrast: 100 })}>Reset adjustments</Button>
        </DialogContent>
      </Dialog>
      <Dialog open={help} onOpenChange={setHelp}>
        <DialogTrigger asChild><Button variant="ghost" size="icon" title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts">
          <Keyboard />
        </Button></DialogTrigger>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          {[
            ["Show shortcuts", "?"], ["Previous / next image", "← / →"], ["Select class", "1–9"],
            ["Save", "S"], ["Undo", "Ctrl / ⌘ Z"], ["Delete last annotation", "Delete"],
            ["Copy / paste annotations", "Ctrl / ⌘ C / V"], ["Accept smart mask", "Enter"], ["Cancel drawing", "Esc"],
          ].map(([label, keys]) => (
            <div key={label} className="flex justify-between gap-2 text-sm">{label}<kbd>{keys}</kbd></div>
          ))}
        </DialogContent>
      </Dialog>
      <AssistantLauncher />
    </div>
  );
}
