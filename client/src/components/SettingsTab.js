"use client";

import { useRef, useState } from "react";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import AssignPlan from "./AssignPlan";
import { Button } from "./ui/button";
import { PageHeader } from "./ui/page";
import { API_BASE_URL, API_ENDPOINTS } from "@/lib/config";
import { useAuth } from "@/context/AuthContext";
import { usePolling } from "@/lib/usePolling";

export default function SettingsTab({ onNavigate }) {
  const { user } = useAuth();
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
    <div>
      <PageHeader as="h1" title="Settings">Check the connection to your NebulaML server and manage your account.</PageHeader>
      <section className="grid gap-x-16 gap-y-6 border-t border-input py-8 lg:grid-cols-[280px_minmax(0,1fr)]">
        <h2 className="section-heading">API connection</h2>
        <div>
          <p role="status" className={"text-[clamp(28px,3.2vw,44px)] font-semibold leading-none tracking-[-.05em] " + (!health ? "text-muted-foreground" : health.ok ? "text-primary" : "text-destructive")}>
            {health?.text || "Checking…"}
          </p>
          <code className="mt-6 block border-y py-4 text-sm">{API_BASE_URL}</code>
          <p className="mt-3 text-[15px] text-muted-foreground">{health && "Last checked " + health.time.toLocaleTimeString() + ". "}Updates every 30 seconds while visible.</p>
          <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
            <Button variant="outline" disabled={checking} onClick={check}><RefreshCw className={checking ? "animate-spin" : ""} /> Check again</Button>
            <a href={API_BASE_URL + "/docs"} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1.5 text-[15px] font-medium text-primary underline-offset-4 hover:underline">API documentation <ArrowUpRight size={16} /></a>
          </div>
        </div>
      </section>
      <section className="grid gap-x-16 gap-y-4 border-t border-input py-8 lg:grid-cols-[280px_minmax(0,1fr)]">
        <h2 className="section-heading">Account</h2>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="text-[17px] text-muted-foreground">Update your username or email address.</p>
          <Button variant="outline" onClick={() => onNavigate("profile")}>Edit profile</Button>
        </div>
      </section>
      {user?.role === "admin" && <AssignPlan />}
    </div>
  );
}
