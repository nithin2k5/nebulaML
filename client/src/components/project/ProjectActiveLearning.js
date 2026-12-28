"use client";

import { PageHeader, Section } from "@/components/ui/page";
import ReviewImage from "@/components/project/ReviewImage";
import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { ArrowRight, Check, X } from "lucide-react";
import { API_ENDPOINTS } from "@/lib/config";
import { toast } from 'sonner';
import { useAuth } from "@/context/AuthContext";
import { roleAtLeast } from "@/lib/pipeline";

export default function ProjectActiveLearning({ dataset, onNavigate, completedJobs }) {
    const { token } = useAuth();
    const router = useRouter();
    const [reviewing, setReviewing] = useState(false);
    const [uncertainImages, setUncertainImages] = useState([]);
    const [collecting, setCollecting] = useState(false);
    const [confidenceThreshold, setConfidenceThreshold] = useState(0.5);
    const [jobId, setJobId] = useState("");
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
    }, [dataset.id, token]);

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
                toast.error(err.detail || "Failed to save auto-retrain settings");
            }
        } catch (e) {
            toast.error("Error: " + e.message);
        } finally {
            setSavingRetrain(false);
        }
    };

    useEffect(() => {
        if (!completedJobs.some(job => job.job_id === jobId)) {
            setJobId(completedJobs[0]?.job_id || "");
        }
    }, [completedJobs, jobId]);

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
    }, [dataset.id, token]);

    useEffect(() => {
        fetchUncertain();
        fetchRetrainConfig();
    }, [fetchUncertain, fetchRetrainConfig]);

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
                toast.error(err.detail || "Failed to collect predictions");
                setCollecting(false);
            }
        } catch (e) {
            toast.error("Error: " + e.message);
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
                toast.success(`Rejected ${data.rejected_count} image${data.rejected_count === 1 ? "" : "s"}`);
                setSelectedImages(new Set());
                fetchUncertain();
            } else {
                const err = await res.json();
                toast.error(err.detail || "Failed to reject images");
            }
        } catch (e) {
            toast.error("Error: " + e.message);
        }
    };

    const approve = async (imageIds, toCorrect = false) => {
        const res = await fetch(API_ENDPOINTS.ACTIVE_LEARNING.APPROVE, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Authorization": `Bearer ${token}` },
            body: JSON.stringify({ dataset_id: dataset.id, image_ids: imageIds, to_correct: toCorrect })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Could not save these images. Try again.");
        return data;
    };

    const handleApprove = async () => {
        setReviewing(true);
        try {
            const data = await approve([...selectedImages]);
            if (data.approved_count) {
                setApprovedCount(data.approved_count);
                setShowRetrainBanner(true);
                toast.success(`Approved ${data.approved_count} image${data.approved_count === 1 ? "" : "s"}`);
            }
            if (data.unlabeled_count) {
                toast.info(`${data.unlabeled_count} image${data.unlabeled_count === 1 ? " has" : "s have"} no boxes to approve. Open ${data.unlabeled_count === 1 ? "it" : "them"} in the annotator instead.`);
            }
            if (data.already_labeled_count) {
                toast.info(`${data.already_labeled_count} already had labels, which were kept.`);
            }
            setSelectedImages(new Set());
        } catch (e) {
            toast.error(e.message);
        } finally {
            setReviewing(false);
            fetchUncertain();
        }
    };

    // The boxes go along as predictions, so only the wrong ones need work.
    const handleCorrect = async () => {
        const [imageId] = selectedImages;
        setReviewing(true);
        try {
            await approve([imageId], true);
            router.push(`/annotate?dataset=${encodeURIComponent(dataset.id)}&image=${encodeURIComponent(imageId)}`);
        } catch (e) {
            toast.error(e.message);
            setReviewing(false);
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
        <div className="pb-10">
            <PageHeader title="Active learning">Find the images your model is least sure about. Checking those teaches it more than labeling at random.</PageHeader>

            {showRetrainBanner && (
                <div role="status" className="mb-10 flex flex-wrap items-center justify-between gap-5 rounded bg-primary p-6 text-white">
                    <div>
                        <p className="text-lg font-medium">{approvedCount} image{approvedCount !== 1 ? "s" : ""} added to your training data</p>
                        <p className="mt-1 text-[15px]">Freeze a new version to train on them.</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <Button className="bg-white text-deep hover:bg-ice" onClick={() => { setShowRetrainBanner(false); onNavigate?.("generate"); }}>New version <ArrowRight /></Button>
                        <Button className="border border-white/50 hover:bg-white hover:text-deep" onClick={() => { setShowRetrainBanner(false); onNavigate?.("train"); }}>Go to Train</Button>
                        <Button size="icon" className="h-11 w-11" aria-label="Dismiss" onClick={() => setShowRetrainBanner(false)}><X /></Button>
                    </div>
                </div>
            )}

            <Section title="Find uncertain images" summary="Runs a trained model over this project and collects up to 50 images with detections below your threshold.">
                {completedJobs.length === 0 ? <p className="text-[17px] text-muted-foreground">There is no trained model yet. Train one first, then come back.</p> : <>
                    <div className="grid gap-x-10 gap-y-6 md:grid-cols-2">
                        <div>
                            <Label id="scan-model" className="mb-2 block">Trained model</Label>
                            <Select value={jobId} onValueChange={setJobId}>
                                <SelectTrigger aria-labelledby="scan-model"><SelectValue placeholder="Select a trained model" /></SelectTrigger>
                                <SelectContent>
                                    {completedJobs.map(job => (
                                        <SelectItem key={job.job_id} value={job.job_id}>
                                            {job.config?.model_name || "Unknown model"} · {job.created_at ? new Date(job.created_at).toLocaleDateString() : "Unknown date"}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                        <div>
                            <div className="flex justify-between text-sm font-medium"><span>Uncertain below</span><span className="tabular-nums">{confidenceThreshold.toFixed(2)}</span></div>
                            <Slider aria-label="Confidence threshold" min={0.1} max={0.9} step={0.05} value={[confidenceThreshold]} onValueChange={([v]) => setConfidenceThreshold(v)} />
                        </div>
                    </div>
                    <Button className="mt-7" onClick={handleCollect} disabled={collecting || !jobId}>{collecting ? "Scanning…" : "Scan images"} <ArrowRight /></Button>
                </>}
            </Section>

            <section className="border-t border-input py-9">
                <div className="flex flex-wrap items-end justify-between gap-4">
                    <div className="max-w-[44em]">
                        <h3 className="section-heading">To review{uncertainImages.length > 0 && <span className="ml-3 font-normal tabular-nums text-muted-foreground">{uncertainImages.length}</span>}</h3>
                        <p className="mt-2 text-[15px] text-muted-foreground">{uncertainImages.length ? "Approve images whose boxes are right, and fix the others in the annotator. Rejecting deletes an image that came from your live model. One that is already in this project stays." : "Nothing is waiting. Images appear here after a scan, or when your live model is unsure about one."}</p>
                    </div>
                    {uncertainImages.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                            <Button variant="ghost" onClick={selectAll}>{selectedImages.size === uncertainImages.length ? "Deselect all" : "Select all"}</Button>
                            <Button variant="outline" className="text-destructive" onClick={handleReject} disabled={reviewing || selectedImages.size === 0}>Reject ({selectedImages.size})</Button>
                            <Button variant="outline" onClick={handleCorrect} disabled={reviewing || selectedImages.size !== 1}>Fix in annotator</Button>
                            <Button onClick={handleApprove} disabled={reviewing || selectedImages.size === 0}>Approve ({selectedImages.size})</Button>
                        </div>
                    )}
                </div>
                {uncertainImages.length > 0 && (
                    <div className="mt-7 grid grid-cols-2 gap-x-4 gap-y-6 md:grid-cols-3 xl:grid-cols-4">
                        {uncertainImages.map((img, imgIdx) => {
                            const isSelected = selectedImages.has(img.image_id);
                            return (
                                <button key={img.image_id || `img-${imgIdx}`} type="button" aria-pressed={isSelected} onClick={() => toggleSelect(img.image_id)} className="min-w-0 text-left">
                                    <span className={"relative block aspect-[4/3] overflow-hidden rounded bg-muted " + (isSelected ? "outline outline-[3px] outline-offset-2 outline-primary" : "")}>
                                        <ReviewImage src={API_ENDPOINTS.ANNOTATIONS.GET_THUMBNAIL(dataset.id, img.filename, token, 320)}
                                            uncertain={img.low_confidence_detections || []} confident={img.high_confidence_detections || []} />
                                        {isSelected && <span className="absolute left-0 top-0 grid h-8 w-8 place-items-center bg-primary text-white"><Check size={18} /></span>}
                                    </span>
                                    <span className="mt-2.5 block truncate text-sm font-medium">{img.name || img.filename}</span>
                                    <span className="block text-sm tabular-nums text-muted-foreground">
                                        <span className="text-amber-700">{img.low_confidence_detections?.length || 0} uncertain</span>, {img.high_confidence_detections?.length || 0} confident
                                        {img.min_confidence > 0 && <span className="block">Lowest {(img.min_confidence * 100).toFixed(1)}%{img.source === "live" && ", from your live model"}</span>}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                )}
            </section>

            <Section title="Retrain automatically" summary="When enough new annotations are saved, freeze a version and train YOLOv8n on it for 50 epochs. It waits if the dataset checks fail or no training slot is free. The new model is then compared with the live one.">
                <div className="flex items-center justify-between gap-6 border-b pb-5">
                    <Label htmlFor="auto-retrain" className="flex-1 cursor-pointer text-base font-medium">Automatic retraining</Label>
                    <Switch id="auto-retrain" checked={!!retrainConfig?.enabled} disabled={!retrainConfig || savingRetrain || !canConfigureRetrain}
                        onCheckedChange={(checked) => saveRetrainConfig(checked, retrainThreshold)} aria-label="Enable auto-retrain" />
                </div>
                <div className="mt-5 flex flex-wrap items-end gap-3">
                    <div>
                        <Label htmlFor="retrain-threshold">New annotations before retraining</Label>
                        <Input id="retrain-threshold" type="number" min={10} max={1000} className="mt-2" value={retrainThreshold} disabled={!canConfigureRetrain} onChange={(e) => setRetrainThreshold(e.target.value)} />
                    </div>
                    <Button variant="outline"
                        disabled={!retrainConfig || savingRetrain || !canConfigureRetrain || Number(retrainThreshold) === retrainConfig?.min_new_annotations}
                        onClick={() => saveRetrainConfig(!!retrainConfig?.enabled, retrainThreshold)}>Save</Button>
                </div>
                {retrainConfig?.enabled && (
                    <p className="mt-4 text-[15px] tabular-nums text-muted-foreground">{retrainConfig.annotations_since_last_train ?? 0} of {retrainConfig.min_new_annotations} new annotations since the last automatic run.</p>
                )}
                {!canConfigureRetrain && <p className="mt-4 text-[15px] text-muted-foreground">Only project admins can change this.</p>}
            </Section>
        </div>
    );
}
