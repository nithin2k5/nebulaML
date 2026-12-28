"use client";

import Image from "next/image";
import ProjectFolder from "./ProjectFolder";
import Link from "next/link";
import { useState } from "react";
import { ArrowRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Stats } from "@/components/ui/page";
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
    <div>
      <section className="relative isolate pb-12 sm:min-h-[270px] lg:pb-16">
        <Image priority className="pointer-events-none absolute -right-6 -top-8 -z-10 hidden w-[52%] max-w-[620px] mix-blend-multiply md:block lg:-right-12 lg:-top-12"
          src="/falcon.webp" width={1536} height={1024} sizes="(max-width: 767px) 1px, 620px" alt="" />
        <h1 className="text-[clamp(40px,5.2vw,76px)] font-semibold leading-[.95] tracking-[-.055em]">
          Welcome back, <span className="block text-primary [overflow-wrap:anywhere]">{user?.username}</span>
        </h1>
        <p className="mt-5 max-w-[24em] text-lg leading-relaxed text-muted-foreground" role="status">{!projects ? (failed ? "Projects unavailable" : "Loading your workspace…") : summary}</p>
        {canCreate && <Button size="lg" className="mt-7 gap-6" onClick={() => onNavigate("datasets", true)}>New project <Plus /></Button>}
      </section>
      <Stats items={[["Images", totals?.total], ["Labeled", totals?.labeled], ["Reviewed", totals?.reviewed], ["Models", models?.length]]
        .map(([label, value]) => [label, value?.toLocaleString()])} />
      {(failed || modelsFailed) && <p role="status" className="mt-6 text-amber-700">Some totals are unavailable or out of date. Retrying automatically.</p>}
      <div className="mt-14 grid items-start gap-x-14 gap-y-12 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section className="min-w-0">
          <div className="flex items-center justify-between gap-2 border-b border-input pb-3">
            <h2 className="section-heading">Recent projects</h2>
            <Button variant="link" size="sm" className="px-0" onClick={() => onNavigate("datasets")}>View all <ArrowRight /></Button>
          </div>
          {!projects && <p role="status" className="py-6 text-muted-foreground">{failed ? "Could not load projects" : "Loading projects…"}</p>}
          {projects?.length === 0 && (
            <div className="flex items-center gap-5 py-8">
              <ProjectFolder className="w-16 shrink-0" />
              <p className="text-muted-foreground">{canCreate ? "Your first project will appear here." : "Projects shared with you will appear here."}</p>
            </div>
          )}
          {projects?.slice(0, 5).map(({ id, name, stats, your_role }) => {
            const canLabel = ["owner", "admin", "annotator"].includes(your_role) && stats.annotated_images < stats.total_images;
            const percent = stats.total_images ? Math.round(stats.annotated_images * 100 / stats.total_images) : 0;
            return (
              <div key={id} className="flex min-w-0 items-center gap-4 border-b py-4 sm:gap-6">
                <Link href={"/project/" + id} className="min-w-0 flex-1 hover:text-primary">
                  <span className="block truncate text-lg font-medium tracking-[-.02em]">{name}</span>
                  <span className="mt-0.5 block text-[15px] text-muted-foreground">
                    {stats.total_images ? `${stats.annotated_images.toLocaleString()} of ${stats.total_images.toLocaleString()} labeled` : "No images yet"}
                  </span>
                </Link>
                {!!stats.total_images && <div className="hidden w-44 items-center gap-3 text-sm tabular-nums text-muted-foreground sm:flex">
                  <Progress aria-label={name + " labeled"} value={percent} /> <span className="w-10 shrink-0 text-right">{percent}%</span>
                </div>}
                <Button asChild size="sm" variant="outline" className="w-[104px] shrink-0">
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
    <section className="min-w-0">
      <div className="flex items-center justify-between gap-2 border-b border-input pb-3">
        <h2 className="section-heading">Active training</h2>
        <Button className="px-0" variant="link" size="sm" onClick={() => onNavigate("training")}>View training <ArrowRight /></Button>
      </div>
      <p role="status" className="text-[15px] text-muted-foreground [&:not(:empty)]:py-5">
        {failed ? "Training status unavailable. Retrying…" : !jobs ? "Checking…" : !jobs.length && "No active runs"}
      </p>
      {!failed && jobs?.map(job => {
        const project = projects?.find(p => p.id === job.dataset_id);
        const progress = Math.round(job.progress || 0);
        return (
          <div key={job.job_id} className="border-b py-5">
            <p className="flex items-baseline justify-between gap-3"><span className="truncate font-medium">{project?.name || job.model_name || "Training run"}</span>
              <span className="shrink-0 text-sm tabular-nums text-muted-foreground">{job.status === "pending" ? "Queued" : progress + "% complete"}</span></p>
            <Progress className="mt-3" aria-label="Training progress" value={progress} />
          </div>
        );
      })}
    </section>
  );
}
