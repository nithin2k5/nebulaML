"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { API_ENDPOINTS } from "@/lib/config";
import { usePolling } from "@/lib/usePolling";
import { Columns, EmptyState, Notice, PageHeader, Stats } from "@/components/ui/page";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { ArrowRight } from "lucide-react";

// The five failure kinds the server reports, with the reading each one implies.
// Keeping the explanation next to the label is the difference between a
// histogram and something a person can act on.
const ERROR_KINDS = [
    {
        id: "background",
        label: "Invented",
        hint: "Predicted an object where there is nothing. Images without any objects often help.",
    },
    {
        id: "wrong_class",
        label: "Wrong class",
        hint: "Found the object, named it wrong. Those classes need clearer examples.",
    },
    {
        id: "poor_localisation",
        label: "Loose box",
        hint: "Right class, but the box is too loose to count. Check how tightly your labels fit.",
    },
    {
        id: "duplicate",
        label: "Duplicate",
        hint: "A second box on an object already found. Usually the overlap filter is too permissive.",
    },
    {
        id: "missed",
        label: "Missed",
        hint: "A labeled object the model did not find.",
    },
];

const SORTS = [
    { id: "precision", label: "Worst precision" },
    { id: "recall", label: "Worst recall" },
    { id: "errors", label: "Most errors" },
    { id: "false_positives", label: "Most false positives" },
    { id: "false_negatives", label: "Most misses" },
];

const pct = (value) =>
    value === null || value === undefined ? "—" : `${(value * 100).toFixed(1)}%`;

export default function ProjectEvaluate({ dataset, jobs }) {
    const { token } = useAuth();

    const [selectedJob, setSelectedJob] = useState("");
    const [versions, setVersions] = useState([]);
    // "" means the live annotations table; otherwise a frozen version's id.
    const [source, setSource] = useState("");
    const [evaluation, setEvaluation] = useState(null);
    const [runningId, setRunningId] = useState(null);
    const [progress, setProgress] = useState(null);
    const [loading, setLoading] = useState(false);

    // Error browser
    const [kind, setKind] = useState("");
    const [normalized, setNormalized] = useState(false);
    const [cell, setCell] = useState(null);
    const [sort, setSort] = useState("precision");
    const [images, setImages] = useState([]);
    const [imagesTotal, setImagesTotal] = useState(0);

    // Comparison
    const [history, setHistory] = useState([]);
    const [compareWith, setCompareWith] = useState("");
    const [comparison, setComparison] = useState(null);

    const authHeaders = useMemo(
        () => ({ Authorization: `Bearer ${token}` }),
        [token]
    );

    // --- completed training runs for this dataset -------------------------
    useEffect(() => {
        if (!jobs.some(job => job.job_id === selectedJob)) {
            setSelectedJob(jobs[0]?.job_id || "");
        }
    }, [jobs, selectedJob]);

    // --- frozen versions available to score against -----------------------
    const fetchVersions = useCallback(async () => {
        if (!token || !dataset?.id) return;
        try {
            const res = await fetch(API_ENDPOINTS.TRAINING.VERSIONS_LIST(dataset.id), {
                headers: authHeaders,
            });
            if (!res.ok) return;
            const data = await res.json();
            setVersions(data.versions || []);
        } catch {
            // Without versions the picker offers live labels only, which works.
        }
    }, [token, authHeaders, dataset?.id]);

    useEffect(() => {
        fetchVersions();
    }, [fetchVersions]);

    // --- the latest evaluation for the selected run -----------------------
    const fetchLatest = useCallback(async () => {
        if (!selectedJob || !token) return;
        setLoading(true);
        try {
            const res = await fetch(API_ENDPOINTS.EVALUATION.LATEST(selectedJob), {
                headers: authHeaders,
            });
            if (!res.ok) {
                setEvaluation(null);
                return;
            }
            const data = await res.json();
            setEvaluation(data.evaluation || null);
        } catch {
            setEvaluation(null);
        } finally {
            setLoading(false);
        }
    }, [selectedJob, token, authHeaders]);

    const fetchHistory = useCallback(async () => {
        if (!selectedJob || !token) return;
        try {
            const res = await fetch(API_ENDPOINTS.EVALUATION.HISTORY(selectedJob), {
                headers: authHeaders,
            });
            if (res.ok) {
                const data = await res.json();
                setHistory(data.evaluations || []);
            }
        } catch {
            setHistory([]);
        }
    }, [selectedJob, token, authHeaders]);

    useEffect(() => {
        setEvaluation(null);
        setImages([]);
        setComparison(null);
        setCompareWith("");
        fetchLatest();
        fetchHistory();
    }, [fetchLatest, fetchHistory]);

    // --- run an evaluation ------------------------------------------------
    const runEvaluation = async () => {
        if (!selectedJob) return;
        try {
            const res = await fetch(API_ENDPOINTS.EVALUATION.RUN, {
                method: "POST",
                headers: { ...authHeaders, "Content-Type": "application/json" },
                body: JSON.stringify({
                    job_id: selectedJob,
                    split: "test",
                    // Omitted entirely when scoring live labels, so the server
                    // keeps its own default rather than being sent an empty id.
                    ...(source ? { version_id: source } : {}),
                }),
            });
            const data = await res.json();
            if (!res.ok) {
                toast.error(data.detail || "Could not start evaluation");
                return;
            }
            setRunningId(data.evaluation_id);
            setProgress({ progress: 0, total: 0 });
            toast.success("Evaluation started");
        } catch {
            toast.error("Could not start evaluation");
        }
    };

    usePolling(
        async () => {
            if (!runningId) return;
            try {
                const res = await fetch(API_ENDPOINTS.EVALUATION.STATUS(runningId), {
                    headers: authHeaders,
                });
                if (!res.ok) {
                    setRunningId(null);
                    return;
                }
                const job = await res.json();
                setProgress(job);
                if (job.status === "completed") {
                    setRunningId(null);
                    toast.success("Evaluation complete");
                    fetchLatest();
                    fetchHistory();
                } else if (job.status === "failed") {
                    setRunningId(null);
                    toast.error(job.error || "Evaluation failed");
                }
            } catch {
                setRunningId(null);
            }
        },
        { intervalMs: 2500, idleIntervalMs: 0, active: !!runningId, enabled: !!runningId }
    );

    // --- error browser ----------------------------------------------------
    const fetchImages = useCallback(async () => {
        if (!evaluation?.id || !token) return;
        const params = new URLSearchParams({ sort, limit: "40" });
        if (kind) params.set("kind", kind);
        try {
            const res = await fetch(
                API_ENDPOINTS.EVALUATION.IMAGES(evaluation.id, `?${params}`),
                { headers: authHeaders }
            );
            if (!res.ok) return;
            const data = await res.json();
            setImages(data.images || []);
            setImagesTotal(data.total || 0);
        } catch {
            setImages([]);
        }
    }, [evaluation?.id, token, authHeaders, sort, kind]);

    useEffect(() => {
        fetchImages();
    }, [fetchImages]);

    // --- comparison -------------------------------------------------------
    const runComparison = async (otherId) => {
        setCompareWith(otherId);
        if (!otherId || !evaluation?.id) {
            setComparison(null);
            return;
        }
        try {
            const res = await fetch(
                API_ENDPOINTS.EVALUATION.COMPARE(otherId, evaluation.id),
                { headers: authHeaders }
            );
            const data = await res.json();
            if (!res.ok) {
                toast.error(data.detail || "Could not compare");
                return;
            }
            setComparison(data);
        } catch {
            toast.error("Could not compare");
        }
    };

    // --- render -----------------------------------------------------------
  if (jobs.length === 0) {
    return (
      <EmptyState as="h2" className="min-h-[360px]" title="No trained runs yet">
        Train a model first. Evaluation scores a finished run against images it
        has not seen and shows you which ones it gets wrong.
      </EmptyState>
    );
  }

    const metrics = evaluation?.metrics || {};
    const errorKinds = evaluation?.error_kinds || {};
    const sweep = evaluation?.confidence_sweep || [];
    const best = evaluation?.best_operating_point || null;
    const confusion = evaluation?.class_confusion || [];
    const matrix = evaluation?.confusion_matrix?.matrix || [];
    const matrixLabels = [...(dataset?.classes || []), "background"];
    const totals = matrix.map(row => row.reduce((sum, n) => sum + n, 0));
    const matrixMax = matrix.reduce((max, row) => row.reduce((value, n) => Math.max(value, n), max), 1);
    const selected = cell?.evaluation === evaluation?.id ? cell : null;
    const perClass = evaluation?.per_class_metrics || [];
    const maxSweepF1 = Math.max(...sweep.map((p) => p.f1 || 0), 0.0001);

  const select = "h-11 min-w-0 max-w-full rounded border border-input px-3 text-[15px]";
  const regression = comparison?.summary?.worst_regression;

  return (
    <div className="pb-10">
      <PageHeader title="Evaluate" actions={<>
        <select aria-label="Training run" className={select} value={selectedJob} onChange={(e) => setSelectedJob(e.target.value)}>
          {jobs.map((job) => (
            <option key={job.job_id} value={job.job_id}>
              {job.config?.model_name || job.model_name || "Run"} · {job.job_id.slice(0, 8)}
            </option>
          ))}
        </select>
        {versions.length > 0 && (
          <select aria-label="Labels to score against" className={select} value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">Current labels</option>
            {versions.map((version) => (
              <option key={version.id} value={version.id}>
                Version {version.version_number}{version.name ? ` · ${version.name}` : ""}
              </option>
            ))}
          </select>
        )}
        <Button onClick={runEvaluation} disabled={!!runningId}>{runningId ? "Evaluating…" : "Run evaluation"} <ArrowRight /></Button>
      </>}>Score a run on images it hasn’t trained on, then see what it got wrong and why.</PageHeader>

      {runningId && (
        <div role="status" className="mb-10 border-y border-input py-5">
          <p className="font-medium">{progress?.total ? `${progress.progress ?? 0} of ${progress.total} images scored` : "Loading the model and the images…"}</p>
          <Progress className="mt-4" aria-label="Images scored" value={progress?.total ? 100 * (progress.progress ?? 0) / progress.total : 0} />
        </div>
      )}

      {!evaluation && !loading && !runningId && (
        <EmptyState title="This run has not been evaluated">
          Training reports a single mAP number. An evaluation shows which objects
          were missed, which boxes were invented and where to set the confidence threshold.
        </EmptyState>
      )}

      {evaluation && (
        <>
          <Stats items={[
            ["mAP@50", pct(metrics.map50)],
            ["mAP@50-95", pct(metrics["map50-95"])],
            ["Precision", pct(metrics.precision)],
            ["Recall", pct(metrics.recall)],
          ]} />
          <p className="mt-7 max-w-[75ch] text-[15px] leading-relaxed text-muted-foreground">
            Scored on {evaluation.images_evaluated} images from the {evaluation.split} split,
            at IoU {evaluation.iou_threshold} and confidence {evaluation.conf_threshold},
            against {evaluation.version_id ? "the labels in a frozen version" : "the current labels"}.
            {evaluation.split === "all-annotated" && (
              <span className="text-amber-700">
                {" "}This project has no test or validation split, so these numbers
                include images the model trained on. Treat them as optimistic.
              </span>
            )}
          </p>

          <section className="mt-16">
            <h3 className="section-heading">How it fails</h3>
            <p className="mt-2 text-[15px] text-muted-foreground">Every mistake, sorted by the kind of fix it needs. Choose one to filter the images below.</p>
            <div className="mt-5 grid border-t border-input sm:grid-cols-5">
              {ERROR_KINDS.map((entry) => {
                const isActive = kind === entry.id;
                return (
                  <button key={entry.id} type="button" aria-pressed={isActive} onClick={() => setKind(isActive ? "" : entry.id)}
                    className={cn("flex items-baseline justify-between gap-3 border-b px-4 py-4 text-left sm:block sm:border-l sm:py-5 sm:first:border-l-0",
                      isActive ? "bg-primary text-white" : "hover:bg-muted")}>
                    <span className="block text-[clamp(30px,3.4vw,48px)] font-semibold leading-none tracking-[-.05em] tabular-nums">{errorKinds[entry.id] || 0}</span>
                    <span className="block text-[15px] sm:mt-2">{entry.label}</span>
                  </button>
                );
              })}
            </div>
            <p role="status" className="mt-4 min-h-6 text-[15px]">{ERROR_KINDS.find((e) => e.id === kind)?.hint}</p>
          </section>

          <div className="mt-14 grid gap-x-16 gap-y-14 lg:grid-cols-2">
            {sweep.length > 0 && (
              <section className="min-w-0">
                <h3 className="section-heading">Where to set the threshold</h3>
                <p className="mb-6 mt-2 text-[15px] leading-relaxed text-muted-foreground">
                  {best ? `F1 peaks at ${best.threshold}, with precision ${pct(best.precision)} and recall ${pct(best.recall)}.` : "Precision and recall across thresholds."}
                </p>
                <Columns caption="F1 by confidence threshold" start={sweep[0]?.threshold} end={sweep[sweep.length - 1]?.threshold}
                  items={sweep.map((point) => ({
                    value: (point.f1 || 0) / maxSweepF1, strong: best && point.threshold === best.threshold,
                    label: `${point.threshold}: precision ${pct(point.precision)}, recall ${pct(point.recall)}, F1 ${pct(point.f1)}`,
                  }))} />
              </section>
            )}
            {confusion.length > 0 && (
              <section className="min-w-0">
                <h3 className="section-heading">Classes it mixes up</h3>
                <p className="mb-4 mt-2 text-[15px] text-muted-foreground">Only pairs that collided at least once.</p>
                <ul className="border-t border-input">
                  {confusion.slice(0, 8).map((row) => (
                    <li key={`${row.actual}->${row.predicted}`} className="flex items-baseline justify-between gap-4 border-b py-3.5">
                      <span><span className="font-medium">{row.actual}</span><span className="text-muted-foreground"> called </span><span className="font-medium">{row.predicted}</span></span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">{row.count} {row.count === 1 ? "time" : "times"}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>

          {matrix.length > 0 && (
            <section className="mt-16">
              <h3 className="section-heading">Confusion matrix</h3>
              <p className="mt-2 max-w-[70ch] text-[15px] leading-relaxed text-muted-foreground">
                Rows are what each object really was, columns are what the model called it.
                Boxes are paired whatever their label, so a mislabeled object shows up as a mix-up
                and not as one miss plus one invention.
              </p>
              <div className="mb-4 mt-5 flex flex-wrap items-center justify-between gap-x-8 gap-y-2">
                <p role="status" className="text-[15px] font-medium">{selected ? selected.description : "Select a cell to see its count and share."}</p>
                <label className="flex min-h-9 cursor-pointer items-center gap-2.5 text-[15px]">
                  <input type="checkbox" className="h-4 w-4" checked={normalized} onChange={event => setNormalized(event.target.checked)} />
                  Show percentages within each actual class
                </label>
              </div>
              <div className="overflow-x-auto" role="group" aria-label="Scrollable table" tabIndex={0}>
                <table className="w-full min-w-max border-separate border-spacing-0.5 text-[15px]">
                  <thead>
                    <tr>
                      <th className="p-2 text-left text-sm font-normal text-muted-foreground">Actual ↓ Predicted →</th>
                      {matrixLabels.map((label) => <th key={label} scope="col" className="p-2 text-center text-sm font-medium">{label}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {matrix.map((row, rowIndex) => (
                      <tr key={matrixLabels[rowIndex] || rowIndex}>
                        <th scope="row" className="p-2 pr-5 text-left font-medium">{matrixLabels[rowIndex]}</th>
                        {row.map((value, colIndex) => {
                          const share = value / ((normalized ? totals[rowIndex] : matrixMax) || 1);
                          const isSelected = selected?.row === rowIndex && selected?.column === colIndex;
                          return (
                            <td key={colIndex} className="p-0" style={{ background: !value ? "#f5f8ff" : share > 0.5 ? `color-mix(in srgb, #1537b5 ${(share - 0.5) * 200}%, #2254ed)` : `rgb(34 84 237 / ${0.08 + share * 0.7})` }}>
                              <button type="button"
                                className={cn("h-14 w-full min-w-20 px-2 text-center tabular-nums hover:outline hover:outline-2 hover:outline-[#0a1743]",
                                  share > 0.5 ? "text-white" : value ? "text-navy" : "text-muted-foreground", isSelected && "outline outline-2 outline-[#0a1743]")}
                                aria-label={matrixLabels[rowIndex] + " predicted as " + matrixLabels[colIndex] + ", " + value}
                                aria-pressed={isSelected}
                                onClick={() => setCell({
                                  evaluation: evaluation.id, row: rowIndex, column: colIndex,
                                  description: matrixLabels[rowIndex] + " → " + matrixLabels[colIndex] +
                                    " · " + value + " of " + totals[rowIndex] +
                                    (totals[rowIndex] ? " (" + (100 * value / totals[rowIndex]).toFixed(1) + "%)" : ""),
                                })}>
                                {normalized ? (totals[rowIndex] ? (100 * value / totals[rowIndex]).toFixed(1) + "%" : "—") : value}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {perClass.length > 0 && (
            <section className="mt-16">
              <h3 className="section-heading">Results by class</h3>
              <p className="mb-1 mt-2 text-[15px] text-muted-foreground">Weakest first. That is where new labels help most.</p>
              <div className="overflow-x-auto" role="group" aria-label="Scrollable table" tabIndex={0}>
                <table className="data-table">
                  <thead><tr>{["Class", "mAP@50", "Precision", "Recall"].map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
                  <tbody>
                    {[...perClass].sort((a, b) => (a.mAP50 || 0) - (b.mAP50 || 0)).map((row) => (
                      <tr key={row.class_name}><td className="font-medium">{row.class_name}</td><td>{pct(row.mAP50)}</td><td>{pct(row.precision)}</td><td>{pct(row.recall)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section className="mt-16">
            <div className="mb-2 flex flex-wrap items-end justify-between gap-4">
              <div>
                <h3 className="section-heading">Images, worst first</h3>
                <p className="mt-2 text-[15px] text-muted-foreground">{imagesTotal} {imagesTotal === 1 ? "image" : "images"}{kind ? ` with “${ERROR_KINDS.find((e) => e.id === kind)?.label}” mistakes` : ""}</p>
              </div>
              <select aria-label="Sort images" className={select} value={sort} onChange={(e) => setSort(e.target.value)}>
                {SORTS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
              </select>
            </div>
            {images.length === 0 ? <p className="border-t border-input py-6 text-muted-foreground">Nothing matches this filter.</p> : (
              <div className="overflow-x-auto" role="group" aria-label="Scrollable table" tabIndex={0}>
                <table className="data-table">
                  <thead><tr>{["Image", "Correct", "Invented", "Missed", "Precision", "Recall"].map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
                  <tbody>
                    {images.map((row) => (
                      <tr key={row.image_id}>
                        <td className="max-w-[260px] truncate font-medium" title={row.filename}>{row.filename}</td>
                        <td>{row.tp}</td>
                        <td className={cn(row.fp > 0 && "font-medium text-amber-700")}>{row.fp}</td>
                        <td className={cn(row.fn > 0 && "font-medium text-destructive")}>{row.fn}</td>
                        <td>{pct(row.precision_score)}</td>
                        <td>{pct(row.recall_score)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {history.length > 1 && (
            <section className="mt-16">
              <div className="flex flex-wrap items-end justify-between gap-4 border-b border-input pb-4">
                <div>
                  <h3 className="section-heading">Compare with an earlier evaluation</h3>
                  <p className="mt-2 text-[15px] text-muted-foreground">Change per class, largest drop first.</p>
                </div>
                <select aria-label="Evaluation to compare with" className={select} value={compareWith} onChange={(e) => runComparison(e.target.value)}>
                  <option value="">Choose an evaluation</option>
                  {history.filter((row) => row.id !== evaluation.id).map((row) => <option key={row.id} value={row.id}>{row.split} · {row.id.slice(0, 8)}</option>)}
                </select>
              </div>
              {comparison && <>
                {regression ? (
                  <Notice tone="error" title={`${regression.class_name} lost ${Math.abs(regression.delta * 100).toFixed(1)} points of ${comparison.metric}`}>
                    Overall mAP@50 went from {pct(comparison.a.metrics?.map50)} to {pct(comparison.b.metrics?.map50)}.
                  </Notice>
                ) : (
                  <Notice tone="info" title="No class got worse">{comparison.summary?.improved || 0} improved.</Notice>
                )}
                <div className="overflow-x-auto" role="group" aria-label="Scrollable table" tabIndex={0}>
                  <table className="data-table">
                    <thead><tr>{["Class", "Before", "After", "Change"].map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
                    <tbody>
                      {(comparison.per_class || []).map((row) => (
                        <tr key={row.class_name}>
                          <td className="font-medium">{row.class_name}</td><td>{pct(row.a)}</td><td>{pct(row.b)}</td>
                          <td className={cn("font-medium", row.delta < 0 ? "text-destructive" : row.delta > 0 ? "text-emerald-700" : "text-muted-foreground")}>
                            {row.delta === null ? row.status : `${row.delta > 0 ? "+" : ""}${(row.delta * 100).toFixed(1)}`}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>}
            </section>
          )}
        </>
      )}
    </div>
  );
}
