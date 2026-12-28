import { Notice } from "@/components/ui/page";

/** The dataset checks that run before a version is frozen or a model is trained. */
export default function QualityCheck({ result, passed }) {
  const { quality_score: score, blockers = [], warnings = [], can_train: ready } = result;
  return (
    <section className="grid gap-x-14 gap-y-5 border-y border-input py-6 lg:grid-cols-[auto_minmax(0,1fr)]" aria-label="Dataset quality">
      <div>
        <p className="text-[15px] text-muted-foreground">Dataset quality</p>
        <p className="mt-1.5 text-[clamp(34px,3.4vw,48px)] font-semibold leading-none tracking-[-.05em] tabular-nums">
          {score}<span className="text-[.5em] font-normal tracking-normal text-muted-foreground"> / 100</span></p>
      </div>
      <div className="[&>:first-child]:pt-0 [&>:last-child]:border-0 [&>:last-child]:pb-0">
        {blockers.map((item, i) => <Notice key={"b" + i} tone="error" title={"Blocker: " + item.message}>{item.suggestion}</Notice>)}
        {warnings.map((item, i) => <Notice key={"w" + i} title={"Warning: " + item.message}>{item.suggestion}</Notice>)}
        {ready && !blockers.length && !warnings.length && <Notice tone="info" title={passed} />}
      </div>
    </section>
  );
}
