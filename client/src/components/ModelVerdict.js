"use client";

import { Info } from "lucide-react";

// Plain-English readings of model metrics, for people who have not met mAP.
// The raw numbers stay on screen; this adds what they mean next to them.

export const METRIC_HELP = {
    map50:
        "Overall detection score (mAP at 50% overlap). Roughly: how well the model finds each object and boxes it in the right place. 100% is perfect.",
    "map50-95":
        "A stricter version of the overall score that also demands tight, precise boxes. Always lower than mAP50.",
    precision:
        "Of the boxes the model draws, how many are correct. Low precision means false alarms.",
    recall:
        "Of the objects really in the images, how many the model finds. Low recall means missed objects.",
    accuracy:
        "Of the validation markings, how many the model read exactly right, every character.",
    cer:
        "Character error rate: the share of characters read wrong. Lower is better; 0% is perfect.",
    threshold:
        "Readings less confident than this should be checked by a person instead of being accepted automatically.",
};

/** A small ⓘ that explains a metric on hover or keyboard focus. */
export function MetricHint({ metric, text }) {
    const help = text || METRIC_HELP[metric];
    if (!help) return null;
    return (
        <span className="relative inline-flex group align-middle">
            <span
                tabIndex={0}
                role="img"
                aria-label={help}
                className="inline-flex text-muted-foreground hover:text-foreground focus:text-foreground focus:outline-none cursor-help"
            >
                <Info className="w-3.5 h-3.5" />
            </span>
            <span
                role="tooltip"
                className="pointer-events-none absolute z-50 bottom-full left-1/2 -translate-x-1/2 mb-2 w-60 p-2 text-xs leading-snug normal-case tracking-normal font-normal text-left bg-zinc-900 text-zinc-100 border border-white/15 shadow-lg opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity"
            >
                {help}
            </span>
        </span>
    );
}

const num = (v) => (typeof v === "number" ? v : v == null || v === "" ? null : Number(v));
// "about 8 of every 10 objects"; at the top end "nearly all", since rounding
// 0.96 to "10 of every 10" would claim perfection.
const share = (v, noun) => (v >= 0.95 ? `nearly all ${noun}` : `about ${Math.round(v * 10)} of every 10 ${noun}`);

/**
 * { tone, title, sentence } describing a run's metrics, or null when there is
 * nothing to describe. Handles detection metrics (map50, precision, recall)
 * and text-recognition metrics (accuracy, cer).
 */
export function describeMetrics(metrics) {
    if (!metrics) return null;
    const accuracy = num(metrics.accuracy);
    if (accuracy != null && !Number.isNaN(accuracy)) {
        const cer = num(metrics.cer);
        const threshold = num(metrics.suggested_threshold);
        const tone = accuracy >= 0.95 ? "good" : accuracy >= 0.8 ? "ok" : "weak";
        const title = { good: "Reads reliably", ok: "Reads most markings", weak: "Needs more training data" }[tone];
        let sentence = `It read ${(accuracy * 100).toFixed(0)}% of the validation markings exactly right`;
        if (cer != null) sentence += `, with ${(cer * 100).toFixed(1)}% of characters wrong`;
        sentence += ". ";
        sentence += threshold != null
            ? `Readings below ${threshold.toFixed(2)} confidence should go to a person to check.`
            : "It isn't reliable enough yet to accept any reading without a person checking. Label more images and retrain.";
        return { tone, title, sentence };
    }

    const map50 = num(metrics.map50 ?? metrics["metrics/mAP50(B)"]);
    if (map50 == null || Number.isNaN(map50)) return null;
    const precision = num(metrics.precision ?? metrics["metrics/precision(B)"]);
    const recall = num(metrics.recall ?? metrics["metrics/recall(B)"]);
    const tone = map50 >= 0.8 ? "good" : map50 >= 0.6 ? "ok" : map50 >= 0.4 ? "fair" : "weak";
    const title = {
        good: "Strong model",
        ok: "Good model",
        fair: "Fair: fine for trying out",
        weak: "Needs work",
    }[tone];
    const parts = [];
    if (recall != null) parts.push(`finds ${share(recall, "objects")}`);
    if (precision != null) parts.push(`${share(precision, "boxes it draws")} are correct`);
    let sentence = parts.length
        ? `It ${parts.join(", and ")}.`
        : `Its overall detection score is ${(map50 * 100).toFixed(0)}%.`;
    if (tone === "fair" || tone === "weak") {
        sentence += " More labelled images, especially of the cases it gets wrong, usually help most.";
    }
    return { tone, title, sentence };
}

const TONE_STYLES = {
    good: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
    ok: "border-sky-500/40 bg-sky-500/10 text-sky-300",
    fair: "border-amber-500/40 bg-amber-500/10 text-amber-300",
    weak: "border-red-500/40 bg-red-500/10 text-red-300",
};

/** A one-line verdict banner for a finished run. Renders nothing without metrics. */
export function ModelVerdict({ metrics, valIsTrain = false, className = "" }) {
    const verdict = describeMetrics(metrics);
    if (!verdict) return null;
    return (
        <div className={`border px-3 py-2 text-sm ${TONE_STYLES[verdict.tone]} ${className}`}>
            <span className="font-semibold">{verdict.title}.</span>{" "}
            <span className="text-foreground/90">{verdict.sentence}</span>
            {valIsTrain && (
                <span className="block text-xs text-amber-300 mt-1">
                    Measured on the training images themselves (the version had no validation split), so the
                    real-world result will be lower.
                </span>
            )}
        </div>
    );
}
