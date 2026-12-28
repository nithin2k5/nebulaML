"use client";

import { CodeBlock, EmptyState, PageHeader, Section } from "@/components/ui/page";
import WorkspaceImage from "@/components/WorkspaceImage";
import LiveModel from "@/components/project/LiveModel";
import { useState, useEffect, useCallback, useRef } from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ArrowRight, Copy, Download, Trash2 } from "lucide-react";
import { API_ENDPOINTS } from "@/lib/config";
import { toast } from 'sonner';
import { useAuth } from "@/context/AuthContext";
import { useConfirm } from "@/components/ui/confirm-dialog";

export default function ProjectDeploy({ dataset, jobs, onNavigate }) {
    const confirm = useConfirm();
    const { token } = useAuth();
    // The email about a finished run links to its comparison with ?model=.
    const [selectedJob, setSelectedJob] = useState(useSearchParams().get("model"));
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

    // null while loading, false if it could not be loaded.
    const [live, setLive] = useState(null);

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
        return `${lic.license}. This project only allows permissively licensed models`;
    };

    useEffect(() => {
        if (!token) return;
        const controller = new AbortController();
        fetch(API_ENDPOINTS.TRAINING.MODEL_REGISTRY, {
            headers: { Authorization: "Bearer " + token }, signal: controller.signal,
        }).then(response => response.json()).then(data => {
            setLicences(Object.fromEntries((data.models || []).map(model => [model.key, model])));
        }).catch(() => {
            if (!controller.signal.aborted) toast.error("Could not load model licences");
        });
        return () => controller.abort();
    }, [token]);

    useEffect(() => {
        const allowed = job => !permissiveOnly || licences[job.config?.model_name]?.permissive !== false;
        if (!jobs.some(job => job.job_id === selectedJob && allowed(job))) {
            setSelectedJob(jobs.find(allowed)?.job_id || null);
        }
    }, [jobs, selectedJob, licences, permissiveOnly]);

    const fetchLive = useCallback(async () => {
        setLive(null);
        try {
            const res = await fetch(API_ENDPOINTS.LIVE.MODEL(dataset.id), { headers: { Authorization: `Bearer ${token}` } });
            if (!res.ok) throw new Error();
            setLive(await res.json());
        } catch {
            setLive(false);
        }
    }, [dataset.id, token]);

    useEffect(() => { if (token) fetchLive(); }, [token, fetchLive]);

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
            fetchApiKeys(); 
        }
    }, [token, fetchApiKeys]);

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
                const color = `hsl(${(idx * 137.5) % 360}, 70%, 40%)`;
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
                ctx.font = `500 ${fontSize}px Geist, sans-serif`;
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

url = ${JSON.stringify(live?.job_id ? API_ENDPOINTS.LIVE.PREDICT(dataset.id) : API_ENDPOINTS.INFERENCE.PREDICT)}
headers = {"X-API-Key": os.environ["NEBULAML_API_KEY"]}
data = {${live?.job_id ? "" : `"job_id": ${JSON.stringify(selectedJob || "JOB_ID")}, `}"confidence": ${Number(confidence)}}

with open("image.jpg", "rb") as image:
    response = requests.post(url, headers=headers, files={"file": image}, data=data, timeout=60)
response.raise_for_status()
print(response.json())`;

    const cameraScript = `# Run your exported model on a camera
# Platform: Raspberry Pi / Jetson / Desktop
# Requirements: pip install ultralytics opencv-python

from ultralytics import YOLO
import cv2

# Load exported model
model = YOLO("job_${selectedJob}_onnx.onnx")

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
cv2.destroyAllWindows()`;

    if (jobs.length === 0) {
        return <EmptyState as="h2" className="min-h-[360px]" title="No trained models yet">Train a model in this project first. Then you can call it over the API or export it for a device.</EmptyState>;
    }

    const copyButton = (value, label, disabled) => (
        <Button size="sm" className="bg-transparent hover:bg-white/10" disabled={disabled} onClick={() => copyText(value, label)}><Copy /> Copy</Button>
    );

    return (
        <div className="pb-10">
            <PageHeader title="Deploy" actions={
                <div className="w-[min(320px,80vw)]">
                    <Select value={selectedJob} onValueChange={setSelectedJob}>
                        <SelectTrigger aria-label="Model to deploy"><SelectValue placeholder="Select a trained model" /></SelectTrigger>
                        <SelectContent>
                            {jobs.map((job) => {
                                const blocked = blockedReason(job);
                                return (
                                    <SelectItem key={job.job_id} value={job.job_id} disabled={!!blocked} title={blocked || undefined}>
                                        {job.config?.model_name || "Unknown model"} · {job.created_at ? new Date(job.created_at).toLocaleDateString() : "Unknown date"}
                                        {blocked && " (blocked: AGPL)"}
                                    </SelectItem>
                                );
                            })}
                        </SelectContent>
                    </Select>
                </div>
            }>Try your model here, call it from your own code, or export it for a device.</PageHeader>

            <div className="grid gap-x-12 gap-y-8 border-t border-input pt-8 lg:grid-cols-[minmax(0,1fr)_300px]">
                <div className="min-w-0">
                    {!selectedFile ? (
                        <label className="brackets flex min-h-[380px] cursor-pointer flex-col items-start justify-end p-6 focus-within:text-primary hover:text-primary sm:p-10">
                            <input type="file" accept="image/*" onChange={handleFileChange} className="sr-only" />
                            <span className="text-[clamp(34px,5vw,68px)] font-semibold leading-[.96] tracking-[-.055em]">Try it on a photo</span>
                            <span className="mt-4 text-[17px] text-muted-foreground">Choose a JPG or PNG up to 10 MB.</span>
                        </label>
                    ) : (
                        <div className="flex min-h-[320px] items-center justify-center overflow-hidden rounded bg-muted">
                            {/* The canvas stays mounted so its ref is stable when results arrive. */}
                            <WorkspaceImage src={previewUrl} alt="Preview" className={`max-h-[560px] max-w-full object-contain ${results ? "hidden" : ""}`} />
                            <canvas ref={canvasRef} className={`max-h-[560px] max-w-full object-contain ${results?.detections?.length ? "" : "hidden"}`} />
                            {results && !results.detections?.length && <WorkspaceImage src={previewUrl} alt="Preview" className="max-h-[560px] max-w-full object-contain" />}
                        </div>
                    )}
                </div>
                <div>
                    <div className="flex justify-between text-sm font-medium"><label htmlFor="deploy-confidence">Confidence threshold</label><span className="tabular-nums">{confidence}</span></div>
                    <input id="deploy-confidence" className="mt-2 w-full" type="range" min="0" max="1" step="0.05" value={confidence} onChange={(e) => setConfidence(parseFloat(e.target.value))} />
                    <Button size="lg" className="mt-6 w-full" onClick={handleInference} disabled={isLoading || !selectedJob || !selectedFile}>{isLoading ? "Running…" : "Run model"} <ArrowRight /></Button>
                    {selectedFile && (
                        <div className="mt-4 flex items-center justify-between gap-3">
                            <p className="truncate text-sm text-muted-foreground" title={selectedFile.name}>{selectedFile.name}</p>
                            <Button variant="ghost" size="sm" onClick={clearFile}>Clear</Button>
                        </div>
                    )}
                    {results && (
                        <div role="status" className="mt-5 border-t border-input pt-4">
                            <p className="font-medium">{results.num_detections ? `Found ${results.num_detections} object${results.num_detections !== 1 ? "s" : ""}` : "Nothing found above the threshold."}</p>
                            <ul className="mt-2 max-h-60 overflow-y-auto">
                                {results.detections?.map((det, idx) => (
                                    <li key={idx} className="flex items-center gap-3 border-b py-2.5 text-[15px]">
                                        <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0" style={{ backgroundColor: `hsl(${(idx * 137.5) % 360}, 70%, 40%)` }} />
                                        <span className="min-w-0 flex-1 truncate">{det.class_name}</span>
                                        <span className="tabular-nums text-muted-foreground">{Math.round(det.confidence * 100)}%</span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </div>
            </div>

            <div className="mt-16">
                <LiveModel dataset={dataset} jobs={jobs} selectedJob={selectedJob} live={live} onChange={setLive} onRetry={fetchLive} onNavigate={onNavigate} onCopy={copyText} />

                <Section title="Call it over the API" summary="Create a key, keep it in an environment variable called NEBULAML_API_KEY and put image.jpg next to the script.">
                    <CodeBlock label="Python" action={copyButton(example, "Python example", !selectedJob)}>{example}</CodeBlock>
                </Section>

                <Section title="API keys" summary="A key works until you revoke it. Use a separate one for each place you deploy.">
                    {newKeyToken && (
                        <div role="status" className="mb-6 rounded bg-muted p-5">
                            <p className="font-medium">Copy this key now. It is only shown once.</p>
                            <code className="my-4 block break-all border-y border-input py-3 font-mono text-sm">{newKeyToken}</code>
                            <Button size="sm" onClick={() => copyText(newKeyToken, "API key")}><Copy /> Copy key</Button>
                        </div>
                    )}
                    <div className="flex gap-2.5">
                        <Input aria-label="Name for a new API key" placeholder="Name, such as Loading dock camera" value={newKeyName} onChange={e => setNewKeyName(e.target.value)} />
                        <Button onClick={handleGenerateKey} disabled={generatingKey}>{generatingKey ? "Creating…" : "Create key"}</Button>
                    </div>
                    {apiKeys.length > 0 && (
                        <ul className="mt-5 border-t">
                            {apiKeys.map(k => (
                                <li key={k.id} className="flex items-center gap-4 border-b py-3">
                                    <span className="min-w-0 flex-1 truncate font-medium">{k.name}</span>
                                    <span className="text-[15px] text-muted-foreground">Created {new Date(k.created_at).toLocaleDateString()}</span>
                                    <Button variant="ghost" size="icon" className="hover:text-destructive" aria-label={"Revoke API key " + k.name} onClick={() => handleDeleteKey(k.id)}><Trash2 /></Button>
                                </li>
                            ))}
                        </ul>
                    )}
                </Section>

                <Section title="Run it on a device" summary="Export the weights in the format your hardware runs best.">
                    <ul className="border-t">
                        {[
                            { platform: "Raspberry Pi", format: "onnx", desc: "ONNX Runtime on ARM" },
                            { platform: "Jetson Nano", format: "engine", desc: "TensorRT" },
                            { platform: "iOS and macOS", format: "coreml", desc: "Apple Core ML" },
                            { platform: "Web browser", format: "onnx", desc: "ONNX Runtime in the browser" },
                        ].map((target) => (
                            <li key={target.platform} className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b py-4">
                                <span className="min-w-[180px] flex-1"><span className="block text-lg font-medium tracking-[-.02em]">{target.platform}</span><span className="text-[15px] text-muted-foreground">{target.desc}</span></span>
                                <Button variant="outline" aria-label={`Export ${{ onnx: "ONNX", engine: "TensorRT", coreml: "Core ML" }[target.format]} for ${target.platform}`} disabled={!selectedJob || exportingFormat === target.format} onClick={() => handleExportModel(target.format)}>
                                    <Download /> {exportingFormat === target.format ? "Exporting…" : `Export ${{ onnx: "ONNX", engine: "TensorRT", coreml: "Core ML" }[target.format]}`}
                                </Button>
                            </li>
                        ))}
                    </ul>
                    {selectedJob && <div className="mt-8">
                        <CodeBlock label="Live camera with a YOLO model" action={copyButton(cameraScript, "Camera script")}>{cameraScript}</CodeBlock>
                    </div>}
                </Section>
            </div>
        </div>
    );
}
