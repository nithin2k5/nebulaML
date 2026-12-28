"use client";

import WorkspaceImage from "@/components/WorkspaceImage";
import { useState, useEffect, useCallback, useRef } from "react";
import { Button } from "@/components/ui/button";
import { cn, formatMetricValue } from "@/lib/utils";
import { toast } from "sonner";
import { ArrowRight, ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import { usePolling } from "@/lib/usePolling";
import GamifiedTerminal from "./GamifiedTerminal";
import RunStatus from "./RunStatus";
import { Progress } from "@/components/ui/progress";
import { EmptyState, PageHeader, Stats } from "@/components/ui/page";
import { useAuth } from "@/context/AuthContext";
import { API_ENDPOINTS } from "@/lib/config";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { useConfirm } from "@/components/ui/confirm-dialog";

// ── Mini chart for a single job ───────────────────────────────────────────────
function JobChart({ jobId, status }) {
  const { token } = useAuth();
  const [metrics, setMetrics] = useState([]);

  const fetch_ = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch(API_ENDPOINTS.TRAINING.JOB_METRICS(jobId), {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const d = await res.json();
        if (d.metrics) setMetrics(d.metrics);
      }
    } catch (_) {}
  }, [jobId, token]);

  useEffect(() => {
    fetch_();
    if (status === "running") {
      const t = setInterval(fetch_, 3000);
      return () => clearInterval(t);
    }
  }, [jobId, status, fetch_]);

  if (metrics.length === 0) return null;
  return (
    <div className="grid gap-x-12 gap-y-8 md:grid-cols-2">
      {[["mAP@50", "metrics/mAP50(B)", "#2254ed"], ["Box loss", "train/box_loss", "#0a1743"]].map(([name, key, color]) => (
        <figure key={key} className="min-w-0">
          <figcaption className="mb-3 text-[15px] font-medium">{name}</figcaption>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={metrics} margin={{ left: -20, right: 6, top: 6 }}>
                <CartesianGrid vertical={false} stroke="#dae2ef" />
                <XAxis dataKey="epoch" stroke="#525e78" fontSize={12} tickLine={false} axisLine={{ stroke: "#b4c1da" }} minTickGap={28} />
                <YAxis stroke="#525e78" fontSize={12} tickLine={false} axisLine={false} domain={[0, "auto"]} />
                <Tooltip labelFormatter={epoch => "Epoch " + epoch} formatter={value => Number(value).toFixed(3)}
                  contentStyle={{ background: "#fff", border: "1px solid #dae2ef", borderRadius: 4, fontSize: 13 }} itemStyle={{ color: "#0a1743" }} />
                <Line type="linear" dataKey={key} stroke={color} dot={false} strokeWidth={2} name={name} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </figure>
      ))}
    </div>
  );
}

const metric = value => value == null ? null : Number(value).toFixed(3);

// ── Job Details (Confusion Matrix & Per-Class Metrics) ────────────────────────
function JobDetails({ jobId, status }) {
  const { token } = useAuth();
  const [perClass, setPerClass] = useState([]);
  const [cmUrl, setCmUrl] = useState(null);

  useEffect(() => {
    if (status !== "completed" && status !== "success") return;
    
    const controller = new AbortController();
    let imageUrl;
    // Fetch per-class metrics
    fetch(API_ENDPOINTS.TRAINING.PER_CLASS_METRICS(jobId), {
      signal: controller.signal,
      headers: { Authorization: `Bearer ${token}` }
    })
      .then(r => r.json())
      .then(d => {
        if (d.success && d.per_class_metrics) {
          setPerClass(d.per_class_metrics);
        }
      })
      .catch(() => {});
      
    // Fetch confusion matrix image blob
    fetch(API_ENDPOINTS.TRAINING.CONFUSION_MATRIX(jobId), {
      signal: controller.signal,
      headers: { Authorization: `Bearer ${token}` }
    })
      .then(r => r.ok ? r.blob() : null)
      .then(blob => {
        if (!blob || controller.signal.aborted) return;
        imageUrl = URL.createObjectURL(blob);
        setCmUrl(imageUrl);
      })
      .catch(() => {});
    return () => {
      controller.abort();
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    };
  }, [jobId, status, token]);

  if (status !== "completed" && status !== "success") return null;
  if (!perClass.length && !cmUrl) return null;

  return (
    <div className="grid gap-x-14 gap-y-10 lg:grid-cols-2">
      {perClass.length > 0 && (
        <section className="min-w-0">
          <h3 className="section-heading mb-2">Results by class</h3>
          <div className="max-h-80 overflow-auto">
            <table className="data-table">
              <thead><tr>{["Class", "mAP@50", "mAP@50-95", "Precision", "Recall"].map(h => <th key={h}>{h}</th>)}</tr></thead>
              <tbody>
                {perClass.map(c => (
                  <tr key={c.class_name}>
                    <td className="font-medium">{c.class_name}</td>
                    {[c.mAP50, c.mAP50_95, c.precision, c.recall].map((value, i) => <td key={i}>{Number(value).toFixed(3)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {cmUrl && (
        <section className="min-w-0">
          <h3 className="section-heading mb-4">Confusion matrix</h3>
          <WorkspaceImage src={cmUrl} alt="Confusion matrix" className="h-auto w-full" />
        </section>
      )}
    </div>
  );
}

// ── Live Job Tracker (SSE) ───────────────────────────────────────────────────
function LiveJobTracker({ initialJob }) {
  const { token } = useAuth();
  const [job, setJob] = useState(initialJob);

  useEffect(() => {
    if (!token) return;
    if (job.status !== "running" && job.status !== "pending") return;

    const controller = new AbortController();
    
    const streamData = async () => {
      try {
        const response = await fetch(API_ENDPOINTS.TRAINING.STREAM(job.job_id), {
          headers: { "Authorization": `Bearer ${token}` },
          signal: controller.signal
        });
        
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split('\n\n');
          buffer = parts.pop(); // keep the last incomplete chunk in buffer
          
          for (const part of parts) {
            if (part.startsWith('data: ')) {
              try {
                const data = JSON.parse(part.slice(6));
                setJob(data);
              } catch(e) {}
            }
          }
        }
      } catch(e) {
        if (e.name !== 'AbortError') console.error("Stream error:", e);
      }
    };
    
    streamData();
    return () => controller.abort();
  }, [job.job_id, token, job.status]);

  return (
    <div className="space-y-8">
      <div>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <p className="text-[15px] text-muted-foreground">
            {job.current_epoch != null && <>Epoch {job.current_epoch} of {job.config?.epochs}, </>}batch {job.config?.batch_size}
          </p>
          <p className="text-3xl font-semibold leading-none tracking-[-.045em] tabular-nums">{Math.round(job.progress || 0)}%</p>
        </div>
        <Progress className="mt-4" aria-label="Training progress" value={job.progress || 0} />
      </div>
      {job.metrics && Object.keys(job.metrics).length > 0 && (
        <Stats items={[["mAP@50", metric(job.metrics.map50 ?? job.metrics.mAP50)], ["mAP@50-95", metric(job.metrics["map50-95"] ?? job.metrics.mAP50_95)],
          ["Precision", metric(job.metrics.precision)], ["Recall", metric(job.metrics.recall)]].filter(([, value]) => value != null)} />
      )}
      <JobChart jobId={job.job_id} status={job.status} />
      <GamifiedTerminal output={job.output} isRunning={job.status === "running"} />
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
export default function TrainingTab({ onNavigate }) {
  const confirm = useConfirm();
  const { token } = useAuth();
  const [jobs, setJobs] = useState([]);
  const [expandedLogs, setExpandedLogs] = useState({});
  const [status, setStatus] = useState("loading");

  // ── Fetch jobs ──────────────────────────────────────────────────────────────
  const fetchJobs = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch(API_ENDPOINTS.TRAINING.JOBS, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error();
      const data = await res.json();
      setJobs((data.jobs || []).sort((a, b) => new Date(b.created_at) - new Date(a.created_at)));
      setStatus("ready");
    } catch {
      setStatus("error");
    }
  }, [token]);

  usePolling(fetchJobs, {
    enabled: !!token,
    intervalMs: 5000,
    active: jobs.some(job => ["pending", "running"].includes(job.status)),
  });

  // ── Stop job ────────────────────────────────────────────────────────────────
  const handleStop = async (jobId) => {
    if (!(await confirm({
      title: "Stop training",
      description: "The run stops at the next batch boundary. Checkpoints already saved are kept.",
      confirmLabel: "Stop run",
    }))) return;
    try {
      const res = await fetch(API_ENDPOINTS.TRAINING.CANCEL(jobId), {
        method: "POST", headers: { Authorization: `Bearer ${token}` },
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok) { toast.success(d.message || "Stopped"); fetchJobs(); }
      else toast.error(d.detail || "Failed");
    } catch (e) { toast.error(e.message); }
  };

  const toggleLogs = (jid) => setExpandedLogs((prev) => ({ ...prev, [jid]: !prev[jid] }));

  return (
    <div>
      <PageHeader as="h1" title="Training" actions={<>
        <Button variant="outline" onClick={fetchJobs}><RefreshCw /> Refresh</Button>
        <Button onClick={() => onNavigate("datasets")}>Choose a project <ArrowRight /></Button>
      </>}>Every run across your projects. Start a new one from a project’s Train step.</PageHeader>

      {status === "loading" ? <p role="status">Loading training runs…</p>
        : status === "error" ? <p role="alert">Couldn’t load training runs. Use Refresh to try again.</p>
        : jobs.length === 0 ? (
          <EmptyState as="h2" title="No runs yet" action={<Button onClick={() => onNavigate("datasets")}>Open projects</Button>}>
            Configure and start a run from within a project. It will appear here while it trains.
          </EmptyState>
        ) : (
          <ul className="border-t border-input">
            {jobs.map(job => {
              const open = expandedLogs[job.job_id];
              return (
                <li key={job.job_id} className="border-b py-6">
                  <div className="grid items-center gap-x-10 gap-y-4 xl:grid-cols-[minmax(0,1fr)_auto_auto]">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                        <h2 className="text-xl font-semibold tracking-[-.03em]">{job.config?.model_name || "Training run"}</h2>
                        <RunStatus status={job.status} />
                      </div>
                      <p className="mt-1 truncate font-mono text-[13px] text-muted-foreground">{job.job_id}</p>
                    </div>
                    <dl className="grid grid-cols-3 gap-x-6 gap-y-3 text-[15px] sm:grid-cols-5 xl:w-[520px]">
                      {[["Epochs", `${job.current_epoch || 0} / ${job.config?.epochs || 0}`], ["Batch", job.config?.batch_size || "—"], ["Image size", job.config?.img_size || "—"],
                        ["mAP@50", formatMetricValue(job.results?.map50)], ["Duration", job.duration_seconds ? Math.floor(job.duration_seconds / 60) + " min" : "—"]].map(([label, value]) => (
                        <div key={label}><dt className="text-sm text-muted-foreground">{label}</dt><dd className="mt-0.5 font-medium tabular-nums">{value}</dd></div>
                      ))}
                    </dl>
                    <div className="flex gap-2 xl:w-[176px] xl:justify-end">
                      {job.status === "running" && <Button variant="outline" size="sm" className="text-destructive hover:border-destructive hover:text-destructive" onClick={() => handleStop(job.job_id)}>Stop</Button>}
                      <Button variant="outline" size="sm" aria-expanded={!!open} onClick={() => toggleLogs(job.job_id)}>
                        {open ? "Hide details" : "Details"} {open ? <ChevronUp /> : <ChevronDown />}
                      </Button>
                    </div>
                  </div>
                  {job.status === "running" && !open && <Progress className="mt-5" aria-label="Training progress" value={job.progress || 0} />}
                  {open && (
                    <div className="space-y-10 pt-8">
                      {job.status === "running" ? <LiveJobTracker initialJob={job} /> : <>
                        <JobChart jobId={job.job_id} status={job.status} />
                        <JobDetails jobId={job.job_id} status={job.status} />
                        <GamifiedTerminal output={job.output} />
                      </>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
    </div>
  );
}
