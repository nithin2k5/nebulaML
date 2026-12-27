"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Upload, Copy, CheckCircle, Loader, Terminal, X, Download } from "lucide-react";
import { API_ENDPOINTS } from "@/lib/config";
import { toast } from 'sonner';
import { useAuth } from "@/context/AuthContext";
import { useConfirm } from "@/components/ui/confirm-dialog";

export default function ProjectDeploy({ dataset }) {
    const confirm = useConfirm();
    const { token } = useAuth();
    const [jobs, setJobs] = useState([]);
    const [selectedJob, setSelectedJob] = useState(null);
    const [selectedFile, setSelectedFile] = useState(null);
    const [previewUrl, setPreviewUrl] = useState(null);
    const [confidence, setConfidence] = useState(0.25);
    const [isLoading, setIsLoading] = useState(false);
    const [results, setResults] = useState(null);
    const [apiKeys, setApiKeys] = useState([]);
    const [generatingKey, setGeneratingKey] = useState(false);
    const [newKeyName, setNewKeyName] = useState("");
    const [newKeyToken, setNewKeyToken] = useState(null);
    const [exportingFormat, setExportingFormat] = useState(null);

    const canvasRef = useRef(null);
    // Keep a stable ref to the current preview URL so the draw effect always has fresh data
    const previewUrlRef = useRef(null);

    // Base-model key -> licence, from the model registry. Under a
    // "permissive" project policy the server refuses to serve or export a run
    // trained from an AGPL model, so those runs are shown but not selectable.
    const [licences, setLicences] = useState({});
    const permissiveOnly = dataset?.license_policy === "permissive";
    const blockedReason = (job) => {
        if (!permissiveOnly) return null;
        const lic = licences[job.config?.model_name];
        if (!lic || lic.permissive) return null;
        return `${lic.license} — this project only allows permissively licensed models`;
    };

    const fetchJobs = useCallback(async () => {
        if (!dataset?.id || !token) return;
        try {
            const [res, regRes] = await Promise.all([
                fetch(API_ENDPOINTS.TRAINING.JOBS, { headers: { "Authorization": `Bearer ${token}` } }),
                fetch(API_ENDPOINTS.TRAINING.MODEL_REGISTRY, { headers: { "Authorization": `Bearer ${token}` } }),
            ]);
            let licenceMap = {};
            if (regRes.ok) {
                const reg = await regRes.json();
                (reg.models || []).forEach(m => { licenceMap[m.key] = { license: m.license, permissive: m.permissive }; });
                setLicences(licenceMap);
            }
            if (res.ok) {
                const data = await res.json();
                const projectJobs = (data.jobs || []).filter(j => j.dataset_id === dataset.id && (j.status === "completed" || j.status === "success"));
                setJobs(projectJobs);
                const usable = projectJobs.find(j =>
                    dataset.license_policy !== "permissive" || licenceMap[j.config?.model_name]?.permissive !== false
                );
                if (usable) {
                    setSelectedJob(usable.job_id);
                }
            } else {
                toast.error("Failed to load trained models");
            }
        } catch (e) {
            toast.error("Error loading models: " + e.message);
        }
    }, [dataset?.id, dataset?.license_policy, token]);

    const fetchApiKeys = useCallback(async () => {
        if (!token) return;
        try {
            const res = await fetch(API_ENDPOINTS.AUTH.API_KEYS, {
                headers: { "Authorization": `Bearer ${token}` }
            });
            if (res.ok) {
                const data = await res.json();
                setApiKeys(data.api_keys || []);
            }
        } catch (e) {
            console.error("Error loading API keys:", e);
        }
    }, [token]);

    const handleGenerateKey = async () => {
        if (!newKeyName.trim()) { toast.error("Key name required"); return; }
        setGeneratingKey(true);
        try {
            const res = await fetch(API_ENDPOINTS.AUTH.API_KEYS, {
                method: "POST",
                headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
                body: JSON.stringify({ name: newKeyName.trim() })
            });
            if (res.ok) {
                const data = await res.json();
                setNewKeyToken(data.api_key);
                setNewKeyName("");
                fetchApiKeys();
                toast.success("API Key generated");
            } else {
                toast.error("Failed to generate key");
            }
        } catch (e) {
            toast.error("Error: " + e.message);
        } finally {
            setGeneratingKey(false);
        }
    };

    const handleDeleteKey = async (keyId) => {
        if (!(await confirm({
          title: "Revoke API key",
          description: "Any script or integration using this key stops working immediately.",
          confirmLabel: "Revoke",
        }))) return;
        try {
            const res = await fetch(API_ENDPOINTS.AUTH.API_KEYS_REVOKE(keyId), {
                method: "DELETE",
                headers: { "Authorization": `Bearer ${token}` }
            });
            if (res.ok) {
                fetchApiKeys();
                toast.success("API Key revoked");
            }
        } catch (e) {}
    };

    useEffect(() => {
        if (token) { 
            fetchJobs(); 
            fetchApiKeys(); 
        }
    }, [token, fetchJobs, fetchApiKeys]);

    const handleFileChange = (e) => {
        const file = e.target.files[0];
        if (!file) return;
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        const newUrl = URL.createObjectURL(file);
        previewUrlRef.current = newUrl;
        setSelectedFile(file);
        setPreviewUrl(newUrl);
        setResults(null);
    };

    const clearFile = () => {
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        setSelectedFile(null);
        setPreviewUrl(null);
        setResults(null);
    };

    const drawDetections = (detections, imageUrl) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        const img = new Image();
        img.onload = () => {
            canvas.width = img.width;
            canvas.height = img.height;
            ctx.drawImage(img, 0, 0);
            detections.forEach((det, idx) => {
                const color = `hsl(${(idx * 137.5) % 360}, 70%, 55%)`;
                const [x1, y1, x2, y2] = det.bbox;
                const bw = x2 - x1;
                const bh = y2 - y1;

                // Fill
                ctx.fillStyle = color;
                ctx.globalAlpha = 0.18;
                ctx.fillRect(x1, y1, bw, bh);
                ctx.globalAlpha = 1;

                // Border
                ctx.strokeStyle = color;
                ctx.lineWidth = Math.max(2, img.width / 400);
                ctx.strokeRect(x1, y1, bw, bh);

                // Label background
                const label = `${det.class_name} ${Math.round(det.confidence * 100)}%`;
                const fontSize = Math.max(12, img.width / 60);
                ctx.font = `bold ${fontSize}px Inter, sans-serif`;
                const tw = ctx.measureText(label).width;
                const th = fontSize + 8;
                ctx.fillStyle = color;
                ctx.fillRect(x1, y1 - th, tw + 10, th);

                // Label text
                ctx.fillStyle = "#fff";
                ctx.fillText(label, x1 + 5, y1 - 6);
            });
        };
        img.src = imageUrl;
    };

    // Draw bounding boxes whenever results arrive and canvas is mounted
    useEffect(() => {
        if (!results?.detections?.length) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        drawDetections(results.detections, previewUrlRef.current);
    }, [results]);

    const handleExportModel = async (format) => {
        if (!selectedJob) {
            toast.error("Please select a model first");
            return;
        }
        setExportingFormat(format);
        const job = jobs.find(j => j.job_id === selectedJob);
        const modelName = `job_${selectedJob}`;
        try {
            // Trigger export on backend
            const res = await fetch(API_ENDPOINTS.MODELS.EXPORT(modelName, format), {
                method: "POST",
                headers: { "Authorization": `Bearer ${token}` }
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.detail || "Export failed");
            }
            
            // Download the exported file
            const downloadUrl = `${API_ENDPOINTS.MODELS.DOWNLOAD(modelName)}?format=${format}`;
            const downloadRes = await fetch(downloadUrl, {
                headers: { "Authorization": `Bearer ${token}` }
            });
            
            if (!downloadRes.ok) {
                const err = await downloadRes.json().catch(() => ({}));
                throw new Error(err.detail || "Download failed");
            }
            
            const blob = await downloadRes.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `${modelName}_${format}${format === 'coreml' || format === 'tflite' ? '.zip' : `.${format}`}`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            
            toast.success(`Exported ${format} successfully`);
        } catch (error) {
            toast.error(error.message);
        } finally {
            setExportingFormat(null);
        }
    };

    const handleInference = async () => {
        if (!selectedFile) { toast.error("Please upload an image first."); return; }
        if (!selectedJob) { toast.error("Please select a trained model."); return; }
        setIsLoading(true);
        setResults(null);

        const formData = new FormData();
        formData.append("file", selectedFile);
        formData.append("confidence", confidence);
        formData.append("job_id", selectedJob);

        try {
            const response = await fetch(API_ENDPOINTS.INFERENCE.PREDICT, {
                method: "POST",
                headers: { Authorization: `Bearer ${token}` },
                body: formData,
            });

            if (!response.ok) {
                const errBody = await response.json().catch(() => ({}));
                const detail = errBody.detail || response.statusText;
                if (response.status === 404 && detail.includes("not found")) {
                    throw new Error("Model weights not found. Ensure training completed successfully and the server has not been moved.");
                }
                throw new Error(detail);
            }

            const data = await response.json();
            setResults(data);
            if (data.num_detections > 0) {
                toast.success(`Found ${data.num_detections} object${data.num_detections !== 1 ? "s" : ""}`);
            } else {
                toast.info("No objects detected above the confidence threshold.");
            }

            // Fire-and-forget: log inference to monitoring
            fetch(API_ENDPOINTS.MONITORING.LOG, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                body: JSON.stringify({
                    dataset_id: dataset.id,
                    model_job_id: selectedJob,
                    image_name: selectedFile.name,
                    detections: data.detections || [],
                    confidence_scores: (data.detections || []).map(d => d.confidence),
                    num_detections: data.num_detections || 0,
                }),
            }).catch(() => {});
        } catch (error) {
            console.error("Inference error:", error);
            toast.error("Inference failed: " + error.message);
        } finally {
            setIsLoading(false);
        }
    };

    async function copyText(value, label) {
        try {
            await navigator.clipboard.writeText(value);
            toast.success(label + " copied");
        } catch {
            toast.error("Clipboard unavailable. Select and copy the text manually.");
        }
    }

    const example = `import os
import requests

url = ${JSON.stringify(API_ENDPOINTS.INFERENCE.PREDICT)}
headers = {"X-API-Key": os.environ["NEBULAML_API_KEY"]}
data = {"job_id": ${JSON.stringify(selectedJob || "JOB_ID")}, "confidence": ${Number(confidence)}}

with open("image.jpg", "rb") as image:
    response = requests.post(url, headers=headers, files={"file": image}, data=data, timeout=60)
response.raise_for_status()
print(response.json())`;

    if (jobs.length === 0) {
        return (
            <div className="h-full flex flex-col items-center justify-center text-center p-8">
                <div className="w-16 h-16 bg-muted rounded-none flex items-center justify-center mb-4">
                    <Terminal className="text-2xl text-muted-foreground" />
                </div>
                <h3 className="text-xl font-semibold mb-2">No Trained Models Available</h3>
                <p className="text-muted-foreground max-w-md mb-6">
                    You haven&apos;t trained any models for this project yet. Go to the <strong>Train</strong> tab to create your first model version.
                </p>
            </div>
        );
    }

    return (
        <div className="h-full flex flex-col gap-6">
            <div className="flex justify-between items-center">
                <div>
                    <h2 className="text-xl font-semibold">Deploy & Inference</h2>
                    <p className="text-muted-foreground text-sm">Test your trained models directly in the browser.</p>
                </div>
            </div>

            <div className="grid md:grid-cols-3 gap-6">
                <div className="md:col-span-1 space-y-6">
                    <Card>
                        <CardHeader>
                            <CardTitle>Configuration</CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            <div className="space-y-2">
                                <Label>Select Model Version</Label>
                                <Select value={selectedJob} onValueChange={setSelectedJob}>
                                    <SelectTrigger>
                                        <SelectValue placeholder="Select a trained model" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {jobs.map((job) => {
                                            const blocked = blockedReason(job);
                                            return (
                                                <SelectItem key={job.job_id} value={job.job_id} disabled={!!blocked} title={blocked || undefined}>
                                                    {job.config?.model_name || "Unknown Model"} - {job.created_at ? new Date(job.created_at).toLocaleDateString() : "Unknown date"}
                                                    {blocked && " (blocked: AGPL)"}
                                                </SelectItem>
                                            );
                                        })}
                                    </SelectContent>
                                </Select>
                            </div>

                            <div className="space-y-2">
                                <Label>Confidence Threshold: {confidence}</Label>
                                <Input
                                    type="range"
                                    min="0"
                                    max="1"
                                    step="0.05"
                                    value={confidence}
                                    onChange={(e) => setConfidence(parseFloat(e.target.value))}
                                />
                            </div>

                        </CardContent>
                    </Card>

                    <Card>
                        <CardHeader>
                            <CardTitle>API Keys & Usage</CardTitle>
                            <CardDescription>Generate a permanent key for deployments</CardDescription>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            {newKeyToken && (
                                <div className="bg-primary/10 border border-primary/20 p-3 rounded-none mb-4">
                                    <p className="text-xs font-semibold mb-1 text-primary">Save this key now</p>
                                    <code className="text-xs break-all bg-background p-1.5 rounded block mb-2">{newKeyToken}</code>
                                    <Button variant="outline" size="sm" onClick={() => copyText(newKeyToken, "API key")}>
                                        <Copy /> Copy key
                                    </Button>
                                    <p className="mt-2 text-xs text-muted-foreground">This key is shown only once.</p>
                                </div>
                            )}
                            
                            <div className="flex gap-2">
                                <Input 
                                    placeholder="e.g. Production Server" 
                                    value={newKeyName} 
                                    onChange={e => setNewKeyName(e.target.value)}
                                    className="h-8 text-xs"
                                />
                                <Button size="sm" onClick={handleGenerateKey} disabled={generatingKey} className="h-8 text-xs shrink-0">
                                    {generatingKey ? <Loader className="w-3 h-3 animate-spin mr-1" /> : null}
                                    Generate
                                </Button>
                            </div>

                            {apiKeys.length > 0 && (
                                <div className="space-y-2 mt-4 max-h-32 overflow-y-auto">
                                    {apiKeys.map(k => (
                                        <div key={k.id} className="flex items-center justify-between bg-muted/40 p-2 rounded text-xs border border-border">
                                            <div>
                                                <p className="font-medium">{k.name}</p>
                                                <p className="text-[10px] text-muted-foreground">Created: {new Date(k.created_at).toLocaleDateString()}</p>
                                            </div>
                                            <Button variant="ghost" size="icon" aria-label="Revoke API key" className="h-6 w-6 text-destructive hover:bg-destructive/10" onClick={() => handleDeleteKey(k.id)}>
                                                <X className="w-3 h-3" />
                                            </Button>
                                        </div>
                                    ))}
                                </div>
                            )}

                            <div className="pt-4 border-t border-border mt-4">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <h3 className="text-sm font-medium">Python example</h3>
                                    <Button size="sm" variant="outline" disabled={!selectedJob} onClick={() => copyText(example, "Python example")}>
                                        <Copy /> Copy code
                                    </Button>
                                </div>
                                <p className="my-2 text-xs text-muted-foreground">Set NEBULAML_API_KEY in your environment and place image.jpg next to the script.</p>
                                <pre className="overflow-x-auto rounded-lg bg-muted p-3 text-xs">{example}</pre>
                            </div>
                        </CardContent>
                    </Card>
                </div>

                <div className="md:col-span-2 space-y-6">
                    <Card>
                        <CardHeader>
                            <CardTitle>Test Inference</CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            {!selectedFile ? (
                                <label className="border-2 border-dashed border-border rounded-none p-12 text-center hover:border-primary transition-colors cursor-pointer flex flex-col items-center gap-3">
                                    <Input
                                        type="file"
                                        accept="image/*"
                                        onChange={handleFileChange}
                                        className="hidden"
                                    />
                                    <div className="w-14 h-14 rounded-none bg-muted flex items-center justify-center">
                                        <Upload className="w-6 h-6 text-muted-foreground" />
                                    </div>
                                    <div>
                                        <p className="font-medium">Click to upload an image</p>
                                        <p className="text-xs text-muted-foreground mt-1">JPG, PNG — max 10 MB</p>
                                    </div>
                                </label>
                            ) : (
                                <div className="space-y-4">
                                    {/* Image + canvas overlay — canvas is always mounted so ref is stable */}
                                    <div className="rounded-none border border-border bg-muted/10 overflow-hidden flex items-center justify-center p-3 relative">
                                        {/* Plain preview: shown while no results */}
                                        <img
                                            src={previewUrl}
                                            alt="Preview"
                                            className={`max-w-full max-h-[420px] rounded object-contain ${results ? "hidden" : ""}`}
                                        />
                                        {/* Canvas: always in DOM; drawDetections populates it after results arrive */}
                                        <canvas
                                            ref={canvasRef}
                                            className={`max-w-full max-h-[420px] rounded object-contain ${results ? "" : "hidden"}`}
                                        />
                                    </div>

                                    {/* Detection list */}
                                    {results?.detections?.length > 0 && (
                                        <div className="rounded-none border border-border overflow-hidden">
                                            <div className="bg-muted/40 px-4 py-2 text-xs font-semibold text-muted-foreground uppercase tracking-wide border-b border-border">
                                                {results.num_detections} Detection{results.num_detections !== 1 ? "s" : ""}
                                            </div>
                                            <div className="divide-y divide-border max-h-40 overflow-y-auto">
                                                {results.detections.map((det, idx) => (
                                                    <div key={idx} className="flex items-center justify-between px-4 py-2">
                                                        <div className="flex items-center gap-2">
                                                            <div
                                                                className="w-2.5 h-2.5 rounded-none shrink-0"
                                                                style={{ backgroundColor: `hsl(${(idx * 137.5) % 360}, 70%, 55%)` }}
                                                            />
                                                            <span className="text-sm font-medium">{det.class_name}</span>
                                                        </div>
                                                        <Badge variant="outline" className="text-xs tabular-nums">
                                                            {Math.round(det.confidence * 100)}%
                                                        </Badge>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}

                                    {results?.num_detections === 0 && (
                                        <p className="text-sm text-muted-foreground text-center py-2">
                                            No objects detected above the confidence threshold.
                                        </p>
                                    )}

                                    <div className="flex justify-between items-center">
                                        <p className="text-sm text-muted-foreground">
                                            {selectedFile.name}
                                        </p>
                                        <div className="flex gap-2">
                                            <Button variant="outline" size="sm" onClick={clearFile}>
                                                <X className="w-4 h-4 mr-1.5" /> Clear
                                            </Button>
                                            <Button size="sm" onClick={handleInference} disabled={isLoading || !selectedJob}>
                                                {isLoading
                                                    ? <><Loader className="w-4 h-4 mr-1.5 animate-spin" /> Running…</>
                                                    : <><CheckCircle className="w-4 h-4 mr-1.5" /> Run Model</>
                                                }
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                            )}
                        </CardContent>
                    </Card>
                </div>
            </div>

            {/* Edge Deployment Section */}
            <Card className="mt-2">
                <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                        <Terminal className="w-5 h-5" />
                        Edge Deployment
                    </CardTitle>
                    <CardDescription>Export your model for deployment on edge devices</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                        {[
                            { platform: "Raspberry Pi", format: "onnx", desc: "ONNX Runtime on ARM" },
                            { platform: "Jetson Nano", format: "engine", desc: "TensorRT optimized" },
                            { platform: "iOS / macOS", format: "coreml", desc: "Apple CoreML" },
                            { platform: "Web Browser", format: "onnx", desc: "ONNX.js in-browser" },
                        ].map((target) => (
                            <div
                                key={target.platform}
                                className="p-4 rounded-none border border-border flex flex-col justify-between hover:border-primary/50 transition-all h-full"
                            >
                                <div>
                                    <p className="font-medium text-sm">{target.platform}</p>
                                    <p className="text-xs text-muted-foreground mb-3">{target.desc}</p>
                                    <Badge variant="outline" className="text-[10px]">{target.format.toUpperCase()}</Badge>
                                </div>
                                <Button 
                                    variant="secondary" 
                                    size="sm" 
                                    className="w-full mt-4" 
                                    disabled={!selectedJob || exportingFormat === target.format}
                                    onClick={() => handleExportModel(target.format)}
                                >
                                    {exportingFormat === target.format ? (
                                        <Loader className="w-3.5 h-3.5 mr-2 animate-spin" />
                                    ) : (
                                        <Download className="w-3.5 h-3.5 mr-2" />
                                    )}
                                    {exportingFormat === target.format ? "Exporting..." : "Export"}
                                </Button>
                            </div>
                        ))}
                    </div>

                    {selectedJob && (
                        <div className="mt-4">
                            <Label className="text-sm font-medium mb-2 block">Inference Script (Python)</Label>
                            <pre className="bg-muted p-4 rounded-none text-xs overflow-x-auto">
                                {`# Edge Inference Script for NebulaML Models
# Platform: Raspberry Pi / Jetson / Desktop
# Requirements: pip install ultralytics opencv-python

from ultralytics import YOLO
import cv2

# Load exported model
model = YOLO("best.onnx")  # or best.pt, best.engine

# Run inference on camera
cap = cv2.VideoCapture(0)

while True:
    ret, frame = cap.read()
    if not ret:
        break
    
    # Run detection
    results = model(frame, conf=${confidence})
    
    # Draw results
    annotated = results[0].plot()
    cv2.imshow("Detection", annotated)
    
    if cv2.waitKey(1) & 0xFF == ord("q"):
        break

cap.release()
cv2.destroyAllWindows()`}
                            </pre>
                        </div>
                    )}
                </CardContent>
            </Card>
        </div>
    );
}

