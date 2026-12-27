"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronDown, Home, Menu } from "lucide-react";
import { navGroups, visibleSteps } from "@/lib/pipeline";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

function Steps({ dataset, activeTab, onSelect }) {
    const [collapsed, setCollapsed] = useState({});
    return (
        <nav aria-label="Project" className="space-y-3">
            <Link href="/dashboard" className="flex items-center gap-3 p-2 text-sm hover:text-violet-300">
                <Home size={16} /> Dashboard
            </Link>
            {navGroups(visibleSteps(dataset.your_role)).map(({ phase, steps }) => (
                <div key={phase.id}>
                    <button className="flex w-full items-center justify-between p-2 text-xs font-medium text-zinc-400"
                        aria-expanded={!collapsed[phase.id]}
                        onClick={() => setCollapsed(prev => ({ ...prev, [phase.id]: !prev[phase.id] }))}>
                        {phase.label}
                        <ChevronDown size={14} className={collapsed[phase.id] ? "-rotate-90" : ""} />
                    </button>
                    {!collapsed[phase.id] && steps.map(({ id, label, icon: Icon }) => (
                        <Link key={id} href={"/project/" + dataset.id + "?tab=" + id} scroll={false}
                            aria-current={activeTab === id ? "page" : undefined} onClick={onSelect}
                            className={cn("flex items-center gap-3 rounded-lg p-2 text-sm",
                                activeTab === id ? "bg-violet-500/15 text-violet-300" : "text-zinc-300 hover:bg-white/5")}>
                            <Icon size={16} /> {label}
                        </Link>
                    ))}
                </div>
            ))}
        </nav>
    );
}

export function MobileProjectMenu(props) {
    const [open, setOpen] = useState(false);
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Project navigation"><Menu /></Button>
            </DialogTrigger>
            <DialogContent aria-describedby={undefined}>
                <DialogTitle>Project navigation</DialogTitle>
                <Steps {...props} onSelect={() => setOpen(false)} />
            </DialogContent>
        </Dialog>
    );
}

export default function ProjectNavigation(props) {
    return (
        <aside className="hidden h-[100dvh] w-52 shrink-0 overflow-y-auto border-r bg-card p-3 lg:block">
            <Steps {...props} />
        </aside>
    );
}
