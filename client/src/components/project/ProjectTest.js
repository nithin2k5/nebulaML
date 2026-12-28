"use client";

import { EmptyState, Facts, PageHeader } from "@/components/ui/page";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import WorkspaceImage from "@/components/WorkspaceImage";
import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { API_ENDPOINTS } from "@/lib/config";
import { useAuth } from "@/context/AuthContext";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { ArrowLeft, ArrowRight, ChevronDown, Download, RefreshCw, X } from "lucide-react";

// ── helpers ──────────────────────────────────────────────────────────────────

const CLASS_PALETTE = ["#1537b5", "#b45309", "#047857", "#b91c1c", "#0e7490", "#7c3aed", "#c2410c", "#0f766e", "#be185d", "#4d7c0f"];
function classColor(idx) { return CLASS_PALETTE[idx % CLASS_PALETTE.length]; }

// ── main component ────────────────────────────────────────────────────────────

export default function ProjectTest({ dataset, jobs }) {
  const { token } = useAuth();
  const [availableModels, setAvailableModels] = useState([]);
  const projectRuns = useMemo(() => new Set(jobs
    .filter(job => job.dataset_id === dataset.id && ["completed", "success", "cancelled"].includes(job.status))
    .map(job => "job_" + job.job_id)), [jobs, dataset.id]);
  const models = useMemo(() => availableModels.filter(model =>
    projectRuns.size === 0 || projectRuns.has(model.name)), [availableModels, projectRuns]);
  const [selectedModel, setSelectedModel] = useState(null);
  const [modelOpen, setModelOpen]         = useState(false);
  const [testImages, setTestImages]       = useState([]);
  const [loading, setLoading]             = useState(false);
  const [batchProgress, setBatchProgress] = useState(0); // 0-100
  const [uploading, setUploading]         = useState(false);
  const [selectedResult, setSelectedResult] = useState(null);
  const [confidence, setConfidence]       = useState(0.25);
  const [iou, setIou]                     = useState(0.45);
  const [dragging, setDragging]           = useState(false);
  const [rendered, setRendered] = useState(null);
  const canvasRef   = useRef(null);
  const fileInputRef = useRef(null);
  const dropRef     = useRef(null);

  const previewUrls = useRef(new Set());
  useEffect(() => {
    const urls = previewUrls.current;
    return () => {
      urls.forEach(url => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  const runKey = [...projectRuns].sort().join(",");
  const fetchModels = useCallback(async () => {
    try {
      const response = await fetch(API_ENDPOINTS.MODELS.LIST, { headers: { Authorization: "Bearer " + token } });
      if (!response.ok) throw new Error("Failed to fetch models");
      const data = await response.json();
      setAvailableModels(data.models || []);
    } catch (error) {
      console.error(error);
      toast.error("Failed to load models");
    }
  }, [token]);

  useEffect(() => { fetchModels(); }, [fetchModels, runKey]);

  useEffect(() => {
    if (!models.some(model => model.name === selectedModel && !model.license_blocked)) {
      setSelectedModel(models.find(model => !model.license_blocked)?.name || null);
    }
  }, [models, selectedModel]);

  // ── close model dropdown on outside click ──
  useEffect(() => {
    if (!modelOpen) return;
    const handler = (e) => {
      if (!e.target.closest("[data-model-selector]")) setModelOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [modelOpen]);

  // ── file handling ──
  const processFiles = useCallback(async (files) => {
    const valid = Array.from(files).filter(f => f.type.startsWith("image/"));
    if (!valid.length) return;
    setUploading(true);
    const newImages = valid.map(file => ({
      id: Math.random().toString(36).substr(2, 9),
      file,
      name: file.name,
      url: URL.createObjectURL(file),
      result: null,
      loading: false,
    }));
    newImages.forEach(img => previewUrls.current.add(img.url));
    setTestImages(prev => [...prev, ...newImages]);
    setUploading(false);
    toast.success(`Added ${newImages.length} image${newImages.length > 1 ? "s" : ""}`);
  }, []);

  const handleFileSelect = (e) => {
    processFiles(e.target.files || []);
    e.target.value = "";
  };

  // drag-and-drop
  const onDragOver = (e) => { e.preventDefault(); setDragging(true); };
  const onDragLeave = () => setDragging(false);
  const onDrop = (e) => {
    e.preventDefault();
    setDragging(false);
    processFiles(e.dataTransfer.files);
  };

  // ── single inference ──
  const runInference = async (imageId) => {
    if (!selectedModel) { toast.error("Select a model first"); return; }
    const idx = testImages.findIndex(img => img.id === imageId);
    if (idx === -1) return;

    // A different image can be removed while inference is in flight.
    const updateImage = changes => setTestImages(current =>
      current.map(img => img.id === imageId ? { ...img, ...changes } : img)
    );
    updateImage({ loading: true });

    try {
      const formData = new FormData();
      formData.append("file", testImages[idx].file);
      if (selectedModel.startsWith("job_")) {
        formData.append("job_id", selectedModel.replace("job_", ""));
      } else {
        formData.append("model_name", selectedModel);
      }
      formData.append("dataset_id", dataset.id);
      formData.append("confidence", confidence.toString());
      formData.append("iou", iou.toString());

      const res = await fetch(API_ENDPOINTS.INFERENCE.PREDICT, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      if (!res.ok) throw new Error("Inference failed");

      const data = await res.json();
      const normalised = {
        predictions: (data.detections || []).map(det => ({
          class: det.text ? `"${det.text}"` : (det.class_name || det.class),
          confidence: det.confidence,
          bbox: det.bbox || [],
          polygon: det.polygon || null,
        })),
      };

      updateImage({ loading: false, result: normalised });
      toast.success(`${normalised.predictions.length} detection${normalised.predictions.length !== 1 ? "s" : ""} found`);
    } catch (err) {
      console.error(err);
      toast.error("Inference failed: " + err.message);
      updateImage({ loading: false });
    }
  };

  // ── batch inference ──
  const runBatchInference = async () => {
    const pending = testImages.filter(img => !img.result);
    if (!pending.length) { toast.info("All images already processed"); return; }
    if (!selectedModel) { toast.error("Select a model first"); return; }

    setLoading(true);
    setBatchProgress(0);
    setTestImages(prev => prev.map(img => pending.some(p => p.id === img.id) ? { ...img, loading: true } : img));

    const chunkSize = 20;
    let done = 0;

    for (let i = 0; i < pending.length; i += chunkSize) {
      const chunk = pending.slice(i, i + chunkSize);
      try {
        const formData = new FormData();
        if (selectedModel.startsWith("job_")) {
          formData.append("job_id", selectedModel.replace("job_", ""));
        } else {
          formData.append("model_name", selectedModel);
        }
        formData.append("dataset_id", dataset.id);
        formData.append("confidence", confidence.toString());
        formData.append("iou", iou.toString());
        chunk.forEach(img => formData.append("files", img.file, img.name));

        const res = await fetch(API_ENDPOINTS.INFERENCE.PREDICT_BATCH, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          body: formData,
        });
        if (!res.ok) throw new Error(`Batch failed at chunk ${i}`);

        const data = await res.json();
        setTestImages(prev => {
          const u = [...prev];
          (data.results || []).forEach((r, ridx) => {
            const img = chunk[ridx];
            if (!img) return;
            const imgIdx = u.findIndex(x => x.id === img.id);
            if (imgIdx === -1) return;
            u[imgIdx] = {
              ...u[imgIdx],
              loading: false,
              result: {
                predictions: (r.detections || []).map(det => ({
                  class: det.text ? `"${det.text}"` : (det.class_name || det.class),
                  confidence: det.confidence,
                  bbox: det.bbox || [],
                  polygon: det.polygon || null,
                })),
              },
            };
          });
          return u;
        });

        done += chunk.length;
        setBatchProgress(Math.round((done / pending.length) * 100));
      } catch (err) {
        console.error(err);
        toast.error(err.message);
        setTestImages(prev => prev.map(img => chunk.some(c => c.id === img.id) ? { ...img, loading: false } : img));
      }
    }

    setLoading(false);
    setBatchProgress(0);
    toast.success(`Tested ${done} image${done !== 1 ? "s" : ""}`);
  };

  // ── remove / clear ──
  const removeImage = (imageId) => {
    const img = testImages.find(i => i.id === imageId);
    if (img && previewUrls.current.delete(img.url)) URL.revokeObjectURL(img.url);
    setTestImages(prev => prev.filter(i => i.id !== imageId));
    if (selectedResult?.id === imageId) setSelectedResult(null);
  };

  const clearAll = () => {
    previewUrls.current.forEach(url => URL.revokeObjectURL(url));
    previewUrls.current.clear();
    setTestImages([]);
    setSelectedResult(null);
  };

  // ── export ──
  const downloadResults = () => {
    const data = testImages.filter(i => i.result).map(i => ({
      image: i.name,
      count: i.result.predictions?.length || 0,
      avg_confidence: i.result.predictions?.length
        ? +(i.result.predictions.reduce((s, p) => s + p.confidence, 0) / i.result.predictions.length).toFixed(3)
        : 0,
      predictions: i.result.predictions || [],
    }));
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement("a");
    a.href     = url;
    a.download = `test_results_${dataset.name}_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Results downloaded");
  };

  const downloadPreview = () => {
    const filename = selectedResult.name + ".predictions.png";
    canvasRef.current.toBlob(blob => {
      if (!blob) return toast.error("Could not encode the preview");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    });
  };

  // ── canvas draw ──
  const drawResult = useCallback((img) => {
    const canvas = canvasRef.current;
    if (!canvas || !img?.result) return;
    const ctx = canvas.getContext("2d");
    const image = new Image();
    image.onload = () => {
      canvas.width  = image.width;
      canvas.height = image.height;
      ctx.drawImage(image, 0, 0);

      (img.result.predictions || []).forEach((pred, idx) => {
        const color = classColor(idx);

        if (pred.bbox?.length >= 4) {
          const [x1, y1, x2, y2] = pred.bbox;
          const bw = x2 - x1, bh = y2 - y1;

          ctx.strokeStyle  = color;
          ctx.lineWidth    = 2.5;
          ctx.strokeRect(x1, y1, bw, bh);

          ctx.fillStyle    = color;
          ctx.globalAlpha  = 0.12;
          ctx.fillRect(x1, y1, bw, bh);
          ctx.globalAlpha  = 1.0;

          const label   = `${pred.class}  ${(pred.confidence * 100).toFixed(1)}%`;
          ctx.font      = "500 13px Geist, sans-serif";
          const tw      = ctx.measureText(label).width;
          const lh      = 22;
          const lx      = x1;
          const ly      = y1 - lh < 0 ? y1 + 4 : y1 - lh;

          // Label pill
          ctx.fillStyle  = color;
          ctx.beginPath();
          ctx.roundRect?.(lx, ly, tw + 14, lh, 4) ||
            ctx.rect(lx, ly, tw + 14, lh);
          ctx.fill();

          ctx.fillStyle  = "#fff";
          ctx.fillText(label, lx + 7, ly + lh - 6);
        }

        if (pred.polygon && Array.isArray(pred.polygon)) {
          ctx.strokeStyle = color;
          ctx.lineWidth   = 2;
          ctx.beginPath();
          for (let i = 0; i < pred.polygon.length; i += 2) {
            i === 0 ? ctx.moveTo(pred.polygon[i], pred.polygon[i + 1])
                    : ctx.lineTo(pred.polygon[i], pred.polygon[i + 1]);
          }
          ctx.closePath();
          ctx.stroke();
          ctx.fillStyle   = color;
          ctx.globalAlpha = 0.15;
          ctx.fill();
          ctx.globalAlpha = 1.0;
        }
      });
      setRendered(img.id);
    };
    image.onerror = () => toast.error("Could not load the selected image");
    image.src = img.url;
    return () => { image.onload = null; image.onerror = null; };
  }, []);

  useEffect(() => {
    setRendered(null);
    if (selectedResult) return drawResult(selectedResult);
  }, [selectedResult, drawResult]);

  // ── derived stats ──
  const tested  = testImages.filter(i => i.result).length;
  const totalDet = testImages.reduce((s, i) => s + (i.result?.predictions?.length || 0), 0);
  const avgConf = tested > 0
    ? testImages.filter(i => i.result).reduce((s, i) => {
        const preds = i.result.predictions || [];
        return s + (preds.length ? preds.reduce((a, p) => a + p.confidence, 0) / preds.length : 0);
      }, 0) / tested
    : 0;

  const modelInfo = models.find(m => m.name === selectedModel);

  // ── no models state ──
  if (models.length === 0) {
    return (
      <EmptyState as="h2" className="min-h-[360px]" title="No models to test"
        action={<Button size="lg" className="gap-6" onClick={() => { window.location.href = "?tab=train"; }}>Go to Train <ArrowRight /></Button>}>
        Train a model on this project first, then try it on images it has never seen.
      </EmptyState>
    );
  }

  const predictions = selectedResult?.result?.predictions || [];

  return (
    <div className="pb-10">
      <PageHeader title="Test" actions={<>
        {tested > 0 && <Button variant="outline" onClick={downloadResults}><Download /> Export results</Button>}
        {testImages.length > 0 && <Button variant="ghost" onClick={clearAll}>Clear all</Button>}
      </>}>Try your trained models on new images and compare what they find.</PageHeader>

      <div className="grid gap-x-12 gap-y-10 border-t border-input pt-8 lg:grid-cols-[280px_minmax(0,1fr)]">
        <div className="space-y-7">
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span id="test-model" className="text-sm font-medium">Model</span>
              <Button variant="ghost" size="icon" className="-my-2" aria-label="Refresh models" onClick={fetchModels}><RefreshCw /></Button>
            </div>
            <div data-model-selector className="relative">
              <button type="button" aria-expanded={modelOpen} aria-describedby="test-model" onClick={() => setModelOpen(o => !o)}
                className="flex h-11 w-full items-center justify-between gap-3 rounded border border-input px-3 text-left text-[15px] hover:border-primary">
                <span className="truncate">{selectedModel?.replace("job_", "Model ") || "Select model"}</span>
                <ChevronDown size={16} aria-hidden="true" className={cn("shrink-0 text-muted-foreground transition-transform", modelOpen && "rotate-180")} />
              </button>
              {modelOpen && (
                <div className="absolute inset-x-0 top-full z-20 mt-1 max-h-72 overflow-y-auto rounded border bg-white p-1 shadow-lift">
                  {models.map(m => (
                    <button key={m.name} type="button" disabled={!!m.license_blocked} aria-pressed={selectedModel === m.name}
                      title={m.license_blocked || (m.base_model ? `Trained from ${m.base_model}` : undefined)}
                      onClick={() => { setSelectedModel(m.name); setModelOpen(false); }}
                      className={cn("flex min-h-10 w-full items-center gap-3 rounded px-3 py-2 text-left text-[15px]",
                        m.license_blocked ? "cursor-not-allowed text-muted-foreground" : selectedModel === m.name ? "bg-primary text-white" : "hover:bg-accent")}>
                      <span className="min-w-0 flex-1 truncate">{m.name.replace("job_", "Model ")}</span>
                      {m.license && <span className="shrink-0 text-[13px]">{m.license_blocked ? `${m.license} · blocked` : m.license}</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {modelInfo && (
              <p className="mt-2 text-sm text-muted-foreground">
                {modelInfo.base_model || modelInfo.format || "Trained model"}{modelInfo.size > 0 && ` · Checkpoint ${(modelInfo.size / 1048576).toFixed(1)} MiB`}
              </p>
            )}
          </div>

          <div>
            <div className="flex justify-between text-sm font-medium"><label htmlFor="test-confidence">Confidence</label><span className="tabular-nums">{(confidence * 100).toFixed(0)}%</span></div>
            <input id="test-confidence" className="w-full" type="range" min="0.05" max="0.95" step="0.05" value={confidence} onChange={e => setConfidence(parseFloat(e.target.value))} />
            <div className="mt-4 flex justify-between text-sm font-medium"><label htmlFor="test-iou">Overlap (IoU)</label><span className="tabular-nums">{(iou * 100).toFixed(0)}%</span></div>
            <input id="test-iou" className="w-full" type="range" min="0.1" max="0.9" step="0.05" value={iou} onChange={e => setIou(parseFloat(e.target.value))} />
          </div>

          <input ref={fileInputRef} type="file" multiple accept="image/*" aria-label="Choose test images" onChange={handleFileSelect} className="hidden" />
          {testImages.length > 0 && <>
            <div className="space-y-2.5">
              <Button size="lg" className="w-full" onClick={runBatchInference} disabled={loading || !selectedModel}>{loading ? "Running…" : "Run on all images"} <ArrowRight /></Button>
              <Button variant="outline" className="w-full" onClick={() => fileInputRef.current?.click()} disabled={uploading}>{uploading ? "Adding…" : "Add images"}</Button>
            </div>
            {loading && batchProgress > 0 && (
              <div role="status"><Progress aria-label="Batch progress" value={batchProgress} /><p className="mt-2 text-sm tabular-nums text-muted-foreground">{batchProgress}% done</p></div>
            )}
            <Facts className="border-t border-input" items={[
              ["Images", testImages.length], ["Tested", tested], ["Objects found", totalDet],
              ["Average confidence", tested > 0 ? `${(avgConf * 100).toFixed(0)}%` : "—"],
            ]} />
          </>}
        </div>

        <div className="order-first min-w-0 lg:order-none">
          {selectedResult ? (
            <div>
              <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
                <Button variant="ghost" size="sm" className="-ml-3" onClick={() => setSelectedResult(null)}><ArrowLeft /> All images</Button>
                <span className="min-w-0 flex-1 truncate text-[15px]" title={selectedResult.name}>{selectedResult.name}</span>
                <Button size="sm" variant="outline" disabled={!rendered || rendered !== selectedResult.id} onClick={downloadPreview}><Download /> Save preview</Button>
              </div>
              <div className="flex min-h-48 items-center justify-center overflow-hidden rounded bg-muted">
                <canvas ref={canvasRef} className="max-h-[68dvh] max-w-full object-contain" />
              </div>
              <h3 className="section-heading mt-7">{predictions.length} {predictions.length === 1 ? "object" : "objects"}</h3>
              <ul className="mt-3 grid border-t sm:grid-cols-2 sm:gap-x-10">
                {predictions.map((pred, idx) => (
                  <li key={idx} className="flex items-center gap-3 border-b py-3 text-[15px]">
                    <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0" style={{ backgroundColor: classColor(idx) }} />
                    <span className="min-w-0 flex-1 truncate">{pred.class}</span>
                    <span className="tabular-nums text-muted-foreground">{(pred.confidence * 100).toFixed(0)}%</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div ref={dropRef} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
              {testImages.length === 0 ? (
                <button type="button" onClick={() => fileInputRef.current?.click()}
                  className={cn("brackets flex min-h-[420px] w-full flex-col items-start justify-end p-6 text-left hover:text-primary sm:p-10 lg:min-h-[520px]", dragging && "bg-accent")}>
                  <span className="text-[clamp(34px,5vw,68px)] font-semibold leading-[.96] tracking-[-.055em]">{dragging ? "Drop them here" : "Drop some photos"}</span>
                  <span className="mt-4 text-[17px] text-muted-foreground">Or choose them from your computer. JPG, PNG and WebP work.</span>
                </button>
              ) : (
                <div className={cn("grid grid-cols-1 gap-x-4 gap-y-6 sm:grid-cols-2 xl:grid-cols-3", dragging && "bg-accent")}>
                  {testImages.map(img => (
                    <ImageCard key={img.id} img={img} selectedModel={selectedModel} onRun={runInference} onRemove={removeImage} onView={(i) => setSelectedResult(i)} />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ImageCard({ img, selectedModel, onRun, onRemove, onView }) {
  const hasResult = !!img.result;
  const count = img.result?.predictions?.length || 0;

  return (
    <figure className="min-w-0">
      <div className="relative aspect-[4/3] overflow-hidden rounded bg-muted">
        <WorkspaceImage src={img.url} alt={img.name} className="h-full w-full object-cover" />
        {hasResult && <button type="button" className="absolute inset-0 focus-visible:-outline-offset-4" aria-label={"Inspect " + img.name} onClick={() => onView(img)} />}
        {img.loading && <span role="status" className="absolute inset-0 grid place-items-center bg-navy/60 font-medium text-white">Running…</span>}
        <Button variant="outline" size="icon" className="absolute right-2 top-2" aria-label={"Remove " + img.name} onClick={() => onRemove(img.id)}><X /></Button>
      </div>
      <figcaption className="mt-2.5 flex items-center gap-3">
        <span className="min-w-0 flex-1 text-sm">
          <span className="block truncate font-medium" title={img.name}>{img.name}</span>
          <span className="block text-muted-foreground">{hasResult ? `${count} ${count === 1 ? "object" : "objects"} found` : "Not tested"}</span>
        </span>
        {hasResult
          ? <Button size="sm" variant="secondary" onClick={() => onView(img)}>View</Button>
          : <Button size="sm" variant="outline" onClick={() => onRun(img.id)} disabled={img.loading || !selectedModel}>Run</Button>}
      </figcaption>
    </figure>
  );
}
