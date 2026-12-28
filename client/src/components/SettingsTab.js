"use client";

import { useRef, useState } from "react";
import { ArrowUpRight, RefreshCw, Server } from "lucide-react";
import { Button } from "./ui/button";
import { API_BASE_URL, API_ENDPOINTS } from "@/lib/config";
import { usePolling } from "@/lib/usePolling";

export default function SettingsTab({ onNavigate }) {
  const [checking, setChecking] = useState(false);
  const [health, setHealth] = useState(null);
  const inFlight = useRef(false);

  async function check() {
    if (inFlight.current) return;
    inFlight.current = true;
    setChecking(true);
    try {
      const res = await fetch(API_ENDPOINTS.HEALTH, { cache: "no-store", signal: AbortSignal.timeout(8000) });
      const ok = res.ok && (await res.json()).status === "healthy";
      setHealth({ ok, text: ok ? "Connected" : "Health check failed", time: new Date() });
    } catch {
      setHealth({ ok: false, text: "Unable to reach the API", time: new Date() });
    } finally {
      setChecking(false);
      inFlight.current = false;
    }
  }

  usePolling(check, { intervalMs: 30000 });
  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="page-heading">Settings</h1>
        <p className="page-summary">Check the connection to your NebulaML server and manage your account.</p>
      </div>
      <section className="workspace-panel space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 font-semibold"><Server size={18} className="text-primary" /> API connection</h2>
          <p role="status" className={health?.ok ? "text-sm text-emerald-700" : "text-sm text-destructive"}>
            {health?.text || "Checking…"}
          </p>
        </div>
        <div className="space-y-2 rounded-md bg-muted p-4 text-sm">
          <code>{API_BASE_URL}</code>
          <p className="text-muted-foreground">{health && "Last checked " + health.time.toLocaleTimeString() + ". "}Updates every 30 seconds while visible.</p>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <Button variant="outline" disabled={checking} onClick={check}><RefreshCw className={checking ? "animate-spin" : ""} /> Check again</Button>
          <a href={API_BASE_URL + "/docs"} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">API documentation <ArrowUpRight size={16} /></a>
        </div>
      </section>
      <section className="workspace-panel flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="font-semibold">Account</h2><p className="page-summary">Update your username or email address.</p></div>
        <Button variant="outline" onClick={() => onNavigate("profile")}>Edit profile</Button>
      </section>
    </div>
  );
}
