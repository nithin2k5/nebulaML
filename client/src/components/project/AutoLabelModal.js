"use client";

import { Progress } from "@/components/ui/progress";
import { useState, useEffect, useCallback } from "react";
import { useAuth } from "@/context/AuthContext";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Choice } from "@/components/ui/page";
import { Slider } from "@/components/ui/slider";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue
} from "@/components/ui/select";
import { toast } from "sonner";
import { API_ENDPOINTS } from "@/lib/config";

const BY_NAME = "by-name"; // the server's name for the model that needs no training

export default function AutoLabelModal({ isOpen, onClose, datasetId, classes, images, onComplete }) {
    const { token } = useAuth();
    const [loading, setLoading] = useState(false);
    const [progress, setProgress] = useState(0);
    const [models, setModels] = useState([]);
    const [selectedModel, setSelectedModel] = useState(BY_NAME);
    const [confidence, setConfidence] = useState(0.3);
    const [phrases, setPhrases] = useState({}); // class name -> other words to look for
    const [target, setTarget] = useState("unlabeled"); // or "all", which also replaces earlier suggestions
    const count = status => images.filter(image => (image.status || "unlabeled") === status).length;
    const unlabeled = count("unlabeled");
    const suggested = count("predicted");
    const chosen = suggested && target === "all" ? unlabeled + suggested : unlabeled;

    const fetchModels = useCallback(async () => {
        try {
            const res = await fetch(API_ENDPOINTS.MODELS.LIST, {
                headers: { "Authorization": `Bearer ${token}` }
            });
            if (res.ok) {
                const data = await res.json();
                setModels(data.models || []);
            }
        } catch (error) {
            console.error("Failed to fetch models:", error);
        }
    }, [token]);

    useEffect(() => {
        if (isOpen) {
            fetchModels();
        }
    }, [isOpen, fetchModels]);

    const handleAutoLabel = async () => {
        setLoading(true);
        try {
            const formData = new FormData();
            formData.append("dataset_id", datasetId);
            formData.append("image_ids", target);
            formData.append("model_name", selectedModel);
            formData.append("confidence", confidence);
            if (selectedModel === BY_NAME) formData.append("prompts", JSON.stringify(phrases));

            const res = await fetch(API_ENDPOINTS.ANNOTATIONS.AUTO_LABEL, {
                method: "POST",
                headers: { "Authorization": `Bearer ${token}` },
                body: formData,
            });

            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Try again.");
            if (data.job_id) {
                const interval = setInterval(async () => {
                    try {
                        const statusRes = await fetch(API_ENDPOINTS.ANNOTATIONS.AUTO_LABEL_STATUS(datasetId, data.job_id), {
                            headers: { "Authorization": `Bearer ${token}` }
                        });
                        if (statusRes.ok) {
                            const statusData = await statusRes.json();
                            if (statusData.status === "completed") {
                                clearInterval(interval);
                                toast.success(`Auto-labeled ${statusData.labeled_count} image${statusData.labeled_count === 1 ? "" : "s"}`, {
                                    position: "top-center", // clear of the buttons on the right
                                    description: statusData.skipped_count
                                        ? `${statusData.skipped_count} could not be read and stayed as they were.`
                                        : "Show the predicted images, then press N to check each suggestion.",
                                });
                                setLoading(false);
                                setProgress(0);
                                onComplete?.();
                                onClose();
                            } else if (statusData.status === "failed") {
                                clearInterval(interval);
                                toast.error("Auto-labeling failed", { description: statusData.error });
                                setLoading(false);
                                setProgress(0);
                            } else {
                                setProgress(statusData.progress || 0);
                            }
                        }
                    } catch (e) {
                        console.error("Polling error:", e);
                    }
                }, 1000);
            } else {
                toast.success(`Auto-labeled ${data.labeled_count} image${data.labeled_count === 1 ? "" : "s"}`);
                setLoading(false);
                onComplete?.();
                onClose();
            }
        } catch (error) {
            toast.error("Could not start auto-labeling", {
                description: error.message
            });
            setLoading(false);
        }
    };

    return (
        <Dialog open={isOpen} onOpenChange={onClose}>
            <DialogContent className="sm:max-w-[520px]">
                <DialogHeader>
                    <DialogTitle>Auto-label</DialogTitle>
                    <DialogDescription>A model suggests the first boxes. You review and approve them. Labels you drew or reviewed are never changed.</DialogDescription>
                </DialogHeader>
                <div className="space-y-6 py-2">
                    {suggested > 0 ? (
                        <div role="group" aria-label="Images to label" className="border-t">
                            <Choice selected={target === "unlabeled"} onClick={() => setTarget("unlabeled")} disabled={loading} title={`Images without labels (${unlabeled})`} />
                            <Choice selected={target === "all"} onClick={() => setTarget("all")} disabled={loading} title={`Also images with unchecked suggestions (${suggested})`}>
                                Replaces what an earlier model suggested there.
                            </Choice>
                        </div>
                    ) : <p className="text-[15px]">{unlabeled ? `${unlabeled} image${unlabeled === 1 ? " has" : "s have"} no labels yet.` : "Every image already has labels."}</p>}
                    <div>
                        <Label id="auto-model" className="mb-2 block">Model</Label>
                        <Select value={selectedModel} onValueChange={setSelectedModel}>
                            <SelectTrigger aria-labelledby="auto-model"><SelectValue placeholder="Select model" /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value={BY_NAME}>Find by class name, no training needed</SelectItem>
                                <SelectItem value="yolov8n.pt">yolov8n.pt, general purpose (80 everyday objects)</SelectItem>
                                {models.filter(model => model.name !== "yolov8n.pt").map((model) => (
                                    <SelectItem key={model.name} value={model.name}>{model.name}{model.size > 0 && ` (${(model.size / 1048576).toFixed(1)} MB)`}</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        <p className="mt-2 text-sm text-muted-foreground">
                            {selectedModel === BY_NAME ? "Looks for whatever you describe. Slower than a trained model." : "Choose one that already knows classes like yours."}
                        </p>
                    </div>
                    {selectedModel === BY_NAME && (
                        <div>
                            <p className="mb-1 text-sm font-medium">What to look for</p>
                            <p className="mb-2 text-sm text-muted-foreground">Describe a class in plain words if its name is a code or an abbreviation.</p>
                            <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                                {classes.map(name => (
                                    <label key={name} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-3 text-[15px]">
                                        <span className="truncate">{name}</span>
                                        <Input value={phrases[name] || ""} maxLength={120} disabled={loading} placeholder={name.replace(/[_-]+/g, " ")}
                                            onChange={e => setPhrases({ ...phrases, [name]: e.target.value })} />
                                    </label>
                                ))}
                            </div>
                        </div>
                    )}
                    <div>
                        <div className="flex justify-between text-sm font-medium"><span>Confidence</span><span className="tabular-nums">{Math.round(confidence * 100)}%</span></div>
                        <Slider aria-label="Confidence threshold" value={[confidence]} onValueChange={([val]) => setConfidence(val)} min={0.1} max={0.9} step={0.05} />
                        <p className="text-sm text-muted-foreground">Lower finds more objects and makes more mistakes.</p>
                    </div>
                    {loading && <div role="status"><p className="mb-2.5 text-[15px] font-medium tabular-nums">Labeling, {progress}% done</p><Progress aria-label="Auto-label progress" value={progress} /></div>}
                </div>
                <DialogFooter>
                    <Button variant="outline" onClick={onClose} disabled={loading}>Cancel</Button>
                    <Button onClick={handleAutoLabel} disabled={loading || !chosen}>{loading ? "Labeling…" : "Start auto-labeling"}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
