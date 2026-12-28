"use client";

import { BarList, Columns, EmptyState, Notice, PageHeader, Stats } from "@/components/ui/page";
import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { RefreshCw } from "lucide-react";
import { API_ENDPOINTS } from "@/lib/config";
import { toast } from 'sonner';
import { useAuth } from "@/context/AuthContext";

export default function ProjectMonitoring({ dataset }) {
    const { token } = useAuth();
    const [stats, setStats] = useState(null);
    const [drift, setDrift] = useState(null);
    const [loading, setLoading] = useState(true);

    const fetchStats = useCallback(async () => {
        try {
            const res = await fetch(`${API_ENDPOINTS.MONITORING.STATS(dataset.id)}?include_drift=true`, {
                headers: { "Authorization": `Bearer ${token}` }
            });
            if (!res.ok) throw new Error("Could not load monitoring data");
            const data = await res.json();
            setStats(data);
            setDrift(data.drift);
        } catch (e) {
            toast.error(e.message);
        }
    }, [dataset.id, token]);

    useEffect(() => {
        if (token) fetchStats().finally(() => setLoading(false));
    }, [fetchStats, token]);

    if (loading) return <p role="status" className="py-10 text-muted-foreground">Loading monitoring data…</p>;
    if (!stats) return <EmptyState as="h2" className="min-h-[360px]" title="Monitoring data is unavailable" action={<Button size="lg" onClick={fetchStats}>Try again</Button>}>
        <p role="alert">Check your connection and try again.</p>
    </EmptyState>;

    const hasData = stats.total_inferences > 0;
    const classes = Object.entries(stats.class_distribution || {}).sort(([, a], [, b]) => b - a);

    return (
        <div className="pb-10">
            <PageHeader title="Monitor" actions={<Button variant="outline" onClick={fetchStats}><RefreshCw /> Refresh</Button>}>
                How your model behaves on real images, and whether those images still look like the ones it learned from.
            </PageHeader>
            {!hasData ? (
                <EmptyState title="Nothing to show yet">Predictions from your live model, and ones you run under Deploy, are logged here with their confidence and classes.</EmptyState>
            ) : <>
                <Stats items={[
                    ["Images checked", (stats.total_inferences || 0).toLocaleString()],
                    ["Average confidence", stats.avg_confidence ? `${(stats.avg_confidence * 100).toFixed(1)}%` : "—"],
                    ["Objects per image", stats.avg_detections_per_image?.toFixed(1) || "—"],
                    ["Drift", drift ? drift.drift_detected ? "Detected" : "Stable" : "—"],
                ]} />
                {drift?.drift_detected && (
                    <Notice className="mt-10 border-t border-t-input" title={`The images have changed (${drift.severity} drift)`} role="alert">
                        {drift.recommendation}
                        <span className="mt-1 block tabular-nums">Confidence moved by {(drift.confidence_shift * 100).toFixed(1)}%. The largest class change is {drift.max_class_shift}%.</span>
                    </Notice>
                )}
                <div className="mt-16 grid gap-x-16 gap-y-14 lg:grid-cols-2">
                    {stats.confidence_trend?.length > 1 && (
                        <section className="min-w-0">
                            <h3 className="section-heading mb-6 border-b border-input pb-4">Confidence over time</h3>
                            <Columns caption="Average confidence" start="Oldest" end="Newest" items={stats.confidence_trend.map((point, idx) => ({
                                value: point.avg_confidence, strong: idx === stats.confidence_trend.length - 1,
                                label: `Batch ${idx + 1}: ${(point.avg_confidence * 100).toFixed(1)}%`,
                            }))} />
                        </section>
                    )}
                    {classes.length > 0 && (
                        <section className="min-w-0">
                            <h3 className="section-heading mb-6 border-b border-input pb-4">What it found</h3>
                            <BarList items={classes} />
                        </section>
                    )}
                </div>
                {stats.recent_predictions?.length > 0 && (
                    <section className="mt-16">
                        <h3 className="section-heading mb-1">Recent predictions</h3>
                        <div className="overflow-x-auto" role="group" aria-label="Scrollable table" tabIndex={0}>
                            <table className="data-table">
                                <thead><tr>{["Image", "Objects", "Confidence", "Classes", "Time"].map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
                                <tbody>
                                    {stats.recent_predictions.map((pred, idx) => (
                                        <tr key={idx}>
                                            <td className="max-w-[260px] truncate font-medium" title={pred.image_name}>{pred.image_name}</td>
                                            <td>{pred.num_detections}</td>
                                            <td className={pred.avg_confidence > 0.7 ? "" : "font-medium text-amber-700"}>{(pred.avg_confidence * 100).toFixed(1)}%</td>
                                            <td>{Object.entries(pred.class_counts || {}).map(([cls, cnt]) => `${cnt} ${cls}`).join(", ") || "—"}</td>
                                            <td className="whitespace-nowrap">{pred.timestamp ? new Date(pred.timestamp).toLocaleTimeString() : "—"}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </section>
                )}
            </>}
        </div>
    );
}
