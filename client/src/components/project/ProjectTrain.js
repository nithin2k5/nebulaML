"use client";

import { useState, useEffect, useCallback } from "react";
import RunStatus from "@/components/RunStatus";
import QualityCheck from "@/components/project/QualityCheck";
import { Choice, Facts, PageHeader } from "@/components/ui/page";
import { Progress } from "@/components/ui/progress";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ArrowRight, Check } from "lucide-react";
import { API_ENDPOINTS } from "@/lib/config";
import { toast } from 'sonner';
import { toastError } from "@/lib/plans";
import { useAuth } from "@/context/AuthContext";
import ProjectVersions from "@/components/project/ProjectVersions";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Switch } from "@/components/ui/switch";
import { roleAtLeast } from "@/lib/pipeline";

// An OCR version also holds box labels, so both its stages train on it: the
// detector that finds the text and the recognizer that reads it.
function modelFitsTask(model, versionTask) {
    const t = model.task || "detect";
    return t === versionTask || (versionTask === "ocr" && t === "detect");
}

const PRESET_META = {
    fast: { label: "Fast", desc: "25 epochs on small images, for a quick first look", epochs: 25, batch_size: 32, img_size: 416, model_name: "yolov8n.pt", learning_rate: 0.01, patience: 10 },
    balanced: { label: "Balanced", desc: "100 epochs. A good default for most projects", epochs: 100, batch_size: 16, img_size: 640, model_name: "yolov8s.pt", learning_rate: 0.01, patience: 50 },
    accurate: { label: "Accurate", desc: "300 epochs on large images. Takes the longest", epochs: 300, batch_size: 8, img_size: 1024, model_name: "yolov8m.pt", learning_rate: 0.001, patience: 80 },
    seefold: { label: "Seefold Detect", desc: "Our own detector, with an MIT license", epochs: 100, batch_size: 8, img_size: 640, model_name: "seefold-s", learning_rate: 0.001, patience: 50 },
    rtdetr: { label: "RT-DETR", desc: "Transformer detector with an Apache 2.0 license", epochs: 50, batch_size: 4, img_size: 640, model_name: "rtdetr-r50", learning_rate: 0.00005, patience: 20 },
    dfine: { label: "D-FINE", desc: "Real-time transformer with an Apache 2.0 license", epochs: 50, batch_size: 8, img_size: 640, model_name: "dfine-m", learning_rate: 0.00005, patience: 15 },
    opensource: { label: "Open Source", desc: "Faster R-CNN with a BSD license", epochs: 50, batch_size: 4, img_size: 800, model_name: "fasterrcnn-resnet50", learning_rate: 0.005, patience: 15 },
};

export default function ProjectTrain({ dataset, jobs, activeJobs, fetchActiveJobs, onTrainingStarted, onDeploy, onDatasetChange, versionRefreshKey = 0 }) {
    const confirm = useConfirm();
    const { token } = useAuth();
    const [versions, setVersions] = useState([]);
    const [selectedVersionIds, setSelectedVersionIds] = useState([]);
    const [activePreset, setActivePreset] = useState("balanced");
    const [config, setConfig] = useState({
        epochs: 100,
        batch_size: 16,
        img_size: 640,
        model_name: "yolov8s.pt",
        learning_rate: 0.01
    });
    const [training, setTraining] = useState(false);
    const [selectedClasses, setSelectedClasses] = useState([]);
    const [preflight, setPreflight] = useState(null);
    const [preflightLoading, setPreflightLoading] = useState(false);
    const [queueStatus, setQueueStatus] = useState(null);
    const [modelRegistry, setModelRegistry] = useState([]);
    // "permissive" keeps AGPL models (the YOLO family) out of this project:
    // the server refuses them, so they are hidden here rather than offered.
    const [licensePolicy, setLicensePolicy] = useState(dataset?.license_policy || "any");
    const [savingPolicy, setSavingPolicy] = useState(false);
    const permissiveOnly = licensePolicy === "permissive";
    const canSetPolicy = !dataset?.your_role || roleAtLeast(dataset.your_role, "admin");

    useEffect(() => {
        setLicensePolicy(dataset?.license_policy || "any");
    }, [dataset?.license_policy]);

    const changeLicensePolicy = async (permissive) => {
        const next = permissive ? "permissive" : "any";
        setSavingPolicy(true);
        try {
            const res = await fetch(API_ENDPOINTS.DATASETS.UPDATE(dataset.id), {
                method: "PATCH",
                headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                body: JSON.stringify({ license_policy: next }),
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.detail || "Could not change the licence policy");
            }
            setLicensePolicy(next);
            onDatasetChange?.();
            toast.success(permissive
                ? "Only permissively licensed models can be used in this project"
                : "Any model can be used in this project");
        } catch (e) {
            toast.error(e.message);
        } finally {
            setSavingPolicy(false);
        }
    };

    // Initialize with all classes selected
    useEffect(() => {
        if (dataset?.classes) {
            setSelectedClasses([...dataset.classes]);
        }
    }, [dataset]);

    // Fetch model registry
    useEffect(() => {
        fetch(API_ENDPOINTS.TRAINING.MODEL_REGISTRY, {
            headers: { Authorization: `Bearer ${token}` }
        })
        .then(r => r.json())
        .then(data => setModelRegistry(data.models || []))
        .catch(() => {});
    }, [token]);

    // Apply preset on change
    useEffect(() => {
        if (activePreset && PRESET_META[activePreset]) {
            const p = PRESET_META[activePreset];
            setConfig({
                epochs: p.epochs,
                batch_size: p.batch_size,
                img_size: p.img_size,
                model_name: p.model_name,
                patience: p.patience,
                learning_rate: p.learning_rate
            });
        }
    }, [activePreset]);

    // Fetch dataset versions
    useEffect(() => {
        const fetchVersions = async () => {
            try {
                const res = await fetch(API_ENDPOINTS.TRAINING.VERSIONS_LIST(dataset.id), {
                    headers: { "Authorization": `Bearer ${token}` }
                });
                if (res.ok) {
                    const data = await res.json();
                    setVersions(data.versions || []);
                    if (data.versions?.length > 0) setSelectedVersionIds([data.versions[0].id.toString()]);
                }
            } catch(e) { console.error("Failed to fetch versions:", e); }
        };
        fetchVersions();
    }, [dataset.id, token, versionRefreshKey]);

    // The task comes from the versions, not from a separate control: the
    // label files were already written one way or the other when the version
    // was frozen, so the version is the thing that decides which models can
    // train against it.
    const selectedVersions = versions.filter(v => selectedVersionIds.includes(v.id.toString()));
    const selectedTasks = [...new Set(selectedVersions.map(v => v.task || "detect"))];
    const versionTask = selectedTasks.length === 1 ? selectedTasks[0] : null;
    const mixedTasks = selectedTasks.length > 1;
    const allowedModels = permissiveOnly ? modelRegistry.filter(m => m.permissive) : modelRegistry;
    const fitsVersion = (m) => modelFitsTask(m, versionTask);
    const trainableModels = versionTask ? allowedModels.filter(fitsVersion) : allowedModels;

    // Switching to a segmentation version leaves a detection model selected,
    // which the server would refuse at submit. Move to that task's default
    // instead of letting someone discover it from an error.
    useEffect(() => {
        if (!versionTask || modelRegistry.length === 0) return;
        const fits = m => modelFitsTask(m, versionTask) && m.available !== false
            && (!permissiveOnly || m.permissive);
        const current = modelRegistry.find(m => m.key === config.model_name);
        if (current && fits(current)) return;
        const preferred = permissiveOnly
            ? ["rtdetr-r50", "fasterrcnn-resnet50"]
            : [versionTask === "segment" ? "yolov8s-seg.pt" : "yolov8s.pt"];
        const replacement =
            preferred.map(k => modelRegistry.find(m => m.key === k)).find(m => m && fits(m))
            || modelRegistry.find(fits);
        if (replacement) {
            setConfig(prev => ({
                ...prev,
                model_name: replacement.key,
                img_size: replacement.default_imgsz || prev.img_size,
            }));
            setActivePreset(null);
        }
    }, [versionTask, modelRegistry, config.model_name, permissiveOnly]);

    const fetchQueueStatus = useCallback(async () => {
        try {
            const res = await fetch(API_ENDPOINTS.TRAINING.QUEUE_STATUS, {
                headers: { "Authorization": `Bearer ${token}` }
            });
            if (res.ok) setQueueStatus(await res.json());
        } catch(e) { /* non-critical */ }
    }, [token]);

    const runPreflight = useCallback(async () => {
        setPreflightLoading(true);
        try {
            const res = await fetch(API_ENDPOINTS.TRAINING.PREFLIGHT(dataset.id), {
                headers: { "Authorization": `Bearer ${token}` }
            });
            if (res.ok) {
                const data = await res.json();
                setPreflight(data);
            }
        } catch(e) { console.error("Preflight failed:", e); }
        finally { setPreflightLoading(false); }
    }, [dataset?.id, token]);

    useEffect(() => {
        if (!dataset?.id) return;
        runPreflight();
        fetchQueueStatus();
    }, [dataset?.id, runPreflight, fetchQueueStatus]);

    const cancelJob = async (jobId) => {
        if (!(await confirm({
          title: "Stop training",
          description: "The run stops at the next batch boundary. Checkpoints already saved are kept.",
          confirmLabel: "Stop run",
        }))) return;
        try {
            const res = await fetch(API_ENDPOINTS.TRAINING.CANCEL(jobId), {
                method: "POST",
                headers: { "Authorization": `Bearer ${token}` }
            });
            if (res.ok) {
                toast.success("Cancellation requested");
                fetchActiveJobs();
                fetchQueueStatus();
            } else {
                const err = await res.json().catch(() => ({}));
                toast.error(err.detail || "Failed to cancel");
            }
        } catch(e) { toast.error(e.message); }
    };

    const toggleClass = (cls) => {
        if (selectedClasses.includes(cls)) {
            if (selectedClasses.length <= 1) {
                toast.error("At least one class must be selected");
                return;
            }
            setSelectedClasses(selectedClasses.filter(c => c !== cls));
        } else {
            setSelectedClasses([...selectedClasses, cls]);
        }
    };

    const toggleAll = () => {
        if (selectedClasses.length === dataset.classes.length) {
            setSelectedClasses([]);
        } else {
            setSelectedClasses([...dataset.classes]);
        }
    };

    const startTraining = async () => {
        if (!selectedVersionIds || selectedVersionIds.length === 0) {
            toast.error("Please select at least one dataset version.");
            return;
        }
        if (preflight && !preflight.can_train) {
            toast.error("Fix blocking issues before training.");
            return;
        }
        setTraining(true);
        try {
            const startedJobIds = [];
            for (const verId of selectedVersionIds) {
                const response = await fetch(API_ENDPOINTS.TRAINING.START_FROM_DATASET, {
                    method: "POST",
                    headers: { 
                        "Content-Type": "application/json",
                        "Authorization": `Bearer ${token}` 
                    },
                    body: JSON.stringify({
                        dataset_id: dataset.id,
                        version_id: verId,
                        config: { ...config, preset: activePreset },
                        classes: selectedClasses
                    })
                });

                if (!response.ok) {
                    const { detail } = await response.json().catch(() => ({}));
                    throw Object.assign(new Error(typeof detail === "string" ? detail : `Server error ${response.status}`), { status: response.status });
                }
                const data = await response.json();
                if (data.success && data.job_id) startedJobIds.push(data.job_id);
            }

            toast.success(`Training started for ${startedJobIds.length} version${startedJobIds.length === 1 ? "" : "s"}. You can leave this page.`);
            fetchQueueStatus();
            fetchActiveJobs();
            if (onTrainingStarted) onTrainingStarted();
        } catch (e) {
            toastError(e.status, e.message);
        } finally {
            setTraining(false);
        }
    };

    const blocked = preflight && !preflight.can_train;
    const number = (key, label, max) => (
        <div>
            <Label htmlFor={key}>{label}</Label>
            <Input id={key} type="number" min={1} max={max} className="mt-2" value={config[key]}
                onChange={e => { const v = parseInt(e.target.value); if (!isNaN(v) && v >= 1 && v <= max) { setConfig({ ...config, [key]: v }); setActivePreset(null); } }} />
        </div>
    );

    return (
        <div className="pb-10">
            <PageHeader title="Train a model">Pick the data, pick a starting point, and start the run. It carries on when you leave this page.</PageHeader>

            {activeJobs.length > 0 && (
                <section className="mb-12" aria-label="Active runs">
                    {activeJobs.map(job => (
                        <div key={job.job_id} className="border-t border-input py-6">
                            <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
                                <div className="min-w-0">
                                    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1"><h3 className="section-heading">{job.config?.model_name || "Model"}</h3><RunStatus status={job.status} /></div>
                                    <p className="mt-1.5 text-[15px] tabular-nums text-muted-foreground">
                                        {job.status === "running" ? `Epoch ${job.current_epoch || 0} of ${job.config?.epochs || "?"}` : "Waiting for a free slot"}
                                        {" · "}<span className="font-mono text-sm">{job.job_id.substring(0, 8)}</span>
                                    </p>
                                    {job.metrics && <p className="mt-1.5 flex flex-wrap gap-x-5 text-[15px] text-muted-foreground">
                                        {[["mAP50", job.metrics.map50], ["Precision", job.metrics.precision], ["Recall", job.metrics.recall]]
                                            .filter(([, v]) => v != null)
                                            .map(([label, val]) => <span key={label}>{label} <span className="font-medium tabular-nums text-foreground">{(Number(val) * 100).toFixed(1)}%</span></span>)}
                                    </p>}
                                </div>
                                <div className="flex items-center gap-6">
                                    <span className="text-[clamp(40px,5vw,64px)] font-semibold leading-[.85] tracking-[-.06em] tabular-nums">{Math.round(job.progress || 0)}%</span>
                                    <Button size="sm" variant="outline" className="text-destructive" aria-label={"Stop run " + job.job_id} onClick={() => cancelJob(job.job_id)}>Stop</Button>
                                </div>
                            </div>
                            <Progress className="mt-5" aria-label={"Progress of run " + job.job_id.substring(0, 8)} value={job.progress || 0} />
                        </div>
                    ))}
                </section>
            )}

            {preflightLoading && <p role="status" className="mb-10 border-y border-input py-5 text-muted-foreground">Checking the dataset…</p>}
            {Number.isFinite(preflight?.quality_score) && !preflightLoading && <div className="mb-12"><QualityCheck result={preflight} passed="Every check passed. This dataset is ready to train." /></div>}

            <div className="grid gap-x-16 gap-y-12 xl:grid-cols-[minmax(0,1fr)_300px]">
                <div className="min-w-0 space-y-14">
                    <section>
                        <div className="flex items-end justify-between gap-4 border-b border-input pb-3">
                            <h3 className="section-heading">Dataset version</h3>
                            {versions.length > 0 && (
                                <Button variant="ghost" size="sm" onClick={() => {
                                    if (selectedVersionIds.length === versions.length) setSelectedVersionIds([]);
                                    else setSelectedVersionIds(versions.map(v => v.id.toString()));
                                }}>{selectedVersionIds.length === versions.length ? "Clear" : "Select all"}</Button>
                            )}
                        </div>
                        {mixedTasks && (
                            <p role="alert" className="border-b py-4 text-[15px] leading-relaxed text-amber-700">
                                These versions hold different kinds of label. One model can’t train on both, so pick versions of a single task.
                            </p>
                        )}
                        {versions.length === 0 ? (
                            <p className="py-5 text-muted-foreground">There are no versions yet. Generate one from the Version step before training.</p>
                        ) : (
                            <div className="max-h-80 overflow-y-auto">
                                {versions.slice().sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()).map((ver) => {
                                    const verId = ver.id.toString();
                                    const checked = selectedVersionIds.includes(verId);
                                    return (
                                        <label key={verId} className="flex cursor-pointer items-start gap-4 border-b py-4 hover:text-primary">
                                            <input type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={checked} onChange={() => {
                                                if (checked) setSelectedVersionIds(selectedVersionIds.filter(id => id !== verId));
                                                else setSelectedVersionIds([...selectedVersionIds, verId]);
                                            }} />
                                            <span className="min-w-0">
                                                <span className="block truncate font-medium">{ver.name}</span>
                                                <span className="block text-[15px] tabular-nums text-muted-foreground">
                                                    {(ver.total_images ?? 0).toLocaleString()} images · {{ segment: "Segmentation", ocr: "OCR" }[ver.task] || "Detection"} · {new Date(ver.created_at).toLocaleDateString()}
                                                </span>
                                                {ver.augmentations?._val_is_train && (
                                                    <span className="mt-1 block text-[15px] text-amber-700">No validation images. Results are measured on training images and will look better than they are.</span>
                                                )}
                                            </span>
                                        </label>
                                    );
                                })}
                            </div>
                        )}
                        {versions.length > 1 && <p className="mt-3 text-sm text-muted-foreground">Each version you select starts its own run.</p>}
                    </section>

                    <section>
                        <h3 className="section-heading border-b border-input pb-4">Starting point</h3>
                        <div className="grid sm:grid-cols-3 sm:gap-x-8">
                            {Object.entries(PRESET_META)
                                // A preset whose model this server cannot run would
                                // only fail at submit.
                                .filter(([, p]) => {
                                    const m = modelRegistry.find(r => r.key === p.model_name);
                                    return m?.available !== false && (!permissiveOnly || m?.permissive);
                                })
                                .map(([key, p]) => (
                                    <Choice key={key} selected={activePreset === key} title={p.label} onClick={() => setActivePreset(key)}>{p.desc}</Choice>
                                ))}
                        </div>
                        <details className="border-b">
                            <summary className="cursor-pointer py-4 text-base font-medium hover:text-primary">Model and settings</summary>
                            <p className="text-[15px] text-muted-foreground">Changing any of these replaces the preset with your own settings.</p>
                            <div className="grid gap-5 pb-7 pt-5 md:grid-cols-2">
                                <div>
                                    <Label id="model-label" className="mb-2 block">Model</Label>
                            <Select
                                value={config.model_name}
                                onValueChange={v => {
                                    const model = modelRegistry.find(m => m.key === v);
                                    // Transformer detectors want a learning rate 100x below
                                    // YOLO's, and DETR far more epochs; carrying the
                                    // previous model's numbers over trains them badly.
                                    setConfig(prev => ({
                                        ...prev,
                                        model_name: v,
                                        img_size: model?.default_imgsz || prev.img_size,
                                        learning_rate: model?.default_lr ?? prev.learning_rate,
                                        epochs: model?.default_epochs ?? prev.epochs,
                                        batch_size: model?.default_batch ?? prev.batch_size,
                                    }));
                                    setActivePreset(null);
                                }}
                            >
                                <SelectTrigger aria-labelledby="model-label">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {trainableModels.length > 0 ? (
                                        Object.entries(
                                            trainableModels.reduce((acc, m) => {
                                                const family = m.family || m.backend;
                                                if (!acc[family]) acc[family] = [];
                                                acc[family].push(m);
                                                return acc;
                                            }, {})
                                        ).map(([family, models]) => (
                                            <div key={family}>
                                                <div className="px-2 py-1.5 text-xs font-semibold text-muted-foreground flex items-center gap-2">
                                                    {family}
                                                    <span className={models[0]?.permissive ? "font-normal" : "font-normal text-amber-700"}>{models[0]?.license}</span>
                                                </div>
                                                {models.map(m => (
                                                    <SelectItem
                                                        key={m.key}
                                                        value={m.key}
                                                        disabled={m.available === false}
                                                        title={m.unavailable_reason || m.description}
                                                    >
                                                        {m.display_name} — {m.params}
                                                        {m.available === false && " (not installed)"}
                                                    </SelectItem>
                                                ))}
                                            </div>
                                        ))
                                    ) : (
                                        <>
                                            <SelectItem value="yolov8n.pt">YOLOv8 Nano (3.2M params)</SelectItem>
                                            <SelectItem value="yolov8s.pt">YOLOv8 Small (11.2M params)</SelectItem>
                                            <SelectItem value="yolov8m.pt">YOLOv8 Medium (25.9M params)</SelectItem>
                                            <SelectItem value="rtdetr-r50">RT-DETR ResNet-50 (Apache 2.0)</SelectItem>
                                            <SelectItem value="fasterrcnn-resnet50">Faster R-CNN ResNet-50 (BSD)</SelectItem>
                                        </>
                                    )}
                                </SelectContent>
                            </Select>
                                </div>
                                {number("epochs", "Epochs", 1000)}
                                {number("batch_size", "Batch size", 128)}
                                <div>
                                    <Label id="size-label" className="mb-2 block">Image size</Label>
                                    <Select value={config.img_size.toString()} onValueChange={v => { setConfig({ ...config, img_size: parseInt(v) }); setActivePreset(null); }}>
                                        <SelectTrigger aria-labelledby="size-label"><SelectValue /></SelectTrigger>
                                        <SelectContent>{["416", "640", "800", "1024"].map(size => <SelectItem key={size} value={size}>{size}</SelectItem>)}</SelectContent>
                                    </Select>
                                </div>
                            </div>
                        </details>
                        <div className="flex items-start justify-between gap-6 border-b py-5">
                            <Label htmlFor="license-policy" className="flex-1 cursor-pointer text-base font-medium leading-snug">
                                Commercial-safe models only
                                <span className="mt-1 block max-w-[60ch] text-[15px] font-normal leading-relaxed text-muted-foreground">
                                    Hides and blocks AGPL-3.0 models (the YOLO family) for training,
                                    testing, export and auto-retrain. Apache-2.0 and BSD models stay available.
                                </span>
                            </Label>
                            <Switch id="license-policy" checked={permissiveOnly} disabled={!canSetPolicy || savingPolicy} onCheckedChange={changeLicensePolicy} />
                        </div>
                    </section>

                    <section>
                        <div className="flex items-end justify-between gap-4 border-b border-input pb-3">
                            <h3 className="section-heading">Classes</h3>
                            <Button variant="ghost" size="sm" onClick={toggleAll}>{selectedClasses.length === dataset.classes?.length ? "Clear all" : "Select all"}</Button>
                        </div>
                        <div className="mt-5 flex flex-wrap gap-2">
                            {dataset.classes?.map((cls, i) => {
                                const isSelected = selectedClasses.includes(cls);
                                return (
                                    <Button key={i} size="sm" aria-pressed={isSelected} variant={isSelected ? "secondary" : "outline"} onClick={() => toggleClass(cls)}>
                                        {cls}{isSelected && <Check />}
                                    </Button>
                                );
                            })}
                        </div>
                        <p className={"mt-4 text-[15px] " + (selectedClasses.length ? "text-muted-foreground" : "text-destructive")}>
                            {selectedClasses.length ? `${selectedClasses.length} of ${dataset.classes?.length} classes selected.` : "Select at least one class."}
                        </p>
                    </section>
                </div>

                <aside className="self-start rounded bg-muted p-6 xl:sticky xl:top-0" aria-label="Run summary">
                    <h3 className="section-heading mb-3">This run</h3>
                    <Facts items={[
                        ["Model", config.model_name],
                        ["Preset", activePreset ? PRESET_META[activePreset]?.label : "Custom"],
                        ["Versions", selectedVersionIds.length],
                        ["Classes", selectedClasses.length],
                        ["Epochs", config.epochs],
                        ["Batch size", config.batch_size],
                        ["Image size", config.img_size + " px"],
                        queueStatus && ["Queue", queueStatus.slots_available > 0
                            ? `${queueStatus.slots_available} slot${queueStatus.slots_available > 1 ? "s" : ""} free`
                            : `${queueStatus.pending} waiting`],
                    ].filter(Boolean)} />
                    <Button size="lg" className="mt-6 w-full" onClick={startTraining}
                        disabled={training || selectedClasses.length === 0 || (selectedVersionIds.length === 0) || mixedTasks || blocked}>
                        {training ? "Starting…" : "Start training"} <ArrowRight />
                    </Button>
                    {!selectedVersionIds.length && <p className="mt-3 text-sm text-muted-foreground">Select a dataset version to start.</p>}
                    {blocked && <p className="mt-3 text-sm text-destructive">Fix the blocking issues above before training.</p>}
                </aside>
            </div>

            <div className="mt-20">
                <ProjectVersions dataset={dataset} onDeploy={onDeploy} jobs={jobs}
                    fetchJobs={fetchActiveJobs} suppliedVersions={versions} />
            </div>
        </div>
    );
}
