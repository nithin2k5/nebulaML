"use client";

import WorkspaceImage from "@/components/WorkspaceImage";
import { useState, useEffect, useCallback, Fragment } from "react";
import RunStatus from "@/components/RunStatus";
import { EmptyState, Facts, Notice, PageHeader, Stats } from "@/components/ui/page";
import { Progress } from "@/components/ui/progress";
import { Button } from "@/components/ui/button";
import { ArrowLeft, ArrowRight, Download, RefreshCw, Trash2 } from "lucide-react";
import { API_BASE_URL, API_ENDPOINTS } from "@/lib/config";
import { toast } from 'sonner';
import { useAuth } from "@/context/AuthContext";
import { formatMetricValue } from "@/lib/utils";
import { useConfirm } from "@/components/ui/confirm-dialog";

// ─── helpers ────────────────────────────────────────────────────────────────

function JobDetail({ job, token, dataset, versions, onBack, onDeploy, onCancel, onDelete }) {
    const [perClass, setPerClass] = useState(null);
    const [modelInfo, setModelInfo] = useState(null);
    const [cmUrl, setCmUrl] = useState(null);
    const isCompleted = job.status === "completed" || job.status === "success";
    const isRunning = job.status === "running" || job.status === "pending";
    const modelName = `job_${job.job_id}`;

    useEffect(() => {
        setCmUrl(null);
        if (!isCompleted || !token) return;
        const controller = new AbortController();
        let url;
        fetch(API_ENDPOINTS.TRAINING.CONFUSION_MATRIX(job.job_id), {
            headers: { Authorization: "Bearer " + token },
            signal: controller.signal,
        }).then(response => response.ok ? response.blob() : null).then(blob => {
            if (!blob || controller.signal.aborted) return;
            url = URL.createObjectURL(blob);
            setCmUrl(url);
        }).catch(() => {}); // Some training tasks do not produce a matrix.
        return () => {
            controller.abort();
            if (url) URL.revokeObjectURL(url);
        };
    }, [job.job_id, isCompleted, token]);

    useEffect(() => {
        if (!isCompleted) return;

        fetch(API_ENDPOINTS.TRAINING.PER_CLASS_METRICS(job.job_id), {
            headers: { Authorization: `Bearer ${token}` }
        }).then(r => r.ok ? r.json() : null).then(d => {
            if (d?.per_class_metrics?.length) setPerClass(d.per_class_metrics);
        }).catch(() => {});

        fetch(API_ENDPOINTS.MODELS.INFO(modelName), {
            headers: { Authorization: `Bearer ${token}` }
        }).then(r => r.ok ? r.json() : null).then(d => {
            if (d) setModelInfo(d);
        }).catch(() => {});
    }, [job.job_id, isCompleted, modelName, token]);

    const downloadPt = () => {
        fetch(API_ENDPOINTS.MODELS.DOWNLOAD(modelName), {
            headers: { Authorization: `Bearer ${token}` }
        }).then(r => {
            if (!r.ok) throw new Error("Download failed");
            return r.blob();
        }).then(blob => {
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `${job.config?.model_name?.replace(".pt", "") || "model"}_${job.job_id.substring(0, 8)}.pt`;
            a.click();
            URL.revokeObjectURL(url);
            toast.success("Model downloaded");
        }).catch(err => toast.error(err.message));
    };

    const usedVersion = versions.find(v => v.id?.toString() === job.version_id?.toString());

    const finalMetrics = [
        ["mAP50",    job.metrics?.map50 ?? job.metrics?.["metrics/mAP50(B)"]],
        ["mAP50-95", job.metrics?.["map50-95"] ?? job.metrics?.["map50_95"] ?? job.metrics?.["metrics/mAP50-95(B)"]],
        ["Precision", job.metrics?.precision],
        ["Recall",   job.metrics?.recall],
    ].filter(([, v]) => v != null);

    return (
        <div>
            <Button variant="ghost" size="sm" className="-ml-3 mb-5" onClick={onBack}><ArrowLeft /> All runs</Button>
            <PageHeader title={job.config?.model_name || "Model"} actions={<>
                {isCompleted && <Button variant="outline" onClick={downloadPt}><Download /> Download weights</Button>}
                {isCompleted && <Button onClick={onDeploy}>Deploy <ArrowRight /></Button>}
                {isRunning && <Button variant="outline" className="text-destructive" onClick={onCancel}>Stop training</Button>}
                {!isRunning && <Button variant="ghost" size="icon" className="h-11 w-11 hover:text-destructive" aria-label="Delete run" onClick={onDelete}><Trash2 /></Button>}
            </>}>
                <span className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[15px]">
                    <RunStatus status={job.status} />
                    {job.created_at && <span>{new Date(job.created_at).toLocaleString()}</span>}
                    {(usedVersion || job.version_id) && <span>{usedVersion?.name || `Version ${job.version_id}`}</span>}
                    <span className="font-mono text-sm">{job.job_id.substring(0, 8)}</span>
                </span>
            </PageHeader>
            {usedVersion?.augmentations?._val_is_train && (
                <p className="mb-8 border-y border-input py-4 text-[15px] text-amber-700">
                    The version this run trained on had no validation images, so these metrics were measured on the training images and overstate accuracy.
                </p>
            )}

            {isCompleted && finalMetrics.length > 0 && <Stats items={finalMetrics.map(([label, val]) => [label, formatMetricValue(val)])} />}

            {isRunning && (
                <section className="border-y border-input py-7" aria-label="Progress">
                    <div className="flex flex-wrap items-end justify-between gap-4">
                        <p className="text-[clamp(56px,8vw,112px)] font-semibold leading-[.82] tracking-[-.07em] tabular-nums">{Math.round(job.progress || 0)}%</p>
                        <p className="text-lg tabular-nums text-muted-foreground">Epoch {job.current_epoch || 0} of {job.config?.epochs || "?"}</p>
                    </div>
                    <Progress className="mt-7" aria-label="Training progress" value={job.progress || 0} />
                    {job.metrics && Object.keys(job.metrics).length > 0 && (
                        <p className="mt-5 flex flex-wrap gap-x-7 gap-y-1 text-[15px] text-muted-foreground">
                            {Object.entries(job.metrics)
                                .filter(([k]) => k.includes("mAP") || k.includes("loss"))
                                .slice(0, 4)
                                .map(([k, v]) => <span key={k}>{k.split("/").pop()} <span className="font-medium tabular-nums text-foreground">{formatMetricValue(v)}</span></span>)}
                        </p>
                    )}
                </section>
            )}

            {job.status === "failed" && <Notice tone="error" role="alert" className="border-t" title="Training failed"><span className="break-words">{job.error || "Unknown error"}</span></Notice>}

            <div className="mt-14 grid gap-x-16 gap-y-12 lg:grid-cols-2">
                <section className="min-w-0">
                    <h3 className="section-heading border-b border-input pb-4">Training settings</h3>
                    <Facts items={[
                        ["Base model", job.config?.model_name],
                        ["Epochs", job.config?.epochs],
                        ["Batch size", job.config?.batch_size],
                        ["Image size", job.config?.img_size ? `${job.config.img_size} px` : null],
                        ["Learning rate", job.config?.learning_rate],
                        ["Patience", job.config?.patience],
                        ["Device", job.config?.device || "auto"],
                        ["Strict epochs", job.config?.strict_epochs ? "Yes" : "No"],
                        ["Mode", job.strict_mode ? "Strict" : "Standard"],
                        ["Classes", job.filtered_classes?.length ? job.filtered_classes.join(", ") : null],
                    ].filter(([, value]) => value != null)} />
                </section>
                {modelInfo && (
                    <section className="min-w-0">
                        <h3 className="section-heading border-b border-input pb-4">Model file</h3>
                        <Facts items={[
                            ["File size", modelInfo.size_mb ? `${modelInfo.size_mb} MB` : null],
                            ["Created", modelInfo.created ? new Date(modelInfo.created * 1000).toLocaleString() : null],
                            ["Architecture", modelInfo.training_config?.model],
                        ].filter(([, value]) => value != null)} />
                    </section>
                )}
            </div>

            {perClass?.length > 0 && (
                <section className="mt-14">
                    <h3 className="section-heading mb-1">Results by class</h3>
                    <div className="overflow-x-auto" role="group" aria-label="Scrollable table" tabIndex={0}>
                        <table className="data-table">
                            <thead><tr>{["Class", "Precision", "Recall", "mAP50", "mAP50-95"].map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
                            <tbody>
                                {perClass.map((cls) => (
                                    <tr key={cls.class_id}>
                                        <td className="font-medium">{cls.class_name}</td>
                                        <td>{formatMetricValue(cls.precision)}</td>
                                        <td>{formatMetricValue(cls.recall)}</td>
                                        <td>{formatMetricValue(cls.mAP50)}</td>
                                        <td>{formatMetricValue(cls.mAP50_95)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>
            )}

            {isCompleted && cmUrl && (
                <section className="mt-14">
                    <h3 className="section-heading mb-5 border-b border-input pb-4">Confusion matrix</h3>
                    <WorkspaceImage src={cmUrl} alt="Confusion matrix" className="h-auto w-full max-w-3xl" onError={() => setCmUrl(null)} />
                </section>
            )}
        </div>
    );
}

export default function ProjectVersions({ dataset, onDeploy, jobs, fetchJobs, suppliedVersions }) {
    const confirm = useConfirm();
    const [fetchedVersions, setVersions] = useState([]);
    const versions = suppliedVersions ?? fetchedVersions;
    const [selectedJob, setSelectedJob] = useState(null);
    const { token } = useAuth();

    useEffect(() => {
        setSelectedJob(current => current ? jobs.find(job => job.job_id === current.job_id) ?? null : null);
    }, [jobs]);

    const fetchVersions = useCallback(async () => {
        if (!token || !dataset?.id) return;
        try {
            const res = await fetch(API_ENDPOINTS.TRAINING.VERSIONS_LIST(dataset.id), {
                headers: { Authorization: `Bearer ${token}` }
            });
            if (res.ok) {
                const data = await res.json();
                setVersions(data.versions || []);
            }
        } catch {}
    }, [dataset?.id, token]);

    useEffect(() => {
        if (!suppliedVersions) fetchVersions();
    }, [fetchVersions, suppliedVersions]);

    const cancelJob = async (jobId) => {
        if (!(await confirm({
          title: "Stop training",
          description: "The run stops at the next batch boundary. Checkpoints already saved are kept.",
          confirmLabel: "Stop run",
        }))) return;
        try {
            const res = await fetch(API_ENDPOINTS.TRAINING.CANCEL(jobId), {
                method: "POST",
                headers: { Authorization: `Bearer ${token}` }
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok) {
                toast.success(data.message || "Cancellation requested");
                fetchJobs();
            } else {
                toast.error(data.detail || "Failed to cancel");
            }
        } catch (e) {
            toast.error(e.message || "Cancel failed");
        }
    };

    const deleteJob = async (jobId) => {
        if (!(await confirm({
          title: "Delete training job",
          description: "The job record and its metrics are removed from the list.",
          confirmLabel: "Delete",
        }))) return;
        try {
            const res = await fetch(`${API_BASE_URL}/api/training/job/${jobId}`, {
                method: "DELETE",
                headers: { Authorization: `Bearer ${token}` }
            });
            if (res.ok) {
                toast.success("Job deleted");
                if (selectedJob?.job_id === jobId) setSelectedJob(null);
                fetchJobs();
            } else {
                const err = await res.json().catch(() => ({}));
                toast.error(err.detail || "Failed to delete job");
            }
        } catch (e) {
            toast.error("Failed to delete job: " + e.message);
        }
    };

    // ── detail view ───────────────────────────────────────────────────────────
    if (selectedJob) {
        return (
            <div className="h-full overflow-y-auto pb-10 custom-scrollbar pr-2">
                <JobDetail
                    job={selectedJob}
                    token={token}
                    dataset={dataset}
                    versions={versions}
                    onBack={() => setSelectedJob(null)}
                    onDeploy={onDeploy}
                    onCancel={() => cancelJob(selectedJob.job_id)}
                    onDelete={() => deleteJob(selectedJob.job_id)}
                />
            </div>
        );
    }

    // ── grid view ─────────────────────────────────────────────────────────────
    const sortedJobs = jobs
        .slice()
        .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));

    return (
        <div>
            <PageHeader title={suppliedVersions ? "Runs" : "Registry"} actions={<Button variant="outline" onClick={fetchJobs}><RefreshCw /> Refresh</Button>}>
                Every model trained in this project. Open one for its settings, results and weights.
            </PageHeader>
            {sortedJobs.length === 0 ? (
                <EmptyState title="No runs yet">Your trained models will be listed here.</EmptyState>
            ) : (
                <div className="border-t border-input">
                    {sortedJobs.map((job, jobIdx) => {
                        const isCompleted = job.status === "completed" || job.status === "success";
                        const isActive = job.status === "running" || job.status === "pending";
                        const usedVersion = versions.find(v => v.id?.toString() === job.version_id?.toString());
                        const cells = [
                            ["Epochs", job.config?.epochs],
                            ["Batch", job.config?.batch_size],
                            ["Image size", job.config?.img_size],
                            ["mAP50", isCompleted ? job.metrics?.map50 ?? job.metrics?.["metrics/mAP50(B)"] : null],
                            ["mAP50-95", isCompleted ? job.metrics?.["map50-95"] ?? job.metrics?.["map50_95"] ?? job.metrics?.["metrics/mAP50-95(B)"] : null],
                        ];
                        return (
                            <button key={job.job_id || `job-${jobIdx}`} type="button" onClick={() => setSelectedJob(job)}
                                className="group block w-full border-b py-5 text-left">
                                <span className="grid items-center gap-x-8 gap-y-4 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1.6fr)_18px]">
                                    <span className="min-w-0">
                                        <span className="flex flex-wrap items-baseline gap-x-4">
                                            <span className="text-xl font-semibold tracking-[-.035em] group-hover:text-primary">{job.config?.model_name || "Model"}</span>
                                            <RunStatus status={job.status} />
                                        </span>
                                        <span className="mt-1 block truncate text-[15px] text-muted-foreground">{usedVersion && usedVersion.name + " · "}<span className="font-mono text-sm">{job.job_id.substring(0, 8)}</span></span>
                                    </span>
                                    <span className="grid grid-cols-3 gap-x-5 gap-y-3 sm:grid-cols-5">
                                        {cells.map(([label, val]) => (
                                            <span key={label}><span className="block text-sm text-muted-foreground">{label}</span>
                                                <span className="block font-medium tabular-nums">{val == null ? "—" : label.startsWith("mAP") ? formatMetricValue(val) : val}</span></span>
                                        ))}
                                    </span>
                                    <ArrowRight size={18} aria-hidden="true" className="hidden text-primary transition-transform group-hover:translate-x-1 xl:block" />
                                </span>
                                {isActive && (
                                    <span className="mt-4 flex items-center gap-5">
                                        <Progress className="flex-1" aria-label={"Progress of run " + job.job_id.substring(0, 8)} value={job.progress || 0} />
                                        <span className="shrink-0 text-sm tabular-nums text-muted-foreground">Epoch {job.current_epoch || 0} of {job.config?.epochs || "?"} · {Math.round(job.progress || 0)}%</span>
                                    </span>
                                )}
                                {job.status === "failed" && (
                                    <span className="mt-3 block text-[15px] text-destructive">{job.error ? job.error.substring(0, 160) + (job.error.length > 160 ? "…" : "") : "Training failed"}</span>
                                )}
                            </button>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
