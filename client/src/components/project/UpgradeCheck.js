"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Choice, Notice } from "@/components/ui/page";
import { Slider } from "@/components/ui/slider";
import ReviewImage from "@/components/project/ReviewImage";
import { useAuth } from "@/context/AuthContext";
import { API_ENDPOINTS } from "@/lib/config";
import { cn } from "@/lib/utils";

const VERDICTS = {
  better: ["Better than the live model", "It did better on images that neither model has trained on."],
  same: ["No clear difference", "Neither model was clearly better on images they have not trained on."],
  worse: ["Worse than the live model", "Keep the live model, or look at what changed before you switch."],
  unclear: ["Not enough evidence", "These images can’t show that it is safe to switch."],
};
const RESULTS = {
  better: "Better", same: "No clear difference", worse: "Worse", maybe: "Possibly worse",
  few: "Too few images", new: "New class", missing: "Never finds it",
};
const list = names => names.length > 4 ? `${names.slice(0, 4).join(", ")} and ${names.length - 4} more` : names.join(", ");
/** "3 tie, 1 person" */
const tally = boxes => {
  const counts = new Map();
  boxes.forEach(({ class_name }) => counts.set(class_name, (counts.get(class_name) || 0) + 1));
  return list([...counts].map(([name, count]) => `${count} ${name}`));
};
const images = n => `${n.toLocaleString()} ${n === 1 ? "image" : "images"}`;

/** What stops the images from settling it, and what would help. */
function reasons({ tuned, unknown_history, classes }) {
  const named = status => classes.filter(c => !c.ignored && c.status === status).map(c => c.name);
  const [few, maybe] = [named("few"), named("maybe")];
  return [
    unknown_history && "The version one of these models trained on was deleted, so some of these images may not be new to it.",
    tuned && "There were no unused test images, so other labeled images were used. Put more images in the test set.",
    few.length > 0 && `Fewer than 20 test images show ${list(few)}. Label more of them and put them in the test set.`,
    maybe.length > 0 && `${list(maybe)} may be worse, but it could be chance. More test images would tell.`,
  ].filter(Boolean);
}

function Result({ check, datasetId }) {
  const { token } = useAuth();
  const { result, verdict } = check;
  const [title, text] = VERDICTS[verdict];
  // Small changes in several classes can be clear together and not one by one.
  const together = ["better", "worse"].includes(verdict)
    && !result.classes.some(c => !c.ignored && (c.status === verdict || (verdict === "worse" && c.status === "missing")));
  const change = (live, now) => <span className="whitespace-nowrap">{live.toLocaleString()} <span aria-hidden="true">→</span><span className="sr-only"> then </span> {now.toLocaleString()}</span>;
  return (
    <>
      <p className={cn("text-xl font-semibold tracking-[-.03em]", verdict === "worse" && "text-destructive")}>{title}</p>
      <p className="mt-1.5 max-w-[38em] text-[15px] leading-relaxed text-muted-foreground">{text}{together && " No single class changed clearly, but all of them together did."}</p>
      {verdict === "unclear" && (
        <ul className="mt-3 max-w-[38em] list-disc space-y-1.5 pl-5 text-[15px] leading-relaxed">{reasons(result).map(reason => <li key={reason}>{reason}</li>)}</ul>
      )}
      <div className="relative mt-6 overflow-x-auto" tabIndex={0} role="region" aria-label="Comparison by class">
        <table className="data-table">
          <caption className="sr-only">Live model, then new model, for each class</caption>
          <thead><tr><th scope="col">Class</th><th scope="col">Labeled</th><th scope="col">Found, live → new</th><th scope="col">False alarms, live → new</th><th scope="col">Result</th></tr></thead>
          <tbody>
            {result.classes.map(c => (
              <tr key={c.name} className={c.ignored ? "text-muted-foreground" : undefined}>
                <th scope="row" className="!border-border !text-sm !text-foreground"><span className="block max-w-[180px] truncate" title={c.name}>{c.name}</span></th>
                <td>{c.labeled.toLocaleString()}</td>
                <td>{change(c.live_found, c.new_found)}</td>
                <td>{change(c.live_false, c.new_false)}</td>
                <td className={cn("whitespace-nowrap", !c.ignored && { better: "font-medium text-primary", worse: "font-medium text-destructive", missing: "font-medium text-destructive", maybe: "text-amber-700" }[c.status])}>
                  {RESULTS[c.status]}{c.ignored && ", ignored"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {result.regressions.length > 0 && (
        <div className="mt-8">
          <h4 className="text-base font-medium">What the new model gets wrong and the live one doesn’t</h4>
          <p className="mt-1.5 text-[15px] leading-relaxed text-muted-foreground">
            {result.regressed_images > result.regressions.length ? `The first ${result.regressions.length} of ${images(result.regressed_images)}. ` : ""}
            <span className="text-amber-700">Orange</span> marks an object it misses, <span className="text-primary">blue</span> a false alarm.
          </p>
          <ul className="mt-4 grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-3">
            {result.regressions.map(item => (
              <li key={item.image_id} className="min-w-0">
                <span className="relative block aspect-[4/3] overflow-hidden rounded bg-muted">
                  <ReviewImage src={API_ENDPOINTS.ANNOTATIONS.GET_THUMBNAIL(datasetId, item.filename, token, 320)} uncertain={item.lost} confident={item.added} />
                </span>
                <span className="mt-2 block truncate text-sm font-medium" title={item.name}>{item.name}</span>
                <span className="block text-sm text-muted-foreground">
                  {[item.lost.length && `Misses: ${tally(item.lost)}`, item.added.length && `False alarms: ${tally(item.added)}`].filter(Boolean).join(". ")}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** How the chosen model compares with the live one. `check` is undefined while loading. */
export default function UpgradeCheck({ check, live, dataset, saving, onCompare, onSettings, onRetry }) {
  const [confidence, setConfidence] = useState(null);
  const shown = confidence ?? live.check_confidence;
  const busy = check?.status === "queued" || check?.status === "running";
  const done = check?.status === "done";
  const outdated = done && check.result.confidence !== live.check_confidence;
  const ignored = live.ignored_classes;
  const toggle = name => onSettings(live.check_confidence, ignored.includes(name) ? ignored.filter(c => c !== name) : [...ignored, name]);

  return (
    <div className="mt-8 border-t border-input pt-6">
      {check === undefined && <p role="status" className="text-muted-foreground">Loading the comparison…</p>}
      {check === false && <p role="alert" className="text-muted-foreground">We could not load the comparison. <button onClick={onRetry} className="font-medium text-primary underline underline-offset-4">Try again</button></p>}
      {check === null && (
        <>
          <p className="text-xl font-semibold tracking-[-.03em]">Compare before you switch</p>
          <p className="mb-4 mt-1.5 max-w-[38em] text-[15px] leading-relaxed text-muted-foreground">See whether this model is really better than the live one, on images neither has trained on.</p>
        </>
      )}
      {busy && (
        <div role="status">
          <p className="text-xl font-semibold tracking-[-.03em]">Comparing with the live model</p>
          <p className="mt-1.5 text-[15px] tabular-nums text-muted-foreground">
            {check.total ? `${check.progress.toLocaleString()} of ${images(check.total)}.` : "Waiting to start."} You can leave this page.
          </p>
          <div className="mt-4 h-1 bg-secondary"><div className="h-full bg-primary transition-[width]" style={{ width: `${check.total ? check.progress / check.total * 100 : 0}%` }} /></div>
        </div>
      )}
      {check?.status === "failed" && <div className="mb-4"><Notice tone="error" role="alert" title="The models could not be compared">{check.error}</Notice></div>}
      {done && <Result check={check} datasetId={dataset.id} />}

      {check !== undefined && check !== false && !busy && (
        <div className={cn("flex flex-wrap items-center gap-x-5 gap-y-3", done && "mt-6")}>
          <Button variant="outline" disabled={saving} onClick={onCompare}>{check ? "Compare again" : "Compare with the live model"}</Button>
          {done && (
            <p className="min-w-0 text-sm text-muted-foreground">
              {outdated ? "The confidence has changed since this comparison." : `${images(check.result.images)} at ${Math.round(check.result.confidence * 100)}% confidence, ${new Date(check.finished_at).toLocaleDateString(undefined, { dateStyle: "medium" })}`}
            </p>
          )}
        </div>
      )}

      <details className="group mt-6">
        <summary className="inline-flex min-h-11 cursor-pointer items-center text-[15px] font-medium text-primary hover:underline">Comparison settings</summary>
        <div className="mt-3 max-w-md">
          <div className="flex justify-between text-sm font-medium"><span>Confidence your apps use</span><span className="tabular-nums">{Math.round(shown * 100)}%</span></div>
          <Slider className="mt-1" aria-label="Confidence your apps use" min={0.05} max={0.95} step={0.05} value={[shown]} disabled={saving}
            onValueChange={([value]) => setConfidence(value)} onValueCommit={([value]) => onSettings(value, ignored).finally(() => setConfidence(null))} />
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">Match what your code sends. The API uses 25% if it sends nothing.</p>
        </div>
        <fieldset className="mt-6 max-w-md" disabled={saving}>
          <legend className="text-sm font-medium">Classes that must not get worse</legend>
          <div className="mt-2 max-h-72 overflow-y-auto border-t">
            {(dataset.classes || []).map(name => <Choice key={name} className="py-3" selected={!ignored.includes(name)} title={name} onClick={() => toggle(name)} />)}
          </div>
        </fieldset>
      </details>
    </div>
  );
}
