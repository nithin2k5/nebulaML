"use client";

import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { RefreshCw, Brain, CheckCircle, ArrowRight, Loader, Eye, Sparkles, XCircle, Layers, Cpu } from "lucide-react";
import { API_ENDPOINTS } from "@/lib/config";
import { toast } from 'sonner';
import { useAuth } from "@/context/AuthContext";
import { roleAtLeast } from "@/lib/pipeline";
import { showError } from "@/lib/errors";

export default function ProjectActiveLearning({ dataset, onNavigate }) {
    const { token } = useAuth();
    const [uncertainImages, setUncertainImages] = useState([]);
    const [collecting, setCollecting] = useState(false);
    const [confidenceThreshold, setConfidenceThreshold] = useState(0.5);
    const [jobId, setJobId] = useState("");
    const [completedJobs, setCompletedJobs] = useState([]);
    const [selectedImages, setSelectedImages] = useState(new Set());
    const [approvedCount, setApprovedCount] = useState(0);
    const [showRetrainBanner, setShowRetrainBanner] = useState(false);
    const [retrainConfig, setRetrainConfig] = useState(null);
    const [retrainThreshold, setRetrainThreshold] = useState(50);
    const [savingRetrain, setSavingRetrain] = useState(false);
    // The server refuses non-admins (POST /auto-retrain-config); an unknown
    // role is treated the same way the sidebar treats it — shown, not hidden.
    const canConfigureRetrain = !dataset.your_role || roleAtLeast(dataset.your_role, "admin");

    const fetchRetrainConfig = useCallback(async () => {
        try {
            const res = await fetch(API_ENDPOINTS.TRAINING.AUTO_RETRAIN_CONFIG_GET(dataset.id), {
                headers: { "Authorization": `Bearer ${token}` }
            });
            if (res.ok) {
                const data = await res.json();
                setRetrainConfig(data.config);
                setRetrainThreshold(data.config?.min_new_annotations ?? 50);
            }
        } catch (e) {
            console.error(e);
        }
    }, [token, dataset.id]);

    const saveRetrainConfig = async (enabled, threshold) => {
        const value = Math.round(Number(threshold));
        if (!Number.isFinite(value) || value < 10 || value > 1000) {
            toast.error("Threshold must be between 10 and 1000 annotations");
            return;
        }
        setSavingRetrain(true);
        try {
            const res = await fetch(API_ENDPOINTS.TRAINING.AUTO_RETRAIN_CONFIG, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${token}`
                },
                body: JSON.stringify({
                    dataset_id: dataset.id,
                    enabled,
                    min_new_annotations: value
                })
            });
            if (res.ok) {
                const data = await res.json();
                setRetrainConfig(data.config);
                setRetrainThreshold(data.config?.min_new_annotations ?? value);
                toast.success(enabled ? "Auto-retrain enabled" : "Auto-retrain disabled");
            } else {
                const err = await res.json().catch(() => ({}));
                showError(err, "Failed to save auto-retrain settings");
            }
        } catch (e) {
            showError(e);
        } finally {
            setSavingRetrain(false);
        }
    };

    const fetchCompletedJobs = useCallback(async () => {
        try {
            const res = await fetch(API_ENDPOINTS.TRAINING.JOBS, {
                headers: { "Authorization": `Bearer ${token}` }
            });
            if (res.ok) {
                const data = await res.json();
                const jobs = (data.jobs || []).filter(
                    j => j.dataset_id === dataset.id && (j.status === "completed" || j.status === "success")
                );
                setCompletedJobs(jobs);
                if (jobs.length > 0) setJobId(jobs[0].job_id);
            }
        } catch (e) {
            console.error(e);
        }
    }, [token, dataset.id]);

    const fetchUncertain = useCallback(async () => {
        try {
            const res = await fetch(API_ENDPOINTS.ACTIVE_LEARNING.UNCERTAIN(dataset.id), {
                headers: { "Authorization": `Bearer ${token}` }
            });
            if (res.ok) {
                const data = await res.json();
                setUncertainImages(data.images || []);
            }
        } catch (e) {
            console.error(e);
        }
    }, [token, dataset.id]);

    useEffect(() => {
        fetchCompletedJobs();
        fetchUncertain();
        fetchRetrainConfig();
    }, [fetchCompletedJobs, fetchUncertain, fetchRetrainConfig]);

    const handleCollect = async () => {
        if (!jobId) {
            toast.error("Please select a trained model");
            return;
        }
        setCollecting(true);
        try {
            const res = await fetch(API_ENDPOINTS.ACTIVE_LEARNING.COLLECT, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${token}`
                },
                body: JSON.stringify({
                    dataset_id: dataset.id,
                    model_job_id: jobId,
                    confidence_threshold: confidenceThreshold,
                    max_images: 50
                })
            });

            if (res.ok) {
                const data = await res.json();
                if (data.status === "processing") {
                    toast.info("Scanning dataset in background...");
                    
                    const pollInterval = setInterval(async () => {
                        try {
                            const statusRes = await fetch(API_ENDPOINTS.ACTIVE_LEARNING.COLLECT_STATUS(dataset.id), {
                                headers: { "Authorization": `Bearer ${token}` }
                            });
                            if (statusRes.ok) {
                                const statusData = await statusRes.json();
                                if (statusData.status === "completed") {
                                    clearInterval(pollInterval);
                                    toast.success(`Found ${statusData.uncertain_count} uncertain images`);
                                    fetchUncertain();
                                    setCollecting(false);
                                } else if (statusData.status === "failed") {
                                    clearInterval(pollInterval);
                                    toast.error(statusData.error || "Collection failed");
                                    setCollecting(false);
                                }
                            }
                        } catch (e) {
                            clearInterval(pollInterval);
                            setCollecting(false);
                        }
                    }, 3000);
                } else {
                    toast.success(`Found ${data.uncertain_count} uncertain images`);
                    fetchUncertain();
                    setCollecting(false);
                }
            } else {
                const err = await res.json();
                showError(err, "Failed to collect predictions");
                setCollecting(false);
            }
        } catch (e) {
            showError(e);
            setCollecting(false);
        }
    };

    const handleReject = async () => {
        const toReject = [...selectedImages];
        if (toReject.length === 0) {
            toast.error("No images selected");
            return;
        }
        try {
            const res = await fetch(API_ENDPOINTS.ACTIVE_LEARNING.REJECT, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${token}`
                },
                body: JSON.stringify({
                    dataset_id: dataset.id,
                    image_ids: toReject
                })
            });
            if (res.ok) {
                const data = await res.json();
                toast.success(`Rejected ${data.rejected_count} images`);
                setSelectedImages(new Set());
                fetchUncertain();
            } else {
                const err = await res.json();
                showError(err, "Failed to reject images");
            }
        } catch (e) {
            showError(e);
        }
    };

    const handleApprove = async () => {
        const toApprove = uncertainImages
            .filter(img => selectedImages.has(img.image_id))
            .map(img => ({
                image_id: img.image_id,
                filename: img.filename,
                width: 640,
                height: 640,
                boxes: [...img.low_confidence_detections, ...img.high_confidence_detections]
            }));

        if (toApprove.length === 0) {
            toast.error("No images selected");
            return;
        }

        try {
            const res = await fetch(API_ENDPOINTS.ACTIVE_LEARNING.APPROVE, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${token}`
                },
                body: JSON.stringify({
                    dataset_id: dataset.id,
                    predictions: toApprove
                })
            });

            if (res.ok) {
                const data = await res.json();
                setApprovedCount(data.approved_count);
                toast.success(`Approved ${data.approved_count} images`);
                setSelectedImages(new Set());
                fetchUncertain();
                setShowRetrainBanner(true);
            }
        } catch (e) {
            showError(e);
        }
    };

    const toggleSelect = (imageId) => {
        const next = new Set(selectedImages);
        if (next.has(imageId)) next.delete(imageId);
        else next.add(imageId);
        setSelectedImages(next);
    };

    const selectAll = () => {
        if (selectedImages.size === uncertainImages.length) {
            setSelectedImages(new Set());
        } else {
            setSelectedImages(new Set(uncertainImages.map(i => i.image_id)));
        }
    };

    return (
        <div className="h-full flex flex-col gap-6">
            <div className="flex justify-between items-center">
                <div>
                    <h2 className="text-xl font-semibold">Active Learning</h2>
                    <p className="text-muted-foreground text-sm">
                        Collect low-confidence predictions, review, and re-train to improve your model.
                    </p>
                </div>
            </div>

            {/* Pipeline Visualization */}
            <div className="flex items-center gap-3 p-4 rounded-none border border-border bg-muted/20">
                <div className="flex items-center gap-2 text-sm flex-wrap">
                    <Badge variant="outline" className="gap-1"><Brain className="w-3 h-3" />Deploy Model</Badge>
                    <ArrowRight className="w-4 h-4 text-muted-foreground" />
                    <Badge variant="outline" className="gap-1"><Eye className="w-3 h-3" />Collect Uncertain</Badge>
                    <ArrowRight className="w-4 h-4 text-muted-foreground" />
                    <Badge variant="outline" className="gap-1"><CheckCircle className="w-3 h-3" />Review & Approve</Badge>
                    <ArrowRight className="w-4 h-4 text-muted-foreground" />
                    <Badge variant="outline" className="gap-1"><RefreshCw className="w-3 h-3" />Re-train</Badge>
                </div>
            </div>

            {/* Re-train CTA Banner (shown after approval) */}
            {showRetrainBanner && (
                <div className="flex items-center justify-between p-4 rounded-none border border-emerald-500/40 bg-emerald-500/10">
                    <div className="flex items-center gap-3">
                        <Sparkles className="w-5 h-5 text-emerald-500 shrink-0" />
                        <div>
                            <p className="text-sm font-semibold text-emerald-700 dark:text-emerald-400">
                                {approvedCount} image{approvedCount !== 1 ? "s" : ""} approved and merged into training data!
                            </p>
                            <p className="text-xs text-muted-foreground">
                                Option A: Generate a new dataset version, then train. &nbsp;|&nbsp; Option B: Re-train directly on the current version.
                            </p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() => { setShowRetrainBanner(false); onNavigate?.("generate"); }}
                        >
                            <Layers className="w-4 h-4 mr-1.5" />
                            New Version
                        </Button>
                        <Button
                            size="sm"
                            onClick={() => { setShowRetrainBanner(false); onNavigate?.("train"); }}
                        >
                            <Cpu className="w-4 h-4 mr-1.5" />
                            Re-train Now
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => setShowRetrainBanner(false)}>Dismiss</Button>
                    </div>
                </div>
            )}

            {/* Auto-retrain */}
            <Card>
                <CardHeader>
                    <div className="flex items-start justify-between gap-4">
                        <div>
                            <CardTitle>Auto-retrain</CardTitle>
                            <CardDescription>
                                Once enough new annotations are saved, freeze a new version and train
                                {" "}YOLOv8n on it (50 epochs). Runs only when preflight passes and a
                                training slot is free; otherwise it waits for the next save.
                            </CardDescription>
                        </div>
                        <Switch
                            checked={!!retrainConfig?.enabled}
                            disabled={!retrainConfig || savingRetrain || !canConfigureRetrain}
                            onCheckedChange={(checked) => saveRetrainConfig(checked, retrainThreshold)}
                            aria-label="Enable auto-retrain"
                        />
                    </div>
                </CardHeader>
                <CardContent className="space-y-3">
                    <div className="flex items-end gap-3">
                        <div className="space-y-2">
                            <Label htmlFor="retrain-threshold">New annotations before retraining</Label>
                            <Input
                                id="retrain-threshold"
                                type="number"
                                min={10}
                                max={1000}
                                className="w-32"
                                value={retrainThreshold}
                                disabled={!canConfigureRetrain}
                                onChange={(e) => setRetrainThreshold(e.target.value)}
                            />
                        </div>
                        <Button
                            variant="outline"
                            disabled={
                                !retrainConfig || savingRetrain || !canConfigureRetrain ||
                                Number(retrainThreshold) === retrainConfig?.min_new_annotations
                            }
                            onClick={() => saveRetrainConfig(!!retrainConfig?.enabled, retrainThreshold)}
                        >
                            Save
                        </Button>
                    </div>
                    {retrainConfig?.enabled && (
                        <p className="text-xs text-muted-foreground">
                            {retrainConfig.annotations_since_last_train ?? 0} of {retrainConfig.min_new_annotations}
                            {" "}new annotations since the last automatic run.
                        </p>
                    )}
                    {!canConfigureRetrain && (
                        <p className="text-xs text-muted-foreground">Only project admins can change this.</p>
                    )}
                </CardContent>
            </Card>

            {/* Collection Controls */}
            <Card>
                <CardHeader>
                    <CardTitle>Collect Uncertain Predictions</CardTitle>
                    <CardDescription>Scan images with your trained model and flag low-confidence detections</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                    <div className="grid grid-cols-2 gap-4">
                        <div className="space-y-2">
                            <Label>Trained Model</Label>
                            {completedJobs.length === 0 ? (
                                <p className="text-sm text-muted-foreground py-2">No trained models yet. Go to the Train tab first.</p>
                            ) : (
                                <Select value={jobId} onValueChange={setJobId}>
                                    <SelectTrigger>
                                        <SelectValue placeholder="Select a trained model" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {completedJobs.map(job => (
                                            <SelectItem key={job.job_id} value={job.job_id}>
                                                {job.config?.model_name || "Unknown Model"} — {job.created_at ? new Date(job.created_at).toLocaleDateString() : "Unknown date"}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            )}
                        </div>
                        <div className="space-y-2">
                            <Label>Confidence Threshold: {confidenceThreshold.toFixed(2)}</Label>
                            <Slider
                                min={0.1}
                                max={0.9}
                                step={0.05}
                                value={[confidenceThreshold]}
                                onValueChange={([v]) => setConfidenceThreshold(v)}
                            />
                            <p className="text-xs text-muted-foreground">
                                Predictions below this confidence are flagged for review
                            </p>
                        </div>
                    </div>
                    <Button onClick={handleCollect} disabled={collecting || !jobId}>
                        {collecting ? <Loader className="mr-2 animate-spin w-4 h-4" /> : <Brain className="mr-2 w-4 h-4" />}
                        {collecting ? "Scanning..." : "Scan for Uncertain Images"}
                    </Button>
                </CardContent>
            </Card>

            {/* Review Section */}
            {uncertainImages.length > 0 && (
                <Card>
                    <CardHeader>
                        <div className="flex justify-between items-center">
                            <div>
                                <CardTitle>Review Uncertain Images ({uncertainImages.length})</CardTitle>
                                <CardDescription>Review and approve predictions to add to training data</CardDescription>
                            </div>
                            <div className="flex gap-2">
                                <Button variant="outline" size="sm" onClick={selectAll}>
                                    {selectedImages.size === uncertainImages.length ? "Deselect All" : "Select All"}
                                </Button>
                                <Button
                                    size="sm"
                                    variant="destructive"
                                    onClick={handleReject}
                                    disabled={selectedImages.size === 0}
                                >
                                    <XCircle className="mr-2 w-4 h-4" />
                                    Reject ({selectedImages.size})
                                </Button>
                                <Button size="sm" onClick={handleApprove} disabled={selectedImages.size === 0}>
                                    <CheckCircle className="mr-2 w-4 h-4" />
                                    Approve ({selectedImages.size})
                                </Button>
                            </div>
                        </div>
                    </CardHeader>
                    <CardContent>
                        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
                            {uncertainImages.map((img, imgIdx) => (
                                <div
                                    key={img.image_id || `img-${imgIdx}`}
                                    onClick={() => toggleSelect(img.image_id)}
                                    className={`relative group rounded-none border-2 p-2 cursor-pointer transition-all ${selectedImages.has(img.image_id)
                                            ? "border-primary bg-primary/5"
                                            : "border-border hover:border-primary/50"
                                        }`}
                                >
                                    <div className="aspect-square bg-muted rounded overflow-hidden mb-2">
                                        <img
                                            src={API_ENDPOINTS.ANNOTATIONS.GET_THUMBNAIL(dataset.id, img.filename, token, 320)}
                                            alt={img.filename}
                                            className="w-full h-full object-cover"
                                        />
                                    </div>
                                    <div className="space-y-1">
                                        <p className="text-xs font-medium truncate">{img.filename}</p>
                                        <div className="flex gap-1 flex-wrap">
                                            <Badge variant="destructive" className="text-[10px]">
                                                {img.low_confidence_detections?.length || 0} uncertain
                                            </Badge>
                                            <Badge variant="secondary" className="text-[10px]">
                                                {img.high_confidence_detections?.length || 0} confident
                                            </Badge>
                                        </div>
                                        {img.min_confidence > 0 && (
                                            <p className="text-[10px] text-muted-foreground">
                                                Min conf: {(img.min_confidence * 100).toFixed(1)}%
                                            </p>
                                        )}
                                    </div>
                                    {selectedImages.has(img.image_id) && (
                                        <div className="absolute top-3 right-3 w-6 h-6 bg-primary rounded-none flex items-center justify-center">
                                            <CheckCircle className="w-4 h-4 text-primary-foreground" />
                                        </div>
                                    )}
                                </div>
                            ))}
                        </div>
                    </CardContent>
                </Card>
            )}

            {uncertainImages.length === 0 && (
                <Card className="border-dashed">
                    <CardContent className="p-12 text-center">
                        <Brain className="w-12 h-12 mx-auto text-muted-foreground mb-4" />
                        <h3 className="font-semibold mb-2">No Uncertain Images</h3>
                        <p className="text-muted-foreground text-sm">
                            {completedJobs.length > 0
                                ? "Select a model above and scan your dataset to find images that need review."
                                : "Train a model first, then come back to run active learning."}
                        </p>
                    </CardContent>
                </Card>
            )}
        </div>
    );
}
