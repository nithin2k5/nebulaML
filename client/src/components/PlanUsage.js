"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowRight } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { API_ENDPOINTS } from "@/lib/config";
import { cn } from "@/lib/utils";

const meters = [["projects", "Projects"], ["images", "Images"], ["training_runs", "Training runs this month"]];

function Meter({ label, used, limit }) {
  const full = limit !== null && used >= limit;
  const number = value => value.toLocaleString("en-US");
  return (
    <li>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 text-[15px]">
        <span className="font-medium">{label}</span>
        <span className={cn("tabular-nums", full ? "font-medium text-destructive" : "text-muted-foreground")}>
          {number(used)}{limit !== null && ` of ${number(limit)}`}{full && (used > limit ? ", over the limit" : ", full")}
        </span>
      </div>
      {limit !== null && (
        <div className="mt-2 h-2 bg-muted" aria-hidden="true">
          <div className={cn("h-full", full ? "bg-destructive" : "bg-primary")} style={{ width: `${Math.min(100, limit ? used / limit * 100 : 100)}%` }} />
        </div>
      )}
    </li>
  );
}

/** The signed-in account's plan and how much of it is used. */
export default function PlanUsage() {
  const { token } = useAuth();
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const response = await fetch(API_ENDPOINTS.PLANS.ME, { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error();
      setData(await response.json());
    } catch {
      setFailed(true);
    }
  }, [token]);

  useEffect(() => { if (token) load(); }, [token, load]);

  const { plan, unlimited, usage } = data || {};
  return (
    <section aria-busy={!data && !failed}>
      <h2 className="section-heading">Plan</h2>
      {failed && (
        <p role="alert" className="mt-3 text-[15px] text-muted-foreground">
          We could not load your plan. <button onClick={load} className="min-h-11 font-medium text-primary underline underline-offset-4">Try again</button>
        </p>
      )}
      {!data && !failed && <div className="mt-4 h-[290px] bg-muted" />}
      {data && (
        <>
          <p className="mt-4 flex flex-wrap items-baseline gap-x-3">
            <span className="text-[clamp(30px,3.2vw,44px)] font-semibold leading-none tracking-[-.05em]">{unlimited ? "No limits" : plan.name}</span>
            {!unlimited && <span className="text-[15px] text-muted-foreground">{plan.price ? `$${plan.price} a month` : "No charge"}</span>}
          </p>
          <ul className="mt-6 space-y-5">
            {meters.map(([key, label]) => <Meter key={key} label={label} used={usage[key]} limit={unlimited ? null : plan[key]} />)}
          </ul>
          {!unlimited && (
            <>
              <p className="mt-5 text-[15px] leading-relaxed text-muted-foreground">
                Up to {plan.teammates} {plan.teammates === 1 ? "teammate" : "teammates"} on each project you own. Training runs reset on the 1st, UTC.
              </p>
              <Link href="/pricing" className="mt-2 inline-flex min-h-11 items-center gap-1.5 text-[15px] font-medium text-primary underline-offset-4 hover:underline">Compare plans <ArrowRight size={16} aria-hidden="true" /></Link>
            </>
          )}
        </>
      )}
    </section>
  );
}
