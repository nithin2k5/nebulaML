"use client";

import WorkspaceImage from "@/components/WorkspaceImage";
import { useState, useEffect, useCallback } from "react";
import QualityCheck from "@/components/project/QualityCheck";
import { Input } from "@/components/ui/input";
import { Choice, PageHeader, Section } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ArrowRight, Download } from "lucide-react";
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
            toast.error("This project has no images yet. Upload some first.");
            return;
        }

        if (stats.annotated_images < stats.total_images) {
            const missing = stats.total_images - stats.annotated_images;
            toast.error(`${missing} ${missing === 1 ? "image still needs" : "images still need"} labels. Finish labeling before you generate a version.`);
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
                toast.success("Version generated. You can train on it now.");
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
        { value: "yolo", label: "YOLO", desc: "One text file per image, for Ultralytics models" },
        { value: "coco", label: "COCO JSON", desc: "One JSON file for the whole dataset" },
        { value: "voc", label: "Pascal VOC", desc: "One XML file per image" },
        { value: "csv", label: "CSV", desc: "A table you can open in a spreadsheet" },
        { value: "createml", label: "CreateML", desc: "JSON for Apple’s CreateML" },
    ];

    const splits = [["train", "Train", "#2254ed"], ["val", "Validation", "#8fb0ff"], ["test", "Test", "#0a1743"]];
    const splitTotal = splitRatios.train + splitRatios.val + splitRatios.test;
    const blocked = generating || isSplitting || qualityLoading || !stats?.total_images || (qualityCheck?.blockers?.length > 0);

    return (
        <div className="pb-10">
            <PageHeader title="Generate a version" actions={<>
                <Button variant="outline" onClick={() => setPreviewRequest({ options: augmentations })} disabled={previewLoading || !stats?.total_images}>
                    {previewLoading ? "Loading preview…" : "Preview"}
                </Button>
                <Button onClick={handleGenerate} disabled={blocked}>{generating ? "Generating…" : "Generate version"} <ArrowRight /></Button>
            </>}>Freeze your images and labels as they are now, so a training run can always be traced back to its data.</PageHeader>

            {!stats?.total_images && <p role="status" className="mb-8 border-y border-input py-5 text-[17px]">Upload and label images before previewing or generating a version.</p>}
            {qualityLoading && <p role="status" className="mb-8 border-y border-input py-5 text-muted-foreground">Checking dataset quality…</p>}
            {hasImages && Number.isFinite(qualityCheck?.quality_score) && !qualityLoading && (
                <div className="mb-10"><QualityCheck result={qualityCheck} passed="Every quality check passed" /></div>
            )}

            <Section title="Split" summary="Decide how many images teach the model, tune it and test it. Classes are spread evenly across the three.">
                <div className="flex h-3 w-full gap-0.5" aria-hidden="true">
                    {splits.map(([key, , color]) => <div key={key} style={{ width: `${splitRatios[key]}%`, background: color }} />)}
                </div>
                <div className="mt-5 grid gap-5 sm:grid-cols-3">
                    {splits.map(([key, label, color]) => (
                        <div key={key}>
                            <Label htmlFor={"split-" + key} className="flex items-center gap-2"><span aria-hidden="true" className="h-2.5 w-2.5" style={{ background: color }} />{label} (%)</Label>
                            <Input id={"split-" + key} type="number" min="0" max="100" className="mt-2" value={splitRatios[key]}
                                onChange={(e) => setSplitRatios(current => ({ ...current, [key]: parseInt(e.target.value) || 0 }))} />
                            <p className="mt-2 text-sm tabular-nums text-muted-foreground">Now {(stats?.split_counts?.[key] || 0).toLocaleString()} images</p>
                        </div>
                    ))}
                </div>
                <div className="mt-6 flex flex-wrap items-center gap-4">
                    <Button variant="outline" onClick={handleSplit} disabled={isSplitting || !hasImages || generating}>{isSplitting ? "Splitting…" : "Apply split"}</Button>
                    {splitTotal !== 100 && <p role="status" className="text-sm text-destructive">These add up to {splitTotal}%. They need to total 100%.</p>}
                </div>
            </Section>

            <Section title="Task" summary="What the labels in this version describe. It can’t change after the version is frozen.">
                <div className="border-t">
                    {[
                        ["detect", "Object detection", "A box per object. Every annotation becomes one."],
                        ["segment", "Instance segmentation", "A mask per object, from your polygons. Boxes come through as rectangles."],
                        ["ocr", "Text recognition (OCR)", "Box labels plus a crop of every box with text, for reading what is written, such as heat numbers."],
                    ].map(([id, label, desc]) => <Choice key={id} selected={task === id} title={label} onClick={() => setTask(id)}>{desc}</Choice>)}
                </div>
                {task === "ocr" && (
                    <p className="mt-4 text-[15px] leading-relaxed text-amber-700">
                        Needs boxes with their text typed in the annotator. Flips are
                        never applied, since a mirrored number is a different number.
                        Train a detector and a recognizer on the same version.
                    </p>
                )}
                {task === "segment" && (
                    <p className="mt-4 text-[15px] leading-relaxed text-amber-700">
                        Needs polygon annotations. A dataset with only boxes is refused,
                        because its masks would all be rectangles.
                    </p>
                )}
            </Section>

            <Section title="Augmentations" summary={<>
                <p>Each change you turn on is applied to about half the training images as they are frozen. Validation and test images are never changed, so scores reflect real photos. The number of images stays the same.</p>
                <p className="mt-3">Photos are turned upright using their camera data and kept at full size. They are resized during training.</p>
            </>}>
                <div className="border-t">
                    {[
                        ["flipHorizontal", "Horizontal flip", "Mirrors images left to right"],
                        ["flipVertical", "Vertical flip", "Mirrors images top to bottom"],
                        ["rotate", "Rotation", "Turns images by up to 15° either way"],
                        ["blur", "Blur", "Softens images slightly"],
                        ["grayscale", "Grayscale", "Removes color"],
                    ].map(([key, label, desc]) => (
                        <div key={key} className="flex items-center justify-between gap-6 border-b py-4">
                            <Label htmlFor={"augment-" + key} className="flex-1 cursor-pointer text-base font-medium leading-snug">
                                {label}<span className="mt-0.5 block text-[15px] font-normal text-muted-foreground">{desc}</span>
                            </Label>
                            <Switch id={"augment-" + key} checked={augmentations[key]} onCheckedChange={c => setAugmentations({ ...augmentations, [key]: c })} />
                        </div>
                    ))}
                </div>
                {(previewData || previewLoading) && (
                    <div className="mt-8" aria-live="polite">
                        <p className="mb-4 text-[15px] text-muted-foreground">{previewData ? `Sample: ${previewData.original?.filename}` : "Making a preview…"}</p>
                        {previewData && <div className="grid gap-5 sm:grid-cols-2">
                            {[["Original", previewData.original], ["Augmented", previewData.augmented]].map(([label, image]) => (
                                <figure key={label}>
                                    <WorkspaceImage src={`data:image/jpeg;base64,${image.base64}`} alt={label} className="h-auto w-full rounded" />
                                    <figcaption className="mt-2 flex justify-between text-sm"><span className="font-medium">{label}</span><span className="tabular-nums text-muted-foreground">{image.width} × {image.height}</span></figcaption>
                                </figure>
                            ))}
                        </div>}
                    </div>
                )}
            </Section>

            <Section title="Download labels" summary="Take the annotations with you in the format your tools expect.">
                <div className="border-t">
                    {exportFormats.map(fmt => <Choice key={fmt.value} selected={exportFormat === fmt.value} title={fmt.label} onClick={() => setExportFormat(fmt.value)}>{fmt.desc}</Choice>)}
                </div>
                <Button className="mt-6" variant="outline" onClick={handleDownloadFormat}>
                    <Download /> Download as {exportFormats.find(f => f.value === exportFormat)?.label}
                </Button>
            </Section>
        </div>
    );
}
