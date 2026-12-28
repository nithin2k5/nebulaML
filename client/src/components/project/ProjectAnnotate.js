"use client";

import { EmptyState, PageHeader } from "@/components/ui/page";
import { Progress } from "@/components/ui/progress";
import { Button } from "@/components/ui/button";
import { ArrowRight } from "lucide-react";
import { useRouter } from "next/navigation";

export default function ProjectAnnotate({ dataset, stats, onNavigate }) {
    const router = useRouter();

    const total = stats?.total_images || 0;
    const annotated = stats?.annotated_images || 0;
    const unannotated = total - annotated;
    const progress = total > 0 ? (annotated / total) * 100 : 0;
    const isComplete = total > 0 && unannotated === 0;


    const admin = ["owner", "admin"].includes(dataset.your_role);

    if (!total) return (
        <EmptyState as="h2" className="min-h-[360px]" title="No images yet"
            action={<Button size="lg" className="gap-6" onClick={() => onNavigate?.("upload")}>Go to upload <ArrowRight /></Button>}>
            Upload images first, then come back to label them.
        </EmptyState>
    );

    return (
        <div>
            <PageHeader title="Annotate" actions={
                <Button size="lg" className="gap-6" onClick={() => router.push(`/annotate?dataset=${dataset.id}`)}>Open the annotator <ArrowRight /></Button>
            }>Draw boxes, trace shapes and type text on your images, by hand or with a model’s first guess.</PageHeader>

            <section className="border-y border-input py-8" aria-label="Annotation progress">
                <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-3">
                    <p className="text-[clamp(56px,9vw,128px)] font-semibold leading-[.82] tracking-[-.07em] tabular-nums">{Math.round(progress)}%</p>
                    <p className="text-lg tabular-nums text-muted-foreground">{annotated.toLocaleString()} of {total.toLocaleString()} images labeled</p>
                </div>
                <Progress className="mt-8 h-2" aria-label="Images labeled" value={progress} />
            </section>

            {isComplete && admin && (
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-input py-6">
                    <div><p className="text-lg font-medium">Every image is labeled.</p><p className="mt-1 text-[15px] text-muted-foreground">Freeze a version to start training on it.</p></div>
                    <Button variant="secondary" onClick={() => onNavigate?.("generate")}>Generate a version <ArrowRight /></Button>
                </div>
            )}

            <div className="mt-12 grid gap-x-14 gap-y-10 md:grid-cols-3">
                {[["To label", unannotated, "unlabeled", unannotated > 0 ? "Start labeling" : "All done"], ["Labeled", annotated, "annotated", "Review labels"]].map(([label, count, filter, action]) => (
                    <section key={label} className="border-t border-input pt-4">
                        <h3 className="text-[15px] text-muted-foreground">{label}</h3>
                        <p className="mt-1.5 text-[44px] font-semibold leading-none tracking-[-.05em] tabular-nums">{count.toLocaleString()}</p>
                        <Button className="mt-6" variant="outline" disabled={!count} onClick={() => router.push(`/annotate?dataset=${dataset.id}&filter=${filter}`)}>{action}</Button>
                    </section>
                ))}
                <section className="border-t border-input pt-4">
                    <h3 className="text-[15px] text-muted-foreground">Classes</h3>
                    <p className="mt-1.5 text-[44px] font-semibold leading-none tracking-[-.05em] tabular-nums">{dataset.classes?.length || 0}</p>
                    <p className="mt-6 max-h-40 overflow-y-auto text-base leading-relaxed">{dataset.classes?.join(", ")}</p>
                </section>
            </div>
        </div>
    );
}
