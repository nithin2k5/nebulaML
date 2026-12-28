"use client";

import WorkspaceImage from "@/components/WorkspaceImage";
import { useState, useRef, useEffect, useCallback } from "react";
import Webcam from "react-webcam";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Upload, Image as ImageIcon, Zap, Copy, Box, Trash2,
  Loader, Clock, Play, Camera, Video, StopCircle
} from "lucide-react";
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
    ctx.font = 'bold 14px Inter, system-ui, sans-serif';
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
    <div className="space-y-8 animate-fade-in text-foreground">
      <div className="flex flex-col items-start gap-4 xl:flex-row xl:items-center xl:justify-between">
        <div>
          <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Inference Playground</h2>
          <p className="text-muted-foreground mt-1">
            {mode === 'upload' ? 'Upload an image and run real-time object detection.' : 'Real-time object detection using your webcam.'}
          </p>
        </div>

        {/* Mode Toggle */}
        <div className="flex items-center gap-2 bg-card p-1 rounded-xl border border-border">
          <Button
            size="sm"
            variant={mode === "upload" ? "secondary" : "ghost"}
            disabled={running} aria-pressed={mode === "upload"} onClick={() => { if (mode !== "upload") stopWebcamInference(); setMode("upload"); }}
            className="gap-2"
          >
            <ImageIcon className="w-4 h-4" /> Upload
          </Button>
          <Button
            size="sm"
            variant={mode === "webcam" ? "secondary" : "ghost"}
            disabled={running} aria-pressed={mode === "webcam"} onClick={() => { setResults(null); setMode("webcam"); }}
            className="gap-2"
          >
            <Camera className="w-4 h-4" /> Webcam
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Configuration Panel */}
        <div className="space-y-6">
          <Card className="bg-card border-border">
            <CardHeader>
              <CardTitle className="text-base">Configuration</CardTitle>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="space-y-2">
                <Label htmlFor="test-dataset" className="text-sm">Dataset</Label>
                <Select disabled={running || webcamRunning} value={selectedDatasetId} onValueChange={(val) => { setSelectedDatasetId(val); setSelectedJobId(""); setResults(null); }}>
                  <SelectTrigger id="test-dataset">
                    <SelectValue placeholder="Select a dataset" />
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
                <Label htmlFor="test-model" className="text-sm">Model version</Label>
                <Select value={selectedJobId} onValueChange={id => { setSelectedJobId(id); setResults(null); }} disabled={running || webcamRunning || !selectedDatasetId || availableModels.length === 0}>
                  <SelectTrigger id="test-model">
                    <SelectValue placeholder={!selectedDatasetId ? "Select a dataset first" : availableModels.length === 0 ? "No models found" : "Select a model version"} />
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
                  <Label className="text-sm">Confidence</Label>
                  <span className="text-xs font-mono text-primary">{confidence.toFixed(2)}</span>
                </div>
                <Input
                  type="range" aria-label="Confidence" disabled={running || webcamRunning}
                  min="0.05"
                  max="0.95"
                  step="0.05"
                  value={confidence}
                  onChange={(e) => setConfidence(parseFloat(e.target.value))}
                  className="accent-primary"
                />
              </div>

              {mode === "upload" ? (
                <Button
                  onClick={runInference}
                  disabled={!image || running || !selectedJobId}
                  className="w-full bg-primary hover:bg-blue-700 text-white"
                >
                  {running ? <Loader className="animate-spin mr-2" /> : <Play className="mr-2" />}
                  {running ? "Running..." : "Run Inference"}
                </Button>
              ) : (
                <Button
                  onClick={webcamRunning ? stopWebcamInference : startWebcamInference}
                  disabled={!selectedJobId}
                  variant={webcamRunning ? "destructive" : "default"}
                  className={cn(
                    "w-full",
                    !webcamRunning && "bg-primary hover:bg-blue-700 text-white"
                  )}
                >
                  {webcamRunning ? (
                    <>
                      <StopCircle className="mr-2 h-4 w-4" /> Stop Webcam
                    </>
                  ) : (
                    <>
                      <Video className="mr-2 h-4 w-4" /> Start Webcam
                    </>
                  )}
                </Button>
              )}
            </CardContent>
          </Card>

          {/* Results Summary */}
          {(results || webcamRunning) && (
            <Card className="bg-card border-border animate-slide-up">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle className="text-base">
                    {mode === "webcam" ? "Live Stats" : "Results"}
                  </CardTitle>
                  {mode === "upload" && (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Copy results as JSON"
                      className="h-7 w-7 text-muted-foreground hover:text-primary"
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
                  <span className="text-muted-foreground flex items-center gap-2"><Box /> Objects</span>
                  <span className="font-bold text-foreground">{results?.num_detections || 0}</span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground flex items-center gap-2"><Clock /> Latency</span>
                  <span className="font-mono text-emerald-700">{inferenceTime ? `${inferenceTime}ms` : "-"}</span>
                </div>

                {/* Detection list for Upload Mode */}
                {mode === "upload" && results?.detections?.length > 0 && (
                  <div className="pt-3 border-t border-border space-y-2">
                    {results.detections.map((det, i) => (
                      <div key={i} className="flex items-center justify-between text-sm p-2 rounded-lg bg-muted">
                        <div className="flex items-center gap-2">
                          <div className="w-2.5 h-2.5 rounded-lg" style={{ backgroundColor: classColors[i % classColors.length] }} />
                          <span className="text-foreground">{det.class_name}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="w-16 h-1.5 rounded-lg bg-muted overflow-hidden">
                            <div
                              className="h-full rounded-lg transition-all"
                              style={{
                                width: `${det.confidence * 100}%`,
                                backgroundColor: classColors[i % classColors.length]
                              }}
                            />
                          </div>
                          <span className="text-xs font-mono text-muted-foreground w-10 text-right">{Math.round(det.confidence * 100)}%</span>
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
        <div className="lg:col-span-2">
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
                className={cn(
                  "h-72 md:h-[450px] p-5 text-center border-2 border-dashed rounded-lg flex flex-col items-center justify-center cursor-pointer transition-all",
                  isDragging
                    ? "border-primary bg-accent scale-[0.99]"
                    : "border-border hover:border-primary bg-card hover:bg-accent"
                )}
              >
                <div className={cn(
                  "w-20 h-20 rounded-lg flex items-center justify-center mb-6 transition-all",
                  isDragging ? "bg-accent text-primary scale-110" : "bg-muted text-muted-foreground"
                )}>
                  <Upload className="text-3xl" />
                </div>
                <h3 className="text-lg font-semibold mb-2">{isDragging ? "Drop here" : "Upload an Image"}</h3>
                <p className="text-sm text-muted-foreground mb-6">Drag & drop or click to browse. JPG, PNG, WEBP supported.</p>
                <input ref={fileInputRef} type="file" accept="image/*" onChange={handleFileSelect} className="hidden" />
              </div>
            ) : (
              <div className="space-y-4">
                <div className="relative rounded-lg overflow-hidden border border-border bg-background flex items-center justify-center min-h-[400px]">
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
                    <div className="absolute inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center">
                      <div className="text-center">
                        <div className="w-12 h-12 border-4 border-primary border-t-transparent rounded-lg animate-spin mx-auto mb-4" />
                        <p className="text-sm text-white">Running inference...</p>
                      </div>
                    </div>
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
                      className="border-border"
                      disabled={running} onClick={() => { setImage(null); setImagePreview(null); setResults(null); setInferenceTime(null); }}
                    >
                      <Trash2 className="mr-2" /> Clear
                    </Button>
                    <Button
                      size="sm"
                      onClick={runInference}
                      disabled={running || !selectedJobId}
                      className="bg-primary hover:bg-blue-700"
                    >
                      {running ? <Loader className="animate-spin mr-2" /> : <Zap className="mr-2" />}
                      Re-run
                    </Button>
                  </div>
                </div>
              </div>
            )
          ) : (
            // --- Webcam Mode Display ---
            <div className="space-y-4">
              <div className="relative rounded-lg overflow-hidden border border-border bg-background flex items-center justify-center aspect-video">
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
                  <div className="absolute inset-0 bg-card flex items-center justify-center">
                    <div className="text-center p-6">
                      <Camera className="w-16 h-16 text-muted-foreground mx-auto mb-4" />
                      <h3 className="text-xl font-semibold mb-2">Webcam Paused</h3>
                      <Button disabled={!selectedJobId} onClick={startWebcamInference}>
                        <Play className="mr-2 h-4 w-4" /> Start Camera & Inference
                      </Button>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between p-4 bg-muted rounded-lg border border-border">
                <div className="flex items-center gap-3">
                  <div className={cn("w-3 h-3 rounded-lg animate-pulse", webcamRunning ? "bg-red-500" : "bg-gray-500")} />
                  <span className="font-medium text-sm">
                    {webcamRunning ? "Live Inference Active" : "Camera Idle"}
                  </span>
                </div>
                {webcamRunning && (
                  <Badge variant="outline" className="border-primary/30 text-primary bg-accent">
                    {results ? "Receiving predictions" : "Starting…"}
                  </Badge>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
