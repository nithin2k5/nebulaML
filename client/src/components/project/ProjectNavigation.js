"use client";

import { useState } from "react";
import Brand from "@/components/Brand";
import Link from "next/link";
import { ArrowLeft, ChevronDown, Menu } from "lucide-react";
import { navGroups, visibleSteps } from "@/lib/pipeline";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

function Steps({ dataset, activeTab, onSelect }) {
    const [collapsed, setCollapsed] = useState({});
    return (
        <nav aria-label="Project" className="space-y-3">
            <Brand className="h-[68px] pl-2 text-[21px]" />
            <Link href="/dashboard?tab=datasets" className="flex min-h-10 items-center gap-3 rounded px-3 text-[15px] text-muted-foreground hover:bg-ice hover:text-deep">
                <ArrowLeft size={16} /> All projects
            </Link>
            {navGroups(visibleSteps(dataset.your_role)).map(({ phase, steps }) => (
                <div key={phase.id} className="border-t border-[#d5dff3] pt-3">
                    <button className="flex min-h-8 w-full items-center justify-between px-3 text-[13px] font-medium text-muted-foreground hover:text-foreground"
                        aria-expanded={!collapsed[phase.id]}
                        onClick={() => setCollapsed(prev => ({ ...prev, [phase.id]: !prev[phase.id] }))}>
                        {phase.label}
                        <ChevronDown size={14} className={collapsed[phase.id] ? "-rotate-90" : ""} />
                    </button>
                    {!collapsed[phase.id] && steps.map(({ id, label, icon: Icon }) => (
                        <Link key={id} href={"/project/" + dataset.id + "?tab=" + id} scroll={false}
                            aria-current={activeTab === id ? "page" : undefined} onClick={onSelect}
                            className={cn("flex min-h-10 items-center gap-3 rounded px-3 text-[15px] [@media(pointer:coarse)]:min-h-11",
                                activeTab === id ? "bg-primary font-medium text-white" : "text-muted-foreground hover:bg-ice hover:text-deep")}>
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
            <DialogContent className="pt-0" aria-describedby={undefined}>
                <DialogTitle className="sr-only">Project navigation</DialogTitle>
                <Steps {...props} onSelect={() => setOpen(false)} />
            </DialogContent>
        </Dialog>
    );
}

export default function ProjectNavigation(props) {
    return (
        <aside className="hidden h-[100dvh] w-60 shrink-0 overflow-y-auto border-r bg-muted px-3 pb-6 lg:block">
            <Steps {...props} />
        </aside>
    );
}
