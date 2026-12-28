"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuth } from "@/context/AuthContext";
import { API_ENDPOINTS } from "@/lib/config";
import { plans } from "@/lib/plans";

/** Administrators only: put an account on a plan. */
export default function AssignPlan() {
  const { token } = useAuth();
  const [account, setAccount] = useState("");
  const [plan, setPlan] = useState("pro");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save(event) {
    event.preventDefault();
    if (!account.trim()) return setError("Enter a username or email address");
    setSaving(true);
    setError("");
    try {
      const response = await fetch(API_ENDPOINTS.PLANS.ASSIGN, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ account: account.trim(), plan }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Could not change the plan");
      toast.success(`${data.username} is now on the ${plans.find(({ id }) => id === data.plan).name} plan`);
      setAccount("");
    } catch (reason) {
      setError(reason.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="grid gap-x-16 gap-y-4 border-t border-input py-8 lg:grid-cols-[280px_minmax(0,1fr)]">
      <h2 className="section-heading">Plans</h2>
      <form onSubmit={save} noValidate>
        <p className="text-[17px] text-muted-foreground">Move an account to another plan. It takes effect at once.</p>
        <div className="mt-6 grid gap-4 sm:grid-cols-[minmax(0,1fr)_160px_auto] sm:items-end">
          <div>
            <Label htmlFor="plan-account">Username or email address</Label>
            <Input id="plan-account" className="mt-2" autoComplete="off" value={account} aria-invalid={!!error}
              aria-describedby={error ? "plan-error" : undefined} onChange={event => { setAccount(event.target.value); setError(""); }} />
          </div>
          <div>
            <Label htmlFor="plan-choice">Plan</Label>
            <Select value={plan} onValueChange={setPlan}>
              <SelectTrigger id="plan-choice" className="mt-2"><SelectValue /></SelectTrigger>
              <SelectContent>{plans.map(({ id, name }) => <SelectItem key={id} value={id}>{name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <Button type="submit" disabled={saving}>Change plan</Button>
        </div>
        {error && <p id="plan-error" role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
      </form>
    </section>
  );
}
