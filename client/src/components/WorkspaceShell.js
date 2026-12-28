"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import {
  Search, LayoutDashboard, FolderClosed, ScanLine, Cpu, Box,
  Settings, LogOut, Menu, ChevronLeft, ChevronRight, UserCircle, MessageSquare, LifeBuoy
} from "lucide-react";
import Brand from "@/components/Brand";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/context/AuthContext";
import { API_ENDPOINTS } from "@/lib/config";
import { cn } from "@/lib/utils";

const OnboardingTour = dynamic(() => import("@/components/OnboardingTour"), { ssr: false });

export const TABS = [
  ["dashboard", "Overview", LayoutDashboard],
  ["datasets", "Projects", FolderClosed],
  ["training", "Training", Cpu],
  ["test", "Test", ScanLine],
  ["models", "Models", Box],
  ["chat", "Assistant", MessageSquare],
  ["settings", "Settings", Settings],
  ["profile", "Profile", UserCircle],
  ["help", "Help & contact", LifeBuoy],
];

/**
 * The sidebar and top bar around a workspace page. `activeTab` marks the current entry.
 * `beforeLeave` may ask something first: resolve to false to stay on the page.
 */
export default function WorkspaceShell({ activeTab, title, pageKey, beforeLeave, children }) {
  const router = useRouter();
  const onDashboard = usePathname() === "/dashboard";
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [search, setSearch] = useState(false);
  const { logout, user } = useAuth();

  async function leave(go) {
    setMobile(false);
    setSearch(false);
    if (!beforeLeave || await beforeLeave()) go();
  }

  function navigate(id) {
    if (onDashboard && activeTab === id) return leave(() => {});
    const href = id === "dashboard" ? "/dashboard" : "/dashboard?tab=" + id;
    // Within the dashboard only the tab changes, which needs no request.
    leave(() => onDashboard ? window.history.pushState(null, "", href) : router.push(href));
  }

  // Links in the page ask the same question as the sidebar.
  function followLink(event) {
    const link = beforeLeave && event.target.closest("a[href]");
    if (!link || link.target || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    leave(() => router.push(link.getAttribute("href")));
  }

  useEffect(() => { document.title = title + " · Seefold"; }, [title]);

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
          {TABS.map(([id, label, Icon]) => (
            <div key={id} className={cn(id === "settings" && "mt-4 border-t border-[#d5dff3] pt-4")}>
              <button title={label} aria-label={label} aria-current={activeTab === id ? "page" : undefined}
                className={cn("flex min-h-11 w-full items-center gap-3 rounded px-3 text-[15px]",
                  small && "justify-center", activeTab === id ? "bg-primary font-medium text-white" : "text-muted-foreground hover:bg-ice hover:text-deep")}
                onClick={() => navigate(id)}><Icon size={18} className="shrink-0" />{!small && label}</button>
            </div>
          ))}
        </nav>
        <div className="mt-4 flex items-center gap-2 border-t border-[#d5dff3] pt-3">
          {!small && (
            <button onClick={() => navigate("profile")} className="flex min-w-0 flex-1 items-center gap-3 rounded p-1.5 text-left hover:bg-ice">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded bg-ice font-medium text-primary">{user?.username?.[0]}</span>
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
      <div className="flex h-[100dvh] min-w-0 flex-1 overflow-hidden bg-background text-foreground" onClickCapture={followLink}>
        <aside className={cn("hidden shrink-0 flex-col border-r bg-muted px-3 pb-3 lg:flex", collapsed ? "w-[72px]" : "w-60")}>
          <div className="mb-3 flex h-[68px] items-center justify-between pl-2">
            {!collapsed && <Brand className="text-[21px]" />}
            <Button variant="ghost" size="icon" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              onClick={() => setCollapsed(!collapsed)}>{collapsed ? <ChevronRight /> : <ChevronLeft />}</Button>
          </div>
          {navigation(collapsed)}
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-[68px] shrink-0 items-center gap-2 border-b px-3 sm:px-8 lg:px-12">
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
            <span className="truncate font-medium">{title}</span>
            <Button variant="outline" size="sm" className="ml-auto sm:min-w-52 sm:justify-start sm:font-normal sm:text-muted-foreground" onClick={() => setSearch(true)}>
              <Search /> <span className="hidden sm:inline">Search</span><span className="sr-only sm:hidden">Search</span> <kbd className="ml-auto hidden font-mono text-xs text-muted-foreground sm:inline">⌘ / Ctrl K</kbd>
            </Button>
            <OnboardingTour onNavigate={navigate} />
            <button aria-label="Open profile" onClick={() => navigate("profile")}
              className={cn("grid h-9 w-9 shrink-0 place-items-center rounded bg-ice text-sm font-medium text-deep hover:bg-[#cbdaff]", !collapsed && "lg:hidden")}>
              {user?.username?.[0]}
            </button>
          </header>
          <main key={pageKey} className="flex-1 overflow-y-auto">
            <div className="mx-auto max-w-[1360px] px-4 pb-20 pt-8 sm:px-8 lg:px-12 lg:pt-12">
              {typeof children === "function" ? children(navigate) : children}
            </div>
          </main>
        </div>
      </div>
      {search && <WorkspaceSearch navigate={navigate} open={href => leave(() => router.push(href))} close={() => setSearch(false)} />}
    </>
  );
}

function WorkspaceSearch({ navigate, open, close }) {
  const { token } = useAuth();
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
    ...TABS.map(([id, label]) => ({ key: id, label, open: () => navigate(id) })),
    ...(projects || []).map(({ id, name }) => ({
      key: "project-" + id, label: name, open: () => { close(); open("/project/" + id); }, project: true
    }))
  ].filter(item => item.label.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 30);
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent className="top-[12dvh] max-w-2xl translate-y-0">
        <DialogTitle>Go to…</DialogTitle>
        <DialogDescription>Find a project or workspace page. Enter opens the first match.</DialogDescription>
        <Input aria-label="Search workspace" placeholder="Search projects and pages" value={query}
          onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === "Enter") results[0]?.open(); }} />
        <div className="max-h-[45vh] overflow-y-auto">
          {results.map(item => <Button key={item.key} variant="ghost" className="w-full justify-start border-b text-foreground last:border-0" onClick={item.open}>
            <span className="truncate">{item.label}</span>{item.project && <span className="ml-auto text-sm font-normal text-muted-foreground">Project</span>}
          </Button>)}
          {failed ? "Projects unavailable" : !projects ? "Loading projects…" : !results.length && "No matches"}
        </div>
      </DialogContent>
    </Dialog>
  );
}
