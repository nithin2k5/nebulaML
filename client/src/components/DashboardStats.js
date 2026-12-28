"use client";

import Image from "next/image";
import ProjectFolder from "./ProjectFolder";
import Link from "next/link";
import { useState } from "react";
import { ArrowRight, Plus, ImageIcon, ScanLine, BadgeCheck, Box, Activity, Cpu } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { API_ENDPOINTS } from "@/lib/config";
import { useAuth } from "@/context/AuthContext";
import { usePolling } from "@/lib/usePolling";

function useDashboardData(url, field, intervalMs, watchJobs = false) {
  const { token } = useAuth();
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  usePolling(async () => {
    try {
      const response = await fetch(url, { headers: { Authorization: "Bearer " + token } });
      if (!response.ok) throw new Error();
      setData((await response.json())[field]);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, { enabled: !!token, active: !watchJobs || !!data?.length, intervalMs });
  return [data, failed];
}

export default function DashboardStats({ onNavigate }) {
  const { user, hasPermission } = useAuth();
  const canCreate = hasPermission("create_dataset");
  const [projects, failed] = useDashboardData(API_ENDPOINTS.DATASETS.CARDS, "datasets", 60000);
  const [models, modelsFailed] = useDashboardData(API_ENDPOINTS.MODELS.LIST, "models", 60000);
  const totals = projects?.reduce((sum, { stats }) => ({
    total: sum.total + stats.total_images,
    labeled: sum.labeled + stats.annotated_images,
    reviewed: sum.reviewed + stats.reviewed_images,
  }), { total: 0, labeled: 0, reviewed: 0 });

  const remaining = totals && totals.total - totals.labeled;
  const summary = remaining > 0
    ? `${remaining.toLocaleString()} ${remaining === 1 ? "image needs" : "images need"} labels across your workspace.`
    : totals?.total ? "All images are labeled. Check your reviews and training runs."
    : projects?.length ? "Open a project to upload your first images."
    : canCreate ? "Start a project to collect images, add labels and train a model."
    : "Explore the projects your team has shared with you.";

  return (
    <div className="space-y-6">
      <section className="overflow-hidden rounded-xl border bg-card shadow-sm">
        <div className="blueprint relative isolate flex min-h-52 flex-col items-start justify-center gap-5 overflow-hidden px-5 py-7 sm:p-8">
          <div className="absolute inset-0 -z-10 bg-gradient-to-r from-white via-white/80 to-transparent" />
          <Image className="absolute -right-5 top-1/2 -z-10 hidden w-[43%] max-w-md -translate-y-1/2 mix-blend-multiply sm:block"
            src="/falcon.webp" width={1536} height={1024} sizes="(max-width: 639px) 1px, 448px" alt="" />
          <div className="sm:max-w-[58%]">
            <h1 className="text-3xl font-semibold leading-tight tracking-[-.045em] xl:text-4xl">
              Welcome back, <span className="text-primary">{user?.username}</span>
            </h1>
            <p className="page-summary" role="status">{!projects ? (failed ? "Projects unavailable" : "Loading your workspace…") : summary}</p>
          </div>
          {canCreate && <Button onClick={() => onNavigate("datasets", true)}><Plus /> New project</Button>}
        </div>
        <dl className="grid grid-cols-2 gap-y-5 border-t py-5 md:grid-cols-4">
          {[["Images", totals?.total, ImageIcon], ["Labeled", totals?.labeled, ScanLine], ["Reviewed", totals?.reviewed, BadgeCheck], ["Models", models?.length, Box]].map(([label, value, Icon]) => (
            <div key={label} className="min-w-0 border-r px-5 last:border-0 even:border-r-0 md:even:border-r md:last:border-0 xl:px-8">
              <dt className="flex items-center gap-2 text-sm font-medium text-muted-foreground"><Icon size={16} className="text-primary" />{label}</dt>
              <dd className="mt-2 text-2xl font-semibold tabular-nums tracking-tight xl:text-3xl">{value?.toLocaleString() ?? "—"}</dd>
            </div>
          ))}
        </dl>
      </section>
      {(failed || modelsFailed) && <p role="status" className="text-amber-700">Some totals are unavailable or out of date. Retrying automatically.</p>}
      <div className="grid items-start gap-5 lg:grid-cols-3">
        <section className="workspace-panel lg:col-span-2">
          <div className="flex items-center justify-between gap-2 pb-3">
            <h2 className="text-lg font-semibold">Recent projects</h2>
            <Button variant="link" size="sm" onClick={() => onNavigate("datasets")}>View all <ArrowRight /></Button>
          </div>
          {!projects && <p role="status">{failed ? "Could not load projects" : "Loading projects…"}</p>}
          {projects?.length === 0 && (
            <div className="flex flex-col items-center gap-3 border-t py-6 text-center">
              <ProjectFolder className="w-16" />
              <p className="text-sm text-muted-foreground">{canCreate ? "Your first project will appear here." : "Projects shared with you will appear here."}</p>
            </div>
          )}
          {projects?.slice(0, 5).map(({ id, name, stats, your_role }) => {
            const canLabel = ["owner", "admin", "annotator"].includes(your_role) && stats.annotated_images < stats.total_images;
            return (
              <div key={id} className="flex flex-wrap items-center gap-3 border-t py-4 last:pb-0">
                <ProjectFolder className="w-10 shrink-0 sm:w-12" />
                <Link href={"/project/" + id} className="min-w-0 flex-1 hover:text-primary">
                  <div className="truncate font-medium">{name}</div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {stats.total_images ? `${stats.annotated_images} of ${stats.total_images} labeled` : "No images yet"}
                  </div>
                </Link>
                {!!stats.total_images && <div className="hidden w-24 xl:block">
                  <Progress aria-label={name + " labeled"} value={stats.total_images ? Math.round(stats.annotated_images * 100 / stats.total_images) : 0} />
                </div>}
                <Button asChild size="sm" variant="outline">
                  <Link href={canLabel ? "/annotate?dataset=" + id : "/project/" + id}>
                    {canLabel ? "Label images" : "Open"}
                  </Link>
                </Button>
              </div>
            );
          })}
        </section>
        <ActiveRuns projects={projects} onNavigate={onNavigate} />
      </div>
    </div>
  );
}

function ActiveRuns({ projects, onNavigate }) {
  const [jobs, failed] = useDashboardData(API_ENDPOINTS.TRAINING.JOBS + "?active_only=true", "jobs", 5000, true);
  return (
    <section className="workspace-panel">
      <h2 className="flex h-9 items-center gap-2 text-lg font-semibold"><Activity size={18} className="text-primary" /> Active training</h2>
      <p role="status" className="mt-3 text-sm text-muted-foreground">
        {failed ? "Training status unavailable. Retrying…" : !jobs ? "Checking…" : !jobs.length && (
          <span className="flex items-center gap-3 border-t pt-5">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-primary/10 bg-accent text-primary"><Cpu size={20} /></span>
            No active runs
          </span>
        )}
      </p>
      {!failed && jobs?.map(job => {
        const project = projects?.find(p => p.id === job.dataset_id);
        const progress = Math.round(job.progress || 0);
        return (
          <div key={job.job_id} className="space-y-2 py-3 text-sm">
            <p className="truncate">{project?.name || job.model_name || "Training run"}</p>
            <Progress aria-label="Training progress" value={progress} />
            <p className="text-xs text-muted-foreground">{job.status === "pending" ? "Queued" : progress + "% complete"}</p>
          </div>
        );
      })}
      <Button className="mt-5 w-full" variant="outline" onClick={() => onNavigate("training")}>View training <ArrowRight /></Button>
    </section>
  );
}
