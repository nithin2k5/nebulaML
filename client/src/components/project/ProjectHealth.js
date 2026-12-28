"use client";

import { usePolling } from "@/lib/usePolling";
import { useState, useEffect } from "react";
import { useAuth } from "@/context/AuthContext";
import { API_ENDPOINTS } from "@/lib/config";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
    Activity, AlertTriangle, CheckCircle, PieChart,
    BarChart, AlertOctagon, RotateCcw, RefreshCw, TrendingUp, Eye, Layers
} from "lucide-react";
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
        return (
            <div className="flex flex-col items-center justify-center h-64 space-y-4">
                <RefreshCw className="w-8 h-8 animate-spin text-primary" />
                <p className="text-muted-foreground">Analyzing dataset health...</p>
            </div>
        );
    }

    if (error && !analysis) {
        return (
            <div className="p-4 text-center">
                <p className="text-red-700 mb-4">Failed to load analysis: {error}</p>
                <Button onClick={() => fetchAnalysis()}>Retry</Button>
            </div>
        );
    }

    if (!analysis) return null;

    // Helpers
    const qualityColor = (score) => {
        if (score >= 80) return "text-emerald-700";
        if (score >= 50) return "text-yellow-700";
        return "text-red-700";
    };

    const qualityBarColor = (score) =>
        score >= 80 ? "bg-emerald-500" : score >= 50 ? "bg-yellow-500" : "bg-red-500";

    const balanceScore = analysis.class_balance_score || 0;
    const qualityScore = analysis.overall_quality_score || 0;
    const imgFlags = analysis.image_quality_flags || {};
    const totalImageIssues = (imgFlags.blurry || 0) + (imgFlags.dark || 0) +
        (imgFlags.overexposed || 0) + (imgFlags.low_contrast || 0);
    const nearDups = analysis.near_duplicate_images || [];
    const perClassQuality = analysis.per_class_quality || {};

    return (
        <div className="space-y-6 animate-in fade-in duration-500 relative">
            
            {/* Header / Actions */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-xl font-semibold text-foreground flex items-center gap-2">
                    Health Overview
                    {error && <span role="alert">{error}</span>}
                    {isPolling && (
                        <span className="flex items-center gap-1.5 text-xs font-normal text-primary bg-accent px-2 py-0.5 rounded-lg border border-primary/20">
                            <RefreshCw className="w-3 h-3 animate-spin" />
                            Analyzing in background...
                        </span>
                    )}
                </h2>
                <Button 
                    variant="outline" 
                    size="sm" 
                    onClick={() => fetchAnalysis(true)}
                    disabled={isPolling || loading}
                    className="border-border hover:bg-muted"
                >
                    <RotateCcw className={`w-4 h-4 mr-2 ${isPolling ? 'animate-spin' : ''}`} />
                    Refresh Analysis
                </Button>
            </div>

            {/* Top Stats */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <Card className="bg-card border-border">
                    <CardHeader className="pb-2">
                        <CardTitle className="text-sm font-medium text-muted-foreground">Overall Quality</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className={`text-3xl font-bold ${qualityColor(qualityScore)}`}>
                            {Math.round(qualityScore)}/100
                        </div>
                        <Progress value={qualityScore} className="h-2 mt-2 bg-muted" indicatorClassName={qualityBarColor(qualityScore)} />
                    </CardContent>
                </Card>

                <Card className="bg-card border-border">
                    <CardHeader className="pb-2">
                        <CardTitle className="text-sm font-medium text-muted-foreground">Class Balance</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-3xl font-bold text-foreground">
                            {(balanceScore * 100).toFixed(0)}%
                        </div>
                        <Progress value={balanceScore * 100} className="h-2 mt-2 bg-muted" />
                        <p className="text-xs text-muted-foreground mt-1">
                            {balanceScore < 0.5 ? "Critical Imbalance" : (balanceScore < 0.8 ? "Moderate Imbalance" : "Balanced")}
                        </p>
                    </CardContent>
                </Card>

                <Card className="bg-card border-border">
                    <CardHeader className="pb-2">
                        <CardTitle className="text-sm font-medium text-muted-foreground">Annotation Status</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="text-3xl font-bold text-foreground">
                            {analysis.annotated_images} <span className="text-base font-normal text-muted-foreground">/ {analysis.total_images}</span>
                        </div>
                        <div className="flex gap-2 mt-2">
                            <Badge variant="outline" className="text-xs bg-muted">
                                {analysis.total_annotations} objects
                            </Badge>
                        </div>
                    </CardContent>
                </Card>
            </div>

            {/* Quality Trend */}
            {history.length > 0 && (
                <Card className="bg-card border-border">
                    <CardHeader className="pb-2">
                        <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                            <TrendingUp className="w-4 h-4 text-primary" />
                            Quality Trend ({history.length} run{history.length !== 1 ? "s" : ""})
                        </CardTitle>
                    </CardHeader>
                    <CardContent>
                        {history.length === 1 ? (
                            <p className="text-xs text-muted-foreground">Run analysis again to see quality trends.</p>
                        ) : (
                            <div className="flex items-end gap-1 h-16 overflow-x-auto">
                                {history.map((snap, i) => {
                                    const score = snap.overall_quality_score || 0;
                                    const isLatest = i === history.length - 1;
                                    const barColor = isLatest
                                        ? (score >= 80 ? "bg-emerald-500" : score >= 50 ? "bg-yellow-500" : "bg-red-500")
                                        : "bg-muted";
                                    const heightPct = Math.max(4, score);
                                    const date = snap.created_at ? new Date(snap.created_at).toLocaleDateString() : "";
                                    return (
                                        <div
                                            key={snap.id}
                                            className="flex-1 min-w-[8px] flex flex-col items-center justify-end group relative"
                                            style={{ height: "100%" }}
                                        >
                                            <div
                                                className={`w-full rounded-lg ${barColor} transition-all`}
                                                style={{ height: `${heightPct}%` }}
                                            />
                                            <div className="absolute bottom-full mb-1 hidden group-hover:flex flex-col items-center z-10">
                                                <div className="bg-card border border-border rounded px-2 py-1 text-xs text-foreground whitespace-nowrap shadow-none">
                                                    {Math.round(score)}/100 · {date}
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </CardContent>
                </Card>
            )}

            {/* Issues & Warnings */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="space-y-4">
                    <h3 className="text-lg font-semibold flex items-center">
                        <AlertTriangle className="w-5 h-5 mr-2 text-yellow-700" />
                        Issues Detected
                    </h3>

                    {(!analysis.structure_valid) && (
                        <Alert variant="destructive" className="bg-red-950/30 border-red-900">
                            <AlertOctagon className="h-4 w-4" />
                            <AlertTitle>Structure Invalid</AlertTitle>
                            <AlertDescription>
                                {analysis.structure_issues?.join(", ")}
                            </AlertDescription>
                        </Alert>
                    )}

                    {nearDups.length > 0 && (
                        <Alert className="bg-orange-950/20 border-orange-900/50">
                            <AlertTriangle className="h-4 w-4 text-orange-700" />
                            <AlertTitle className="text-orange-700">Near-Duplicate Images</AlertTitle>
                            <AlertDescription className="text-orange-700">
                                {nearDups.length} visually similar pair{nearDups.length !== 1 ? "s" : ""} detected (perceptual hash distance ≤ 10). Consider deduplication.
                            </AlertDescription>
                        </Alert>
                    )}

                    {semanticDups?.count > 0 && (
                        <Alert className="bg-orange-950/20 border-orange-900/50">
                            <Layers className="h-4 w-4 text-orange-700" />
                            <AlertTitle className="text-orange-700">
                                Same Subject, Different Shot
                            </AlertTitle>
                            <AlertDescription className="text-orange-700 space-y-1">
                                <p className="text-xs opacity-80">
                                    {semanticDups.count} pair
                                    {semanticDups.count !== 1 ? "s" : ""} the perceptual-hash
                                    pass cannot see: near-identical in embedding space
                                    (similarity ≥ {semanticDups.threshold}), but different
                                    enough pixel-wise to score as unrelated. Duplicates
                                    across a train/val split leak the answer.
                                </p>
                                {semanticDups.pairs.slice(0, 5).map((pair) => (
                                    <div key={`${pair.image_a}-${pair.image_b}`} className="font-mono text-xs">
                                        • {pair.filename_a} ↔ {pair.filename_b}
                                        {typeof pair.similarity === "number" &&
                                            ` (${(pair.similarity * 100).toFixed(1)}%)`}
                                    </div>
                                ))}
                                {semanticDups.count > 5 && (
                                    <div className="text-xs opacity-70">
                                        …and {semanticDups.count - 5} more. Find and remove them
                                        with reverse-image search in the Images tab.
                                    </div>
                                )}
                            </AlertDescription>
                        </Alert>
                    )}

                    {clusters?.coverage_gaps?.length > 0 && (
                        <Alert className="bg-accent border-primary/50">
                            <Layers className="h-4 w-4 text-primary" />
                            <AlertTitle className="text-primary">
                                Annotation Coverage Gaps
                            </AlertTitle>
                            <AlertDescription className="text-primary space-y-1">
                                <p className="text-xs opacity-80">
                                    Groups of visually similar images that are mostly
                                    unlabelled. A per-class histogram cannot see these.
                                </p>
                                {clusters.coverage_gaps.slice(0, 5).map((gap) => (
                                    <div key={gap.cluster}>• {gap.message}</div>
                                ))}
                            </AlertDescription>
                        </Alert>
                    )}

                    {clustersError && !clusters && (
                        <Alert className="bg-muted border-border">
                            <Layers className="h-4 w-4 text-muted-foreground" />
                            <AlertTitle className="text-foreground">
                                Coverage Analysis Unavailable
                            </AlertTitle>
                            <AlertDescription className="text-muted-foreground/80">
                                {clustersError} Build the search index from the Images tab
                                to group this dataset by visual similarity.
                            </AlertDescription>
                        </Alert>
                    )}

                    {totalImageIssues > 0 && (
                        <Alert className="bg-blue-950/20 border-blue-900/50">
                            <Eye className="h-4 w-4 text-primary" />
                            <AlertTitle className="text-primary">Image Quality Issues{analysis.image_quality_sampled ? " (sampled)" : ""}</AlertTitle>
                            <AlertDescription className="text-primary space-y-1">
                                {imgFlags.blurry > 0 && <div>{imgFlags.blurry} blurry</div>}
                                {imgFlags.dark > 0 && <div>{imgFlags.dark} too dark</div>}
                                {imgFlags.overexposed > 0 && <div>{imgFlags.overexposed} overexposed</div>}
                                {imgFlags.low_contrast > 0 && <div>{imgFlags.low_contrast} low contrast</div>}
                            </AlertDescription>
                        </Alert>
                    )}

                    {analysis.warnings?.map((warn, i) => (
                        <Alert key={i} className="bg-yellow-950/20 border-yellow-900/50">
                            <AlertTriangle className="h-4 w-4 text-yellow-700" />
                            <AlertTitle className="text-yellow-700">Warning</AlertTitle>
                            <AlertDescription className="text-yellow-700">
                                {warn}
                            </AlertDescription>
                        </Alert>
                    ))}

                    {analysis.warnings?.length === 0 && analysis.structure_valid && nearDups.length === 0 && totalImageIssues === 0 && (
                        <div className="p-8 border border-border rounded-lg text-center bg-muted">
                            <CheckCircle className="w-12 h-12 text-emerald-700 mx-auto mb-3" />
                            <p className="text-muted-foreground">No major issues detected!</p>
                        </div>
                    )}
                </div>

                {/* Recommendations */}
                <div className="space-y-4">
                    <h3 className="text-lg font-semibold flex items-center">
                        <Activity className="w-5 h-5 mr-2 text-primary" />
                        Recommendations
                    </h3>

                    <div className="grid gap-3">
                        {analysis.recommendations?.map((rec, i) => (
                            <div key={i} className="p-3 bg-muted border border-border rounded-lg flex items-start gap-3">
                                <div className="mt-0.5 p-1 bg-accent rounded-lg">
                                    <CheckCircle className="w-3 h-3 text-primary" />
                                </div>
                                <p className="text-sm text-foreground">{rec}</p>
                            </div>
                        ))}

                        {/* Au Config */}
                        <div className="mt-4 p-4 border border-border rounded-lg bg-card">
                            <h4 className="text-xs font-uppercase text-muted-foreground font-bold mb-3 tracking-wider">SUGGESTED TRAINING CONFIG</h4>
                            <div className="grid grid-cols-2 gap-4 text-sm">
                                <div>
                                    <span className="text-muted-foreground">Image Size:</span>
                                    <span className="ml-2 text-foreground font-mono">{analysis.recommended_image_size}px</span>
                                </div>
                                <div>
                                    <span className="text-muted-foreground">Batch Size:</span>
                                    <span className="ml-2 text-foreground font-mono">{analysis.recommended_batch_size}</span>
                                </div>
                                <div>
                                    <span className="text-muted-foreground">Epochs:</span>
                                    <span className="ml-2 text-foreground font-mono">{analysis.recommended_epochs}</span>
                                </div>
                                <div>
                                    <span className="text-muted-foreground">Augmentation:</span>
                                    <span className="ml-2 text-emerald-700">{analysis.augmentation_recommendations?.mosaic ? "Heavy (Mosaic)" : "Standard"}</span>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            {/* Distributions */}
            <h3 className="text-lg font-semibold flex items-center mt-8">
                <PieChart className="w-5 h-5 mr-2 text-primary" />
                Class Distribution
            </h3>
            <div className="h-64 border border-border rounded-lg p-4 bg-card flex items-end space-x-2 overflow-x-auto">
                {Object.entries(analysis.class_frequency || {}).map(([className, count], i) => {
                    const max = Math.max(...Object.values(analysis.class_frequency));
                    const height = (count / max) * 100;
                    return (
                        <div key={i} className="flex-1 min-w-[50px] flex flex-col items-center group">
                            <div className="mb-2 opacity-0 group-hover:opacity-100 transition-opacity text-xs text-foreground">{count}</div>
                            <div
                                className="w-full bg-blue-500/20 border-t border-x border-blue-500/50 rounded-lg hover:bg-blue-500/40 transition-colors relative"
                                style={{ height: `${height}%` }}
                            ></div>
                            <div className="mt-2 text-xs text-muted-foreground truncate w-full text-center" title={className}>
                                {className}
                            </div>
                        </div>
                    )
                })}
            </div>

            {/* Per-Class Quality */}
            {Object.keys(perClassQuality).length > 0 && (
                <>
                    <h3 className="text-lg font-semibold flex items-center mt-2">
                        <Layers className="w-5 h-5 mr-2 text-primary" />
                        Per-Class Quality Breakdown
                    </h3>
                    <div className="border border-border rounded-lg overflow-hidden bg-card">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="border-b border-border text-muted-foreground text-xs uppercase tracking-wider">
                                    <th className="text-left px-4 py-3">Class</th>
                                    <th className="text-right px-4 py-3">Images</th>
                                    <th className="text-right px-4 py-3">Annotations</th>
                                    <th className="text-right px-4 py-3">Avg Box Size</th>
                                    <th className="text-right px-4 py-3">Overlap %</th>
                                    <th className="text-right px-4 py-3">Validity</th>
                                </tr>
                            </thead>
                            <tbody>
                                {Object.entries(perClassQuality).map(([cls, stats], i) => {
                                    const validityPct = (stats.validity_rate * 100).toFixed(0);
                                    const overlapPct = (stats.iou_overlap_ratio * 100).toFixed(0);
                                    const boxSizePct = (stats.avg_box_size * 100).toFixed(2);
                                    const validityBad = stats.validity_rate < 0.9;
                                    const overlapHigh = stats.iou_overlap_ratio > 0.3;
                                    return (
                                        <tr key={cls} className={`border-b border-border ${i % 2 === 0 ? "bg-muted" : ""}`}>
                                            <td className="px-4 py-3 font-medium text-foreground">{cls}</td>
                                            <td className="px-4 py-3 text-right text-foreground">{stats.image_count}</td>
                                            <td className="px-4 py-3 text-right text-foreground">{stats.annotation_count}</td>
                                            <td className="px-4 py-3 text-right text-muted-foreground font-mono text-xs">{boxSizePct}%</td>
                                            <td className={`px-4 py-3 text-right font-mono text-xs ${overlapHigh ? "text-orange-700" : "text-muted-foreground"}`}>
                                                {overlapPct}%
                                            </td>
                                            <td className="px-4 py-3 text-right">
                                                <Badge
                                                    variant={validityBad ? "destructive" : "outline"}
                                                    className={`text-xs ${validityBad ? "" : "bg-muted text-emerald-700 border-emerald-800"}`}
                                                >
                                                    {validityPct}%
                                                </Badge>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </>
            )}
        </div>
    );
}
