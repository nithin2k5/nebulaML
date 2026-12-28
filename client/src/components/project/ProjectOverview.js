"use client";

import DatasetWorkflow from "@/components/DatasetWorkflow";
import RunStatus from "@/components/RunStatus";
import { Progress } from "@/components/ui/progress";
import { BarList, EmptyState, Facts, PageHeader, Stats } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import useDatasetExport from "@/lib/useDatasetExport";
import { ArrowRight, Download } from "lucide-react";

export default function ProjectOverview({ dataset, stats, trainingJobs, stepStates, onNavigate }) {
    const exportDataset = useDatasetExport();
    const admin = ["admin", "owner"].includes(dataset.your_role);
    if (stats?.total_images === 0 && !trainingJobs?.length && !dataset.version_count) {
        const canUpload = admin || dataset.your_role === "annotator";
        return (
            <div className="space-y-14">
                <EmptyState as="h2" className="min-h-[360px]" title={canUpload ? "Add your first images" : "No images yet"}
                    action={canUpload && <Button size="lg" className="gap-6" onClick={() => onNavigate("upload")}>Upload data <ArrowRight /></Button>}>
                    {canUpload ? "Upload photos, extract frames from a video or import a labeled dataset from a ZIP file."
                        : "Images and annotation progress will appear here when your team adds data."}
                    {!!dataset.classes?.length && (
                        <p className="mt-3 text-[15px]">Classes: {dataset.classes.slice(0, 6).join(", ")}{dataset.classes.length > 6 && ` and ${dataset.classes.length - 6} more`}</p>
                    )}
                </EmptyState>
                <DatasetWorkflow role={dataset.your_role} states={stepStates} onNavigate={onNavigate} />
            </div>
        );
    }

    const score = stats?.completion_percentage ?? (stats?.total_images
        ? 100 * stats.annotated_images / stats.total_images : 0);

    // Get latest job if any
    const latestJob = trainingJobs && Object.values(trainingJobs).length > 0
        ? Object.values(trainingJobs).sort((a, b) => new Date(b.created_at) - new Date(a.created_at))[0]
        : null;

    const metrics = latestJob?.results?.metrics || latestJob?.metrics?.metrics || latestJob?.metrics || {};
    // Get top 5 classes by count
    const topClasses = stats?.class_counts
        ? Object.entries(stats.class_counts)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 6)
        : [];

    const results = [["mAP50", metrics["metrics/mAP50(B)"] ?? metrics.map50],
        ["Precision", metrics["metrics/precision(B)"] ?? metrics.precision],
        ["Recall", metrics["metrics/recall(B)"] ?? metrics.recall],
        ["Accuracy", metrics.accuracy ?? metrics["metrics/accuracy"]]]
        .filter(([, value]) => Number.isFinite(value));
    const hiddenClasses = (stats?.total_classes || 0) - topClasses.length;

    return (
        <div className="pb-10">
            <PageHeader title="Overview" actions={<>
                {admin && stats?.total_images > 0 && <Button variant="outline" onClick={() => exportDataset(dataset.id)}><Download /> Export</Button>}
                {(admin || dataset.your_role === "annotator") &&
                    <Button onClick={() => onNavigate(stats?.total_images ? "images" : "upload")}>
                        {stats?.total_images ? "View images" : "Upload data"} <ArrowRight />
                    </Button>}
            </>}>{dataset.description}</PageHeader>
            <Stats items={[
                ["Images", (stats?.total_images || 0).toLocaleString()],
                ["Classes", stats?.total_classes ?? dataset.classes?.length ?? 0],
                ["Labeled", (stats?.annotated_images || 0).toLocaleString()],
                ["Complete", `${Math.round(score)}%`],
            ]} />

            <div className="my-16 grid gap-x-16 gap-y-14 lg:grid-cols-2">
                <section className="min-w-0">
                    <h3 className="section-heading mb-6 border-b border-input pb-4">Labels by class</h3>
                    {topClasses.length > 0 ? <BarList items={topClasses} /> : <p className="text-muted-foreground">Nothing is labeled yet. Counts appear here after the first saved image.</p>}
                    {topClasses.length > 0 && hiddenClasses > 0 && <p className="mt-4 text-[15px] text-muted-foreground">and {hiddenClasses} more</p>}
                </section>
                <section className="min-w-0">
                    <h3 className="section-heading mb-6 border-b border-input pb-4">Latest run</h3>
                    {latestJob ? <>
                        <div className="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-1">
                            <p className="text-[clamp(26px,2.6vw,36px)] font-semibold leading-tight tracking-[-.045em]">{latestJob.config?.model_name || "Training run"}</p>
                            <RunStatus status={latestJob.status} />
                        </div>
                        <p className="mt-1.5 text-[15px] text-muted-foreground">{new Date(latestJob.created_at).toLocaleString()}</p>
                        {["completed", "success"].includes(latestJob.status) && results.length ? (
                            <Facts className="mt-5 border-t" items={results.map(([label, value]) => [label, (value * 100).toFixed(1) + "%"])} />
                        ) : latestJob.status === "running" ? <>
                            <Progress className="mt-7" aria-label="Training progress" value={latestJob.progress || 0} />
                            <p className="mt-2.5 text-[15px] tabular-nums text-muted-foreground">{Math.round(latestJob.progress || 0)}% complete</p>
                        </> : <p className="mt-6 text-[15px] text-muted-foreground">No metrics available</p>}
                    </> : <p className="text-muted-foreground">No training runs yet.</p>}
                </section>
            </div>
            <DatasetWorkflow role={dataset.your_role} states={stepStates} onNavigate={onNavigate} />
        </div>
    );
}
