"use client";

import DatasetWorkflow from "@/components/DatasetWorkflow";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import useDatasetExport from "@/lib/useDatasetExport";
import {
    ImageIcon, Tag, CheckCircle2, ShieldCheck,
    Activity, Clock, Download, BarChart2, Upload
} from "lucide-react";
import { cn } from "@/lib/utils";

function StatCard({ icon: Icon, label, value, color }) {
    return (
        <div className="workspace-panel flex flex-col items-center justify-center p-4">
            <div className={cn("w-10 h-10 rounded-xl flex items-center justify-center mb-3 border border-border", color)}>
                <Icon className="w-5 h-5" />
            </div>
            <p className="text-2xl font-semibold tabular-nums tracking-tight text-foreground">{value ?? "—"}</p>
            <p className="text-sm text-muted-foreground mt-1">{label}</p>
        </div>
    );
}

export default function ProjectOverview({ dataset, stats, trainingJobs, stepStates, onNavigate }) {
    const exportDataset = useDatasetExport();
    const admin = ["admin", "owner"].includes(dataset.your_role);
    if (stats?.total_images === 0 && !trainingJobs?.length && !dataset.version_count) {
        const canUpload = admin || dataset.your_role === "annotator";
        return (
            <div className="mx-auto max-w-4xl space-y-6 pb-8">
                <section className="workspace-panel flex flex-col items-center text-center">
                    <div className="mb-4 mt-3 rounded-2xl bg-accent p-4 text-primary">
                        <ImageIcon size={30} />
                    </div>
                    <h2 className="text-2xl font-bold tracking-tight">
                        {canUpload ? "Add your first images" : "No images yet"}
                    </h2>
                    <p className="mt-2 max-w-md text-sm leading-relaxed text-muted-foreground">
                        {canUpload ? "Upload photos, extract frames from a video or import a labeled dataset from a ZIP file."
                            : "Images and annotation progress will appear here when your team adds data."}
                    </p>
                    {canUpload && <Button className="mt-5" onClick={() => onNavigate("upload")}><Upload />Upload data</Button>}
                    {!!dataset.classes?.length && (
                        <div className="mt-6 flex w-full flex-wrap items-center justify-center gap-2 border-t pt-5 text-sm">
                            <span className="text-muted-foreground">Classes ({dataset.classes.length})</span>
                            {dataset.classes.slice(0, 6).map(name => <Badge key={name} variant="secondary">{name}</Badge>)}
                            {dataset.classes.length > 6 && <span>+{dataset.classes.length - 6} more</span>}
                        </div>
                    )}
                </section>
                <DatasetWorkflow role={dataset.your_role} states={stepStates} onNavigate={onNavigate} />
            </div>
        );
    }
    // Determine quality score color
    const score = stats?.completion_percentage ?? (stats?.total_images
        ? 100 * stats.annotated_images / stats.total_images : 0);
    const qualityColor = score >= 90 ? "text-emerald-700" : score >= 50 ? "text-amber-700" : "text-red-700";

    // Get latest job if any
    const latestJob = trainingJobs && Object.values(trainingJobs).length > 0
        ? Object.values(trainingJobs).sort((a, b) => new Date(b.created_at) - new Date(a.created_at))[0]
        : null;

    const metrics = latestJob?.results?.metrics || latestJob?.metrics?.metrics || latestJob?.metrics || {};
    // Get top 5 classes by count
    const topClasses = stats?.class_counts
        ? Object.entries(stats.class_counts)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 5)
        : [];

    return (
        <div className="h-full space-y-6 max-w-6xl mx-auto animate-fade-in pb-10">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <h2 className="text-xl font-semibold text-foreground">Overview</h2>
                <div className="flex flex-wrap gap-2">
                    {admin && stats?.total_images > 0 && <Button variant="outline" onClick={() => exportDataset(dataset.id)}><Download /> Export</Button>}
                    {(admin || dataset.your_role === "annotator") &&
                        <Button onClick={() => onNavigate(stats?.total_images ? "images" : "upload")}>
                            {stats?.total_images ? "View images" : "Upload data"}
                        </Button>}
                </div>
            </div>

            {/* ── Hero / Stats ── */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <StatCard icon={ImageIcon} label="Total Images" value={stats?.total_images || 0} color="bg-accent text-primary" />
                <StatCard icon={Tag} label="Classes" value={stats?.total_classes ?? dataset.classes?.length ?? 0} color="bg-accent text-primary" />
                <StatCard icon={CheckCircle2} label="Annotated" value={stats?.annotated_images || 0} color="bg-emerald-500/10 text-emerald-700" />
                <StatCard icon={ShieldCheck} label="Completion" value={`${Math.round(score)}%`} color={`bg-muted ${qualityColor}`} />
            </div>

            {/* ── Dashboard Grid ── */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">

                {/* Left: Class Balance Snapshot */}
                <div className="rounded-xl border border-border bg-card shadow-sm overflow-hidden flex flex-col">
                    <div className="px-6 py-5 border-b border-border flex items-center gap-2">
                        <BarChart2 className="w-4 h-4 text-primary" />
                        <h3 className="text-sm font-semibold text-foreground">Class Balance</h3>
                    </div>
                    <div className="p-6 flex-1">
                        {topClasses.length > 0 ? (
                            <div className="space-y-4">
                                {topClasses.map(([cls, count], idx) => {
                                    const maxCount = topClasses[0][1];
                                    const pct = maxCount > 0 ? (count / maxCount) * 100 : 0;
                                    return (
                                        <div key={cls} className="space-y-1.5">
                                            <div className="flex justify-between text-xs">
                                                <span className="text-foreground font-medium">{cls}</span>
                                                <span className="text-muted-foreground">{count} labels</span>
                                            </div>
                                            <div className="h-2 bg-muted rounded-xl overflow-hidden">
                                                <div
                                                    className="h-full bg-primary rounded-xl transition-all duration-1000"
                                                    style={{ width: `${pct}%` }}
                                                />
                                            </div>
                                        </div>
                                    );
                                })}
                                {stats?.total_classes > 5 && (
                                    <p className="text-xs text-muted-foreground text-center mt-4">
                                        + {stats.total_classes - 5} more classes
                                    </p>
                                )}
                            </div>
                        ) : (
                            <div className="h-full flex flex-col items-center justify-center text-muted-foreground text-sm py-8">
                                <Tag className="w-8 h-8 opacity-20 mb-3" />
                                <p>No annotations yet</p>
                            </div>
                        )}
                    </div>
                </div>

                {/* Right: Recent Training */}
                <div className="rounded-xl border border-border bg-card shadow-sm overflow-hidden flex flex-col">
                    <div className="px-6 py-5 border-b border-border flex items-center gap-2">
                        <Activity className="w-4 h-4 text-primary" />
                        <h3 className="text-sm font-semibold text-foreground">Recent Training</h3>
                    </div>
                    <div className="p-6 flex-1 flex flex-col">
                        {latestJob ? (
                            <div className="space-y-6">
                                <div className="flex items-start justify-between">
                                    <div>
                                        <p className="text-lg font-bold text-foreground mb-1">
                                            {latestJob.config?.model_name || "Training run"}
                                        </p>
                                        <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                            <Clock className="w-3 h-3" />
                                            {new Date(latestJob.created_at).toLocaleString()}
                                        </div>
                                    </div>
                                    <Badge className={cn("capitalize border text-xs",
                                        latestJob.status === "completed" ? "bg-emerald-500/10 text-emerald-700 border-emerald-500/30" :
                                        latestJob.status === "running" ? "bg-accent text-primary border-primary/30" :
                                        latestJob.status === "failed" ? "bg-red-500/10 text-red-700 border-red-500/30" :
                                        "bg-zinc-500/10 text-muted-foreground border-zinc-500/30"
                                    )}>
                                        {latestJob.status}
                                    </Badge>
                                </div>

                                {["completed", "success"].includes(latestJob.status) && Object.keys(metrics).length ? (
                                    <div className="flex flex-wrap gap-3">
                                        {[["mAP50", metrics["metrics/mAP50(B)"] ?? metrics.map50],
                                            ["Precision", metrics["metrics/precision(B)"] ?? metrics.precision],
                                            ["Recall", metrics["metrics/recall(B)"] ?? metrics.recall],
                                            ["Accuracy", metrics.accuracy ?? metrics["metrics/accuracy"]]]
                                            .filter(([, value]) => Number.isFinite(value))
                                            .map(([label, value]) => (
                                                <div key={label} className="flex-1 rounded-md bg-muted p-3 text-center">
                                                    <p className="font-bold">{(value * 100).toFixed(1)}%</p>
                                                    <p className="text-xs text-muted-foreground">{label}</p>
                                                </div>
                                            ))}
                                    </div>
                                ) : latestJob.status === "running" ? (
                                    <div className="flex flex-col items-center justify-center py-6">
                                        <div className="w-full bg-muted rounded-xl h-2 mb-2 overflow-hidden">
                                            <div className="bg-primary h-2 rounded-xl transition-all" style={{ width: `${latestJob.progress || 0}%` }} />
                                        </div>
                                        <p className="text-xs text-muted-foreground">Training in progress... {Math.round(latestJob.progress || 0)}%</p>
                                    </div>
                                ) : (
                                    <div className="flex items-center justify-center py-6 text-sm text-muted-foreground">
                                        No metrics available
                                    </div>
                                )}
                            </div>
                        ) : (
                            <div className="h-full flex flex-col items-center justify-center text-muted-foreground text-sm py-8">
                                <Activity className="w-8 h-8 opacity-20 mb-3" />
                                <p>No training jobs yet</p>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            <DatasetWorkflow role={dataset.your_role} states={stepStates} onNavigate={onNavigate} />
        </div>
    );
}
