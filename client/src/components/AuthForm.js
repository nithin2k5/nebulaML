"use client";

import { useState } from "react";
import Link from "next/link";
import Falcon from "./Falcon";
import { useRouter } from "next/navigation";
import { ArrowRight, Loader2, Mail } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import Brand from "./Brand";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

export default function AuthForm({ signup = false, destination }) {
  const { login, register, verifyOtp, resendOtp } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [role, setRole] = useState("user");
  const [code, setCode] = useState("");
  const [verify, setVerify] = useState(false);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function submit(event, resend = false) {
    event.preventDefault();
    if (pending) return;
    setPending(resend ? "resend" : "submit");
    setError("");
    setNotice("");
    const result = await (resend ? resendOtp(email) : verify ? verifyOtp(email, code)
      : signup ? register(username, email, role) : login(email));
    if (!result.success) {
      setError(result.error || "Unable to continue. Please try again.");
    } else if (resend) {
      setCode("");
      setNotice("We sent a new code. Use the most recent email.");
    } else if (verify || result.isFastPass) {
      router.replace(destination);
      return;
    } else {
      setVerify(true);
    }
    setPending("");
  }

  const switchPage = (signup ? "/login" : "/register") +
    (destination === "/dashboard" ? "" : "?next=" + encodeURIComponent(destination));

  return (
    <main className="grid min-h-[100dvh] lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <div className="flex flex-col px-5 sm:px-10 lg:px-16">
        <div className="flex h-[68px] items-center"><Brand className="text-[21px]" /></div>
        <div className="mx-auto my-auto w-full max-w-[420px] py-10 lg:mx-0">
          {verify && <Mail className="mb-5 text-primary" size={32} />}
          <h1 className="text-[clamp(40px,4.4vw,64px)] font-semibold leading-[.98] tracking-[-.052em]">
            {verify ? "Check your email" : signup ? "Create your account" : "Welcome back"}
          </h1>
          <p className="mt-5 text-[17px] leading-relaxed text-muted-foreground">
            {verify ? <>Enter the six-digit code sent to <strong className="break-all">{email}</strong>. It expires in 10 minutes.</>
              : signup ? "Set up your NebulaML workspace. We’ll email you a code to verify your address."
              : "Enter your email to sign in to NebulaML with a one-time code."}
          </p>
          <form className="mt-9 space-y-5" onSubmit={submit}>
            {verify ? (
              <div className="space-y-2">
                <Label htmlFor="otp">Verification code</Label>
                <Input autoFocus id="otp" inputMode="numeric" autoComplete="one-time-code" required
                  pattern="[0-9]{6}" placeholder="000000" value={code}
                  onChange={e => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  className="h-14 text-center text-xl tracking-[.45em]" />
                <div className="flex flex-wrap justify-between gap-2">
                  <Button variant="link" type="button" className="px-0" disabled={!!pending}
                    onClick={() => { setVerify(false); setCode(""); setNotice(""); setError(""); }}>Edit details</Button>
                  <Button variant="link" type="button" className="px-0" disabled={!!pending}
                    onClick={e => submit(e, true)}>{pending === "resend" ? "Sending…" : "Resend code"}</Button>
                </div>
              </div>
            ) : (
              <>
                {signup && <div className="space-y-2">
                  <Label htmlFor="username">Username</Label>
                  <Input className="h-12" id="username" autoComplete="username" autoCapitalize="none"
                    value={username} required pattern="[a-z0-9_]+" placeholder="alex_chen"
                    aria-describedby="username-hint" onChange={e => setUsername(e.target.value)} />
                  <p id="username-hint" className="text-xs text-muted-foreground">Use lowercase letters, numbers and underscores.</p>
                </div>}
                <div className="space-y-2">
                  <Label htmlFor="email">Email address</Label>
                  <Input className="h-12" id="email" type="email" autoComplete="email" required
                    placeholder="you@example.com" value={email} onChange={e => setEmail(e.target.value)} />
                </div>
                {signup && <div className="space-y-2">
                  <Label htmlFor="role">Account type</Label>
                  <select id="role" className="h-12 w-full rounded border border-input px-3 text-[15px]"
                    value={role} onChange={e => setRole(e.target.value)}>
                    <option value="user">User · Create and manage projects</option>
                    <option value="viewer">Viewer · Read only</option>
                  </select>
                </div>}
              </>
            )}
            {error && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-destructive">{error}</p>}
            {notice && <p role="status" className="text-sm text-emerald-700">{notice}</p>}
            <Button size="lg" type="submit" className="w-full" disabled={!!pending || (verify && code.length !== 6)}>
              {pending === "submit" ? <><Loader2 className="animate-spin" />Please wait…</>
                : <>{verify ? "Verify code" : "Continue with email"} <ArrowRight /></>}
            </Button>
          </form>
          <p className="mt-7 border-t pt-5 text-[15px] text-muted-foreground">
            {signup ? "Already have an account?" : "New to NebulaML?"}{" "}
            <Link className="font-medium text-primary underline-offset-4 hover:underline" href={switchPage}>
              {signup ? "Sign in" : "Create an account"}
            </Link>
          </p>
        </div>
      </div>
      <aside className="relative hidden flex-col justify-between overflow-clip border-l lg:flex">
        <p className="px-[4vw] pt-[max(96px,14vh)] text-[clamp(52px,5.4vw,104px)] font-semibold leading-[.93] tracking-[-.058em]">Teach machines <span className="text-primary">what to see.</span></p>
        <div className="-mr-[9vw] ml-[1vw] pb-[5vh]">
          <Falcon interactive sizes="(min-width: 1024px) 62vw, 1px" />
        </div>
      </aside>
    </main>
  );
}
