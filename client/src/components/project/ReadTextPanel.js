"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, AlertTriangle, HelpCircle, Loader2, ScanText, Upload, X, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { API_ENDPOINTS } from "@/lib/config";
import { showError } from "@/lib/errors";
import { MetricHint } from "@/components/ModelVerdict";

// Reads a marking (e.g. a handwritten heat number) from several captures of
// it, through POST /api/inference/read, and shows the verdict against the
// expected list. The two models are picked from this project's runs: a
// text-recognition (OCR) run to read, and optionally a detection run to find
// the marking first.

const MAX_FRAMES = 10;
const NO_DETECTOR = "__none__";
const ANY_CLASS = "__any__";

const STATUS = {
    match: {
        icon: CheckCircle2,
        label: "Match",
        style: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
        text: "The reading is in the expected list.",
    },
    mismatch: {
        icon: XCircle,
        label: "Mismatch",
        style: "border-red-500/40 bg-red-500/10 text-red-300",
        text: "Read confidently, but it is not in the expected list. Check the bloom.",
    },
    unreadable: {
        icon: AlertTriangle,
        label: "Unreadable",
        style: "border-amber-500/40 bg-amber-500/10 text-amber-300",
        text: "Not confident enough to accept. A person should look at the image and confirm the number.",
    },
    none: {
        icon: HelpCircle,
        label: "Read only",
        style: "border-sky-500/40 bg-sky-500/10 text-sky-300",
        text: "No expected list was given, so the reading was not checked against anything.",
    },
};

const isDone = (j) => j.status === "completed" || j.status === "success" || j.status === "cancelled";
const runLabel = (j) =>
    `${j.config?.model_name || "Model"} · ${j.created_at ? new Date(j.created_at).toLocaleDateString() : j.job_id.slice(0, 8)}`;

export default function ReadTextPanel({ dataset, token, jobs, onReviewCreated }) {
    const projectJobs = useMemo(
        () => (jobs || []).filter((j) => j.dataset_id === dataset.id && isDone(j)),
        [jobs, dataset.id]
    );
    // A run's task comes from its base model in the registry: model_type is
    // not stored with a job, so runs reloaded after a restart lack it.
    const [taskOf, setTaskOf] = useState({});
    useEffect(() => {
        fetch(API_ENDPOINTS.TRAINING.MODEL_REGISTRY, { headers: { Authorization: `Bearer ${token}` } })
            .then((r) => (r.ok ? r.json() : { models: [] }))
            .then((data) => {
                const map = {};
                (data.models || []).forEach((m) => { map[m.key] = m.task || "detect"; });
                setTaskOf(map);
            })
            .catch(() => {});
    }, [token]);
    const runTask = (j) => (j.model_type === "ocr" ? "ocr" : taskOf[j.config?.model_name]);
    const recognizers = projectJobs.filter((j) => runTask(j) === "ocr");
    const detectors = projectJobs.filter((j) => {
        const t = runTask(j);
        return t === "detect" || t === "segment";
    });

    const [recognizer, setRecognizer] = useState("");
    const [detector, setDetector] = useState(NO_DETECTOR);
    const [className, setClassName] = useState(ANY_CLASS);
    const [expected, setExpected] = useState("");
    const [threshold, setThreshold] = useState("");
    const [frames, setFrames] = useState([]);
    const [reading, setReading] = useState(false);
    const [result, setResult] = useState(null);

    useEffect(() => {
        if (!recognizer && recognizers.length) setRecognizer(recognizers[0].job_id);
    }, [recognizer, recognizers]);
    useEffect(() => {
        if (detector === NO_DETECTOR && detectors.length) setDetector(detectors[0].job_id);
        // Only the first time detectors appear; "None" stays a deliberate choice afterwards.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [detectors.length]);

    // Thumbnail URLs are released when a frame is removed and when the panel
    // closes — not on every change, which would blank the ones still shown.
    const framesRef = useRef(frames);
    framesRef.current = frames;
    useEffect(() => () => framesRef.current.forEach((f) => URL.revokeObjectURL(f.url)), []);

    const addFiles = useCallback((fileList) => {
        const images = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
        setFrames((prev) => {
            const room = MAX_FRAMES - prev.length;
            if (images.length > room) {
                showError(`Up to ${MAX_FRAMES} captures per reading; the extra ones were left out.`);
            }
            return [...prev, ...images.slice(0, Math.max(room, 0)).map((file) => ({ file, url: URL.createObjectURL(file) }))];
        });
        setResult(null);
    }, []);

    const removeFrame = (i) => {
        setFrames((prev) => {
            if (prev[i]) URL.revokeObjectURL(prev[i].url);
            return prev.filter((_, k) => k !== i);
        });
        setResult(null);
    };

    const read = async () => {
        if (!recognizer) return showError("Pick a text-recognition model first");
        if (!frames.length) return showError("Add at least one image of the marking");
        const t = threshold.trim();
        if (t && !(Number(t) >= 0 && Number(t) <= 1)) return showError("Confidence threshold must be between 0 and 1");

        const form = new FormData();
        frames.forEach((f) => form.append("files", f.file));
        form.append("recognizer_job_id", recognizer);
        if (detector !== NO_DETECTOR) form.append("detector_job_id", detector);
        if (detector !== NO_DETECTOR && className !== ANY_CLASS) form.append("class_name", className);
        if (expected.trim()) form.append("expected", expected);
        if (t) form.append("threshold", t);
        form.append("dataset_id", dataset.id);

        setReading(true);
        setResult(null);
        try {
            const res = await fetch(API_ENDPOINTS.INFERENCE.READ, {
                method: "POST",
                headers: { Authorization: `Bearer ${token}` },
                body: form,
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) return showError(data, "Could not read the images");
            setResult(data);
            if (data.review_id) onReviewCreated?.();
        } catch (e) {
            showError(e, "Could not read the images");
        } finally {
            setReading(false);
        }
    };

    if (!recognizers.length) {
        return (
            <Card className="rounded-none">
                <CardContent className="py-10 text-center space-y-2">
                    <ScanText className="w-8 h-8 mx-auto text-violet-400" />
                    <p className="font-medium">No text-recognition model yet</p>
                    <p className="text-sm text-muted-foreground max-w-md mx-auto">
                        Type the text of each box in the annotator, create an OCR version on the Create Version tab, then
                        train a TrOCR model on it.
                    </p>
                </CardContent>
            </Card>
        );
    }

    const status = result ? STATUS[result.status || "none"] : null;
    const StatusIcon = status?.icon;

    return (
        <div className="grid lg:grid-cols-5 gap-6">
            {/* ── Setup ── */}
            <Card className="rounded-none lg:col-span-2">
                <CardHeader>
                    <CardTitle className="text-base">1. Models</CardTitle>
                    <CardDescription>What finds the marking, and what reads it.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                    <div className="space-y-1.5">
                        <Label>Text reader (OCR model)</Label>
                        <Select value={recognizer} onValueChange={setRecognizer}>
                            <SelectTrigger><SelectValue placeholder="Pick a model" /></SelectTrigger>
                            <SelectContent>
                                {recognizers.map((j) => (
                                    <SelectItem key={j.job_id} value={j.job_id}>{runLabel(j)}</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                    <div className="space-y-1.5">
                        <Label>Marking finder (detection model)</Label>
                        <Select value={detector} onValueChange={setDetector}>
                            <SelectTrigger><SelectValue /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value={NO_DETECTOR}>None: my images are already cropped to the marking</SelectItem>
                                {detectors.map((j) => (
                                    <SelectItem key={j.job_id} value={j.job_id}>{runLabel(j)}</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                    {detector !== NO_DETECTOR && (dataset.classes || []).length > 1 && (
                        <div className="space-y-1.5">
                            <Label>Which class holds the text</Label>
                            <Select value={className} onValueChange={setClassName}>
                                <SelectTrigger><SelectValue /></SelectTrigger>
                                <SelectContent>
                                    <SelectItem value={ANY_CLASS}>Any detected box</SelectItem>
                                    {dataset.classes.map((c) => (
                                        <SelectItem key={c} value={c}>{c}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    )}

                    <div className="pt-2 space-y-1.5">
                        <Label htmlFor="expected-list">2. Expected heat numbers (optional)</Label>
                        <textarea
                            id="expected-list"
                            value={expected}
                            onChange={(e) => { setExpected(e.target.value); setResult(null); }}
                            rows={4}
                            placeholder={"One per line, or separated by commas\nC24-1187\nC24-1188"}
                            className="w-full bg-background border border-input px-3 py-2 text-sm font-mono focus:outline-none focus:ring-1 focus:ring-ring"
                        />
                        <p className="text-xs text-muted-foreground">
                            Case, spaces and dashes are ignored when comparing. Leave empty to just read.
                        </p>
                    </div>

                    <div className="space-y-1.5">
                        <Label htmlFor="read-threshold" className="flex items-center gap-1">
                            Confidence threshold (optional) <MetricHint metric="threshold" />
                        </Label>
                        <Input
                            id="read-threshold"
                            inputMode="decimal"
                            placeholder="Use the model's recommendation"
                            value={threshold}
                            onChange={(e) => { setThreshold(e.target.value); setResult(null); }}
                        />
                    </div>
                </CardContent>
            </Card>

            {/* ── Images and result ── */}
            <div className="lg:col-span-3 space-y-6">
                <Card className="rounded-none">
                    <CardHeader>
                        <CardTitle className="text-base">3. Images of one marking</CardTitle>
                        <CardDescription>
                            Add up to {MAX_FRAMES} captures of the <em>same</em> bloom face. Each is read separately and
                            the results are combined, so a blurry frame doesn&apos;t decide on its own.
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                        <label
                            className="flex flex-col items-center justify-center gap-2 border-2 border-dashed border-border hover:border-violet-500/50 py-8 cursor-pointer text-sm text-muted-foreground transition-colors"
                            onDragOver={(e) => e.preventDefault()}
                            onDrop={(e) => { e.preventDefault(); addFiles(e.dataTransfer.files); }}
                        >
                            <Upload className="w-6 h-6" />
                            <span>Drop images here, or click to choose</span>
                            <input
                                type="file"
                                accept="image/*"
                                multiple
                                className="sr-only"
                                onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }}
                            />
                        </label>

                        {frames.length > 0 && (
                            <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                                {frames.map((f, i) => (
                                    <div key={f.url} className="relative group border border-border">
                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                        <img src={f.url} alt={`Capture ${i + 1}`} className="w-full h-20 object-cover" />
                                        <button
                                            type="button"
                                            aria-label={`Remove capture ${i + 1}`}
                                            onClick={() => removeFrame(i)}
                                            className="absolute top-1 right-1 bg-black/70 p-0.5 opacity-0 group-hover:opacity-100 focus:opacity-100"
                                        >
                                            <X className="w-3 h-3" />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}

                        <Button className="w-full" onClick={read} disabled={reading || !frames.length}>
                            {reading ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <ScanText className="w-4 h-4 mr-2" />}
                            {reading ? "Reading…" : `Read ${frames.length || ""} image${frames.length === 1 ? "" : "s"}`}
                        </Button>
                    </CardContent>
                </Card>

                {result && status && (
                    <Card className="rounded-none">
                        <CardContent className="pt-6 space-y-4">
                            <div className={`border p-4 flex items-start gap-3 ${status.style}`}>
                                <StatusIcon className="w-6 h-6 shrink-0 mt-0.5" />
                                <div className="min-w-0">
                                    <p className="text-xs uppercase tracking-wider font-semibold">{status.label}</p>
                                    <p className="text-3xl font-mono font-bold text-foreground break-all">
                                        {result.reading?.text || "—"}
                                    </p>
                                    <p className="text-sm text-foreground/80 mt-1">{status.text}</p>
                                    {result.review_id && (
                                        <p className="text-xs mt-1">Saved to the &quot;To check&quot; list for a person to confirm.</p>
                                    )}
                                    {result.matched_expected && (
                                        <p className="text-xs mt-1">Matched expected entry: <span className="font-mono">{result.matched_expected}</span></p>
                                    )}
                                </div>
                            </div>

                            <div className="flex flex-wrap gap-2 text-xs">
                                <Badge variant="outline">Confidence {(result.reading?.confidence ?? 0).toFixed(2)}</Badge>
                                <Badge variant="outline">Threshold {Number(result.threshold).toFixed(2)}</Badge>
                                <Badge variant="outline">
                                    {result.reading?.votes ?? 0} of {result.reading?.frames ?? 0} captures agree
                                </Badge>
                                {result.needs_verification && (
                                    <Badge className="bg-amber-500/15 text-amber-300 border border-amber-500/30">Needs a person to check</Badge>
                                )}
                            </div>

                            <div>
                                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Each capture</p>
                                <div className="divide-y divide-border border border-border">
                                    {result.frames?.map((frame, i) => {
                                        const best = frame.regions?.[0];
                                        return (
                                            <div key={i} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                                                <span className="truncate text-muted-foreground">{frame.image_name || `Capture ${i + 1}`}</span>
                                                {best ? (
                                                    <span className="font-mono">
                                                        {best.text || "(nothing read)"}{" "}
                                                        <span className="text-muted-foreground">{(best.confidence ?? 0).toFixed(2)}</span>
                                                    </span>
                                                ) : (
                                                    <span className="text-amber-400 text-xs">No marking found</span>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        </CardContent>
                    </Card>
                )}
            </div>
        </div>
    );
}
