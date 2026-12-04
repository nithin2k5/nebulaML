import { toast } from "sonner";

// Turns whatever a failed request left behind into a sentence a person can act
// on. Call sites used to paste `e.message` or a response's `detail` straight
// into a toast, which produced "Failed to fetch" when the server was down, and
// "[object Object]" — or a React crash — when FastAPI returned a validation
// error, whose `detail` is a list of objects rather than a string.

const NETWORK_MESSAGES = [
    "failed to fetch",                // Chrome, Edge
    "networkerror when attempting",   // Firefox
    "load failed",                    // Safari
    "network request failed",
];

function fromDetail(detail) {
    if (!detail) return null;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
        // FastAPI 422: [{ loc: ["body", "epochs"], msg: "..." }, ...]
        const parts = detail.slice(0, 3).map((d) => {
            if (typeof d === "string") return d;
            const field = Array.isArray(d?.loc) ? d.loc.filter((p) => p !== "body").join(".") : "";
            const msg = (d?.msg || "").replace(/^Value error, /, "");
            return field ? `${field}: ${msg}` : msg;
        }).filter(Boolean);
        return parts.length ? parts.join("; ") : null;
    }
    if (typeof detail === "object") return detail.message || detail.msg || null;
    return String(detail);
}

/** A readable message for an Error, a parsed error body, or a string; null if there is none. */
export function errorMessage(err) {
    if (err == null) return null;
    if (typeof err === "string") return err.trim() || null;

    const raw = typeof err.message === "string" ? err.message : "";
    const lower = raw.toLowerCase();
    if (NETWORK_MESSAGES.some((m) => lower.includes(m))) {
        return "Can't reach the server. Check that it is running and that you are online.";
    }
    if (err.name === "AbortError") return "The request took too long and was stopped. Try again.";
    if (err.name === "SyntaxError" && lower.includes("json")) {
        return "The server sent back something unexpected. It may be restarting — try again in a moment.";
    }

    const detail = fromDetail(err.detail);
    if (detail) return detail;
    if (typeof err.error === "string" && err.error) return err.error;
    if (raw) return raw;
    return null;
}

/**
 * Show a failure. *context* says what was being attempted ("Upload failed");
 * the reason, when there is one, goes underneath it.
 */
export function showError(err, context) {
    const message = errorMessage(err);
    if (context && message && message !== context) {
        toast.error(context, { description: message });
    } else {
        toast.error(message || context || "Something went wrong. Please try again.");
    }
}
