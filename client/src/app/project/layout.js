"use client";

import { useAuth } from "@/context/AuthContext";
import { useRouter, useParams, useSearchParams } from "next/navigation";
import { useState, useEffect } from "react";
import { Home, Menu, X } from "lucide-react";
import Link from "next/link";
import { Toaster } from 'sonner';
import { cn } from "@/lib/utils";
import { navGroups, stepsForMode, STEPS, visibleSteps } from "@/lib/pipeline";
import { UI_MODES, useUiMode } from "@/lib/uiMode";
import { API_ENDPOINTS } from "@/lib/config";

function GridBackground() {
  return (
    <div className="fixed inset-0 z-0 pointer-events-none opacity-20">
      <div className="absolute inset-0 bg-[linear-gradient(to_right,#a78bfa15_1px,transparent_1px),linear-gradient(to_bottom,#a78bfa15_1px,transparent_1px)] bg-[size:4rem_4rem]" />
    </div>
  );
}

export default function ProjectLayout({ children }) {
    const { user, token, loading, hasPermission } = useAuth();
    const router = useRouter();
    const params = useParams();
    const searchParams = useSearchParams();
    const currentTab = searchParams.get('tab');
    const [role, setRole] = useState(null);
    const [uiMode, setUiMode] = useUiMode();
    const roleSteps = visibleSteps(role);
    const shownSteps = stepsForMode(roleSteps, uiMode, currentTab || "overview");
    const hiddenCount = roleSteps.length - stepsForMode(roleSteps, UI_MODES.SIMPLE).length;
    const [menuOpen, setMenuOpen] = useState(false);
    const currentLabel = STEPS.find(s => s.id === (currentTab || "overview"))?.label || "Project";
    // Choosing a tab in the drawer navigates; close it when the tab changes.
    useEffect(() => { setMenuOpen(false); }, [currentTab]);
    useEffect(() => {
        if (!menuOpen) return;
        const onKey = (e) => { if (e.key === "Escape") setMenuOpen(false); };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [menuOpen]);

    // The per-project role decides which steps are worth offering. hasPermission
    // above reads the global account permissions, which say nothing about this
    // project — so until now an invited annotator was shown Train and Deploy
    // and found out by collecting a 403.
    useEffect(() => {
        if (!params.id || !token) return;
        let cancelled = false;
        fetch(API_ENDPOINTS.DATASETS.GET(params.id), {
            headers: { Authorization: `Bearer ${token}` },
        })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => { if (!cancelled && d) setRole(d.your_role || null); })
            .catch(() => { /* fall back to showing everything */ });
        return () => { cancelled = true; };
    }, [params.id, token]);

    useEffect(() => {
        if (!loading) {
            if (!user) {
                router.push("/login");
            } else if (!hasPermission("view_dataset")) {
                router.push("/unauthorized");
            }
        }
    }, [user, loading, router, hasPermission]);

    if (loading) {
        return (
            <div className="min-h-screen bg-black flex items-center justify-center text-violet-400 text-sm">
                Loading project…
            </div>
        );
    }

    if (!user || !hasPermission("view_dataset")) return null;

    return (
        <div className="min-h-screen bg-black text-white flex cursor-crosshair font-sans">
            <GridBackground />

            {/* Sidebar: fixed on wide screens; on narrow ones (phones, tablets
                held upright) a top bar opens the same sidebar as a drawer, with
                labels, instead of squeezing it to unlabelled icons. */}
            <aside className="hidden md:flex w-64 border-r border-white/20 bg-black/80 backdrop-blur-md flex-col fixed inset-y-0 z-50">
                <div className="h-12 flex items-center justify-start px-4 border-b border-white/20 shrink-0">
                    <div className="flex items-center gap-3 font-bold text-sm text-violet-400">
                        <div className="w-2 h-2 bg-violet-500 shrink-0" />
                        <span className="font-mono tracking-widest uppercase">NBLA_ML</span>
                    </div>
                </div>

                <nav className="flex-1 py-4 px-3 space-y-2 overflow-y-auto">
                    <SidebarItem icon={Home} label="DASHBOARD" href="/dashboard" />

                    {params.id && hiddenCount > 0 && (
                        <ModeSwitch mode={uiMode} onChange={setUiMode} hiddenCount={hiddenCount} />
                    )}

                    {params.id && navGroups(shownSteps).map(({ phase, steps }, i) => (
                        <div key={phase.id} className="space-y-1">
                            <div className="pt-4 pb-2 px-2 text-[10px] font-mono text-gray-500 uppercase tracking-widest">
                                {phase.ambient ? phase.label : `${i + 1} // ${phase.label}`}
                            </div>
                            {steps.map((step) => (
                                <SidebarItem
                                    key={step.id}
                                    icon={step.icon}
                                    label={step.label}
                                    href={`/project/${params.id}?tab=${step.id}`}
                                    active={
                                        currentTab === step.id ||
                                        (step.id === "overview" && !currentTab)
                                    }
                                />
                            ))}
                        </div>
                    ))}
                </nav>

                <div className="p-4 border-t border-white/20 bg-black/40">
                    <div className="flex items-center gap-3 group cursor-pointer">
                        <div className="w-8 h-8 bg-violet-500/20 border border-violet-500/50 flex items-center justify-center text-violet-400 text-xs font-mono font-bold shrink-0 transition-colors group-hover:bg-violet-500 group-hover:text-black">
                            {user.username?.[0]?.toUpperCase()}
                        </div>
                        <div className="overflow-hidden">
                            <p className="text-xs font-mono text-white truncate uppercase">{user.username}</p>
                            <p className="text-[10px] font-mono text-gray-500 truncate uppercase">LICENSE: FREE</p>
                        </div>
                    </div>
                </div>
            </aside>

            <div className="md:hidden fixed top-0 inset-x-0 h-12 z-50 flex items-center gap-3 px-3 border-b border-white/20 bg-black/90 backdrop-blur-md">
                <button
                    type="button"
                    onClick={() => setMenuOpen(true)}
                    aria-label="Open menu"
                    aria-expanded={menuOpen}
                    className="p-2 -ml-1 text-gray-300 hover:text-white"
                >
                    <Menu className="w-5 h-5" />
                </button>
                <span className="text-xs font-mono uppercase tracking-widest text-violet-300 truncate">
                    {currentLabel}
                </span>
            </div>
            {menuOpen && (
                <div className="md:hidden fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label="Menu">
                    <div className="absolute inset-0 bg-black/70" onClick={() => setMenuOpen(false)} />
                    <aside className="absolute inset-y-0 left-0 w-72 max-w-[85vw] border-r border-white/20 bg-black flex flex-col">
                        <button
                            type="button"
                            onClick={() => setMenuOpen(false)}
                            aria-label="Close menu"
                            className="absolute top-2.5 right-2 p-2 text-gray-400 hover:text-white"
                        >
                            <X className="w-5 h-5" />
                        </button>
                <div className="h-12 flex items-center justify-start px-4 border-b border-white/20 shrink-0">
                    <div className="flex items-center gap-3 font-bold text-sm text-violet-400">
                        <div className="w-2 h-2 bg-violet-500 shrink-0" />
                        <span className="font-mono tracking-widest uppercase">NBLA_ML</span>
                    </div>
                </div>

                <nav className="flex-1 py-4 px-3 space-y-2 overflow-y-auto">
                    <SidebarItem icon={Home} label="DASHBOARD" href="/dashboard" />

                    {params.id && hiddenCount > 0 && (
                        <ModeSwitch mode={uiMode} onChange={setUiMode} hiddenCount={hiddenCount} />
                    )}

                    {params.id && navGroups(shownSteps).map(({ phase, steps }, i) => (
                        <div key={phase.id} className="space-y-1">
                            <div className="pt-4 pb-2 px-2 text-[10px] font-mono text-gray-500 uppercase tracking-widest">
                                {phase.ambient ? phase.label : `${i + 1} // ${phase.label}`}
                            </div>
                            {steps.map((step) => (
                                <SidebarItem
                                    key={step.id}
                                    icon={step.icon}
                                    label={step.label}
                                    href={`/project/${params.id}?tab=${step.id}`}
                                    active={
                                        currentTab === step.id ||
                                        (step.id === "overview" && !currentTab)
                                    }
                                />
                            ))}
                        </div>
                    ))}
                </nav>

                <div className="p-4 border-t border-white/20 bg-black/40">
                    <div className="flex items-center gap-3 group cursor-pointer">
                        <div className="w-8 h-8 bg-violet-500/20 border border-violet-500/50 flex items-center justify-center text-violet-400 text-xs font-mono font-bold shrink-0 transition-colors group-hover:bg-violet-500 group-hover:text-black">
                            {user.username?.[0]?.toUpperCase()}
                        </div>
                        <div className="overflow-hidden">
                            <p className="text-xs font-mono text-white truncate uppercase">{user.username}</p>
                            <p className="text-[10px] font-mono text-gray-500 truncate uppercase">LICENSE: FREE</p>
                        </div>
                    </div>
                </div>
            </aside>
                </div>
            )}

            {/* Main Content */}
            <main className="flex-1 pt-12 md:pt-0 md:pl-64 relative z-10 min-w-0">
                {children}
            </main>
            <Toaster />
        </div>
    );
}

function ModeSwitch({ mode, onChange, hiddenCount }) {
    const simple = mode === UI_MODES.SIMPLE;
    return (
        <div className="pt-3 px-1">
            <div
                role="radiogroup"
                aria-label="How many tools to show"
                className="grid grid-cols-2 border border-white/15 text-[10px] font-mono uppercase tracking-wider"
            >
                {[
                    [UI_MODES.SIMPLE, "Simple"],
                    [UI_MODES.ALL, "All tools"],
                ].map(([value, label]) => (
                    <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={mode === value}
                        onClick={() => onChange(value)}
                        className={cn(
                            "py-1.5 transition-colors",
                            mode === value ? "bg-violet-500/20 text-violet-300" : "text-gray-500 hover:text-white"
                        )}
                    >
                        {label}
                    </button>
                ))}
            </div>
            <p className="text-[10px] text-gray-500 mt-1.5 px-1 leading-snug">
                {simple
                    ? `Showing the essentials. ${hiddenCount} more tools (evaluation, monitoring, team…) under "All tools".`
                    : "Showing every tool. Switch to Simple to see just the essentials."}
            </p>
        </div>
    );
}

function SidebarItem({ icon: Icon, label, href, active }) {
    return (
        <Link
            href={href}
            className={cn(
                // py-2 rather than py-3: the nav now carries all twelve steps
                // plus phase headings, and has to fit without scrolling.
                "flex items-center gap-3 px-3 py-2 transition-colors duration-200 text-xs font-mono border border-transparent",
                active
                    ? "bg-violet-500/10 text-violet-400 border-violet-500/30 shadow-[inset_2px_0_0_0_#8b5cf6]"
                    : "text-gray-500 hover:text-white hover:border-white/10"
            )}
        >
            <Icon className={cn("shrink-0", active ? "w-4 h-4 text-violet-400" : "w-4 h-4")} />
            <span>[{label}]</span>
        </Link>
    )
}
