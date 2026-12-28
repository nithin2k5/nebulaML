"use client";

import { EmptyState, PageHeader, Section } from "@/components/ui/page";
import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ArrowRight, Copy, Trash2 } from "lucide-react";
import { API_ENDPOINTS } from "@/lib/config";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { useConfirm } from "@/components/ui/confirm-dialog";

const EVENT_LABELS = {
    "training.completed": "Training finished",
    "training.failed": "Training failed",
    "drift.detected": "Drift detected",
    "autoretrain.triggered": "Auto-retrain started",
    "model.checked": "New model compared with the live one",
};

/**
 * Webhook subscriptions for a project.
 *
 * A training run lasts minutes to hours, drift is found by a poller and
 * auto-retrain fires from someone else's annotation save — so the status of
 * all three used to be visible only to whoever had the tab open. These are the
 * subscriptions that let something outside the app find out.
 */
export default function ProjectWebhooks({ dataset }) {
    const confirm = useConfirm();
    const { token } = useAuth();

    const [hooks, setHooks] = useState([]);
    const [events, setEvents] = useState(Object.keys(EVENT_LABELS));
    const [maxFailures, setMaxFailures] = useState(5);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);

    const [url, setUrl] = useState("");
    const [selected, setSelected] = useState(["training.completed", "training.failed"]);
    // Shown once, after creation: deliveries sign with the original key, so
    // the server cannot show it again later.
    const [newSecret, setNewSecret] = useState(null);

    const authHeaders = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
    };

    const fetchHooks = useCallback(async () => {
        try {
            const res = await fetch(API_ENDPOINTS.WEBHOOKS.LIST(dataset.id), {
                headers: { Authorization: `Bearer ${token}` },
            });
            if (!res.ok) throw new Error("Request failed");
            const data = await res.json();
            setHooks(data.webhooks || []);
            if (data.events?.length) setEvents(data.events);
            if (data.max_consecutive_failures) setMaxFailures(data.max_consecutive_failures);
        } catch (e) {
            console.error(e);
            toast.error("Could not load webhooks");
        } finally {
            setLoading(false);
        }
    }, [dataset.id, token]);

    useEffect(() => {
        fetchHooks();
    }, [fetchHooks]);

    const handleCreate = async (e) => {
        e.preventDefault();
        if (!url.trim() || selected.length === 0) return;

        setBusy(true);
        try {
            const res = await fetch(API_ENDPOINTS.WEBHOOKS.CREATE, {
                method: "POST",
                headers: authHeaders,
                body: JSON.stringify({
                    dataset_id: dataset.id,
                    url: url.trim(),
                    events: selected,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                // The server explains a refused URL (non-public address, plain
                // http), which is the whole content of the error.
                toast.error(data.detail || "Could not add the webhook");
                return;
            }
            setNewSecret(data.secret);
            setUrl("");
            toast.success("Webhook added");
            fetchHooks();
        } catch (e) {
            toast.error("Error: " + e.message);
        } finally {
            setBusy(false);
        }
    };

    const handleToggle = async (hook) => {
        try {
            const res = await fetch(API_ENDPOINTS.WEBHOOKS.UPDATE(hook.id), {
                method: "PATCH",
                headers: authHeaders,
                body: JSON.stringify({ enabled: !hook.enabled }),
            });
            if (!res.ok) throw new Error("Request failed");
            fetchHooks();
        } catch (e) {
            toast.error("Could not update the webhook: " + e.message);
        }
    };

    const handleTest = async (hook) => {
        setBusy(true);
        try {
            const res = await fetch(API_ENDPOINTS.WEBHOOKS.TEST(hook.id), {
                method: "POST",
                headers: authHeaders,
            });
            const data = await res.json().catch(() => ({}));
            if (data.success) {
                toast.success("Receiver accepted the test delivery");
            } else {
                const detail = data.webhook?.last_error || data.detail;
                toast.error(detail ? `Test failed: ${detail}` : "Test delivery failed");
            }
            fetchHooks();
        } catch (e) {
            toast.error("Error: " + e.message);
        } finally {
            setBusy(false);
        }
    };

    const handleDelete = async (hook) => {
        if (
            !(await confirm({
                title: "Delete webhook",
                description:
                    "Its signing secret goes with it, so a replacement will need to be configured at the receiver.",
                confirmLabel: "Delete",
            }))
        )
            return;

        try {
            const res = await fetch(API_ENDPOINTS.WEBHOOKS.DELETE(hook.id), {
                method: "DELETE",
                headers: authHeaders,
            });
            if (!res.ok) throw new Error("Request failed");
            toast.success("Webhook deleted");
            fetchHooks();
        } catch (e) {
            toast.error("Could not delete: " + e.message);
        }
    };

    const toggleEvent = (event) => {
        setSelected((prev) =>
            prev.includes(event) ? prev.filter((e) => e !== event) : [...prev, event]
        );
    };

  if (loading) return <p role="status" className="py-10 text-muted-foreground">Loading webhooks…</p>;

  return (
    <div className="pb-10">
      <PageHeader title="Webhooks">
        Send a signed POST request to your own server when something happens in this project.
        Failed deliveries retry briefly. After {maxFailures} failures in a row a webhook turns itself off.
      </PageHeader>

      {newSecret && (
        <section role="status" className="mb-12 rounded bg-muted p-6 sm:p-8">
          <h3 className="section-heading">Copy your signing secret</h3>
          <p className="mt-2 max-w-[70ch] text-[15px] leading-relaxed text-muted-foreground">
            This is the only time it is shown. To verify a delivery, compute an HMAC-SHA256 of the raw request
            body with this key and compare it with the <code className="font-mono text-sm text-foreground">X-NebulaML-Signature</code> header.
          </p>
          <code className="mt-5 block break-all border-y border-input py-4 font-mono text-sm">{newSecret}</code>
          <div className="mt-5 flex gap-2.5">
            <Button onClick={() => {
              navigator.clipboard?.writeText(newSecret)
                .then(() => toast.success("Secret copied"))
                .catch(() => toast.error("Could not copy"));
            }}><Copy /> Copy secret</Button>
            <Button variant="outline" onClick={() => setNewSecret(null)}>Done</Button>
          </div>
        </section>
      )}

      <section className="border-t border-input">
        {hooks.length === 0 ? (
          <EmptyState title="No webhooks yet">Add one below to hear about finished training, drift and automatic retraining without opening this page.</EmptyState>
        ) : hooks.map((hook) => (
          <div key={hook.id} className="grid gap-x-8 gap-y-3 border-b py-5 md:grid-cols-[minmax(0,1fr)_auto]">
            <div className="min-w-0">
              <p className="break-all font-mono text-[15px]">{hook.url}</p>
              <p className="mt-1.5 text-[15px] text-muted-foreground">{hook.events.map((e) => EVENT_LABELS[e] || e).join(", ")}</p>
              {hook.last_attempt_at && (hook.last_error ? (
                <p className="mt-1.5 text-[15px] text-destructive">
                  Last attempt failed: {hook.last_error}
                  {hook.consecutive_failures > 1 && ` (${hook.consecutive_failures} in a row)`}
                  {!hook.enabled && ". Turned off automatically. Turn it on to try again."}
                </p>
              ) : (
                <p className="mt-1.5 text-[15px] text-muted-foreground">
                  Last delivery accepted{hook.last_status ? ` (HTTP ${hook.last_status})` : ""} on {new Date(hook.last_attempt_at).toLocaleString()}
                </p>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <Switch checked={hook.enabled} onCheckedChange={() => handleToggle(hook)} aria-label={hook.enabled ? "Disable webhook" : "Enable webhook"} />
              <Button size="sm" variant="outline" className="ml-3" disabled={busy} onClick={() => handleTest(hook)}>Send test</Button>
              <Button size="icon" variant="ghost" className="hover:text-destructive" onClick={() => handleDelete(hook)} aria-label="Delete webhook"><Trash2 /></Button>
            </div>
          </div>
        ))}
      </section>

      <Section title="Add a webhook" summary="The address must use https and be reachable from the public internet." className="mt-14">
        <form onSubmit={handleCreate}>
          <Label htmlFor="webhook-url">Endpoint URL</Label>
          <Input id="webhook-url" className="mt-2" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/hooks/nebulaml" />
          <fieldset className="mt-6">
            <legend className="text-sm font-medium">Send when</legend>
            <div className="mt-2 grid border-t sm:grid-cols-2 sm:gap-x-8">
              {events.map((event) => (
                <label key={event} className="flex min-h-12 cursor-pointer items-center gap-3 border-b text-[15px]">
                  <input type="checkbox" className="h-4 w-4" checked={selected.includes(event)} onChange={() => toggleEvent(event)} />
                  {EVENT_LABELS[event] || event}
                </label>
              ))}
            </div>
          </fieldset>
          <Button type="submit" className="mt-6" disabled={busy || !url.trim() || selected.length === 0}>Add webhook <ArrowRight /></Button>
        </form>
      </Section>
    </div>
  );
}
