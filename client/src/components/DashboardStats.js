"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRight, Plus } from "lucide-react";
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
  const { user } = useAuth();
  const [projects, failed] = useDashboardData(API_ENDPOINTS.DATASETS.CARDS, "datasets", 60000);
  const [models, modelsFailed] = useDashboardData(API_ENDPOINTS.MODELS.LIST, "models", 60000);
  const totals = projects?.reduce((sum, { stats }) => ({
    total: sum.total + stats.total_images,
    labeled: sum.labeled + stats.annotated_images,
    reviewed: sum.reviewed + stats.reviewed_images,
  }), { total: 0, labeled: 0, reviewed: 0 });

  return (
    <div className="space-y-7">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="break-all text-2xl font-semibold">Welcome back, {user?.username}</h1>
        <Button onClick={() => onNavigate("datasets", true)}><Plus /> New project</Button>
      </div>
      {(failed || modelsFailed) && <p role="status" className="text-amber-300">Some totals are unavailable or out of date. Retrying automatically.</p>}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[["Images", totals?.total], ["Labeled", totals?.labeled], ["Reviewed", totals?.reviewed], ["Models", models?.length]].map(([label, value]) => (
          <div key={label} className="rounded-xl border bg-card p-4">
            <div className="text-sm text-zinc-400">{label}</div>
            <div className="mt-2 text-2xl font-semibold tabular-nums">{value?.toLocaleString() ?? "—"}</div>
          </div>
        ))}
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-3">
        <section className="min-w-0 rounded-xl border bg-card p-5 lg:col-span-2">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold">Recent projects</h2>
            <Button variant="link" size="sm" onClick={() => onNavigate("datasets")}>View all <ArrowRight /></Button>
          </div>
          {!projects && <p role="status">{failed ? "Could not load projects" : "Loading projects…"}</p>}
          {projects?.length === 0 && <p className="py-6 text-sm text-zinc-400">Create a project to upload images and start labeling.</p>}
          {projects?.slice(0, 5).map(({ id, name, stats, your_role }) => {
            const canLabel = ["owner", "admin", "annotator"].includes(your_role) && stats.annotated_images < stats.total_images;
            return (
              <div key={id} className="flex flex-wrap items-center gap-3 border-b py-4 last:border-0">
                <Link href={"/project/" + id} className="min-w-0 flex-1 hover:text-violet-300">
                  <div className="truncate font-medium">{name}</div>
                  <div className="mt-1 text-xs text-zinc-400">{stats.annotated_images} of {stats.total_images} labeled</div>
                </Link>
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
    <section className="min-w-0 rounded-xl border bg-card p-5">
      <h2 className="font-semibold">Active training</h2>
      <p role="status" className="mt-3 text-sm text-zinc-400">
        {failed ? "Training status unavailable. Retrying…" : !jobs ? "Checking…" : !jobs.length && "No active runs"}
      </p>
      {!failed && jobs?.map(job => {
        const project = projects?.find(p => p.id === job.dataset_id);
        const progress = Math.round(job.progress || 0);
        return (
          <div key={job.job_id} className="space-y-2 py-3 text-sm">
            <p className="truncate">{project?.name || job.model_name || "Training run"}</p>
            <Progress aria-label="Training progress" value={progress} />
            <p className="text-xs text-zinc-400">{job.status === "pending" ? "Queued" : progress + "% complete"}</p>
          </div>
        );
      })}
      <Button className="mt-4" variant="outline" onClick={() => onNavigate("training")}>View training <ArrowRight /></Button>
    </section>
  );
}
