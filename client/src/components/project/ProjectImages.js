"use client";

import WorkspaceImage from "@/components/WorkspaceImage";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { API_ENDPOINTS } from "@/lib/config";
import { usePolling } from "@/lib/usePolling";
import {
    Trash2,
    Image as ImageIcon,
    CheckSquare,
    Download,
    Search,
    Sparkles,
    X,
    Copy,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { useConfirm } from "@/components/ui/confirm-dialog";

export default function ProjectImages({ dataset, onRefresh, onNavigate }) {
    const confirm = useConfirm();
    const { token } = useAuth();
    const [deletingId, setDeletingId] = useState(null);
    const [isDeletingBulk, setIsDeletingBulk] = useState(false);
    const [selectedImages, setSelectedImages] = useState(new Set());
    const [filterStatus, setFilterStatus] = useState("all"); // 'all', 'annotated', 'unannotated'
    const [filterSplit, setFilterSplit] = useState("all"); // 'all', 'train', 'val', 'test'
    const [isExporting, setIsExporting] = useState(false);

    // Semantic search. `searchHits` is null until a search has run, which is
    // what distinguishes "no search" from "a search that matched nothing".
    const [query, setQuery] = useState("");
    const [searchHits, setSearchHits] = useState(null);
    const [searchLabel, setSearchLabel] = useState("");
    const [isSearching, setIsSearching] = useState(false);
    const [coverage, setCoverage] = useState(null);
    const [indexJobId, setIndexJobId] = useState(null);

    const [page, setPage] = useState(0);
    const [gallery, setGallery] = useState({ images: [], total: 0, page: 0 });
    const [revision, setRevision] = useState(0);
    const [loading, setLoading] = useState(true);
    const [failed, setFailed] = useState(false);
    const filters = useMemo(() => ({
        status: filterStatus, split: filterSplit, hits: searchHits?.map(hit => hit.image_id),
    }), [filterStatus, filterSplit, searchHits]);

    const galleryRequest = useCallback(async (suffix, body, signal) => {
        const res = await fetch(API_ENDPOINTS.DATASETS.GALLERY(dataset.id) + suffix, {
            method: "POST", signal,
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify(body),
        });
        if (!res.ok) throw new Error("Gallery request failed");
        return res;
    }, [dataset.id, token]);

    useEffect(() => {
        setPage(0);
        setSelectedImages(new Set());
    }, [filters, dataset.id]);

    useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        setFailed(false);
        galleryRequest("", { ...filters, page }, controller.signal)
            .then(res => res.json())
            .then(data => {
                if (!controller.signal.aborted) {
                    setGallery(data);
                    setPage(data.page);
                }
            })
            .catch(err => {
                if (err.name !== "AbortError") {
                    setFailed(true);
                    setGallery({ images: [], total: 0, page: 0 });
                    toast.error(err.message);
                }
            })
            .finally(() => { if (!controller.signal.aborted) setLoading(false); });
        return () => controller.abort();
    }, [galleryRequest, filters, page, revision]);

    const refresh = () => {
        setRevision(n => n + 1);
        refreshCoverage();
        onRefresh?.();
    };

    const refreshCoverage = useCallback(async () => {
        if (!dataset?.id || !token) return;
        try {
            const res = await fetch(API_ENDPOINTS.SEARCH.COVERAGE(dataset.id), {
                headers: { Authorization: `Bearer ${token}` },
            });
            if (res.ok) setCoverage(await res.json());
        } catch {
            // Search is an enhancement; a failed status probe must not surface
            // as an error on a tab whose main job is browsing images.
        }
    }, [dataset?.id, token]);

    useEffect(() => {
        refreshCoverage();
    }, [refreshCoverage]);

    // Follow an index job until it finishes, then refresh the coverage badge.
    usePolling(
        async () => {
            if (!indexJobId) return;
            try {
                const res = await fetch(API_ENDPOINTS.SEARCH.INDEX_STATUS(indexJobId), {
                    headers: { Authorization: `Bearer ${token}` },
                });
                if (!res.ok) {
                    setIndexJobId(null);
                    return;
                }
                const job = await res.json();
                if (job.status === "completed") {
                    setIndexJobId(null);
                    toast.success(`Indexed ${job.indexed ?? 0} image(s)`);
                    refreshCoverage();
                } else if (job.status === "failed") {
                    setIndexJobId(null);
                    toast.error(job.error || "Indexing failed");
                }
            } catch {
                setIndexJobId(null);
            }
        },
        { intervalMs: 2000, idleIntervalMs: 0, active: !!indexJobId, enabled: !!indexJobId }
    );

    const handleBuildIndex = async () => {
        try {
            const res = await fetch(API_ENDPOINTS.SEARCH.BUILD_INDEX(dataset.id), {
                method: "POST",
                headers: { Authorization: `Bearer ${token}` },
            });
            const data = await res.json();
            if (!res.ok) {
                toast.error(data.detail || "Could not start indexing");
                return;
            }
            if (!data.job_id) {
                toast.info(data.message || "Already indexed");
                refreshCoverage();
                return;
            }
            setIndexJobId(data.job_id);
            toast.success(`Indexing ${data.total} image(s)…`);
        } catch {
            toast.error("Could not start indexing");
        }
    };

    const runTextSearch = async (e) => {
        e?.preventDefault?.();
        const text = query.trim();
        if (!text) return;

        setIsSearching(true);
        try {
            const res = await fetch(API_ENDPOINTS.SEARCH.TEXT, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ dataset_id: dataset.id, query: text, limit: 200 }),
            });
            const data = await res.json();
            if (!res.ok) {
                toast.error(data.detail || "Search failed");
                return;
            }
            setSearchHits(data.results || []);
            setSearchLabel(`"${text}"`);
            setSelectedImages(new Set());
        } catch {
            toast.error("Search failed");
        } finally {
            setIsSearching(false);
        }
    };

    const findSimilar = async (imageId) => {
        setIsSearching(true);
        try {
            const res = await fetch(API_ENDPOINTS.SEARCH.SIMILAR, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ dataset_id: dataset.id, image_id: imageId, limit: 60 }),
            });
            const data = await res.json();
            if (!res.ok) {
                toast.error(data.detail || "Similarity search failed");
                return;
            }
            setSearchHits(data.results || []);
            setSearchLabel("images like the one you picked");
            setQuery("");
            setSelectedImages(new Set());
        } catch {
            toast.error("Similarity search failed");
        } finally {
            setIsSearching(false);
        }
    };

    const clearSearch = () => {
        setSearchHits(null);
        setSearchLabel("");
        setQuery("");
    };

    // Scores, by image id, so the grid can show a relevance badge.
    const hitScores = useMemo(() => {
        if (!searchHits) return null;
        return new Map(searchHits.map((hit) => [hit.image_id, hit.score]));
    }, [searchHits]);

    const orderedImages = gallery.images;

    const toggleSelection = (imageId) => {
        const newSelection = new Set(selectedImages);
        if (newSelection.has(imageId)) {
            newSelection.delete(imageId);
        } else {
            newSelection.add(imageId);
        }
        setSelectedImages(newSelection);
    };

    const toggleSelectAll = async () => {
        if (selectedImages.size === gallery.total) return setSelectedImages(new Set());
        try {
            const res = await galleryRequest("", { ...filters, ids_only: true });
            setSelectedImages(new Set((await res.json()).ids));
        } catch (err) { toast.error(err.message); }
    };

    const handleDelete = async (imageId) => {
        if (!(await confirm({
          title: "Delete image",
          description: "The image and its annotations will be permanently removed.",
          confirmLabel: "Delete",
        }))) return;

        setDeletingId(imageId);
        try {
            const res = await fetch(API_ENDPOINTS.DATASETS.DELETE_IMAGE(dataset.id, imageId), {
                method: 'DELETE',
                headers: { "Authorization": `Bearer ${token}` }
            });

            if (res.ok) {
                toast.success("Image deleted successfully");
                setSelectedImages(prev => {
                    const newSet = new Set(prev);
                    newSet.delete(imageId);
                    return newSet;
                });
                refresh();
            } else {
                const data = await res.json();
                toast.error(data.detail || "Failed to delete image");
            }
        } catch (err) {
            toast.error("Error deleting image");
        } finally {
            setDeletingId(null);
        }
    };

    const handleBulkDelete = async () => {
        if (selectedImages.size === 0) return;
        if (!(await confirm({
          title: "Delete images",
          description: `${selectedImages.size} images and their annotations will be permanently removed.`,
          confirmLabel: "Delete",
        }))) return;

        setIsDeletingBulk(true);
        const ids = [...selectedImages];
        let removed = 0;
        try {
            for (let i = 0; i < ids.length; i += 500) {
                const response = await galleryRequest("/delete", ids.slice(i, i + 500));
                removed += (await response.json()).deleted.length;
            }
            toast.success(`Deleted ${removed} of ${ids.length} selected images`);
        } catch {
            toast.error(`Deletion stopped after ${removed} images`);
        } finally {
            setSelectedImages(new Set());
            setIsDeletingBulk(false);
            refresh();
        }
    };

    const handleExportFiltered = async () => {
        setIsExporting(true);
        try {
            const name = `export_${dataset.name}_images.zip`;
            const handle = window.showSaveFilePicker
                ? await window.showSaveFilePicker({ suggestedName: name }) : null;
            const response = await galleryRequest("/archive", filters);
            if (handle) {
                await response.body.pipeTo(await handle.createWritable());
            } else {
                const url = URL.createObjectURL(await response.blob());
                const link = document.createElement("a");
                link.href = url;
                link.download = name;
                link.click();
                setTimeout(() => URL.revokeObjectURL(url), 60000);
            }
        } catch (err) {
            if (err.name !== "AbortError") toast.error("Failed to export images");
        } finally {
            setIsExporting(false);
        }
    };

    const canEdit = ["annotator", "admin", "owner"].includes(dataset.your_role);
    const filtered = filterStatus !== "all" || filterSplit !== "all" || searchHits !== null;
    const resetFilters = () => {
        setFilterStatus("all");
        setFilterSplit("all");
        clearSearch();
    };
    const indexedCount = coverage?.indexed_images ?? 0;
    const isFullyIndexed = coverage ? indexedCount >= coverage.total_images : false;
    const searchReady = indexedCount > 0;

    if (failed || (!loading && !filtered && !gallery.total)) {
        return (
            <section className="workspace-panel py-14 text-center">
                <ImageIcon className="mx-auto mb-4 text-primary" size={32} />
                <h2 className="text-xl font-semibold">{failed ? "Images unavailable" : "No images yet"}</h2>
                <p className="page-summary mb-5">{failed ? "Check your connection and try again." : "Upload images, video or a labeled ZIP to start building this dataset."}</p>
                {failed ? <Button onClick={refresh}>Try again</Button> : <Button onClick={() => onNavigate("upload")}>Upload data</Button>}
            </section>
        );
    }

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div>
                    <h2 className="text-xl font-semibold">Dataset Images</h2>
                    <p className="text-sm text-muted-foreground">Filter images by annotation status or split.</p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                    <select
                        aria-label="Annotation status" value={filterStatus}
                        onChange={(e) => setFilterStatus(e.target.value)}
                        className="text-sm bg-background border border-input rounded-lg px-2 py-1"
                    >
                        <option value="all">All statuses</option>
                        <option value="annotated">Annotated</option>
                        <option value="unannotated">Unannotated</option>
                    </select>

                    <select
                        aria-label="Dataset split" value={filterSplit}
                        onChange={(e) => setFilterSplit(e.target.value)}
                        className="text-sm bg-background border border-input rounded-lg px-2 py-1"
                    >
                        <option value="all">All Splits</option>
                        <option value="train">Train</option>
                        <option value="val">Validation</option>
                        <option value="test">Test</option>
                    </select>

                    <div className="text-sm font-medium mr-2">
                        {gallery.total} images
                    </div>
                    {filtered && <Button variant="ghost" size="sm" onClick={resetFilters}>Reset filters</Button>}
                    {gallery.total > 0 && (
                        <>
                            <Button variant="outline" size="sm" onClick={handleExportFiltered} disabled={isExporting}>
                                <Download className="w-4 h-4 mr-2" />
                                {isExporting ? "Exporting..." : "Export Filtered"}
                            </Button>
                            {canEdit && <Button variant="outline" size="sm" onClick={toggleSelectAll}>
                                <CheckSquare className="w-4 h-4 mr-2" />
                                {selectedImages.size === gallery.total ? "Deselect All" : "Select All"}
                            </Button>}
                        </>
                    )}
                    {canEdit && selectedImages.size > 0 && (
                        <Button
                            variant="destructive"
                            size="sm"
                            onClick={handleBulkDelete}
                            disabled={isDeletingBulk}
                        >
                            <Trash2 className="w-4 h-4 mr-2" />
                            Delete Selected ({selectedImages.size})
                        </Button>
                    )}
                </div>
            </div>

            <div className="border rounded-lg bg-card text-card-foreground p-4 space-y-3">
                <form onSubmit={runTextSearch} className="flex flex-col sm:flex-row gap-2">
                    <div className="relative flex-1">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                        <input
                            type="text"
                            aria-label="Search image content"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            placeholder={
                                searchReady
                                    ? "Describe what you are looking for — e.g. a red truck at night"
                                    : "Build the search index to search by description"
                            }
                            disabled={!searchReady || isSearching}
                            className="w-full text-sm bg-background border border-input rounded-lg pl-9 pr-3 py-2 disabled:opacity-60"
                        />
                    </div>
                    <div className="flex items-center gap-2">
                        <Button type="submit" size="sm" disabled={!searchReady || isSearching || !query.trim()}>
                            <Sparkles className="w-4 h-4 mr-2" />
                            {isSearching ? "Searching..." : "Search"}
                        </Button>
                        {searchHits && (
                            <Button type="button" variant="outline" size="sm" onClick={clearSearch}>
                                <X className="w-4 h-4 mr-2" />
                                Clear
                            </Button>
                        )}
                    </div>
                </form>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    {coverage?.available === false ? (
                        <span>
                            Semantic search is unavailable on this server — it needs numpy and torch.
                        </span>
                    ) : (
                        <>
                            <span>
                                Indexed {indexedCount} of {coverage?.total_images ?? dataset.total_images} image(s)
                            </span>
                            {!isFullyIndexed && (
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={handleBuildIndex}
                                    disabled={!!indexJobId}
                                >
                                    {indexJobId ? "Indexing..." : "Build index"}
                                </Button>
                            )}
                        </>
                    )}
                    {searchHits && (
                        <span className="text-foreground">
                            Showing {gallery.total} result(s) for {searchLabel}, best match first
                        </span>
                    )}
                </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm">
                <Button variant="outline" disabled={loading || page === 0} onClick={() => setPage(page - 1)}>Previous</Button>
                <span aria-live="polite">{loading ? "Loading images…" : gallery.total
                    ? `Page ${page + 1} of ${Math.ceil(gallery.total / 60)}` : "No matching images"}</span>
                <Button variant="outline" disabled={loading || (page + 1) * 60 >= gallery.total} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-3 mt-6">
                {!loading && orderedImages.map((img) => {
                    const isSelected = selectedImages.has(img.id);
                    return (
                        <div
                            key={img.id}
                            className={`group relative border rounded-lg overflow-hidden bg-muted/20 aspect-square transition-all cursor-pointer ${
                                isSelected ? "ring-2 ring-primary ring-offset-2" : ""
                            }`}
                            onClick={() => canEdit && toggleSelection(img.id)}
                        >
                            <WorkspaceImage
                                loading="lazy" decoding="async"
                                src={API_ENDPOINTS.ANNOTATIONS.GET_THUMBNAIL(dataset.id, img.filename, token, 320)}
                                alt={img.original_name || img.filename}
                                className={`w-full h-full object-cover transition-transform ${isSelected ? "scale-95" : ""}`}
                                onError={(e) => { e.target.hidden = true }}
                            />

                            <div className="absolute inset-0 bg-black/10 transition-opacity flex flex-col justify-between p-2">
                                <div className="flex justify-between items-start">
                                    <input
                                        type="checkbox"
                                        aria-label={"Select " + (img.original_name || img.filename)}
                                        hidden={!canEdit}
                                        checked={isSelected}
                                        onChange={() => toggleSelection(img.id)}
                                        className="w-5 h-5 rounded cursor-pointer accent-primary"
                                        onClick={(e) => e.stopPropagation()}
                                    />
                                    <div className="flex items-center gap-1">
                                        {searchReady && (
                                            <Button
                                                variant="secondary"
                                                size="icon"
                                                aria-label="Find similar images"
                                                title="Find similar images"
                                                className="h-8 w-8 md:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity"
                                                disabled={isSearching}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    findSimilar(img.id);
                                                }}
                                            >
                                                <Copy className="h-4 w-4" />
                                            </Button>
                                        )}
                                        <Button
                                            variant="destructive"
                                            size="icon"
                                            aria-label="Delete image"
                                            style={canEdit ? undefined : { display: "none" }}
                                            className={`h-8 w-8 md:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity ${isSelected ? "opacity-100" : ""}`}
                                            disabled={deletingId === img.id}
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                handleDelete(img.id);
                                            }}
                                        >
                                            <Trash2 className="h-4 w-4" />
                                        </Button>
                                    </div>
                                </div>
                                <div className="mt-auto mb-1 flex gap-1 text-xs text-white">
                                    <span className="rounded bg-black/70 px-1">{img.annotated ? "Labeled" : "Unlabeled"}</span>
                                    {img.split && <span className="rounded bg-black/70 px-1">{img.split}</span>}
                                </div>
                                <div className="flex items-center justify-between gap-1">
                                    <div className="text-xs text-white truncate px-1 drop-shadow-none bg-black/50 py-1 rounded">
                                        {img.original_name || img.filename}
                                    </div>
                                    {hitScores?.has(img.id) && (
                                        <span
                                            className="text-xs text-white bg-primary/80 px-1.5 py-1 rounded shrink-0"
                                            title="Cosine similarity to your query"
                                        >
                                            {hitScores.get(img.id).toFixed(2)}
                                        </span>
                                    )}
                                </div>
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
