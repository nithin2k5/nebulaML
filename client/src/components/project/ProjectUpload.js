"use client";

import { useState, useCallback } from "react";
import { buttonVariants } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page";
import { Progress } from "@/components/ui/progress";
import { Slider } from "@/components/ui/slider";
import { ArrowUp } from "lucide-react";
import { API_ENDPOINTS } from "@/lib/config";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from 'sonner';
import { toastError } from "@/lib/plans";
import { useAuth } from "@/context/AuthContext";

export default function ProjectUpload({ dataset, onUploadComplete, onNavigate }) {
    const { token } = useAuth();
    const [isDragging, setIsDragging] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [frameInterval, setFrameInterval] = useState(30);
    const [percent, setPercent] = useState(null);
    const [failures, setFailures] = useState([]);
    const [uploadProgress, setUploadProgress] = useState("");
    const [importFormat, setImportFormat] = useState("yolo");

    const videoExtensions = [".mp4", ".mov", ".avi", ".mkv", ".webm"];
    const imageTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/bmp', 'image/webp'];

    const isVideoFile = (file) => {
        const ext = file.name.toLowerCase().slice(file.name.lastIndexOf('.'));
        return videoExtensions.includes(ext) || file.type.startsWith('video/');
    };

    const handleDragOver = useCallback((e) => {
        e.preventDefault();
        setIsDragging(true);
    }, []);

    const handleDragLeave = useCallback((e) => {
        e.preventDefault();
        setIsDragging(false);
    }, []);

    const handleDrop = async (e, isImport = false) => {
        e.preventDefault();
        setIsDragging(false);
        if (uploading) return;
        const files = Array.from(e.dataTransfer.files);
        if (files.length > 0) {
            if (isImport) await handleImportZip(files[0]);
            else await handleFiles(files);
        }
    };

    const handleFiles = async (files) => {
        if (uploading) return;
        setFailures([]);
        const videos = files.filter(isVideoFile);
        const images = files.filter(f => !isVideoFile(f));

        // Upload images normally
        if (images.length > 0) {
            const validImages = images.filter(f => imageTypes.includes(f.type) && f.size <= 50 * 1024 * 1024);
            const rejected = images.filter(f => !imageTypes.includes(f.type) || f.size > 50 * 1024 * 1024);
            setFailures(rejected.map(file => file.name + (file.size > 50 * 1024 * 1024 ? " exceeds 50 MB" : " has an unsupported format")));
            if (validImages.length > 0) await uploadImages(validImages);
            if (validImages.length < images.length) {
                toast.warning(`${images.length - validImages.length} file${images.length - validImages.length === 1 ? "" : "s"} skipped`);
            }
        }

        // Extract frames from videos
        for (const video of videos) {
            await extractFrames(video);
        }
    };

    const uploadImages = async (files) => {
        setUploading(true);
        let uploaded = 0;
        let offset = 0;
        setPercent(0);
        try {
            while (offset < files.length) {
                const formData = new FormData();
                let bytes = 0;
                let end = offset;
                while (end < files.length && end - offset < 50 && bytes + files[end].size <= 50 * 1024 * 1024) {
                    bytes += files[end].size;
                    formData.append("files", files[end++]);
                }
                setUploadProgress("Uploading images " + (offset + 1) + "–" + end + " of " + files.length);
                const response = await fetch(API_ENDPOINTS.DATASETS.UPLOAD(dataset.id), {
                    method: "POST",
                    headers: { Authorization: "Bearer " + token },
                    body: formData,
                });
                const data = await response.json();
                if (!response.ok || (!data.success && !data.errors?.length)) throw Object.assign(new Error(data.detail || "Upload failed"), { status: response.status });
                uploaded += data.uploaded;
                if (data.errors?.length) setFailures(prev => [...prev, ...data.errors]);
                offset = end;
                setPercent(Math.round(100 * end / files.length));
            }
        } catch (error) {
            setFailures(prev => [...prev, "Stopped at " + files[offset].name + ". " + error.message]);
            if (error.status === 402) toastError(402, error.message);
            else toast.error("Upload interrupted. Check the file list before retrying.");
        } finally {
            if (uploaded) {
                toast.success("Uploaded " + uploaded + " images", {
                    action: onNavigate ? { label: "View images", onClick: () => onNavigate("images") } : undefined,
                });
                onUploadComplete?.();
            }
            setUploading(false);
            setUploadProgress("");
            setPercent(null);
        }
    };

    const extractFrames = async (videoFile) => {
        setUploading(true);
        setUploadProgress(`Extracting frames from ${videoFile.name}...`);

        const formData = new FormData();
        formData.append("file", videoFile);
        formData.append("dataset_id", dataset.id);
        formData.append("frame_interval", frameInterval.toString());
        formData.append("max_frames", "500");

        try {
            const response = await fetch(API_ENDPOINTS.VIDEO.EXTRACT_FRAMES, {
                method: "POST",
                headers: { "Authorization": `Bearer ${token}` },
                body: formData,
            });

            const data = await response.json();

            if (data.success) {
                const info = data.video_info;
                toast.success(
                    `Extracted ${data.extraction.frames_extracted} frames from ${info.filename} ` +
                    `(${info.duration_seconds}s @ ${info.fps}fps)`,
                    {
                        action: onNavigate ? {
                            label: "Check Health",
                            onClick: () => onNavigate("health"),
                        } : undefined,
                        duration: 6000,
                    }
                );
                if (onUploadComplete) onUploadComplete();
            } else {
                toastError(response.status, data.detail || "Frame extraction failed");
            }
        } catch (error) {
            toast.error("Video extraction error: " + error.message);
        } finally {
            setUploading(false);
            setUploadProgress("");
        }
    };

    const handleImportZip = async (file) => {
        if (!file.name.toLowerCase().endsWith(".zip")) {
            toast.error("Please upload a .zip file containing your dataset.");
            return;
        }

        setUploading(true);
        setUploadProgress(`Importing ${importFormat.toUpperCase()} dataset...`);
        
        const formData = new FormData();
        formData.append("file", file);
        formData.append("format_type", importFormat);

        try {
            const response = await fetch(API_ENDPOINTS.DATASETS.IMPORT(dataset.id), {
                method: "POST",
                headers: { "Authorization": `Bearer ${token}` },
                body: formData,
            });

            const data = await response.json();

            if (response.ok && data.success) {
                toast.success(`Imported ${data.images_imported} image${data.images_imported === 1 ? "" : "s"} and ${data.annotations_imported} annotation${data.annotations_imported === 1 ? "" : "s"}`, {
                    action: onNavigate ? {
                        label: "View Data",
                        onClick: () => onNavigate("annotate"),
                    } : undefined,
                    duration: 6000,
                });
                if (onUploadComplete) onUploadComplete();
            } else {
                toastError(response.status, data.detail || "Import failed");
            }
        } catch (error) {
            toast.error("Import error: " + error.message);
        } finally {
            setUploading(false);
            setUploadProgress("");
        }
    };

    const dropzone = (isImport, title, hint, browse, input) => (
        <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={(e) => handleDrop(e, isImport)}
            className={"brackets flex min-h-[340px] flex-col items-start justify-end p-6 transition-colors sm:p-10 " + (isDragging ? "bg-accent" : "")}
        >
            <h3 className="text-[clamp(32px,4.6vw,64px)] font-semibold leading-[.96] tracking-[-.055em]">
                {uploading ? uploadProgress || "Processing…" : isDragging ? "Drop them here" : title}
            </h3>
            <p className="mt-4 max-w-[36em] text-[17px] leading-relaxed text-muted-foreground">{hint}</p>
            <label className={buttonVariants({ size: "lg" }) + " mt-7 cursor-pointer gap-6 focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2" + (uploading ? " pointer-events-none opacity-50" : "")}>
                {browse} <ArrowUp />
                {input}
            </label>
        </div>
    );

    return (
        <div>
            <PageHeader title="Upload data">Add photos, take frames from a video or bring in a dataset that already has labels.</PageHeader>
            {uploading && <div role="status" className="mb-8 border-y border-input py-4 text-[15px] font-medium">
                {uploadProgress}
                {percent !== null && <Progress aria-label="Files processed" className="mt-3" value={percent} />}
            </div>}
            {failures.length > 0 && <details open className="mb-8 border-y border-destructive/40 py-4 text-[15px]">
                <summary className="cursor-pointer font-medium text-destructive">Upload issues ({failures.length})</summary>
                <ul className="mt-3 max-h-48 space-y-1.5 overflow-auto">{failures.map((message, index) => <li key={index}>{message}</li>)}</ul>
            </details>}
            <Tabs defaultValue="upload">
                <TabsList>
                    <TabsTrigger value="upload">Images and video</TabsTrigger>
                    <TabsTrigger value="import">Import ZIP</TabsTrigger>
                </TabsList>
                <TabsContent value="upload">
                    {dropzone(false, "Drop your files", "JPG, PNG, GIF, BMP or WebP images up to 50 MB each. MP4, MOV, AVI, MKV and WebM videos become frames.", "Choose files",
                        <input
                            type="file"
                            multiple
                            className="sr-only"
                            accept={[...imageTypes, ...videoExtensions].join(",")}
                            onChange={(e) => { handleFiles(Array.from(e.target.files)); e.target.value = ""; }}
                            disabled={uploading}
                        />)}
                    <div className="mt-12 grid gap-x-14 gap-y-3 border-t border-input py-7 lg:grid-cols-2">
                        <div>
                            <h3 className="section-heading">Frames from video</h3>
                            <p className="mt-2 max-w-[34em] text-[15px] leading-relaxed text-muted-foreground">Frames close together look almost the same. A larger gap gives you more varied images to label.</p>
                        </div>
                        <div>
                            <p className="font-medium tabular-nums">Keep one of every {frameInterval} {frameInterval === 1 ? "frame" : "frames"}</p>
                            <Slider aria-label="Frame interval" min={1} max={120} step={1} value={[frameInterval]} onValueChange={([v]) => setFrameInterval(v)} />
                            <p className="text-[15px] tabular-nums text-muted-foreground">
                                At 30 fps, that keeps about {Number((30 / frameInterval).toFixed(2))} per second.
                            </p>
                        </div>
                    </div>
                </TabsContent>
                <TabsContent value="import">
                    {dropzone(true, "Drop a ZIP file", `Images and their ${importFormat.toUpperCase()} labels in one archive. Class names have to match this project’s classes.`, "Choose ZIP",
                        <input
                            type="file"
                            accept=".zip"
                            className="sr-only"
                            onChange={(e) => {
                                if (e.target.files.length > 0) handleImportZip(e.target.files[0]);
                                e.target.value = "";
                            }}
                            disabled={uploading}
                        />)}
                    <div className="mt-12 grid gap-x-14 gap-y-4 border-t border-input py-7 lg:grid-cols-2">
                        <h3 className="section-heading" id="import-format">Label format</h3>
                        <Select value={importFormat} onValueChange={setImportFormat}>
                            <SelectTrigger aria-labelledby="import-format"><SelectValue placeholder="Select format" /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value="yolo">YOLO (TXT files)</SelectItem>
                                <SelectItem value="coco">COCO (JSON file)</SelectItem>
                            </SelectContent>
                        </Select>
                    </div>
                </TabsContent>
            </Tabs>
        </div>
    );
}
