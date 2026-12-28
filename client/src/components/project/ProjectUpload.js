"use client";

import { useState } from "react";
import { PageHeader } from "@/components/ui/page";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import Dropzone, { FrameGap } from "@/components/project/Dropzone";
import { toast } from "sonner";
import { ACCEPT, addFrames, importArchive, sortFiles, uploadImages } from "@/lib/addFiles";
import { toastError } from "@/lib/plans";
import { useAuth } from "@/context/AuthContext";

const count = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

export default function ProjectUpload({ dataset, onUploadComplete, onNavigate }) {
    const { token } = useAuth();
    const [doing, setDoing] = useState("");
    const [gap, setGap] = useState(30);
    const [percent, setPercent] = useState(null);
    const [failures, setFailures] = useState([]);

    const report = (message, label, tab) => {
        toast.success(message, { action: onNavigate ? { label, onClick: () => onNavigate(tab) } : undefined, duration: 6000 });
        onUploadComplete?.();
    };

    const addMedia = async files => {
        const { images, videos, archives, problems } = sortFiles(files);
        problems.push(...archives.map(file => `${file.name} is a ZIP file. Add it under Import ZIP`));
        setFailures(problems);
        try {
            if (images.length) {
                const progress = done => { setDoing(`Uploading ${done.toLocaleString()} of ${count(images.length, "image")}`); setPercent(Math.round(100 * done / images.length)); };
                progress(0);
                const { added, problems: refused, rest, error } = await uploadImages(dataset.id, token, images, progress);
                setPercent(null);
                setFailures(now => [...now, ...refused, ...(error ? [`Stopped at ${rest[0].name}. ${error.message}`] : [])]);
                if (added) report(`Uploaded ${count(added, "image")}`, "View images", "images");
                if (error) {
                    toastError(error.status, error.status === 402 ? error.message : "Upload interrupted. Check the file list before you try again.");
                    return;
                }
            }
            for (const video of videos) {
                setDoing(`Taking frames from ${video.name}`);
                try {
                    report(`Added ${count(await addFrames(dataset.id, token, video, gap), "frame")} from ${video.name}`, "Check the data", "health");
                } catch (error) {
                    setFailures(now => [...now, `${video.name}: ${error.message}`]);
                    toastError(error.status, error.message);
                }
            }
        } finally {
            setDoing("");
            setPercent(null);
        }
    };

    const addArchive = async ([file]) => {
        if (!file.name.toLowerCase().endsWith(".zip")) {
            toast.error("Choose a ZIP file with images and labels.");
            return;
        }
        setFailures([]);
        setDoing(`Importing ${file.name}`);
        try {
            const data = await importArchive(dataset.id, token, file);
            if (data.annotations_skipped) setFailures([`${count(data.annotations_skipped, "label")} left out. Their class is not in this project, or they have no size.`]);
            report(`Imported ${count(data.images_imported, "image")} and ${count(data.annotations_imported, "label")}`, "View images", "images");
        } catch (error) {
            // Without any classes, the message says how many the labels use.
            toastError(error.status, error.status === 422 ? `${error.message} Add them under Classes, in the order of their numbers, then import again.` : error.message);
        } finally {
            setDoing("");
        }
    };

    return (
        <div>
            <PageHeader title="Upload data">Add photos, take frames from a video or bring in a dataset that already has labels.</PageHeader>
            {doing && <div role="status" className="mb-8 border-y border-input py-4 text-[15px] font-medium">
                {doing}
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
                    <Dropzone title="Drop your files" browse="Choose files" multiple accept={ACCEPT.media} disabled={!!doing} onFiles={addMedia}>
                        JPG, PNG, GIF, BMP or WebP images up to 50 MB each, or a folder of them. MP4, MOV, AVI, MKV and WebM videos become frames.
                    </Dropzone>
                    <div className="mt-12 grid gap-x-14 gap-y-3 border-t border-input py-7 lg:grid-cols-2">
                        <div>
                            <h3 className="section-heading">Frames from video</h3>
                            <p className="mt-2 max-w-[34em] text-[15px] leading-relaxed text-muted-foreground">Frames close together look almost the same. A larger gap gives you more varied images to label.</p>
                        </div>
                        <FrameGap value={gap} onChange={setGap} />
                    </div>
                </TabsContent>
                <TabsContent value="import">
                    <Dropzone title="Drop a ZIP file" browse="Choose ZIP" accept={ACCEPT.zip} disabled={!!doing} onFiles={addArchive}>
                        Images and their YOLO or COCO labels in one archive. Labels are matched to this project’s classes.
                    </Dropzone>
                </TabsContent>
            </Tabs>
        </div>
    );
}
