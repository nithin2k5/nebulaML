"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { ArrowDown, Database } from "lucide-react";

import Brand from "@/components/Brand";
import StatusPage from "@/components/StatusPage";
import { BarList, Facts, Stats } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { API_ENDPOINTS } from "@/lib/config";

// The one page in this application that renders for someone with no account.
// It therefore never reads AuthContext and never sends an Authorization
// header: the slug in the URL is the whole credential, and attaching a token
// would only put one into logs that have no use for it.

const FORMAT_LABELS = {
    yolo: { label: "YOLO", hint: "Images, one text file each and data.yaml" },
    coco: { label: "COCO", hint: "Images and one annotations JSON" },
};

const num = (value) => (value == null ? "—" : Number(value).toLocaleString());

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

    if (state === "loading") return <main className="grid min-h-[100dvh] place-items-center"><p role="status" className="text-muted-foreground">Loading dataset…</p></main>;

    if (state !== "ready") {
        return (
            <StatusPage icon={Database} title="Dataset unavailable" href="/" label="Go to homepage"
                action={state === "error" && <Button size="lg" onClick={() => setRetry(n => n + 1)}>Try again</Button>}>
                {state === "error" ? "We couldn’t load the dataset. Check your connection and try again."
                    : "Check the link or ask the publisher whether this dataset is still shared."}
            </StatusPage>
        );
    }

    const { summary } = card;
    const splits = Object.entries(summary.splits || {});
    const classes = summary.classes || [];
    const downloads = card.downloads_enabled && card.formats.length > 0;

    return (
        <div className="min-h-[100dvh]">
            <header className="border-b">
                <div className="mx-auto flex h-[68px] max-w-[1360px] items-center justify-between px-5 sm:px-8">
                    <Brand className="text-[21px]" />
                    <a href="/register" className="text-[15px] font-medium text-primary underline-offset-4 hover:underline">Create an account</a>
                </div>
            </header>
            <main className="mx-auto max-w-[1360px] px-5 pb-24 pt-12 sm:px-8 sm:pt-20">
                <h1 className="max-w-[14ch] text-[clamp(48px,9vw,132px)] font-semibold leading-[.88] tracking-[-.065em] [overflow-wrap:anywhere]">{card.title}</h1>
                <div className="mt-10 grid gap-x-16 gap-y-8 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
                    <div>
                        {card.description && <p className="max-w-[38em] whitespace-pre-line text-lg leading-relaxed sm:text-xl">{card.description}</p>}
                        <p className="mt-5 flex flex-wrap gap-x-6 gap-y-1 text-[15px] text-muted-foreground">
                            {card.license && <span>{card.license}</span>}
                            {card.published_at && <span>Published {new Date(card.published_at).toLocaleDateString()}</span>}
                        </p>
                    </div>
                    {downloads && <Button size="lg" className="w-fit gap-6" asChild><a href="#download">Download <ArrowDown /></a></Button>}
                </div>

                {summary.preview_count > 0 && (
                    <section className="mt-14 grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-4" aria-label="Sample images">
                        {Array.from({ length: summary.preview_count }, (_, index) => (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                                key={index}
                                src={API_ENDPOINTS.PUBLIC.IMAGE(slug, index)}
                                alt={`Sample ${index + 1} from ${card.title}`}
                                loading="lazy"
                                className="aspect-[4/3] w-full rounded bg-muted object-cover"
                            />
                        ))}
                    </section>
                )}

                <Stats className="mt-16" items={[
                    ["Images", num(summary.total_images)], ["Boxes", num(summary.total_boxes)],
                    ["Classes", num(classes.length)], ["Splits", num(splits.length)],
                ]} />

                <div className="mt-16 grid gap-x-16 gap-y-14 lg:grid-cols-2">
                    {classes.length > 0 && (
                        <section className="min-w-0">
                            <h2 className="section-heading mb-6 border-b border-input pb-4">Boxes by class</h2>
                            <BarList items={classes.map(entry => [entry.name, entry.boxes || 0])} />
                        </section>
                    )}
                    {splits.length > 0 && (
                        <section className="min-w-0">
                            <h2 className="section-heading border-b border-input pb-4">Images by split</h2>
                            <Facts items={splits.map(([name, count]) => [{ train: "Training", val: "Validation", test: "Test" }[name] || name, num(count)])} />
                        </section>
                    )}
                </div>

                <section id="download" className="mt-16 scroll-mt-6">
                    <h2 className="section-heading border-b border-input pb-4">Download</h2>
                    {!downloads ? (
                        <p className="py-5 text-[17px] text-muted-foreground">The publisher has turned downloads off for this dataset.</p>
                    ) : card.formats.map((format) => {
                        const meta = FORMAT_LABELS[format] || { label: format, hint: "" };
                        return (
                            <a key={format} href={API_ENDPOINTS.PUBLIC.DOWNLOAD(slug, format)} className="group flex items-center justify-between gap-6 border-b py-6 hover:text-primary">
                                <span><span className="block text-2xl font-semibold tracking-[-.04em]">{meta.label}</span>
                                    {meta.hint && <span className="mt-1 block text-[15px] text-muted-foreground">{meta.hint}</span>}</span>
                                <ArrowDown size={22} aria-hidden="true" className="shrink-0 text-primary transition-transform group-hover:translate-y-1" />
                            </a>
                        );
                    })}
                </section>
                <p className="mt-10 max-w-[60ch] text-[15px] leading-relaxed text-muted-foreground">This page describes a frozen version of the dataset, so what you download stays the same.</p>
            </main>
        </div>
    );
}
