"use client";

import { Suspense } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import ProtectedRoute from "@/components/ProtectedRoute";
import DashboardStats from "@/components/DashboardStats";
import WorkspaceShell, { TABS } from "@/components/WorkspaceShell";
import { PanelSkeleton } from "@/components/ui/skeleton";

// Only one tab is on screen at a time, so load each on demand rather than
// shipping all of them (recharts, jszip, webcam) in the dashboard bundle.
const lazyTab = (loader) => dynamic(loader, { loading: () => <PanelSkeleton /> });

const pages = {
  dashboard: DashboardStats,
  datasets: lazyTab(() => import("@/components/DatasetsTab")),
  training: lazyTab(() => import("@/components/TrainingTab")),
  test: lazyTab(() => import("@/components/TestTab")),
  models: lazyTab(() => import("@/components/ModelsTab")),
  chat: lazyTab(() => import("@/components/ChatbotTab")),
  settings: lazyTab(() => import("@/components/SettingsTab")),
  profile: lazyTab(() => import("@/components/ProfileTab")),
  help: lazyTab(() => import("@/components/HelpContactTab")),
};

export default function DashboardPage() {
  return <Suspense fallback={<PanelSkeleton />}><ProtectedRoute><Workspace /></ProtectedRoute></Suspense>;
}

function Workspace() {
  const tab = useSearchParams().get("tab");
  const [activeTab, title] = TABS.find(([id]) => id === tab) || TABS[0];
  const Content = pages[activeTab];
  return (
    <WorkspaceShell activeTab={activeTab} title={title} pageKey={activeTab}>
      {navigate => <Content onNavigate={navigate} />}
    </WorkspaceShell>
  );
}
