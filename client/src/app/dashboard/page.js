"use client";

import Brand from "@/components/Brand";
import { Suspense, useState, useEffect } from "react";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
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
  Search, LayoutDashboard, FolderClosed, ScanLine, Cpu, Box,
  Settings, LogOut, Menu, ChevronLeft, ChevronRight, UserCircle, MessageSquare, LifeBuoy
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { API_ENDPOINTS } from "@/lib/config";

const tabs = [
  ["dashboard", "Overview", LayoutDashboard, DashboardStats],
  ["datasets", "Projects", FolderClosed, DatasetsTab],
  ["training", "Training", Cpu, TrainingTab],
  ["test", "Test", ScanLine, TestTab],
  ["models", "Models", Box, ModelsTab],
  ["chat", "Assistant", MessageSquare, ChatbotTab],
  ["settings", "Settings", Settings, SettingsTab],
  ["profile", "Profile", UserCircle, ProfileTab],
  ["help", "Help & contact", LifeBuoy, HelpContactTab],
];

export default function DashboardPage() {
  return <Suspense fallback={<PanelSkeleton />}><ProtectedRoute><Workspace /></ProtectedRoute></Suspense>;
}

function Workspace() {
  const tab = useSearchParams().get("tab");
  const [activeTab, title, , Content] = tabs.find(([id]) => id === tab) || tabs[0];
  const [create, setCreate] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [search, setSearch] = useState(false);
  const { logout, user } = useAuth();

  function navigate(id, newProject = false) {
    setCreate(newProject);
    if (activeTab !== id) {
      window.history.pushState(null, "", id === "dashboard" ? "/dashboard" : "/dashboard?tab=" + id);
    }
    setMobile(false);
    setSearch(false);
  }

  useEffect(() => {
    if (activeTab !== "datasets") setCreate(false);
    document.title = title + " · NebulaML";
  }, [activeTab, title]);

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

  function navigation(small) {
    return (
      <>
        <nav aria-label="Workspace" className="flex-1 space-y-1 overflow-y-auto">
          {tabs.map(([id, label, Icon]) => (
            <div key={id}>
              {["dashboard", "settings"].includes(id) && !small && (
                <p className={cn("mb-2 px-3 font-mono text-[11px] uppercase tracking-widest text-muted-foreground",
                  id === "settings" && "mt-6 border-t pt-6")}>{id === "dashboard" ? "Workspace" : "Account"}</p>
              )}
              <button title={label} aria-label={label} aria-current={activeTab === id ? "page" : undefined}
                className={cn("flex w-full items-center gap-3 rounded-md p-3 text-sm font-medium transition-colors",
                  small && "justify-center", activeTab === id ? "bg-accent font-semibold text-primary" : "text-muted-foreground hover:bg-muted hover:text-primary")}
                onClick={() => navigate(id)}><Icon size={18} className="shrink-0" />{!small && label}</button>
            </div>
          ))}
        </nav>
        <div className="mt-4 flex items-center gap-2 border-t pt-3">
          {!small && (
            <button onClick={() => navigate("profile")} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-1 text-left hover:bg-muted">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent font-semibold uppercase text-primary">{user?.username?.[0]}</span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold">{user?.username}</span>
                <span className="block truncate text-xs text-muted-foreground">{user?.email}</span>
              </span>
            </button>
          )}
          <Button size="icon" className="shrink-0" variant="ghost" aria-label="Sign out" title="Sign out" onClick={logout}><LogOut /></Button>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="flex h-[100dvh] overflow-hidden bg-background text-foreground">
        <aside className={cn("hidden shrink-0 flex-col border-r bg-card p-3 lg:flex", collapsed ? "w-[72px]" : "w-60")}>
          <div className="mb-5 flex h-11 items-center justify-between px-1">
            {!collapsed && <Brand className="text-xl [&_svg]:w-8" />}
            <Button variant="ghost" size="icon" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              onClick={() => setCollapsed(!collapsed)}>{collapsed ? <ChevronRight /> : <ChevronLeft />}</Button>
          </div>
          {navigation(collapsed)}
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-16 shrink-0 items-center gap-2 border-b bg-card px-3 sm:px-8">
            <Dialog open={mobile} onOpenChange={setMobile}>
              <DialogTrigger asChild>
                <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open navigation"><Menu /></Button>
              </DialogTrigger>
              <DialogContent className="flex max-h-[92dvh] flex-col" aria-describedby={undefined}>
                <DialogTitle className="sr-only">Workspace navigation</DialogTitle>
                <Brand className="text-xl" />
                {navigation(false)}
              </DialogContent>
            </Dialog>
            <span className="hidden text-sm text-muted-foreground lg:inline">Workspace</span>
            <ChevronRight size={14} className="hidden text-muted-foreground lg:inline" />
            <span className="truncate text-sm font-semibold">{title}</span>
            <Button variant="outline" size="sm" className="ml-auto sm:min-w-52 sm:justify-start sm:bg-background sm:text-muted-foreground" onClick={() => setSearch(true)}>
              <Search /> <span className="hidden sm:inline">Search</span><span className="sr-only sm:hidden">Search</span> <kbd className="ml-auto hidden rounded border bg-card px-1 text-[11px] text-muted-foreground sm:inline">⌘ / Ctrl K</kbd>
            </Button>
            <OnboardingTour onNavigate={navigate} />
            <button aria-label="Open profile" onClick={() => navigate("profile")}
              className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent text-sm font-bold uppercase text-primary hover:ring-2 hover:ring-primary/30", !collapsed && "lg:hidden")}>
              {user?.username?.[0]}
            </button>
          </header>
          <main key={activeTab} className="flex-1 overflow-y-auto">
            <div className="mx-auto max-w-7xl p-4 md:p-8">
              <Content onNavigate={navigate} initialCreate={create} />
            </div>
          </main>
        </div>
      </div>
      {search && <WorkspaceSearch navigate={navigate} close={() => setSearch(false)} />}
    </>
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
