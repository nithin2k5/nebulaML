"use client";

import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Play, Cpu, Clock, AlertCircle, Zap, Scale, Target, ShieldCheck, AlertTriangle, XCircle, CheckCircle2, Loader2, ListOrdered, Activity, StopCircle, ChevronRight } from "lucide-react";
import { API_ENDPOINTS } from "@/lib/config";
import { toast } from 'sonner';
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
    fast: { icon: Zap, color: "text-amber-700", label: "Fast", desc: "25 epochs · Quick iteration", epochs: 25, batch_size: 32, img_size: 416, model_name: "yolov8n.pt", learning_rate: 0.01, patience: 10 },
    balanced: { icon: Scale, color: "text-primary", label: "Balanced", desc: "100 epochs · General purpose", epochs: 100, batch_size: 16, img_size: 640, model_name: "yolov8s.pt", learning_rate: 0.01, patience: 50 },
    accurate: { icon: Target, color: "text-emerald-700", label: "Accurate", desc: "300 epochs · High resolution", epochs: 300, batch_size: 8, img_size: 1024, model_name: "yolov8m.pt", learning_rate: 0.001, patience: 80 },
    rtdetr: { icon: ShieldCheck, color: "text-teal-700", label: "RT-DETR", desc: "Apache 2.0 • Transformer detector, great accuracy", epochs: 50, batch_size: 4, img_size: 640, model_name: "rtdetr-r50", learning_rate: 0.00005, patience: 20 },
    dfine: { icon: ShieldCheck, color: "text-sky-700", label: "D-FINE", desc: "Apache 2.0 • Real-time transformer", epochs: 50, batch_size: 8, img_size: 640, model_name: "dfine-m", learning_rate: 0.00005, patience: 15 },
    opensource: { icon: ShieldCheck, color: "text-primary", label: "Open Source", desc: "BSD License • Faster R-CNN, fully open", epochs: 50, batch_size: 4, img_size: 800, model_name: "fasterrcnn-resnet50", learning_rate: 0.005, patience: 15 },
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
                    const errText = await response.text();
                    throw new Error(errText || `Server error ${response.status}`);
                }
                const data = await response.json();
                if (data.success && data.job_id) startedJobIds.push(data.job_id);
            }

            toast.success(`Training started for ${startedJobIds.length} version${startedJobIds.length === 1 ? "" : "s"}! You can navigate away - training will continue in the background.`);
            fetchQueueStatus();
            fetchActiveJobs();
            if (onTrainingStarted) onTrainingStarted();
        } catch (e) {
            toast.error("Error: " + e.message);
        } finally {
            setTraining(false);
        }
    };

    return (
        <div className="h-full flex flex-col gap-6 overflow-y-auto pb-10 custom-scrollbar pr-2">
            <div className="flex justify-between items-center">
                <div>
                    <h2 className="text-xl font-semibold">Train Model</h2>
                    <p className="text-muted-foreground text-sm">Choose a dataset version, model and training settings.</p>
                </div>
            </div>

            {/* Pre-flight Check Banner */}
            {preflightLoading && (
                <div className="p-3 rounded-xl border border-border bg-muted/30 flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="w-4 h-4 animate-spin" /> Running pre-flight checks...
                </div>
            )}
            {/* ── Active Runs ── */}
            {activeJobs.length > 0 && (
                <div className="space-y-2">
                    <div className="flex items-center gap-2 text-sm font-semibold">
                        <Activity className="w-4 h-4 text-primary animate-pulse" />
                        <span>Active Runs ({activeJobs.length})</span>
                    </div>
                    {activeJobs.map(job => (
                        <div key={job.job_id} className="rounded-xl border border-blue-500/30 bg-blue-500/5 p-4 space-y-2">
                            <div className="flex items-center justify-between gap-3">
                                <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-2">
                                        <span className="font-medium text-sm">{job.config?.model_name || "Model"}</span>
                                        <Badge className="bg-blue-500/10 text-primary border-blue-500/20 text-xs flex items-center gap-1">
                                            {job.status === "running"
                                                ? <><Loader2 className="w-3 h-3 animate-spin" /> Running</>
                                                : <><Clock className="w-3 h-3" /> Pending</>}
                                        </Badge>
                                    </div>
                                    <p className="text-xs text-muted-foreground font-mono mt-0.5">
                                        Job {job.job_id.substring(0, 8)}
                                        {job.status === "running" && ` · Epoch ${job.current_epoch || 0}/${job.config?.epochs || "?"}`}
                                    </p>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                    <span className="text-sm font-bold text-primary tabular-nums">
                                        {Math.round(job.progress || 0)}%
                                    </span>
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        className="h-7 px-2 text-amber-700 hover:text-amber-700 hover:bg-amber-500/10"
                                        aria-label={"Stop run " + job.job_id}
                                        onClick={() => cancelJob(job.job_id)}
                                    >
                                        <StopCircle className="w-3.5 h-3.5" />
                                    </Button>
                                </div>
                            </div>
                            <div className="w-full bg-muted-foreground/20 rounded-xl h-1.5 overflow-hidden">
                                <div
                                    className="bg-blue-500 h-1.5 rounded-xl transition-all duration-500"
                                    style={{ width: `${Math.max(2, job.progress || 0)}%` }}
                                />
                            </div>
                            {job.metrics && Object.keys(job.metrics).length > 0 && (
                                <div className="flex flex-wrap gap-3 pt-1">
                                    {[["mAP50", job.metrics?.map50 ?? job.metrics?.["map50"]], ["Precision", job.metrics?.precision], ["Recall", job.metrics?.recall]]
                                        .filter(([, v]) => v != null)
                                        .map(([label, val]) => (
                                            <span key={label} className="text-xs text-muted-foreground">
                                                {label}: <span className="font-semibold text-foreground">{(Number(val) * 100).toFixed(1)}%</span>
                                            </span>
                                        ))}
                                </div>
                            )}
                        </div>
                    ))}
                </div>
            )}

            {Number.isFinite(preflight?.quality_score) && !preflightLoading && (
                <div className="space-y-2">
                    {/* Quality Score */}
                    <div className={`p-3 rounded-xl border flex items-center justify-between ${
                        preflight.quality_score >= 70 ? 'border-emerald-500/30 bg-emerald-500/5' :
                        preflight.quality_score >= 40 ? 'border-amber-500/30 bg-amber-500/5' : 
                        'border-red-500/30 bg-red-500/5'
                    }`}>
                        <div className="flex items-center gap-2">
                            <ShieldCheck className={`w-4 h-4 ${
                                preflight.quality_score >= 70 ? 'text-emerald-700' :
                                preflight.quality_score >= 40 ? 'text-amber-700' : 'text-red-700'
                            }`} />
                            <span className="text-sm font-medium">Dataset Quality Score</span>
                        </div>
                        <Badge variant={preflight.quality_score >= 70 ? "default" : "destructive"}>
                            {preflight.quality_score}/100
                        </Badge>
                    </div>

                    {/* Blockers */}
                    {preflight.blockers?.map((b, i) => (
                        <div key={`b-${i}`} className="p-3 rounded-xl border border-red-500/40 bg-red-500/10 flex items-start gap-2">
                            <XCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                            <div className="text-sm">
                                <span className="font-medium text-red-700">Blocker: </span>
                                {b.message}
                                <p className="text-muted-foreground text-xs mt-1">{b.suggestion}</p>
                            </div>
                        </div>
                    ))}

                    {/* Warnings */}
                    {preflight.warnings?.map((w, i) => (
                        <div key={`w-${i}`} className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/5 flex items-start gap-2">
                            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                            <div className="text-sm">
                                <span className="font-medium text-amber-700">Warning: </span>
                                {w.message}
                                <p className="text-muted-foreground text-xs mt-1">{w.suggestion}</p>
                            </div>
                        </div>
                    ))}

                    {preflight.can_train && preflight.warnings?.length === 0 && preflight.blockers?.length === 0 && (
                        <div className="p-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 flex items-center gap-2 text-sm">
                            <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                            <span className="text-emerald-700 font-medium">All pre-flight checks passed!</span>
                        </div>
                    )}
                </div>
            )}

            <div className="grid xl:grid-cols-3 gap-6">
                <div className="xl:col-span-2 min-w-0 space-y-6">
                    {/* Presets */}
                    <Card>
                        <CardHeader>
                            <CardTitle>Training Preset</CardTitle>
                            <CardDescription>Choose a preset or customize settings below</CardDescription>
                        </CardHeader>
                        <CardContent>
                            <div className="flex items-start justify-between gap-4 mb-4 p-3 border border-border">
                                <div className="space-y-0.5">
                                    <Label htmlFor="license-policy" className="flex items-center gap-2">
                                        <ShieldCheck className="w-4 h-4 text-emerald-700" />
                                        Commercial-safe models only
                                    </Label>
                                    <p className="text-xs text-muted-foreground">
                                        Hides and blocks AGPL-3.0 models (the YOLO family) for training,
                                        testing, export and auto-retrain. Apache-2.0 and BSD models stay available.
                                    </p>
                                </div>
                                <Switch
                                    id="license-policy"
                                    checked={permissiveOnly}
                                    disabled={!canSetPolicy || savingPolicy}
                                    onCheckedChange={changeLicensePolicy}
                                />
                            </div>
                            <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
                                {Object.entries(PRESET_META)
                                    // A preset whose model this server cannot run would
                                    // only fail at submit.
                                    .filter(([, p]) => {
                                        const m = modelRegistry.find(r => r.key === p.model_name);
                                        return m?.available !== false && (!permissiveOnly || m?.permissive);
                                    })
                                    .map(([key, p]) => {
                                    const Icon = p.icon;
                                    const isActive = activePreset === key;
                                    return (
                                        <button
                                            key={key}
                                            aria-pressed={isActive}
                                            onClick={() => setActivePreset(key)}
                                            className={`p-4 rounded-xl border-2 transition-all text-left ${
                                                isActive 
                                                    ? 'border-primary bg-primary/5 shadow-none' 
                                                    : 'border-border hover:border-muted-foreground/30'
                                            }`}
                                        >
                                            <Icon className={`w-5 h-5 mb-2 ${p.color}`} />
                                            <p className="font-semibold text-sm">{p.label}</p>
                                            <p className="text-xs text-muted-foreground mt-1">{p.desc}</p>
                                        </button>
                                    );
                                })}
                            </div>
                        </CardContent>
                    </Card>

                    {/* Configuration */}
                    <Card>
                        <CardHeader>
                            <CardTitle>Configuration</CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            <div className="space-y-2 mb-6 p-4 bg-muted/30 rounded-xl border border-border">
                                <div className="flex items-start justify-between gap-3">
                                    <div className="space-y-1">
                                        <Label className="text-base font-semibold">Dataset Versions</Label>
                                        <p className="text-xs text-muted-foreground">Select one or more versions to train in parallel.</p>
                                    </div>
                                    {versions.length > 0 && (
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            onClick={() => {
                                                if (selectedVersionIds.length === versions.length) setSelectedVersionIds([]);
                                                else setSelectedVersionIds(versions.map(v => v.id.toString()));
                                            }}
                                        >
                                            {selectedVersionIds.length === versions.length ? "Clear" : "Select all"}
                                        </Button>
                                    )}
                                </div>
                                {mixedTasks && (
                                    <div className="flex items-start text-amber-700 text-sm mt-2">
                                        <AlertCircle className="w-4 h-4 mr-2 mt-0.5 shrink-0" />
                                        <span>
                                            These versions hold different label types (detection and
                                            segmentation). One model cannot train both — pick versions
                                            of a single task.
                                        </span>
                                    </div>
                                )}
                                {versions.length === 0 ? (
                                    <div className="flex items-center text-amber-700 text-sm mt-2">
                                        <AlertCircle className="w-4 h-4 mr-2" />
                                        No dataset versions created yet. Please go to the Generate tab to create one before training.
                                    </div>
                                ) : (
                                    <div className="mt-3 max-h-56 overflow-y-auto pr-1">
                                        <div className="space-y-2">
                                            {versions
                                                .slice()
                                                .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
                                                .map((ver) => {
                                                    const verId = ver.id.toString();
                                                    const checked = selectedVersionIds.includes(verId);
                                                    return (
                                                        <div
                                                            key={verId}
                                                            className={`flex items-center justify-between gap-3 p-3 rounded-xl border transition-all ${
                                                                checked ? "border-primary/40 bg-primary/5" : "border-border hover:border-muted-foreground/30 bg-background/10"
                                                            }`}
                                                        >
                                                            <div className="min-w-0">
                                                                <div className="font-semibold text-sm truncate">{ver.name}</div>
                                                                <div className="text-xs text-muted-foreground font-mono">
                                                                    {new Date(ver.created_at).toLocaleDateString()} • {ver.total_images ?? 0} imgs
                                                                    {(ver.task || "detect") === "segment" && " • segmentation"}
                                                                    {ver.task === "ocr" && " • OCR"}
                                                                </div>
                                                                {ver.augmentations?._val_is_train && (
                                                                    <div
                                                                        className="text-xs text-amber-700 mt-0.5"
                                                                        title="This version has no validation images, so training validates on its own training images and the metrics will look better than the model is."
                                                                    >
                                                                        No val split: metrics measured on training images
                                                                    </div>
                                                                )}
                                                            </div>
                                                            <input
                                                                type="checkbox"
                                                                checked={checked}
                                                                onChange={() => {
                                                                    if (checked) setSelectedVersionIds(selectedVersionIds.filter(id => id !== verId));
                                                                    else setSelectedVersionIds([...selectedVersionIds, verId]);
                                                                }}
                                                                className="h-4 w-4 accent-primary"
                                                            />
                                                        </div>
                                                    );
                                                })}
                                        </div>
                                    </div>
                                )}
                            </div>
                            <details className="rounded-lg border p-4">
                                <summary className="cursor-pointer text-sm font-medium">Advanced settings</summary>
                                <p className="mt-2 text-xs text-muted-foreground">Changing the model or training settings creates a custom configuration.</p>
                            <div className="mt-4 grid md:grid-cols-2 gap-4">
                                <div className="space-y-2">
                                    <Label>Model Architecture</Label>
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
                                        <SelectTrigger>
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
                                                            <Badge
                                                                variant="outline"
                                                                className={`text-[11px] px-1 py-0 ${models[0]?.permissive ? "text-emerald-700 border-emerald-600/40" : "text-amber-700 border-amber-600/40"}`}
                                                            >
                                                                {models[0]?.license}
                                                            </Badge>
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
                                <div className="space-y-2">
                                    <Label htmlFor="epochs">Epochs</Label>
                                    <Input
                                        type="number"
                                        min={1}
                                        id="epochs"
                                        max={1000}
                                        value={config.epochs}
                                        onChange={e => { const v = parseInt(e.target.value); if (!isNaN(v) && v >= 1 && v <= 1000) { setConfig({ ...config, epochs: v }); setActivePreset(null); } }}
                                    />
                                </div>
                                <div className="space-y-2">
                                    <Label htmlFor="batch">Batch size</Label>
                                    <Input
                                        type="number"
                                        min={1}
                                        id="batch"
                                        max={128}
                                        value={config.batch_size}
                                        onChange={e => { const v = parseInt(e.target.value); if (!isNaN(v) && v >= 1 && v <= 128) { setConfig({ ...config, batch_size: v }); setActivePreset(null); } }}
                                    />
                                </div>
                                <div className="space-y-2">
                                    <Label>Image Size</Label>
                                    <Select
                                        value={config.img_size.toString()}
                                        onValueChange={v => { setConfig({ ...config, img_size: parseInt(v) }); setActivePreset(null); }}
                                    >
                                        <SelectTrigger>
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="416">416</SelectItem>
                                            <SelectItem value="640">640</SelectItem>
                                            <SelectItem value="800">800</SelectItem>
                                            <SelectItem value="1024">1024</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </div>
                            </div>
                            </details>
                        </CardContent>
                    </Card>

                    <Card>
                        <CardHeader>
                            <CardTitle className="flex justify-between items-center">
                                <span>Class Selection</span>
                                <Button variant="ghost" size="sm" onClick={toggleAll}>
                                    {selectedClasses.length === dataset.classes?.length ? "Clear all" : "Select all"}
                                </Button>
                            </CardTitle>
                            <CardDescription>Select which classes to include in training</CardDescription>
                        </CardHeader>
                        <CardContent>
                            <div className="flex flex-wrap gap-2">
                                {dataset.classes?.map((cls, i) => {
                                    const isSelected = selectedClasses.includes(cls);
                                    return (
                                        <Button key={i} size="sm" aria-pressed={isSelected}
                                            variant={isSelected ? "secondary" : "outline"}
                                            onClick={() => toggleClass(cls)}>
                                            {cls}{isSelected && <CheckCircle2 />}
                                        </Button>
                                    );
                                })}
                            </div>
                            {selectedClasses.length === 0 && (
                                <p className="text-destructive text-sm mt-2">Please select at least one class.</p>
                            )}
                            <p className="text-muted-foreground text-xs mt-4">
                                {selectedClasses.length} of {dataset.classes?.length} classes selected.
                            </p>
                        </CardContent>
                    </Card>
                </div>

                <div className="space-y-6">
                    <Card className="xl:sticky xl:top-0">
                        <CardContent className="p-5">
                            <h3 className="font-semibold mb-4">Run summary</h3>
                            <div className="space-y-3 text-sm">
                                {[
                                    ["Model", config.model_name],
                                    ["Versions", selectedVersionIds.length],
                                    ["Classes", selectedClasses.length],
                                    ["Epochs", config.epochs],
                                    ["Batch size", config.batch_size],
                                    ["Image size", config.img_size + " px"],
                                ].map(([label, value]) => (
                                    <div key={label} className="flex justify-between gap-2">
                                        <span className="text-muted-foreground">{label}</span>
                                        <span className="break-all text-right">{value}</span>
                                    </div>
                                ))}
                                {activePreset && (
                                    <div className="flex justify-between">
                                        <span className="text-muted-foreground">Preset</span>
                                        <Badge variant="outline" className="text-xs">{PRESET_META[activePreset]?.label}</Badge>
                                    </div>
                                )}
                                {Number.isFinite(preflight?.quality_score) && (
                                    <div className="flex justify-between">
                                        <span className="text-muted-foreground">Quality</span>
                                        <Badge variant={preflight.quality_score >= 70 ? "default" : "destructive"} className="text-xs">
                                            {preflight.quality_score}/100
                                        </Badge>
                                    </div>
                                )}
                                {queueStatus && (
                                    <div className="flex justify-between">
                                        <span className="text-muted-foreground flex items-center gap-2">
                                            <ListOrdered className="w-4 h-4" /> Queue
                                        </span>
                                        <span className={`text-xs font-medium ${queueStatus.slots_available > 0 ? "text-emerald-700" : "text-amber-700"}`}>
                                            {queueStatus.slots_available > 0
                                                ? `${queueStatus.slots_available} slot${queueStatus.slots_available > 1 ? "s" : ""} free`
                                                : `${queueStatus.pending} waiting`}
                                        </span>
                                    </div>
                                )}
                            </div>

                            <Button
                                className="w-full mt-6"
                                onClick={startTraining}
                                disabled={training || selectedClasses.length === 0 || (selectedVersionIds.length === 0) || mixedTasks || (preflight && !preflight.can_train)}
                            >
                                {training ? "Starting…" : "Start training"}
                                {!training && <Play className="ml-2" />}
                            </Button>
                            {!selectedVersionIds.length && <p className="mt-2 text-sm text-muted-foreground">Select a dataset version to start.</p>}
                            {preflight && !preflight.can_train && (
                                <p className="text-destructive text-xs mt-2 text-center">Fix blocking issues above before training</p>
                            )}
                        </CardContent>
                    </Card>
                </div>
            </div>

            {/* Model Registry & Jobs */}
            <div className="mt-8">
                <ProjectVersions dataset={dataset} onDeploy={onDeploy} jobs={jobs}
                    fetchJobs={fetchActiveJobs} suppliedVersions={versions} />
            </div>
        </div>
    );
}
