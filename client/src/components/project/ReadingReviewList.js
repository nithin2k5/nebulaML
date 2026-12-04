"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Inbox, Loader2, RefreshCw, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { API_ENDPOINTS } from "@/lib/config";
import { showError } from "@/lib/errors";
import { roleAtLeast } from "@/lib/pipeline";

// Readings the system would not accept on its own (unreadable, or not in the
// expected list) wait here for a person: confirm what was read, type what the
// marking really says, or dismiss a capture of the wrong thing. A checked
// capture can go back into the project as a labelled image for the next
// OCR version.

const READ_STATUS = {
    unreadable: { label: "Unreadable", className: "bg-amber-500/15 text-amber-300 border-amber-500/30", icon: AlertTriangle },
    mismatch: { label: "Not expected", className: "bg-red-500/15 text-red-300 border-red-500/30", icon: XCircle },
};

function useCaptureUrl(reviewId, token) {
    const [url, setUrl] = useState(null);
    useEffect(() => {
        let objectUrl = null;
        let cancelled = false;
        fetch(API_ENDPOINTS.INFERENCE.REVIEW_IMAGE(reviewId), { headers: { Authorization: `Bearer ${token}` } })
            .then((r) => (r.ok ? r.blob() : null))
            .then((blob) => {
                if (!blob || cancelled) return;
                objectUrl = URL.createObjectURL(blob);
                setUrl(objectUrl);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [reviewId, token]);
    return url;
}

function ReviewCard({ review, token, canResolve, onDone }) {
    const url = useCaptureUrl(review.id, token);
    const [text, setText] = useState(review.reading_text || "");
    const [addToDataset, setAddToDataset] = useState(true);
    const [busy, setBusy] = useState(false);
    const status = READ_STATUS[review.read_status] || READ_STATUS.unreadable;
    const StatusIcon = status.icon;
    const changed = text.trim() && text.trim() !== (review.reading_text || "");

    const resolve = async (action) => {
        if (action === "accept" && !text.trim()) return showError("Type what the marking says first");
        setBusy(true);
        try {
            const res = await fetch(API_ENDPOINTS.INFERENCE.REVIEW_RESOLVE(review.id), {
                method: "POST",
                headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                body: JSON.stringify({ action, text: text.trim(), add_to_dataset: action === "accept" && addToDataset }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                showError(data, "Could not save the check");
                if (res.status === 409) onDone(review.id);
                return;
            }
            const what = { confirmed: "Reading confirmed", corrected: "Reading corrected", dismissed: "Dismissed" }[data.status];
            toast.success(what || "Saved", {
                description: data.image_id ? "Added to the project as a labelled image for the next OCR version." : undefined,
            });
            onDone(review.id);
        } catch (e) {
            showError(e, "Could not save the check");
        } finally {
            setBusy(false);
        }
    };

    return (
        <Card className="rounded-none">
            <CardContent className="p-4 grid sm:grid-cols-[220px_1fr] gap-4">
                <div className="bg-black/30 border border-border flex items-center justify-center min-h-32">
                    {url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={url} alt={`Capture read as ${review.reading_text || "nothing"}`} className="max-h-48 w-full object-contain" />
                    ) : (
                        <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
                    )}
                </div>
                <div className="space-y-3 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                        <Badge className={`border ${status.className}`}>
                            <StatusIcon className="w-3 h-3 mr-1" /> {status.label}
                        </Badge>
                        <span className="text-xs text-muted-foreground">
                            Read as <span className="font-mono text-foreground">{review.reading_text || "(nothing)"}</span>
                            {" · "}confidence {(review.confidence ?? 0).toFixed(2)}
                            {review.created_at && ` · ${new Date(review.created_at).toLocaleString()}`}
                        </span>
                    </div>
                    {review.expected?.length > 0 && (
                        <p className="text-xs text-muted-foreground truncate">
                            Expected: <span className="font-mono">{review.expected.join(", ")}</span>
                        </p>
                    )}
                    <div className="space-y-1.5">
                        <label htmlFor={`review-${review.id}`} className="text-sm font-medium">What does the marking say?</label>
                        <Input
                            id={`review-${review.id}`}
                            value={text}
                            onChange={(e) => setText(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Enter" && canResolve && !busy) resolve("accept"); }}
                            maxLength={64}
                            disabled={!canResolve || busy}
                            className="font-mono text-lg"
                            placeholder="Type the heat number"
                        />
                    </div>
                    <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer w-fit">
                        <input
                            type="checkbox"
                            checked={addToDataset}
                            onChange={(e) => setAddToDataset(e.target.checked)}
                            disabled={!canResolve || busy}
                        />
                        Add to the project as training data
                    </label>
                    {canResolve ? (
                        <div className="flex flex-wrap gap-2">
                            <Button size="sm" onClick={() => resolve("accept")} disabled={busy || !text.trim()}>
                                {busy ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <CheckCircle2 className="w-4 h-4 mr-1.5" />}
                                {changed ? "Save correction" : "Confirm reading"}
                            </Button>
                            <Button size="sm" variant="outline" onClick={() => resolve("dismiss")} disabled={busy}>
                                Dismiss
                            </Button>
                        </div>
                    ) : (
                        <p className="text-xs text-muted-foreground">Only annotators and above can check readings.</p>
                    )}
                </div>
            </CardContent>
        </Card>
    );
}

export default function ReadingReviewList({ dataset, token, refreshKey = 0, onCountChange }) {
    const [reviews, setReviews] = useState(null);
    const [loading, setLoading] = useState(false);
    const canResolve = roleAtLeast(dataset.your_role || "owner", "annotator");

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const res = await fetch(`${API_ENDPOINTS.INFERENCE.REVIEWS}?dataset_id=${encodeURIComponent(dataset.id)}`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) return showError(data, "Could not load the readings to check");
            setReviews(data.reviews || []);
        } catch (e) {
            showError(e, "Could not load the readings to check");
        } finally {
            setLoading(false);
        }
    }, [dataset.id, token]);

    useEffect(() => { load(); }, [load, refreshKey]);
    useEffect(() => {
        if (reviews !== null) onCountChange?.(reviews.length);
    }, [reviews, onCountChange]);

    const done = (id) => setReviews((prev) => (prev || []).filter((r) => r.id !== id));

    return (
        <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
                <p className="text-sm text-muted-foreground">
                    Readings the model wasn&apos;t sure about, or that weren&apos;t in the expected list. Check each against
                    the capture.
                </p>
                <Button size="sm" variant="outline" onClick={load} disabled={loading}>
                    <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loading ? "animate-spin" : ""}`} /> Refresh
                </Button>
            </div>
            {reviews === null ? (
                <div className="py-10 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
            ) : reviews.length === 0 ? (
                <Card className="rounded-none">
                    <CardContent className="py-10 text-center space-y-2">
                        <Inbox className="w-8 h-8 mx-auto text-emerald-400" />
                        <p className="font-medium">Nothing to check</p>
                        <p className="text-sm text-muted-foreground">
                            Readings that need a person show up here automatically.
                        </p>
                    </CardContent>
                </Card>
            ) : (
                reviews.map((r) => (
                    <ReviewCard key={r.id} review={r} token={token} canResolve={canResolve} onDone={done} />
                ))
            )}
        </div>
    );
}
