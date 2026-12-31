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
            <label key={key} className="text-sm font-medium capitalize">
              <span className="flex justify-between">{key}<span className="tabular-nums">{display[key]}%</span></span>
              <input className="block w-full" type="range" min="25" max="200" value={display[key]}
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
          <div className="max-h-[70vh] overflow-y-auto">{[
            ["Previous / next image", "← / →"], ["Approve and go to the next image", "A"], ["Save", "S"],
            ["Tools", "V B P W T K E"], ["Choose a class, also for the selected label", "1–9"],
            ["Next suggestion", "N"], ["Accept / reject the selected suggestion", "Enter / Delete"],
            ["Delete the selected label, or the one drawn last", "Delete"],
            ["Undo / redo", "Ctrl / ⌘ Z, Shift Z"], ["Copy / paste all labels", "Ctrl / ⌘ C / V"],
            ["Zoom", "Scroll or + / −"], ["Show the whole photo", "0"], ["Move the photo", "Space and drag"],
            ["Hide or show labels", "H"], ["Cancel drawing, or deselect", "Esc"],
            ["Smart select: label an object", "Click, or drag a box"], ["Smart select: add / leave out a part", "Shift / right click"],
            ["Smart select: another size", "F"], ["Show shortcuts", "?"],
          ].map(([label, keys]) => (
            <div key={label} className="flex items-center justify-between gap-4 border-b py-2.5 text-[15px] last:border-0">{label}<kbd>{keys}</kbd></div>
          ))}</div>
        </DialogContent>
      </Dialog>
      <AssistantLauncher />
    </div>
  );
}
