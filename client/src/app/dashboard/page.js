"use client";

import { useState, useEffect } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import ProtectedRoute from "@/components/ProtectedRoute";
import DashboardStats from "@/components/DashboardStats";
import { PanelSkeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

// Only one tab is on screen at a time, so load each on demand rather than
// shipping all of them (recharts, jszip, webcam) in the dashboard bundle.
const lazyTab = (loader) => dynamic(loader, { loading: () => <PanelSkeleton /> });

const DatasetsTab = lazyTab(() => import("@/components/DatasetsTab"));
const TrainingTab = lazyTab(() => import("@/components/TrainingTab"));
const TestTab = lazyTab(() => import("@/components/TestTab"));
const ModelsTab = lazyTab(() => import("@/components/ModelsTab"));
const SettingsTab = lazyTab(() => import("@/components/SettingsTab"));
const ProfileTab = lazyTab(() => import("@/components/ProfileTab"));
const ChatbotTab = lazyTab(() => import("@/components/ChatbotTab"));
const HelpContactTab = lazyTab(() => import("@/components/HelpContactTab"));
const OnboardingTour = dynamic(() => import("@/components/OnboardingTour"), { ssr: false });
import {
  Search, Activity, Database, Zap, Cpu, Box,
  Settings, LogOut, Menu, X, ChevronLeft, ChevronRight, UserCircle, MessageSquare, LifeBuoy
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { API_ENDPOINTS } from "@/lib/config";

const tabs = [
  ["dashboard", "Overview", Activity, DashboardStats],
  ["datasets", "Projects", Database, DatasetsTab],
  ["training", "Training", Cpu, TrainingTab],
  ["test", "Test", Zap, TestTab],
  ["models", "Models", Box, ModelsTab],
  ["chat", "Assistant", MessageSquare, ChatbotTab],
  ["settings", "Settings", Settings, SettingsTab],
  ["profile", "Profile", UserCircle, ProfileTab],
  ["help", "Help & contact", LifeBuoy, HelpContactTab],
];

export default function DashboardPage() {
  const [activeTab, setActiveTab] = useState("dashboard");
  const [create, setCreate] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [search, setSearch] = useState(false);
  const { logout } = useAuth();
  const [, title, , Content] = tabs.find(([id]) => id === activeTab) || tabs[0];

  function navigate(id, newProject = false) {
    setCreate(newProject);
    setActiveTab(id);
    setMobile(false);
    setSearch(false);
  }

  useEffect(() => {
    function shortcut(event) {
      if (event.key === "Escape") setMobile(false);
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" &&
          !document.querySelector('[role="dialog"]')) {
        event.preventDefault();
        setSearch(true);
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  const small = collapsed && !mobile;
  return (
    <ProtectedRoute>
      <OnboardingTour />
      <div className="flex h-[100dvh] overflow-hidden bg-background text-foreground">
        {mobile && <button className="fixed inset-0 z-40 bg-black/70 lg:hidden" aria-label="Close navigation" onClick={() => setMobile(false)} />}
        <aside className={cn("fixed inset-y-0 z-50 flex-col border-r bg-card p-3 lg:static lg:flex",
          small ? "w-16" : "w-56", mobile ? "flex" : "hidden")}>
          <div className="mb-5 flex items-center justify-between px-1">
            {!small && <span className="text-lg font-semibold">Nebula<span className="text-violet-400">ML</span></span>}
            <Button variant="ghost" size="icon" className="hidden lg:flex" aria-label={small ? "Expand sidebar" : "Collapse sidebar"}
              onClick={() => setCollapsed(!collapsed)}>{small ? <ChevronRight /> : <ChevronLeft />}</Button>
            <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Close menu" onClick={() => setMobile(false)}><X /></Button>
          </div>
          <nav aria-label="Workspace" className="flex-1 space-y-1 overflow-y-auto">
            {tabs.map(([id, label, Icon]) => (
              <button key={id} id={"tour-" + id} title={label} aria-label={label} aria-current={activeTab === id ? "page" : undefined}
                className={cn("flex w-full items-center gap-3 rounded-lg p-2.5 text-sm",
                  activeTab === id ? "bg-violet-500/15 text-violet-300" : "text-zinc-400 hover:bg-white/5 hover:text-white")}
                onClick={() => navigate(id)}><Icon size={18} />{!small && label}</button>
            ))}
          </nav>
          <Button variant="ghost" aria-label="Sign out" onClick={logout}><LogOut />{!small && "Sign out"}</Button>
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4 sm:px-8">
            <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open navigation" onClick={() => setMobile(true)}><Menu /></Button>
            <span className="text-sm text-zinc-400">{title}</span>
            <Button variant="outline" size="sm" className="ml-auto" onClick={() => setSearch(true)}>
              <Search /> Search <kbd className="hidden text-zinc-400 sm:inline">⌘ / Ctrl K</kbd>
            </Button>
          </header>
          <main key={activeTab} className="flex-1 overflow-y-auto">
            <div className="mx-auto max-w-7xl p-4 md:p-8">
              <Content onNavigate={navigate} initialCreate={create} />
            </div>
          </main>
        </div>
      </div>
      {search && <WorkspaceSearch navigate={navigate} close={() => setSearch(false)} />}
    </ProtectedRoute>
  );
}

function WorkspaceSearch({ navigate, close }) {
  const { token } = useAuth();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [projects, setProjects] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(API_ENDPOINTS.DATASETS.CARDS, { headers: { Authorization: "Bearer " + token }, signal: controller.signal })
      .then(response => response.ok ? response.json() : Promise.reject())
      .then(data => setProjects(data.datasets))
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [token]);
  const results = [
    ...tabs.map(([id, label]) => ({ key: id, label, open: () => navigate(id) })),
    ...(projects || []).map(({ id, name }) => ({
      key: "project-" + id, label: name, open: () => { close(); router.push("/project/" + id); }, project: true
    }))
  ].filter(item => item.label.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 30);
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent>
        <DialogTitle>Go to…</DialogTitle>
        <DialogDescription>Find a project or workspace page. Enter opens the first match.</DialogDescription>
        <Input aria-label="Search workspace" placeholder="Search projects and pages" value={query}
          onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === "Enter") results[0]?.open(); }} />
        <div className="max-h-[45vh] overflow-y-auto">
          {results.map(item => <Button key={item.key} variant="ghost" className="w-full justify-start" onClick={item.open}>
            <span className="truncate">{item.label}</span>{item.project && <span className="ml-auto text-xs">Project</span>}
          </Button>)}
          {failed ? "Projects unavailable" : !projects ? "Loading projects…" : !results.length && "No matches"}
        </div>
      </DialogContent>
    </Dialog>
  );
}
