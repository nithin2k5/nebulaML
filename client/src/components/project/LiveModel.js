"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Label } from "@/components/ui/label";
import { Section } from "@/components/ui/page";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import UpgradeCheck from "@/components/project/UpgradeCheck";
import { useAuth } from "@/context/AuthContext";
import { API_ENDPOINTS } from "@/lib/config";
import { usePolling } from "@/lib/usePolling";

const day = value => new Date(value).toLocaleDateString(undefined, { dateStyle: "medium" });
const nameOf = job => job ? `${job.config?.model_name || "Unknown model"} · ${job.created_at ? day(job.created_at) : "Unknown date"}` : "A model no longer listed";

/** The model behind the project's permanent address, and what it saves for review. */
export default function LiveModel({ dataset, jobs, selectedJob, live, onChange, onRetry, onNavigate, onCopy }) {
  const { token } = useAuth();
  const confirm = useConfirm();
  const [saving, setSaving] = useState(false);
  const [below, setBelow] = useState(null);
  const summary = "Your apps call one address. Change the model behind it here, and their code stays the same.";

  // The comparison of the selected model with the live one: undefined while
  // loading, null if there is none, false if it could not be loaded.
  const pair = live?.job_id && selectedJob && live.job_id !== selectedJob ? `${live.job_id} ${selectedJob}` : null;
  const [loaded, setLoaded] = useState({});
  const check = loaded.pair === pair ? loaded.check : undefined;
  const fetchCheck = useCallback(async () => {
    if (!pair) return;
    let result = false;
    try {
      const response = await fetch(API_ENDPOINTS.LIVE.CHECK_OF(dataset.id, selectedJob), { headers: { Authorization: `Bearer ${token}` } });
      if (response.ok) result = (await response.json()).check;
    } catch { /* shown as an error below */ }
    // Keep the last progress if one of many polls fails.
    setLoaded(last => result === false && last.pair === pair && last.check ? last : { pair, check: result });
  }, [dataset.id, pair, selectedJob, token]);
  useEffect(() => { fetchCheck(); }, [fetchCheck]);
  usePolling(fetchCheck, { enabled: ["queued", "running"].includes(check?.status), intervalMs: 2500, runImmediately: false });

  async function save(url, body, message, { method = "PUT", apply = onChange } = {}) {
    setSaving(true);
    try {
      const response = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Could not save. Try again.");
      apply(data);
      if (message) toast.success(message);
      return true;
    } catch (error) {
      toast.error(error.message);
    } finally {
      setSaving(false);
      setBelow(null);
    }
  }

  async function makeLive(job, goingBack) {
    const worse = !goingBack && check?.verdict === "worse";
    const unchecked = !goingBack && !worse && check?.status !== "done" ? " It has not been compared with the live model yet." : "";
    if (live.job_id && !(await confirm({
      title: worse ? "Use a model that did worse?" : "Change the live model?",
      description: `Apps calling this project will use ${nameOf(job)} from their next request.${unchecked}${worse ? " It did worse than the live model in the comparison." : ""}`,
      confirmLabel: worse ? "Use it anyway" : "Make it live",
      variant: worse ? "destructive" : "default",
    }))) return;
    // The dialog is the deliberate choice the server asks for.
    save(API_ENDPOINTS.LIVE.MODEL(dataset.id), { job_id: job.job_id, accept_worse: worse || !!goingBack }, "The model is live");
  }

  const compare = () => save(API_ENDPOINTS.LIVE.CHECK(dataset.id), { job_id: selectedJob }, null,
    { method: "POST", apply: data => setLoaded({ pair, check: data.check }) });
  const saveCheck = async (confidence, ignored_classes) => {
    if (await save(API_ENDPOINTS.LIVE.CHECK(dataset.id), { confidence, ignored_classes }, "Comparison settings saved")) await fetchCheck();
  };

  const saveCapture = (enabled, threshold) => save(
    API_ENDPOINTS.LIVE.CAPTURE(dataset.id), { enabled, below: threshold },
    enabled ? "Uncertain images will be saved for review" : "Images are no longer saved",
  );

  if (!live) {
    return (
      <Section title="Live model" summary={summary}>
        {live === null ? <p role="status" className="text-muted-foreground">Loading…</p> : (
          <p role="alert" className="text-muted-foreground">We could not load the live model. <button onClick={onRetry} className="font-medium text-primary underline underline-offset-4">Try again</button></p>
        )}
      </Section>
    );
  }

  const find = id => jobs.find(job => job.job_id === id);
  const selected = find(selectedJob);
  const previous = find(live.previous_job_id);
  const address = API_ENDPOINTS.LIVE.PREDICT(dataset.id);
  const threshold = below ?? live.capture_below;
  const percent = Math.round(threshold * 100);

  return (
    <Section title="Live model" summary={summary}>
      <p className="text-[clamp(24px,2.6vw,36px)] font-semibold leading-[1.05] tracking-[-.045em] [overflow-wrap:anywhere]">
        {live.job_id ? nameOf(find(live.job_id)) : "No model is live yet"}
      </p>
      <p className="mt-2.5 text-[15px] text-muted-foreground">
        {live.job_id
          ? `Live since ${day(live.deployed_at)}.${selected?.job_id === live.job_id ? " Choose another model at the top of the page to replace it." : ""}`
          : "Choose a model at the top of the page, then make it live."}
      </p>
      {pair && <UpgradeCheck key={pair} check={check} live={live} dataset={dataset} saving={saving} onCompare={compare} onSettings={saveCheck} onRetry={fetchCheck} />}
      <div className="mt-5 flex flex-wrap gap-2.5 empty:hidden">
        {selected && selected.job_id !== live.job_id && (
          <Button variant={check?.verdict === "worse" ? "outline" : "default"} className="h-auto min-h-11 whitespace-normal py-2 text-left" disabled={saving} onClick={() => makeLive(selected)}>Make {nameOf(selected)} live</Button>
        )}
        {previous && previous.job_id !== selected?.job_id && (
          <Button variant="outline" className="h-auto min-h-11 whitespace-normal py-2 text-left" disabled={saving} onClick={() => makeLive(previous, true)}>Go back to {nameOf(previous)}</Button>
        )}
      </div>

      {live.job_id && (
        <div className="mt-8 flex items-center gap-4 border-y border-input py-3">
          <code className="min-w-0 flex-1 break-all font-mono text-sm">{address}</code>
          <Button variant="outline" size="sm" onClick={() => onCopy(address, "Address")}><Copy /> Copy</Button>
        </div>
      )}

      <div className="mt-8 flex items-start justify-between gap-6">
        <div>
          <Label htmlFor="capture" className="cursor-pointer text-base font-medium">Save uncertain images for review</Label>
          <p className="mt-1.5 max-w-[36em] text-[15px] leading-relaxed text-muted-foreground">
            Keeps a copy of images sent to this address when a detection scores below {percent}%. Approve them in Active learning to train on them.
          </p>
        </div>
        <Switch id="capture" className="mt-0.5" checked={live.capture} disabled={saving} onCheckedChange={enabled => saveCapture(enabled, threshold)} />
      </div>
      {live.capture && (
        <div className="mt-6 max-w-md">
          <div className="flex justify-between text-sm font-medium"><span>Uncertain below</span><span className="tabular-nums">{percent}%</span></div>
          <Slider aria-label="Uncertain below" min={0.2} max={0.9} step={0.05} value={[threshold]} disabled={saving}
            onValueChange={([value]) => setBelow(value)} onValueCommit={([value]) => saveCapture(true, value)} />
        </div>
      )}
      {(live.capture || live.waiting > 0) && (
        <p className="mt-5 text-[15px] leading-relaxed text-muted-foreground">
          <span className="tabular-nums">{live.waiting} of {live.max_waiting}</span> waiting for review.
          {live.waiting >= live.max_waiting ? " No more are saved until you review some." : ""} Images are deleted after {live.keep_days} days.{" "}
          {live.waiting > 0 && <button onClick={() => onNavigate("active-learning")} className="font-medium text-primary underline-offset-4 hover:underline">Review them</button>}
        </p>
      )}
    </Section>
  );
}
