"use client";

import WorkspaceImage from "@/components/WorkspaceImage";
import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Layers, RefreshCw, Eye, Download, ShieldCheck, AlertTriangle, XCircle, CheckCircle2, Loader2 } from "lucide-react";
import { toast } from 'sonner';
import { API_BASE_URL, API_ENDPOINTS } from "@/lib/config";
import { useAuth } from "@/context/AuthContext";
import { useConfirm } from "@/components/ui/confirm-dialog";

export default function ProjectGenerate({ dataset, stats, onGenerate, onSplit }) {
    const confirm = useConfirm();
    const { token } = useAuth();
    const [augmentations, setAugmentations] = useState({
        flipHorizontal: false,
        flipVertical: false,
        rotate: false,
        blur: false,
        grayscale: false
    });
    // "detect" freezes box labels, "segment" freezes polygon labels. The
    // choice is fixed at freeze time because it decides what the label files
    // on disk contain, and a version is immutable once written.
    const [task, setTask] = useState("detect");
    const [generating, setGenerating] = useState(false);
    const [previewLoading, setPreviewLoading] = useState(false);
    const [previewData, setPreviewData] = useState(null);
    const [exportFormat, setExportFormat] = useState("yolo");
    const [qualityCheck, setQualityCheck] = useState(null);
    const [qualityLoading, setQualityLoading] = useState(false);

    const [splitRatios, setSplitRatios] = useState({ train: 70, val: 20, test: 10 });
    const [isSplitting, setIsSplitting] = useState(false);

    const fetchQualityCheck = useCallback(async () => {
        setQualityLoading(true);
        try {
            const res = await fetch(API_ENDPOINTS.TRAINING.PREFLIGHT(dataset.id), {
                headers: { "Authorization": `Bearer ${token}` }
            });
            if (res.ok) setQualityCheck(await res.json());
        } catch(e) { /* non-critical */ }
        finally { setQualityLoading(false); }
    }, [dataset?.id, token]);

    const hasImages = stats?.total_images > 0;
    useEffect(() => {
        if (dataset?.id && hasImages) fetchQualityCheck();
    }, [dataset?.id, hasImages, fetchQualityCheck]);

    // Manual and automatic previews share a single cancellable request.
    const [previewRequest, setPreviewRequest] = useState(null);
    useEffect(() => {
        const manual = previewRequest?.options === augmentations;
        setPreviewData(null);
        if (!dataset?.id || !token || !hasImages || (!manual && !Object.values(augmentations).some(Boolean))) {
            setPreviewLoading(false);
            return;
        }

        const controller = new AbortController();
        setPreviewLoading(true);
        const timer = setTimeout(async () => {
            try {
                const response = await fetch(API_ENDPOINTS.TRAINING.PREVIEW_AUGMENTATION, {
                    method: "POST",
                    signal: controller.signal,
                    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                    body: JSON.stringify({ dataset_id: dataset.id, preprocessing: {}, augmentations })
                });
                const data = await response.json();
                if (!response.ok || !data.original?.base64 || !data.augmented?.base64) {
                    throw new Error(typeof data.detail === "string" ? data.detail : "Preview unavailable");
                }
                if (!controller.signal.aborted) setPreviewData(data);
            } catch (error) {
                if (!controller.signal.aborted) toast.error("Preview failed. " + error.message);
            } finally {
                if (!controller.signal.aborted) setPreviewLoading(false);
            }
        }, manual ? 0 : 500);

        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [augmentations, dataset?.id, token, previewRequest, hasImages]);

    const handleSplit = async () => {
        const total = splitRatios.train + splitRatios.val + splitRatios.test;
        if (Object.values(splitRatios).some(value => value < 0 || value > 100)) {
            return toast.error("Each split must be between 0% and 100%.");
        }
        if (total !== 100) {
            return toast.error("Split percentages must sum up to exactly 100%");
        }

        setIsSplitting(true);
        try {
            const response = await fetch(`${API_BASE_URL}/api/annotations/datasets/${dataset.id}/split`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${token}`
                },
                body: JSON.stringify({
                    train: splitRatios.train / 100,
                    val: splitRatios.val / 100,
                    test: splitRatios.test / 100
                })
            });
            const data = await response.json();
            if (response.ok) {
                toast.success(data.message);
                onSplit();
                fetchQualityCheck();
            } else {
                toast.error(data.detail || "Failed to split dataset");
            }
        } catch (e) {
            toast.error("Error: " + e.message);
        } finally {
            setIsSplitting(false);
        }
    };

    const handleGenerate = async () => {
        if (!stats || stats.total_images === 0) {
            toast.error("QA Error: Dataset is empty. Please upload some images first.");
            return;
        }

        if (stats.annotated_images < stats.total_images) {
            const missing = stats.total_images - stats.annotated_images;
            toast.error(`QA Error: ${missing} images are still missing annotations. Please completely annotate the dataset before generating a version.`);
            return;
        }

        if (qualityCheck?.blockers?.length > 0) {
            toast.error(`Quality gate: ${qualityCheck.blockers[0].message}`);
            return;
        }

        if (!(await confirm({
          title: "Generate dataset version",
          description: task === "segment"
            ? "This freezes an immutable snapshot with polygon labels, trainable only by a segmentation model."
            : "This creates an immutable snapshot of the dataset as it stands now.",
          confirmLabel: "Generate",
          variant: "default",
        }))) return;

        setGenerating(true);
        try {
            const response = await fetch(API_ENDPOINTS.TRAINING.VERSIONS_GENERATE, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${token}`
                },
                body: JSON.stringify({
                    dataset_id: dataset.id,
                    name: `Version ${new Date().toLocaleDateString()}`,
                    preprocessing: {},
                    augmentations: augmentations,
                    task: task
                })
            });

            if (response.ok) {
                toast.success("Version generated successfully! Head to Train tab.");
                if (onGenerate) onGenerate();
            } else {
                // The server explains a refused segment version ("no polygon
                // annotations"), which is the whole content of the error.
                const err = await response.json().catch(() => ({}));
                toast.error(err.detail || "Failed to generate version");
            }
        } catch (e) {
            toast.error("Error: " + e.message);
        } finally {
            setGenerating(false);
        }
    };

    const handleDownloadFormat = async () => {
        try {
            const url = API_ENDPOINTS.DATASETS.DOWNLOAD_FORMAT(dataset.id, exportFormat);
            const res = await fetch(url, {
                headers: { "Authorization": `Bearer ${token}` }
            });
            if (!res.ok) {
                toast.error("Download failed: " + (await res.text()));
                return;
            }
            const blob = await res.blob();
            const link = document.createElement("a");
            link.href = URL.createObjectURL(blob);
            link.download = `${dataset.name || "dataset"}_${exportFormat}.zip`;
            link.click();
            URL.revokeObjectURL(link.href);
        } catch (e) {
            toast.error("Download error: " + e.message);
        }
    };

    const exportFormats = [
        { value: "yolo", label: "YOLO", desc: "Ultralytics format" },
        { value: "coco", label: "COCO JSON", desc: "MS COCO format" },
        { value: "voc", label: "Pascal VOC", desc: "XML annotations" },
        { value: "csv", label: "CSV", desc: "Spreadsheet format" },
        { value: "createml", label: "CreateML", desc: "Apple CoreML" },
    ];

    return (
        <div className="h-full flex flex-col gap-6">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                <div>
                    <h2 className="text-xl font-semibold">Generate Version</h2>
                    <p className="text-muted-foreground text-sm">Apply augmentations, preview, and freeze your dataset for training.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <Button variant="outline" onClick={() => setPreviewRequest({ options: augmentations })} disabled={previewLoading || !stats?.total_images}>
                        {previewLoading ? <RefreshCw className="mr-2 animate-spin w-4 h-4" /> : <Eye className="mr-2 w-4 h-4" />}
                        Preview
                    </Button>
                    <Button onClick={handleGenerate} disabled={generating || isSplitting || qualityLoading || !stats?.total_images || (qualityCheck?.blockers?.length > 0)}>
                        {generating ? <RefreshCw className="mr-2 animate-spin w-4 h-4" /> : <Layers className="mr-2 w-4 h-4" />}
                        {generating ? "Generating..." : "Generate Version"}
                    </Button>
                </div>
            </div>

            {!stats?.total_images && <p role="status" className="rounded-md bg-accent p-4 text-sm text-accent-foreground">Upload and label images before previewing or generating a version.</p>}
            {/* Dataset Quality Gate */}
            {qualityLoading && (
                <div className="p-3 rounded-lg border border-border bg-muted/30 flex items-center gap-2 text-sm text-muted-foreground">
                    <RefreshCw className="w-4 h-4 animate-spin" /> Checking dataset quality...
                </div>
            )}
            {hasImages && Number.isFinite(qualityCheck?.quality_score) && !qualityLoading && (
                <div className="space-y-2">
                    <div className={`p-3 rounded-lg border flex items-center justify-between ${
                        qualityCheck.quality_score >= 70 ? 'border-emerald-500/30 bg-emerald-500/5' :
                        qualityCheck.quality_score >= 40 ? 'border-amber-500/30 bg-amber-500/5' :
                        'border-red-500/30 bg-red-500/5'
                    }`}>
                        <div className="flex items-center gap-2">
                            <ShieldCheck className={`w-4 h-4 ${
                                qualityCheck.quality_score >= 70 ? 'text-emerald-700' :
                                qualityCheck.quality_score >= 40 ? 'text-amber-700' : 'text-red-700'
                            }`} />
                            <span className="text-sm font-medium">Dataset Quality Score</span>
                        </div>
                        <Badge variant={qualityCheck.quality_score >= 70 ? "default" : "destructive"}>
                            {qualityCheck.quality_score}/100
                        </Badge>
                    </div>
                    {qualityCheck.blockers?.map((b, i) => (
                        <div key={i} className="p-3 rounded-lg border border-red-500/40 bg-red-500/10 flex items-start gap-2">
                            <XCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                            <div className="text-sm">
                                <span className="font-medium text-red-700">Blocker: </span>{b.message}
                                <p className="text-muted-foreground text-xs mt-1">{b.suggestion}</p>
                            </div>
                        </div>
                    ))}
                    {qualityCheck.warnings?.map((w, i) => (
                        <div key={i} className="p-3 rounded-lg border border-amber-500/30 bg-amber-500/5 flex items-start gap-2">
                            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                            <div className="text-sm">
                                <span className="font-medium text-amber-700">Warning: </span>{w.message}
                                <p className="text-muted-foreground text-xs mt-1">{w.suggestion}</p>
                            </div>
                        </div>
                    ))}
                    {qualityCheck.can_train && qualityCheck.blockers?.length === 0 && qualityCheck.warnings?.length === 0 && (
                        <div className="p-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 flex items-center gap-2 text-sm">
                            <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                            <span className="text-emerald-700 font-medium">Dataset ready — all quality checks passed.</span>
                        </div>
                    )}
                </div>
            )}

            {/* Dataset Split */}
            <Card>
                <CardHeader>
                    <CardTitle>Dataset Split</CardTitle>
                    <CardDescription>Re-balance your dataset into Train, Val, and Test sets using stratified sampling to preserve class distribution.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-6">
                    <div className="grid grid-cols-3 gap-4 mb-2">
                        <div className="space-y-2">
                            <Label htmlFor="split-train">Train (%)</Label>
                            <input 
                                type="number" 
                                min="0" max="100" 
                                id="split-train" value={splitRatios.train}
                                onChange={(e) => setSplitRatios(s => ({ ...s, train: parseInt(e.target.value) || 0 }))}
                                className="flex h-9 w-full rounded-lg border border-input bg-transparent px-3 py-1 text-sm shadow-none transition-colors"
                            />
                        </div>
                        <div className="space-y-2">
                            <Label htmlFor="split-val">Valid (%)</Label>
                            <input 
                                type="number" 
                                min="0" max="100" 
                                id="split-val" value={splitRatios.val}
                                onChange={(e) => setSplitRatios(s => ({ ...s, val: parseInt(e.target.value) || 0 }))}
                                className="flex h-9 w-full rounded-lg border border-input bg-transparent px-3 py-1 text-sm shadow-none transition-colors"
                            />
                        </div>
                        <div className="space-y-2">
                            <Label htmlFor="split-test">Test (%)</Label>
                            <input 
                                type="number" 
                                min="0" max="100" 
                                id="split-test" value={splitRatios.test}
                                onChange={(e) => setSplitRatios(s => ({ ...s, test: parseInt(e.target.value) || 0 }))}
                                className="flex h-9 w-full rounded-lg border border-input bg-transparent px-3 py-1 text-sm shadow-none transition-colors"
                            />
                        </div>
                    </div>

                    <div className="flex h-4 w-full rounded-lg overflow-hidden bg-muted">
                        <div className="bg-primary transition-all" style={{ width: `${splitRatios.train}%` }} title={`Train: ${splitRatios.train}%`} />
                        <div className="bg-teal-600 transition-all" style={{ width: `${splitRatios.val}%` }} title={`Val: ${splitRatios.val}%`} />
                        <div className="bg-amber-500 transition-all" style={{ width: `${splitRatios.test}%` }} title={`Test: ${splitRatios.test}%`} />
                    </div>
                    
                    <div className="flex flex-wrap gap-2 items-center justify-between text-sm">
                        <div className="flex flex-wrap gap-3">
                            <div className="flex items-center gap-2"><div className="w-3 h-3 rounded-lg bg-primary"/>Train ({stats?.split_counts?.train || 0})</div>
                            <div className="flex items-center gap-2"><div className="w-3 h-3 rounded-lg bg-teal-600"/>Val ({stats?.split_counts?.val || 0})</div>
                            <div className="flex items-center gap-2"><div className="w-3 h-3 rounded-lg bg-amber-500"/>Test ({stats?.split_counts?.test || 0})</div>
                        </div>
                        <div className="font-mono text-muted-foreground">Sum: {splitRatios.train + splitRatios.val + splitRatios.test}%</div>
                    </div>

                    <Button onClick={handleSplit} disabled={isSplitting || !hasImages || generating} className="w-full">
                        {isSplitting ? <RefreshCw className="mr-2 animate-spin w-4 h-4" /> : <Layers className="mr-2 w-4 h-4" />}
                        Re-balance Splits
                    </Button>
                </CardContent>
            </Card>



            <div className="grid md:grid-cols-2 gap-6">
                {/* Pre-processing */}
                <Card>
                    <CardHeader>
                        <CardTitle>Preprocessing</CardTitle>
                        <CardDescription>Applied to all images</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                        <div className="flex items-center justify-between">
                            <Label>Au</Label>
                            <Badge variant="secondary">Applied</Badge>
                        </div>
                        <div className="flex items-center justify-between">
                            <Label>Resize</Label>
                            <Badge variant="outline">640x640 (Stretch)</Badge>
                        </div>
                    </CardContent>
                </Card>

                {/* Task */}
                <Card>
                    <CardHeader>
                        <CardTitle>Task</CardTitle>
                        <CardDescription>What the labels in this version describe</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3">
                        {[
                            {
                                id: "detect",
                                label: "Object detection",
                                desc: "A box per object. Every annotation becomes one.",
                            },
                            {
                                id: "segment",
                                label: "Instance segmentation",
                                desc: "A mask per object, from your polygons. Boxes come through as rectangles.",
                            },
                            {
                                id: "ocr",
                                label: "Text recognition (OCR)",
                                desc: "Box labels plus a crop of every box with text, for reading what is written (e.g. heat numbers).",
                            },
                        ].map(option => (
                            <button
                                key={option.id}
                                type="button"
                                onClick={() => setTask(option.id)}
                                aria-pressed={task === option.id}
                                className={`w-full text-left p-3 border transition-colors ${
                                    task === option.id
                                        ? "border-primary bg-primary/10"
                                        : "border-border hover:border-primary/50"
                                }`}
                            >
                                <div className="flex items-center justify-between gap-2">
                                    <span className="font-medium text-sm">{option.label}</span>
                                    {task === option.id && (
                                        <Badge variant="secondary" className="shrink-0">Selected</Badge>
                                    )}
                                </div>
                                <p className="text-xs text-muted-foreground mt-1">{option.desc}</p>
                            </button>
                        ))}
                        {task === "ocr" && (
                            <p className="text-xs text-amber-700">
                                Needs boxes with their text typed in the annotator. Flips are
                                never applied, since a mirrored number is a different number.
                                Train a detector and a recognizer on the same version.
                            </p>
                        )}
                        {task === "segment" && (
                            <p className="text-xs text-amber-700">
                                Needs polygon annotations — a dataset with only boxes is refused,
                                because its masks would all be rectangles.
                            </p>
                        )}
                    </CardContent>
                </Card>

                {/* Augmentations */}
                <Card>
                    <CardHeader>
                        <CardTitle>Augmentations</CardTitle>
                        <CardDescription>Creates new training examples</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-5">
                        <div className="flex items-center justify-between">
                            <div className="space-y-0.5">
                                <Label>Horizontal Flip</Label>
                                <p className="text-xs text-muted-foreground">Randomly flip images horizontally</p>
                            </div>
                            <Switch
                                checked={augmentations.flipHorizontal}
                                onCheckedChange={c => setAugmentations({ ...augmentations, flipHorizontal: c })}
                            />
                        </div>
                        <div className="flex items-center justify-between">
                            <div className="space-y-0.5">
                                <Label>Vertical Flip</Label>
                                <p className="text-xs text-muted-foreground">Randomly flip images vertically</p>
                            </div>
                            <Switch
                                checked={augmentations.flipVertical}
                                onCheckedChange={c => setAugmentations({ ...augmentations, flipVertical: c })}
                            />
                        </div>
                        <div className="flex items-center justify-between">
                            <div className="space-y-0.5">
                                <Label>Rotation</Label>
                                <p className="text-xs text-muted-foreground">Random rotation ±15°</p>
                            </div>
                            <Switch
                                checked={augmentations.rotate}
                                onCheckedChange={c => setAugmentations({ ...augmentations, rotate: c })}
                            />
                        </div>
                        <div className="flex items-center justify-between">
                            <div className="space-y-0.5">
                                <Label>Blur</Label>
                                <p className="text-xs text-muted-foreground">Apply gaussian blur</p>
                            </div>
                            <Switch
                                checked={augmentations.blur}
                                onCheckedChange={c => setAugmentations({ ...augmentations, blur: c })}
                            />
                        </div>
                        <div className="flex items-center justify-between">
                            <div className="space-y-0.5">
                                <Label>Grayscale</Label>
                                <p className="text-xs text-muted-foreground">Convert to black and white</p>
                            </div>
                            <Switch
                                checked={augmentations.grayscale}
                                onCheckedChange={c => setAugmentations({ ...augmentations, grayscale: c })}
                            />
                        </div>
                    </CardContent>
                </Card>
            </div>

            {/* Augmentation Preview */}
            {(previewData || previewLoading) && (
                <Card>
                    <CardHeader>
                        <CardTitle className="flex justify-between items-center">
                            Augmentation Preview
                            {previewLoading && <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />}
                        </CardTitle>
                        <CardDescription>
                            {previewData ? `Random sample: ${previewData.original?.filename}` : "Generating preview..."}
                        </CardDescription>
                    </CardHeader>
                    {previewData && (
                        <CardContent>
                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <p className="text-sm font-medium mb-2 text-center">Original</p>
                                    <div className="rounded-lg overflow-hidden border border-border bg-muted">
                                        <WorkspaceImage
                                            src={`data:image/jpeg;base64,${previewData.original.base64}`}
                                            alt="Original"
                                            className="w-full h-auto"
                                        />
                                    </div>
                                    <p className="text-xs text-muted-foreground text-center mt-1">
                                        {previewData.original.width}×{previewData.original.height}
                                    </p>
                                </div>
                                <div>
                                    <p className="text-sm font-medium mb-2 text-center">Augmented</p>
                                    <div className="rounded-lg overflow-hidden border border-primary/50 bg-muted">
                                        <WorkspaceImage
                                            src={`data:image/jpeg;base64,${previewData.augmented.base64}`}
                                            alt="Augmented"
                                            className="w-full h-auto"
                                        />
                                    </div>
                                    <p className="text-xs text-muted-foreground text-center mt-1">
                                        {previewData.augmented.width}×{previewData.augmented.height}
                                    </p>
                                </div>
                            </div>
                        </CardContent>
                    )}
                </Card>
            )}

            {/* Export Format Selection */}
            <Card>
                <CardHeader>
                    <CardTitle>Export Format</CardTitle>
                    <CardDescription>Download annotations in different formats</CardDescription>
                </CardHeader>
                <CardContent>
                    <div className="flex flex-wrap gap-2 mb-4">
                        {exportFormats.map(fmt => (
                            <button
                                key={fmt.value}
                                onClick={() => setExportFormat(fmt.value)}
                                className={`px-3 py-2 rounded-lg border text-sm transition-all ${exportFormat === fmt.value
                                        ? "border-primary bg-primary/10 text-primary"
                                        : "border-border hover:border-primary/50"
                                    }`}
                            >
                                <span className="font-medium">{fmt.label}</span>
                                <span className="text-xs text-muted-foreground ml-1">({fmt.desc})</span>
                            </button>
                        ))}
                    </div>
                    <Button variant="outline" onClick={handleDownloadFormat}>
                        <Download className="mr-2 w-4 h-4" />
                        Download as {exportFormats.find(f => f.value === exportFormat)?.label}
                    </Button>
                </CardContent>
            </Card>

            <Card className="bg-muted/30 border-dashed">
                <CardContent className="p-6 text-center">
                    <h3 className="font-semibold mb-2">Estimated Version Size</h3>
                    <p className="text-muted-foreground">
                        {stats?.train_images || 0} → ~{Math.round((stats?.train_images || 0) * (1 + Object.values(augmentations).filter(Boolean).length * 0.5))} augmented images
                    </p>
                </CardContent>
            </Card>
        </div>
    );
}
