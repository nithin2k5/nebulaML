"use client";

import { useState } from "react";
import { ArrowRight, Loader2 } from "lucide-react";
import CodeInput from "./CodeInput";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { useAuth } from "@/context/AuthContext";

/** Asks for a new code over the page, which stays as it is. Closes when the session is back. */
export default function SignInAgain() {
  const { user, login, verifyOtp, logout } = useAuth();
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(request) {
    setBusy(true);
    setError("");
    const result = await request();
    setBusy(false);
    if (!result.success) setError(result.error || "Something went wrong. Try again.");
    return result;
  }
  async function send() {
    setCode("");
    if ((await run(() => login(user.email))).requiresOtp) setSent(true);
  }
  async function check(value) {
    if (!(await run(() => verifyOtp(user.email, value))).success) setCode("");
  }

  return (
    <Dialog open>
      <DialogContent closable={false} className="max-w-md" onKeyDown={event => event.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>Sign in again to continue</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            Your sign-in expired. This page stays as it is.{" "}
            {sent ? <>We sent six digits to {user.email}.</> : <>We’ll email a code to {user.email}.</>}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-5" onSubmit={event => { event.preventDefault(); if (sent) check(code); else send(); }}>
          {sent && (
            <div>
              <label htmlFor="otp" className="mb-2.5 block text-[15px] font-medium">Six-digit code</label>
              <CodeInput value={code} busy={busy} invalid={!!error} onChange={value => {
                setCode(value);
                setError("");
                if (value.length === 6 && value !== code) check(value);
              }} />
            </div>
          )}
          {error && <p id="auth-error" role="alert" className="border-l-2 border-destructive pl-3 text-[15px] text-destructive">{error}</p>}
          <Button size="lg" className="w-full" disabled={busy || (sent && code.length !== 6)}>
            {busy ? "One moment…" : sent ? "Sign in" : "Email me a code"} {busy ? <Loader2 className="animate-spin" /> : <ArrowRight />}
          </Button>
        </form>
        <div className="flex flex-wrap justify-between gap-x-6">
          {sent && <Button type="button" variant="link" className="px-0" disabled={busy} onClick={send}>Send a new code</Button>}
          <Button type="button" variant="link" className="px-0" disabled={busy} onClick={logout}>Sign out instead</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
