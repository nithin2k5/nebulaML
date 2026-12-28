"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { Sparkles } from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Button } from "./ui/button";
import ChatbotTab from "./ChatbotTab";

export default function ChatbotWidget({ launcher }) {
  const [open, setOpen] = useState(false);
  const { user } = useAuth();
  const pathname = usePathname();
  const params = useSearchParams();
  const projectId = pathname === "/annotate" ? params.get("dataset") : pathname.split("/")[2];
  if (!user || !projectId) return null;

  const trigger = (
    <DialogTrigger asChild>
      <Button variant="ghost" size="icon" aria-label="Workspace assistant"
        className="text-primary">
        <Sparkles />
      </Button>
    </DialogTrigger>
  );
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {createPortal(trigger, launcher)}
      <DialogContent className="flex h-[min(640px,90dvh)] flex-col" aria-describedby={undefined}>
        <DialogTitle>Seefold AI</DialogTitle>
        <ChatbotTab compact projectId={projectId} />
      </DialogContent>
    </Dialog>
  );
}
