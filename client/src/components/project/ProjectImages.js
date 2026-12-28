"use client";

import WorkspaceImage from "@/components/WorkspaceImage";
import { useCallback, useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { EmptyState, PageHeader } from "@/components/ui/page";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { API_ENDPOINTS } from "@/lib/config";
import { usePolling } from "@/lib/usePolling";
import { ArrowLeft, ArrowRight, Copy, Download, Trash2 } from "lucide-react";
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
            toast.error(`Deletion stopped after ${removed} image${removed === 1 ? "" : "s"}`);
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
            <EmptyState as="h2" className="min-h-[360px]" title={failed ? "Images unavailable" : "No images yet"}
                action={failed ? <Button size="lg" onClick={refresh}>Try again</Button>
                    : <Button size="lg" className="gap-6" onClick={() => onNavigate("upload")}>Upload data <ArrowRight /></Button>}>
                {failed ? "Check your connection and try again." : "Upload images, video or a labeled ZIP to start building this dataset."}
            </EmptyState>
        );
    }

    const filterSelect = "h-11 rounded border border-input px-3 text-[15px]";
    const allSelected = selectedImages.size === gallery.total;

    return (
        <div>
            <PageHeader title="Images" actions={gallery.total > 0 && <>
                <Button variant="outline" onClick={handleExportFiltered} disabled={isExporting}>
                    <Download /> {isExporting ? "Exporting…" : filtered ? "Export filtered" : "Export all"}
                </Button>
                {canEdit && <Button variant="outline" onClick={toggleSelectAll}>{allSelected ? "Deselect all" : "Select all"}</Button>}
                {canEdit && selectedImages.size > 0 && (
                    <Button variant="destructive" onClick={handleBulkDelete} disabled={isDeletingBulk}>
                        <Trash2 /> Delete selected ({selectedImages.size})
                    </Button>
                )}
            </>} />

            <div className="flex flex-wrap items-center gap-2.5">
                <form onSubmit={runTextSearch} className="flex min-w-[min(100%,20rem)] flex-1 items-center gap-2.5">
                    <Input
                        type="text"
                        aria-label="Search image content"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder={searchReady ? "Describe a scene, such as a red truck at night" : "Build the search index to search by description"}
                        disabled={!searchReady || isSearching}
                    />
                    <Button type="submit" disabled={!searchReady || isSearching || !query.trim()}>{isSearching ? "Searching…" : "Search"}</Button>
                    {searchHits && <Button type="button" variant="ghost" onClick={clearSearch}>Clear</Button>}
                </form>
                <select aria-label="Annotation status" value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)} className={filterSelect}>
                    <option value="all">Any status</option>
                    <option value="annotated">Annotated</option>
                    <option value="unannotated">Unannotated</option>
                </select>
                <select aria-label="Dataset split" value={filterSplit} onChange={(e) => setFilterSplit(e.target.value)} className={filterSelect}>
                    <option value="all">Any split</option>
                    <option value="train">Train</option>
                    <option value="val">Validation</option>
                    <option value="test">Test</option>
                </select>
            </div>
            <div className="mt-3 flex min-h-9 flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
                {coverage?.available === false ? (
                    <span className="text-amber-700">Semantic search is unavailable on this server. It needs numpy and torch.</span>
                ) : <>
                    <span className="tabular-nums">{indexedCount.toLocaleString()} of {(coverage?.total_images ?? dataset.total_images ?? 0).toLocaleString()} images are searchable by description</span>
                    {!isFullyIndexed && (
                        <Button type="button" variant="link" size="sm" className="px-0" onClick={handleBuildIndex} disabled={!!indexJobId}>
                            {indexJobId ? "Indexing…" : "Build index"}
                        </Button>
                    )}
                </>}
                {searchHits && <span className="text-foreground">Showing {gallery.total} result(s) for {searchLabel}, best match first</span>}
            </div>

            <div className="mt-6 flex items-center gap-3 border-t border-input py-3">
                <span aria-live="polite" className="mr-auto text-[15px] tabular-nums">
                    <span className="font-medium">{gallery.total.toLocaleString()} images</span>
                    <span className="text-muted-foreground"> · {loading ? "Loading…" : gallery.total ? `Page ${page + 1} of ${Math.ceil(gallery.total / 60)}` : "No matching images"}</span>
                </span>
                {filtered && <Button variant="link" size="sm" className="px-1" onClick={resetFilters}>Reset filters</Button>}
                <Button variant="outline" size="icon" aria-label="Previous page" disabled={loading || page === 0} onClick={() => setPage(page - 1)}><ArrowLeft /></Button>
                <Button variant="outline" size="icon" aria-label="Next page" disabled={loading || (page + 1) * 60 >= gallery.total} onClick={() => setPage(page + 1)}><ArrowRight /></Button>
            </div>

            <div className="grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 sm:gap-x-4 lg:grid-cols-4 2xl:grid-cols-5">
                {!loading && orderedImages.map((img) => {
                    const isSelected = selectedImages.has(img.id);
                    const name = img.original_name || img.filename;
                    return (
                        <figure key={img.id} className="group min-w-0">
                            <div
                                className={cn("relative aspect-[4/3] overflow-hidden rounded bg-muted", canEdit && "cursor-pointer", isSelected && "outline outline-[3px] outline-offset-2 outline-primary")}
                                onClick={() => canEdit && toggleSelection(img.id)}
                            >
                                <WorkspaceImage
                                    loading="lazy" decoding="async"
                                    src={API_ENDPOINTS.ANNOTATIONS.GET_THUMBNAIL(dataset.id, img.filename, token, 320)}
                                    alt={name}
                                    className="h-full w-full object-cover"
                                    onError={(e) => { e.target.hidden = true }}
                                />
                                <label className="absolute left-0 top-0 grid h-11 w-11 cursor-pointer place-items-center" hidden={!canEdit} onClick={(e) => e.stopPropagation()}>
                                    <input type="checkbox" className="h-[18px] w-[18px] cursor-pointer" aria-label={"Select " + name}
                                        checked={isSelected} onChange={() => toggleSelection(img.id)} />
                                </label>
                                <div className="absolute right-2 top-2 flex gap-1.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                                    {searchReady && (
                                        <Button variant="outline" size="icon" aria-label="Find similar images" title="Find similar images" disabled={isSearching}
                                            onClick={(e) => { e.stopPropagation(); findSimilar(img.id); }}><Copy /></Button>
                                    )}
                                    {canEdit && (
                                        <Button variant="outline" size="icon" aria-label="Delete image" className="hover:border-destructive hover:text-destructive" disabled={deletingId === img.id}
                                            onClick={(e) => { e.stopPropagation(); handleDelete(img.id); }}><Trash2 /></Button>
                                    )}
                                </div>
                            </div>
                            <figcaption className="mt-2 text-sm">
                                <span className="block truncate font-medium" title={name}>{name}</span>
                                <span className="flex justify-between gap-2 text-muted-foreground">
                                    <span className={cn(!img.annotated && "text-amber-700")}>{img.annotated ? "Labeled" : "Unlabeled"}{img.split && <span className="text-muted-foreground"> · {img.split}</span>}</span>
                                    {hitScores?.has(img.id) && <span className="font-mono text-primary" title="Cosine similarity to your query">{hitScores.get(img.id).toFixed(2)}</span>}
                                </span>
                            </figcaption>
                        </figure>
                    );
                })}
            </div>
        </div>
    );
}
