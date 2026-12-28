"use client";

import { useState } from "react";
import Brand from "@/components/Brand";
import Link from "next/link";
import { ChevronDown, Home, Menu } from "lucide-react";
import { navGroups, visibleSteps } from "@/lib/pipeline";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

function Steps({ dataset, activeTab, onSelect }) {
    const [collapsed, setCollapsed] = useState({});
    return (
        <nav aria-label="Project" className="space-y-2">
            <Brand className="mb-4 mt-1 px-1 text-xl [&_svg]:w-8" />
            <Link href="/dashboard?tab=datasets" className="flex items-center gap-3 border-b p-2 pb-4 text-sm font-medium text-muted-foreground hover:text-primary">
                <Home size={16} /> All projects
            </Link>
            {navGroups(visibleSteps(dataset.your_role)).map(({ phase, steps }) => (
                <div key={phase.id}>
                    <button className="flex w-full items-center justify-between p-2 text-[11px] uppercase tracking-widest font-mono text-muted-foreground"
                        aria-expanded={!collapsed[phase.id]}
                        onClick={() => setCollapsed(prev => ({ ...prev, [phase.id]: !prev[phase.id] }))}>
                        {phase.label}
                        <ChevronDown size={14} className={collapsed[phase.id] ? "-rotate-90" : ""} />
                    </button>
                    {!collapsed[phase.id] && steps.map(({ id, label, icon: Icon }) => (
                        <Link key={id} href={"/project/" + dataset.id + "?tab=" + id} scroll={false}
                            aria-current={activeTab === id ? "page" : undefined} onClick={onSelect}
                            className={cn("flex items-center gap-3 rounded-lg p-2 text-sm",
                                activeTab === id ? "bg-accent text-primary font-semibold" : "text-muted-foreground hover:text-primary hover:bg-muted")}>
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
        <aside className="hidden h-[100dvh] w-60 shrink-0 overflow-y-auto border-r bg-card p-3 lg:block">
            <Steps {...props} />
        </aside>
    );
}
