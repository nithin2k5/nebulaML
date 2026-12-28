"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { Database, Download, FileJson, Package, Scale } from "lucide-react";

import Brand from "@/components/Brand";
import StatusPage from "@/components/StatusPage";
import { Button } from "@/components/ui/button";
import { API_ENDPOINTS } from "@/lib/config";

// The one page in this application that renders for someone with no account.
// It therefore never reads AuthContext and never sends an Authorization
// header: the slug in the URL is the whole credential, and attaching a token
// would only put one into logs that have no use for it.

const FORMAT_LABELS = {
    yolo: { label: "YOLO", hint: "Images, label files and data.yaml", icon: Package },
    coco: { label: "COCO", hint: "A single annotations JSON", icon: FileJson },
};

const num = (value) => (value == null ? "—" : Number(value).toLocaleString());

function Stat({ label, value }) {
    return (
        <div className="rounded-lg border bg-card p-4">
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</p>
            <p className="text-xl font-mono font-semibold mt-1">{value}</p>
        </div>
    );
}

export default function PublicDatasetPage() {
    const { slug } = useParams();
    const [retry, setRetry] = useState(0);
    const [card, setCard] = useState(null);
    const [state, setState] = useState("loading");

    useEffect(() => {
        if (!slug) return;
        setState("loading");
        let cancelled = false;
        (async () => {
            try {
                const res = await fetch(API_ENDPOINTS.PUBLIC.CARD(slug), { signal: AbortSignal.timeout(15000) });
                if (cancelled) return;
                if (res.ok) {
                    const data = await res.json();
                    if (cancelled) return;
                    if (!data.summary || !Array.isArray(data.formats)) throw new Error("Incomplete dataset card");
                    setCard(data);
                    setState("ready");
                } else {
                    // The server answers the same way for a slug that never
                    // existed and one that was revoked, and so does this page.
                    setState([404, 410].includes(res.status) ? "missing" : "error");
                }
            } catch {
                if (!cancelled) setState("error");
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [slug, retry]);

    if (state === "loading") {
        return (
            <main className="min-h-screen bg-background text-foreground flex items-center justify-center">
                <p className="text-sm text-muted-foreground">Loading dataset…</p>
            </main>
        );
    }

    if (state !== "ready") {
        return (
            <StatusPage icon={Database} title="Dataset unavailable" href="/" label="Go to homepage"
                action={state === "error" && <Button onClick={() => setRetry(n => n + 1)}>Try again</Button>}>
                {state === "error" ? "We couldn’t load the dataset. Check your connection and try again."
                    : "Check the link or ask the publisher whether this dataset is still shared."}
            </StatusPage>
        );
    }

    const { summary } = card;
    const splits = Object.entries(summary.splits || {});

    return (
        <main className="min-h-screen bg-background text-foreground">
            <div className="max-w-4xl mx-auto px-5 py-8">
                <Brand className="mb-10 text-2xl" />
                <header className="border-b border-border pb-6">
                    <p className="text-[11px] uppercase tracking-widest text-primary">
                        Published dataset
                    </p>
                    <h1 className="page-heading mt-2">{card.title}</h1>
                    {card.description && (
                        <p className="text-sm text-muted-foreground mt-3 whitespace-pre-line">
                            {card.description}
                        </p>
                    )}
                    <div className="flex items-center gap-4 mt-4 text-[11px] text-muted-foreground flex-wrap">
                        {card.license && (
                            <span className="flex items-center gap-1.5">
                                <Scale className="w-3.5 h-3.5" /> {card.license}
                            </span>
                        )}
                        {card.published_at && (
                            <span>
                                Published {new Date(card.published_at).toLocaleDateString()}
                            </span>
                        )}
                    </div>
                </header>

                <section className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-6">
                    <Stat label="Images" value={num(summary.total_images)} />
                    <Stat label="Boxes" value={num(summary.total_boxes)} />
                    <Stat label="Classes" value={num((summary.classes || []).length)} />
                    <Stat label="Splits" value={num(splits.length)} />
                </section>

                {splits.length > 0 && (
                    <section className="mt-4 flex flex-wrap gap-2">
                        {splits.map(([name, count]) => (
                            <span
                                key={name}
                                className="text-[11px] font-mono border border-border px-2 py-1 text-muted-foreground"
                            >
                                {name} {num(count)}
                            </span>
                        ))}
                    </section>
                )}

                {(summary.classes || []).length > 0 && (
                    <section className="mt-8">
                        <h2 className="text-sm uppercase tracking-widest text-foreground">Classes</h2>
                        <div className="mt-3 overflow-x-auto">
                            <table className="w-full text-xs">
                                <thead>
                                    <tr className="text-[11px] uppercase text-muted-foreground border-b border-border">
                                        <th className="text-left py-2 font-medium">Class</th>
                                        <th className="text-right py-2 font-medium">Boxes</th>
                                    </tr>
                                </thead>
                                <tbody className="font-mono">
                                    {summary.classes.map((entry) => (
                                        <tr key={entry.name} className="border-b border-border">
                                            <td className="py-2 font-sans text-foreground">{entry.name}</td>
                                            <td className="py-2 text-right text-muted-foreground">
                                                {num(entry.boxes)}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </section>
                )}

                {summary.preview_count > 0 && (
                    <section className="mt-8">
                        <h2 className="text-sm uppercase tracking-widest text-foreground">Samples</h2>
                        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 mt-3">
                            {Array.from({ length: summary.preview_count }, (_, index) => (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                    key={index}
                                    src={API_ENDPOINTS.PUBLIC.IMAGE(slug, index)}
                                    alt={`Sample ${index + 1} from ${card.title}`}
                                    loading="lazy"
                                    className="w-full aspect-square object-cover border border-border bg-muted"
                                />
                            ))}
                        </div>
                    </section>
                )}

                <section className="mt-8">
                    <h2 className="text-sm uppercase tracking-widest text-foreground">Download</h2>
                    {!card.downloads_enabled || !card.formats.length ? (
                        <p className="text-xs text-muted-foreground mt-3">
                            The publisher has turned downloads off for this dataset.
                        </p>
                    ) : (
                        <div className="flex flex-wrap gap-2 mt-3">
                            {card.formats.map((format) => {
                                const meta = FORMAT_LABELS[format] || {
                                    label: format,
                                    hint: "",
                                    icon: Download,
                                };
                                const Icon = meta.icon;
                                return (
                                    <a
                                        key={format}
                                        href={API_ENDPOINTS.PUBLIC.DOWNLOAD(slug, format)}
                                        className="flex items-center gap-2 rounded-md border border-primary/40 bg-card px-4 py-3 text-sm text-primary hover:bg-accent transition-colors"
                                    >
                                        <Icon className="w-3.5 h-3.5" />
                                        <span>
                                            {meta.label}
                                            {meta.hint && (
                                                <span className="text-muted-foreground ml-2 hidden sm:inline">
                                                    {meta.hint}
                                                </span>
                                            )}
                                        </span>
                                    </a>
                                );
                            })}
                        </div>
                    )}
                </section>

                <footer className="mt-12 pt-6 border-t border-border text-[11px] text-muted-foreground">
                    Published from a frozen dataset version, so this link keeps describing
                    the same data. Built with NebulaML.
                </footer>
            </div>
        </main>
    );
}
