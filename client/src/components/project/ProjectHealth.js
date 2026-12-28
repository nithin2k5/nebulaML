"use client";

import { usePolling } from "@/lib/usePolling";
import { useState, useEffect } from "react";
import { useAuth } from "@/context/AuthContext";
import { API_ENDPOINTS } from "@/lib/config";
import { RotateCcw } from "lucide-react";
import { BarList, Columns, EmptyState, Facts, Notice, PageHeader, Stats } from "@/components/ui/page";
import { Button } from "@/components/ui/button";

export default function ProjectHealth({ params }) {
    const { token } = useAuth();
    const [analysis, setAnalysis] = useState(null);
    const [history, setHistory] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [scanId, setScanId] = useState(null);
    const isPolling = Boolean(scanId);
    // Embedding-space coverage. Separate from the main analysis because it
    // depends on the search index, which a project may simply not have built.
    const [clusters, setClusters] = useState(null);
    const [clustersError, setClustersError] = useState(null);
    // Embedding-space near-duplicates. The server has computed these all
    // along; nothing in the UI asked for them. Kept separate from the pHash
    // pass above because the two find different things, not the same thing
    // twice: pHash is exact about pixel layout and catches re-saves and
    // re-crops, while this catches the same subject photographed twice, which
    // pHash scores as unrelated.
    const [semanticDups, setSemanticDups] = useState(null);

    const fetchAnalysis = async (forceRefresh = false, jobId = null) => {
        if (!jobId) setLoading(true);
        setError(null);
        const headers = { Authorization: `Bearer ${token}` };
        try {
            const suffix = jobId ? `?job_id=${jobId}` : forceRefresh ? "?force_refresh=true" : "";
            const res = await fetch(API_ENDPOINTS.DATASETS.ANALYZE(params.id) + suffix, { headers });
            if (!res.ok) throw new Error("Could not load analysis");
            const data = await res.json();
            if (data.status === "processing") {
                setScanId(data.job_id);
                return;
            }
            setScanId(null);
            if (data.status === "failed") throw new Error("Analysis failed or the dataset changed. Retry the scan.");
            if (!data.analysis) throw new Error("Analysis is unavailable. Please retry.");
            setAnalysis(data.analysis);
            const historyRes = await fetch(API_ENDPOINTS.DATASETS.QUALITY_HISTORY(params.id), { headers }).catch(() => null);
            if (historyRes?.ok) setHistory((await historyRes.json()).history || []);
        } catch (e) {
            setError(e.message);
            setScanId(null);
        } finally {
            setLoading(false);
        }
    };

    usePolling(() => fetchAnalysis(false, scanId), {
        enabled: isPolling, intervalMs: 3000, runImmediately: false,
    });

    const fetchClusters = async () => {
        setClustersError(null);
        try {
            const res = await fetch(API_ENDPOINTS.SEARCH.CLUSTERS(params.id, 8), {
                headers: { "Authorization": `Bearer ${token}` },
            });
            const data = await res.json();
            if (!res.ok) {
                // 409 just means "no index yet", which is a prompt, not a failure.
                setClustersError(data.detail || "Coverage analysis unavailable");
                return;
            }
            setClusters(data);
        } catch (e) {
            setClustersError("Coverage analysis unavailable");
        }
    };

    const fetchSemanticDuplicates = async () => {
        try {
            const res = await fetch(API_ENDPOINTS.SEARCH.DUPLICATES(params.id, 0.95), {
                headers: { "Authorization": `Bearer ${token}` },
            });
            if (!res.ok) {
                // 409 means no index yet. The coverage panel below already
                // prompts for that, so this stays quiet rather than showing a
                // second copy of the same message.
                return;
            }
            setSemanticDups(await res.json());
        } catch (e) {
            console.error("Semantic duplicate scan unavailable:", e);
        }
    };

    useEffect(() => {
        fetchAnalysis();
        fetchClusters();
        fetchSemanticDuplicates();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [params.id]);

    if ((loading || isPolling) && !analysis) {
        return <EmptyState as="h2" className="min-h-[360px]" title="Checking the dataset"><p role="status">This can take a minute on a large project.</p></EmptyState>;
    }

    if (error && !analysis) {
        return <EmptyState as="h2" className="min-h-[360px]" title="No analysis yet" action={<Button size="lg" onClick={() => fetchAnalysis()}>Try again</Button>}><p role="alert">{error}</p></EmptyState>;
    }

    if (!analysis) return null;

    // Helpers
    const balanceScore = analysis.class_balance_score || 0;
    const qualityScore = analysis.overall_quality_score || 0;
    const imgFlags = analysis.image_quality_flags || {};
    const totalImageIssues = (imgFlags.blurry || 0) + (imgFlags.dark || 0) +
        (imgFlags.overexposed || 0) + (imgFlags.low_contrast || 0);
    const nearDups = analysis.near_duplicate_images || [];
    const perClassQuality = analysis.per_class_quality || {};

    const flags = [["blurry", imgFlags.blurry], ["too dark", imgFlags.dark], ["overexposed", imgFlags.overexposed], ["low contrast", imgFlags.low_contrast]]
        .filter(([, count]) => count > 0).map(([label, count]) => `${count} ${label}`);

    return (
        <div className="pb-10">
            <PageHeader title="Dataset health" actions={
                <Button variant="outline" onClick={() => fetchAnalysis(true)} disabled={isPolling || loading}>
                    <RotateCcw className={loading || isPolling ? "animate-spin" : ""} /> {isPolling ? "Analyzing…" : "Analyze again"}
                </Button>
            }>What could hold a model back, found before you spend time training one.</PageHeader>
            {error && <p role="alert" className="mb-6 text-destructive">{error}</p>}

            <Stats items={[
                ["Overall quality", Math.round(qualityScore), "out of 100"],
                ["Class balance", (balanceScore * 100).toFixed(0) + "%", balanceScore < 0.5 ? "Critical imbalance" : balanceScore < 0.8 ? "Moderate imbalance" : "Balanced"],
                ["Labeled images", (analysis.annotated_images ?? 0).toLocaleString(), `of ${(analysis.total_images ?? 0).toLocaleString()}`],
                ["Objects", (analysis.total_annotations ?? 0).toLocaleString()],
            ]} />

            <div className="mt-16 grid gap-x-16 gap-y-14 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                <section className="min-w-0">
                    <h3 className="section-heading border-b border-input pb-4">What we found</h3>
                    {!analysis.structure_valid && <Notice tone="error" role="alert" title="The dataset structure is invalid">{analysis.structure_issues?.join(", ")}</Notice>}
                    {nearDups.length > 0 && (
                        <Notice title={`${nearDups.length} near-duplicate pair${nearDups.length !== 1 ? "s" : ""}`}>These images look almost the same (perceptual hash distance ≤ 10). Consider removing one of each.</Notice>
                    )}
                    {semanticDups?.count > 0 && (
                        <Notice title={`${semanticDups.count} pair${semanticDups.count !== 1 ? "s" : ""} of the same subject in a different shot`}>
                            <p>Similar in meaning (≥ {semanticDups.threshold}) though the pixels differ. A pair split across train and validation leaks the answer.</p>
                            <ul className="mt-2 space-y-1 text-foreground">
                                {semanticDups.pairs.slice(0, 5).map((pair) => (
                                    <li key={`${pair.image_a}-${pair.image_b}`}>
                                        {pair.filename_a} and {pair.filename_b}{typeof pair.similarity === "number" && ` (${(pair.similarity * 100).toFixed(1)}%)`}
                                    </li>
                                ))}
                            </ul>
                            {semanticDups.count > 5 && <p className="mt-2">And {semanticDups.count - 5} more. Use “Find similar” in Images to find and remove them.</p>}
                        </Notice>
                    )}
                    {clusters?.coverage_gaps?.length > 0 && (
                        <Notice title="Some kinds of image are mostly unlabeled">
                            <ul className="space-y-1">{clusters.coverage_gaps.slice(0, 5).map((gap) => <li key={gap.cluster}>{gap.message}</li>)}</ul>
                        </Notice>
                    )}
                    {clustersError && !clusters && (
                        <Notice tone="info" title="Coverage analysis unavailable">{clustersError} Build the search index from Images to group this dataset by visual similarity.</Notice>
                    )}
                    {totalImageIssues > 0 && <Notice title={"Image quality" + (analysis.image_quality_sampled ? " (sampled)" : "")}>{flags.join(", ")}</Notice>}
                    {analysis.warnings?.map((warn, i) => <Notice key={i} title={warn} />)}
                    {analysis.warnings?.length === 0 && analysis.structure_valid && nearDups.length === 0 && totalImageIssues === 0 && (
                        <Notice tone="info" title="No major issues" />
                    )}
                </section>
                <div className="min-w-0 space-y-12">
                    {analysis.recommendations?.length > 0 && <section>
                        <h3 className="section-heading border-b border-input pb-4">What to do next</h3>
                        <ul className="divide-y text-base">{analysis.recommendations.map((rec, i) => <li key={i} className="py-3.5 leading-relaxed">{rec}</li>)}</ul>
                    </section>}
                    <section>
                        <h3 className="section-heading border-b border-input pb-4">Suggested training settings</h3>
                        <Facts items={[
                            ["Image size", analysis.recommended_image_size && analysis.recommended_image_size + " px"],
                            ["Batch size", analysis.recommended_batch_size],
                            ["Epochs", analysis.recommended_epochs],
                            ["Augmentation", analysis.augmentation_recommendations?.mosaic ? "Heavy (mosaic)" : "Standard"],
                        ]} />
                    </section>
                </div>
            </div>

            <div className="mt-16 grid gap-x-16 gap-y-14 lg:grid-cols-2">
                <section className="min-w-0">
                    <h3 className="section-heading mb-6 border-b border-input pb-4">Objects per class</h3>
                    <div className="max-h-[420px] overflow-y-auto"><BarList items={Object.entries(analysis.class_frequency || {}).sort((a, b) => b[1] - a[1])} /></div>
                </section>
                {history.length > 0 && <section className="min-w-0">
                    <h3 className="section-heading mb-6 border-b border-input pb-4">Quality over time</h3>
                    {history.length === 1 ? <p className="text-muted-foreground">Analyze again after your next changes to see a trend.</p> : (
                        <Columns caption="Quality score" start={new Date(history[0].created_at).toLocaleDateString()} end={new Date(history.at(-1).created_at).toLocaleDateString()}
                            items={history.map((snap, i) => ({
                                value: (snap.overall_quality_score || 0) / 100, strong: i === history.length - 1,
                                label: `${Math.round(snap.overall_quality_score || 0)}/100${snap.created_at ? " on " + new Date(snap.created_at).toLocaleDateString() : ""}`,
                            }))} />
                    )}
                </section>}
            </div>

            {Object.keys(perClassQuality).length > 0 && (
                <section className="mt-16">
                    <h3 className="section-heading mb-1">Quality by class</h3>
                    <div className="overflow-x-auto" role="group" aria-label="Scrollable table" tabIndex={0}>
                        <table className="data-table">
                            <thead><tr>{["Class", "Images", "Annotations", "Average box size", "Overlap", "Valid boxes"].map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
                            <tbody>
                                {Object.entries(perClassQuality).map(([cls, stats]) => (
                                    <tr key={cls}>
                                        <td className="font-medium">{cls}</td>
                                        <td>{stats.image_count}</td>
                                        <td>{stats.annotation_count}</td>
                                        <td>{(stats.avg_box_size * 100).toFixed(2)}%</td>
                                        <td className={stats.iou_overlap_ratio > 0.3 ? "font-medium text-amber-700" : ""}>{(stats.iou_overlap_ratio * 100).toFixed(0)}%</td>
                                        <td className={stats.validity_rate < 0.9 ? "font-medium text-destructive" : ""}>{(stats.validity_rate * 100).toFixed(0)}%</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>
            )}
        </div>
    );
}
