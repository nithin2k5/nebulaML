"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/context/AuthContext";
import { API_ENDPOINTS } from "@/lib/config";

/** Turns training and plan emails on or off for the signed-in account. */
export default function EmailAlerts() {
  const { token } = useAuth();
  const [enabled, setEnabled] = useState(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const response = await fetch(API_ENDPOINTS.AUTH.ME, { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error();
      setEnabled((await response.json()).email_alerts);
    } catch {
      setFailed(true);
    }
  }, [token]);

  useEffect(() => { if (token) load(); }, [token, load]);

  async function change(next) {
    setSaving(true);
    setEnabled(next);
    try {
      const response = await fetch(API_ENDPOINTS.AUTH.EMAIL_ALERTS, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ enabled: next }),
      });
      if (!response.ok) throw new Error();
      toast.success(next ? "Email alerts are on" : "Email alerts are off");
    } catch {
      setEnabled(!next);
      toast.error("Could not change your email alerts. Try again.");
    } finally {
      setSaving(false);
    }
  }

  if (failed) {
    return (
      <p role="alert" className="text-[15px] text-muted-foreground sm:leading-9">
        We could not load this setting. <button onClick={load} className="font-medium text-primary underline underline-offset-4">Try again</button>
      </p>
    );
  }
  return (
    <div className="flex items-start justify-between gap-6 sm:justify-start sm:pt-1.5">
      <label htmlFor="email-alerts" className="max-w-[30em] cursor-pointer text-[15px] leading-relaxed text-muted-foreground">
        Email me when training finishes or fails, and when I have used 80% of a plan limit.
      </label>
      <Switch id="email-alerts" className="mt-0.5" checked={enabled === true} disabled={enabled === null || saving} onCheckedChange={change} />
    </div>
  );
}
