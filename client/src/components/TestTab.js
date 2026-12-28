"use client";

import WorkspaceImage from "@/components/WorkspaceImage";
import { useState, useRef, useEffect, useCallback } from "react";
import Webcam from "react-webcam";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ArrowRight, Copy, Loader, StopCircle, Video } from "lucide-react";
import { PageHeader } from "@/components/ui/page";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { API_ENDPOINTS } from "@/lib/config";

const classColors = [
  '#6366f1', '#f43f5e', '#10b981', '#f59e0b', '#8b5cf6',
  '#06b6d4', '#ec4899', '#84cc16', '#ef4444', '#3b82f6',
];

const drawDetections = (ctx, detections, width, height) => {
  if (!detections) return;

  detections.forEach((det, idx) => {
    const color = classColors[idx % classColors.length];

    let x, y, w, h;
    if (det.bbox_normalized) {
      // Center-x, center-y, width, height format (normalized)
      x = (det.bbox_normalized[0] - det.bbox_normalized[2] / 2) * width;
      y = (det.bbox_normalized[1] - det.bbox_normalized[3] / 2) * height;
      w = det.bbox_normalized[2] * width;
      h = det.bbox_normalized[3] * height;
    } else if (det.bbox) {
      [x, y, w, h] = det.bbox;
    } else {
      return;
    }

    // Semi-transparent fill
    ctx.fillStyle = color + '25';
    ctx.fillRect(x, y, w, h);

    // Stroke
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.strokeRect(x, y, w, h);

    // Label
    const label = `${det.class_name} ${Math.round(det.confidence * 100)}%`;
    ctx.font = '500 14px Geist, system-ui, sans-serif';
    const labelW = ctx.measureText(label).width + 12;
    const labelH = 24;

    ctx.fillStyle = color;
    ctx.fillRect(x, y - labelH, labelW, labelH);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, x + 6, y - 7);
  });
};

export default function TestTab() {
  const { token } = useAuth();
  const [mode, setMode] = useState("upload"); // 'upload' or 'webcam'
  const [image, setImage] = useState(null);
  const [imagePreview, setImagePreview] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const [running, setRunning] = useState(false);
  const [webcamRunning, setWebcamRunning] = useState(false);
  const [results, setResults] = useState(null);
  const [inferenceTime, setInferenceTime] = useState(null);
  const [confidence, setConfidence] = useState(0.25);
  
  const [datasets, setDatasets] = useState([]);
  const [trainingJobs, setTrainingJobs] = useState([]);
  const [selectedDatasetId, setSelectedDatasetId] = useState("");
  const [selectedJobId, setSelectedJobId] = useState("");

  const fileInputRef = useRef(null);
  const canvasRef = useRef(null);
  const webcamRef = useRef(null);
  const imageObjRef = useRef(null);
  useEffect(() => () => {
    if (imagePreview) URL.revokeObjectURL(imagePreview);
  }, [imagePreview]);

  useEffect(() => {
    const fetchData = async () => {
      try {
        const [dsRes, jobsRes] = await Promise.all([
          fetch(API_ENDPOINTS.DATASETS.CARDS, { headers: { "Authorization": `Bearer ${token}` } }),
          fetch(API_ENDPOINTS.TRAINING.JOBS, { headers: { "Authorization": `Bearer ${token}` } })
        ]);
        if (!dsRes.ok || !jobsRes.ok) throw new Error();
        if (dsRes.ok) {
          const dsData = await dsRes.json();
          setDatasets(dsData.datasets || dsData || []);
        }
        if (jobsRes.ok) {
          const jobsData = await jobsRes.json();
          setTrainingJobs((jobsData.jobs || []).filter(j => j.status === 'success' || j.status === 'completed'));
        }
      } catch (err) {
        toast.error("Couldn’t load projects and models.");
      }
    };
    if (token) fetchData();
  }, [token]);

  const availableModels = trainingJobs.filter(j => j.dataset_id === selectedDatasetId);

  const handleDrop = useCallback((e) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files[0];
    if (file && file.type.startsWith("image/")) {
      setImage(file);
      setImagePreview(URL.createObjectURL(file));
      setResults(null);
      setInferenceTime(null);
    }
  }, []);

  const handleFileSelect = (e) => {
    const file = e.target.files[0];
    if (file) {
      setImage(file);
      setImagePreview(URL.createObjectURL(file));
      setResults(null);
      setInferenceTime(null);
    }
  };

  // Draw bounding boxes on canvas (Upload Mode)
  useEffect(() => {
    if (mode !== "upload" || !results || !imagePreview) return;

    const img = new Image();
    img.onload = () => {
      imageObjRef.current = img;
      const canvas = canvasRef.current;
      if (!canvas) return;

      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');

      // Draw the image
      ctx.drawImage(img, 0, 0);

      drawDetections(ctx, results.detections, img.naturalWidth, img.naturalHeight);
    };
    img.src = imagePreview;
    return () => { img.onload = null; };
  }, [results, imagePreview, mode]);

  const runInference = async () => {
    if (!image) return;
    if (!selectedJobId) {
      toast.error("Please select a model version to test");
      return;
    }
    setRunning(true);
    const startTime = Date.now();

    const formData = new FormData();
    formData.append("file", image);
    formData.append("job_id", selectedJobId);
    formData.append("confidence", confidence);

    try {
      const response = await fetch(API_ENDPOINTS.INFERENCE.PREDICT, {
        method: "POST",
        headers: { "Authorization": `Bearer ${token}` },
        body: formData,
      });
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.detections)) {
        throw new Error(typeof data.detail === "string" ? data.detail : "Couldn’t run this model.");
      }
      setResults(data);
      setInferenceTime(Date.now() - startTime);
      toast.success(`Detected ${data.num_detections || 0} object(s)`);
    } catch (error) {
      toast.error("Inference failed: " + error.message);
    } finally {
      setRunning(false);
    }
  };

  const startWebcamInference = () => {
    if (!selectedJobId) return;
    setResults(null);
    setWebcamRunning(true);
  };

  const stopWebcamInference = () => {
    setWebcamRunning(false);
    setResults(null);
    setInferenceTime(null);
  };

  useEffect(() => {
    if (!webcamRunning || mode !== "webcam" || !selectedJobId) return;
    const controller = new AbortController();
    let timer;
    async function capture() {
      const src = !document.hidden && webcamRef.current?.getScreenshot();
      if (!src) {
        timer = setTimeout(capture, 500);
        return;
      }
      try {
        const start = performance.now();
        const blob = await (await fetch(src)).blob();
        const body = new FormData();
        body.append("file", blob, "webcam-frame.jpg");
        body.append("job_id", selectedJobId);
        body.append("confidence", confidence);
        const response = await fetch(API_ENDPOINTS.INFERENCE.PREDICT, {
          method: "POST", headers: { Authorization: "Bearer " + token }, body, signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok || !Array.isArray(data.detections)) throw new Error();
        if (controller.signal.aborted) return;
        setInferenceTime(Math.round(performance.now() - start));
        setResults(data);
        const canvas = canvasRef.current;
        const video = webcamRef.current?.video;
        if (canvas && video) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          drawDetections(canvas.getContext("2d"), data.detections, canvas.width, canvas.height);
        }
        // The prediction route allows 30 requests per minute.
        timer = setTimeout(capture, 2100);
      } catch {
        if (controller.signal.aborted) return;
        stopWebcamInference();
        toast.error("Camera inference stopped. Check the model and connection.");
      }
    }
    capture();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [webcamRunning, mode, selectedJobId, confidence, token]);

  return (
    <div>
      <PageHeader as="h1" title="Test a model">
        {mode === "upload" ? "Run a trained model on a photo and see what it finds." : "Point your camera at something and see what the model finds."}
      </PageHeader>
      <div role="group" aria-label="Image source" className="mb-8 flex gap-7 border-b">
        {[["upload", "Upload"], ["webcam", "Webcam"]].map(([id, label]) => (
          <button key={id} type="button" disabled={running} aria-pressed={mode === id}
            onClick={() => {
              if (mode === id) return;
              if (id === "upload") stopWebcamInference(); else setResults(null);
              setMode(id);
            }}
            className={cn("-mb-px min-h-11 border-b-2 text-[15px] font-medium", mode === id ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
            {label}
          </button>
        ))}
      </div>

      <div className="grid gap-x-12 gap-y-10 lg:grid-cols-[300px_minmax(0,1fr)]">
        {/* Configuration Panel */}
        <div className="space-y-6">
          <Card className="border-t-0">
            <CardContent className="space-y-5">
              <div className="space-y-2">
                <Label htmlFor="test-dataset">Project</Label>
                <Select disabled={running || webcamRunning} value={selectedDatasetId} onValueChange={(val) => { setSelectedDatasetId(val); setSelectedJobId(""); setResults(null); }}>
                  <SelectTrigger id="test-dataset">
                    <SelectValue placeholder="Select a project" />
                  </SelectTrigger>
                  <SelectContent>
                    {datasets.map(d => (
                      <SelectItem key={d.id} value={d.id}>
                        {d.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="test-model">Model version</Label>
                <Select value={selectedJobId} onValueChange={id => { setSelectedJobId(id); setResults(null); }} disabled={running || webcamRunning || !selectedDatasetId || availableModels.length === 0}>
                  <SelectTrigger id="test-model">
                    <SelectValue placeholder={!selectedDatasetId ? "Select a project first" : availableModels.length === 0 ? "No models found" : "Select a model version"} />
                  </SelectTrigger>
                  <SelectContent>
                    {availableModels.map(m => (
                      <SelectItem key={m.job_id} value={m.job_id}>
                        {m.config?.model_name || 'Model'} ({new Date(m.created_at).toLocaleDateString()})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <div className="flex justify-between">
                  <Label>Confidence</Label>
                  <span className="text-sm font-medium tabular-nums">{confidence.toFixed(2)}</span>
                </div>
                <Input
                  type="range" aria-label="Confidence" disabled={running || webcamRunning}
                  min="0.05"
                  max="0.95"
                  step="0.05"
                  value={confidence}
                  onChange={(e) => setConfidence(parseFloat(e.target.value))}
                  className="border-0 px-0"
                />
              </div>

              {mode === "upload" ? (
                <Button
                  onClick={runInference}
                  disabled={!image || running || !selectedJobId}
                  size="lg" className="w-full"
                >
                  {running ? "Running…" : "Run model"} {running ? <Loader className="animate-spin" /> : <ArrowRight />}
                </Button>
              ) : (
                <Button
                  onClick={webcamRunning ? stopWebcamInference : startWebcamInference}
                  disabled={!selectedJobId}
                  variant={webcamRunning ? "destructive" : "default"}
                  size="lg" className="w-full"
                >
                  {webcamRunning ? (
                    <>
                      Stop webcam <StopCircle />
                    </>
                  ) : (
                    <>
                      Start webcam <Video />
                    </>
                  )}
                </Button>
              )}
            </CardContent>
          </Card>

          {/* Results Summary */}
          {(results || webcamRunning) && (
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle>
                    {mode === "webcam" ? "Live" : "Results"}
                  </CardTitle>
                  {mode === "upload" && (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Copy results as JSON"
                      className=""
                      onClick={() => {
                        navigator.clipboard.writeText(JSON.stringify(results, null, 2));
                        toast.success("Copied JSON to clipboard");
                      }}
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">Objects</span>
                  <span className="font-semibold text-foreground">{results?.num_detections || 0}</span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">Round trip</span>
                  <span className="font-medium tabular-nums">{inferenceTime ? `${inferenceTime} ms` : "-"}</span>
                </div>

                {/* Detection list for Upload Mode */}
                {mode === "upload" && results?.detections?.length > 0 && (
                  <div className="border-t">
                    {results.detections.map((det, i) => (
                      <div key={i} className="flex items-center justify-between border-b py-2.5 text-[15px] last:border-0">
                        <div className="flex items-center gap-2">
                          <div className="w-2.5 h-2.5 rounded" style={{ backgroundColor: classColors[i % classColors.length] }} />
                          <span className="text-foreground">{det.class_name}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="h-1 w-16 bg-ice">
                            <div
                              className="h-full"
                              style={{
                                width: `${det.confidence * 100}%`,
                                backgroundColor: classColors[i % classColors.length]
                              }}
                            />
                          </div>
                          <span className="w-10 text-right text-sm tabular-nums text-muted-foreground">{Math.round(det.confidence * 100)}%</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </div>

        {/* Display Area */}
        <div className="order-first min-w-0 lg:order-none">
          {mode === "upload" ? (
            // --- Upload Mode Display ---
            !imagePreview ? (
              <div
                onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
                onDragLeave={(e) => { e.preventDefault(); setIsDragging(false); }}
                onDrop={handleDrop}
                role="button" tabIndex={0}
                onKeyDown={event => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                onClick={() => fileInputRef.current?.click()}
                className={cn("brackets flex h-80 cursor-pointer flex-col items-start justify-end p-7 text-left md:h-[560px] md:p-12", isDragging ? "bg-accent" : "hover:text-primary")}
              >
                <h2 className="text-[clamp(34px,4.4vw,64px)] font-semibold leading-[.96] tracking-[-.055em]">{isDragging ? "Drop it here" : "Drop a photo"}</h2>
                <p className="mt-4 text-[17px] text-muted-foreground">Or choose one from your computer. JPG, PNG and WebP work.</p>
                <input ref={fileInputRef} type="file" accept="image/*" onChange={handleFileSelect} className="hidden" />
              </div>
            ) : (
              <div className="space-y-4">
                <div className="relative flex min-h-[320px] items-center justify-center overflow-hidden rounded bg-muted">
                  <canvas
                    ref={canvasRef}
                    className="max-w-full max-h-[500px]"
                    style={{ display: results ? 'block' : 'none', width: 'auto', height: 'auto', maxWidth: '100%', maxHeight: '500px' }}
                  />
                  <WorkspaceImage
                    src={imagePreview}
                    alt="Preview"
                    className="max-w-full max-h-[500px] object-contain"
                    style={{ display: results ? 'none' : 'block' }}
                  />

                  {running && (
                    <p role="status" className="absolute inset-0 grid place-items-center bg-navy/60 text-lg font-medium text-white">Running the model…</p>
                  )}
                </div>

                <div className="flex flex-wrap gap-3 justify-between items-center">
                  <p className="text-sm text-muted-foreground">
                    {results ? `Detected ${results.num_detections || 0} objects` : "Ready to run inference"}
                  </p>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={running} onClick={() => { setImage(null); setImagePreview(null); setResults(null); setInferenceTime(null); }}
                    >
                      Clear
                    </Button>
                    <Button
                      size="sm"
                      onClick={runInference}
                      disabled={running || !selectedJobId}
                    >
                      {results ? "Run again" : "Run model"}
                    </Button>
                  </div>
                </div>
              </div>
            )
          ) : (
            // --- Webcam Mode Display ---
            <div className="space-y-4">
              <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded bg-muted">
                {webcamRunning && <Webcam
                  ref={webcamRef}
                  onUserMediaError={() => {
                    stopWebcamInference();
                    toast.error("Camera unavailable. Check browser permissions and try again.");
                  }}
                  screenshotFormat="image/jpeg"
                  className="w-full h-full object-contain"
                  videoConstraints={{
                    facingMode: "user"
                  }}
                />}
                {/* Overlay Canvas */}
                <canvas
                  ref={canvasRef}
                  className="absolute inset-0 w-full h-full object-contain pointer-events-none"
                />

                {!webcamRunning && (
                  <div className="absolute inset-0 bg-muted flex items-center justify-center">
                    <div className="text-center p-6">
                                            <h2 className="mb-5 text-3xl font-semibold tracking-[-.045em]">Webcam paused</h2>
                      <Button disabled={!selectedJobId} onClick={startWebcamInference}>
                        Start camera
                      </Button>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className={cn("h-2 w-2", webcamRunning ? "animate-pulse bg-destructive" : "bg-[#b4c1da]")} />
                  <span className="font-medium text-sm">
                    {webcamRunning ? "Camera on" : "Camera off"}
                  </span>
                </div>
                {webcamRunning && (
                  <span className="text-sm text-muted-foreground">
                    {results ? "Receiving predictions" : "Starting…"}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
