"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Loader2 } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import Brand from "./Brand";
import TrackScene from "./TrackScene";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { cn } from "@/lib/utils";

const ROLES = [
  ["user", "User", "Create projects"],
  ["viewer", "Viewer", "Read only"],
];

// One real input laid over six drawn cells, so paste, autofill and screen readers work as usual.
function CodeInput({ value, onChange, busy, invalid }) {
  return (
    <div className="group relative">
      <input autoFocus id="otp" inputMode="numeric" autoComplete="one-time-code" required value={value} readOnly={busy}
        aria-invalid={invalid || undefined} aria-describedby={invalid ? "auth-error" : undefined}
        onChange={e => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
        onSelect={e => {
          const { selectionStart, selectionEnd, value: text } = e.target;
          if (selectionStart === selectionEnd && selectionEnd !== text.length) e.target.setSelectionRange(text.length, text.length);
        }}
        className="absolute inset-0 z-10 h-full w-full cursor-text text-base opacity-0" />
      <div aria-hidden="true" className="grid grid-cols-6 gap-2">
        {Array.from({ length: 6 }, (_, index) => (
          <span key={index} className={cn("grid h-16 place-items-center rounded border border-input text-[28px] font-semibold tabular-nums",
            invalid && "border-destructive", busy && "text-muted-foreground",
            index === Math.min(value.length, 5) && "group-focus-within:border-primary group-focus-within:ring-1 group-focus-within:ring-primary")}>
            {value[index] || (index === value.length && <span className="hidden h-7 w-0.5 bg-primary group-focus-within:block motion-safe:animate-pulse" />)}
          </span>
        ))}
      </div>
    </div>
  );
}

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

  async function run(action, request, onSuccess) {
    if (pending) return;
    setPending(action);
    setError("");
    setNotice("");
    const result = await request();
    if (result.success) {
      // Stay busy while the workspace loads.
      if (onSuccess(result) === "leaving") return;
    } else {
      setError(result.error === "Invalid or expired code" ? "That code is wrong or has expired. Use the most recent email, or send a new code."
        : result.error || "Unable to continue. Please try again.");
      // A rejected code has to be typed again; after a dropped connection it can be resent as is.
      if (action === "verify" && /code/i.test(result.error || "")) setCode("");
    }
    setPending("");
  }

  const enter = () => { router.replace(destination); return "leaving"; };
  const sendCode = () => run("send", () => (signup ? register(username, email, role) : login(email)),
    result => { if (result.isFastPass) return enter(); setVerify(true); });
  const checkCode = value => run("verify", () => verifyOtp(email, value), enter);
  const resend = () => run("resend", () => resendOtp(email),
    () => { setCode(""); setNotice("We sent a new code. Use the most recent email."); });

  const typeCode = value => {
    setCode(value);
    setError("");
    if (value.length === 6 && value !== code) checkCode(value);
  };

  const switchPage = (signup ? "/login" : "/register") +
    (destination === "/dashboard" ? "" : "?next=" + encodeURIComponent(destination));
  const field = "h-14 px-4 text-[17px] [@media(max-height:820px)]:h-12";
  const textLink = "font-medium text-primary underline-offset-4 hover:underline";

  return (
    <main className="flex min-h-[100dvh] flex-col split:grid split:grid-cols-[clamp(400px,39vw,680px)_minmax(0,1fr)]">
      <div className="contents split:flex split:min-h-[100dvh] split:flex-col split:px-[clamp(32px,4.4vw,76px)]">
        <header className="flex h-[68px] shrink-0 items-center justify-between gap-4 px-[clamp(20px,5vw,40px)] split:h-[84px] split:px-0">
          <Brand className="text-[21px]" />
          <p className="flex items-center gap-2 whitespace-nowrap text-[15px] text-muted-foreground">
            <span className="hidden min-[1200px]:inline">{signup ? "Have an account?" : "New here?"}</span>
            <Link className={"flex min-h-11 items-center " + textLink} href={switchPage}>{signup ? "Sign in" : "Create account"}</Link>
          </p>
        </header>
        <TrackScene className="h-[clamp(140px,28svh,360px)] shrink-0 sm:h-[min(56vw,44svh)] split:hidden [@media(max-height:500px)]:hidden" />
        <div className="mx-auto w-full max-w-[560px] px-[clamp(20px,5vw,40px)] pb-14 pt-9 split:mx-0 split:my-auto split:max-w-none split:px-0 split:pb-12 split:pt-2">
          <h1 className="text-[clamp(44px,5vw,76px)] font-semibold leading-[.92] tracking-[-.06em]">
            {verify ? "Enter your code" : signup ? "Create your account" : "Sign in"}
          </h1>
          <p className="mt-5 max-w-[32em] text-[17px] leading-relaxed text-muted-foreground split:mt-6 split:text-lg">
            {verify ? <>Check <strong className="font-medium text-foreground [overflow-wrap:anywhere]">{email}</strong> for six digits. They work for 10 minutes.</>
              : signup ? "There’s no password to set. We’ll email you a code to confirm your address."
              : "No password needed. We’ll email you a six-digit code."}
          </p>
          <form className="mt-8 space-y-5" onSubmit={event => { event.preventDefault(); verify ? checkCode(code) : sendCode(); }}>
            {verify ? (
              <div className="space-y-2.5">
                <Label htmlFor="otp" className="text-[15px]">Six-digit code</Label>
                <CodeInput value={code} onChange={typeCode} busy={pending === "verify"} invalid={!!error} />
              </div>
            ) : (
              <>
                {signup && <div className="space-y-2.5">
                  <Label htmlFor="username" className="text-[15px]">Username</Label>
                  <Input className={field} id="username" autoComplete="username" autoCapitalize="none" spellCheck={false}
                    value={username} required pattern="[a-z0-9_]+" title="Lowercase letters, numbers and underscores"
                    aria-describedby="username-hint" onChange={e => setUsername(e.target.value)} />
                  <p id="username-hint" className="text-sm text-muted-foreground">Lowercase letters, numbers and underscores.</p>
                </div>}
                <div className="space-y-2.5">
                  <Label htmlFor="email" className="text-[15px]">Email address</Label>
                  <Input className={field} id="email" type="email" autoComplete="email" required
                    placeholder="you@example.com" value={email} onChange={e => setEmail(e.target.value)} />
                </div>
                {signup && <fieldset>
                  <legend className="mb-2.5 text-[15px] font-medium leading-none">Account type</legend>
                  <div className="grid grid-cols-2 gap-2">
                    {ROLES.map(([id, title, hint]) => (
                      <label key={id} className={cn("cursor-pointer rounded border px-4 py-3 hover:border-primary [&:focus-within]:ring-2 [&:focus-within]:ring-primary/40",
                        role === id ? "border-primary bg-ice text-deep" : "border-input")}>
                        <input type="radio" name="role" value={id} checked={role === id} onChange={() => setRole(id)} className="sr-only" />
                        <span className="block font-medium">{title}</span>
                        <span className="mt-0.5 block text-sm leading-snug">{hint}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>}
              </>
            )}
            {error && <p role="alert" id="auth-error" className="border-l-2 border-destructive pl-3 text-[15px] text-destructive">{error}</p>}
            {notice && <p role="status" className="border-l-2 border-primary pl-3 text-[15px]">{notice}</p>}
            <Button size="lg" type="submit" className="h-14 w-full text-[17px]" disabled={!!pending || (verify && code.length !== 6)}>
              {pending === "send" ? "Sending your code…" : pending === "verify" ? "Checking your code…"
                : verify ? (signup ? "Create account" : "Sign in") : "Email me a code"}
              {pending === "send" || pending === "verify" ? <Loader2 className="animate-spin" /> : <ArrowRight />}
            </Button>
          </form>
          {verify && (
            <div className="mt-6 text-[15px] text-muted-foreground">
              <div className="flex flex-wrap gap-x-7">
                <button type="button" className={"min-h-11 disabled:opacity-50 " + textLink} disabled={!!pending} onClick={resend}>
                  {pending === "resend" ? "Sending…" : "Send a new code"}
                </button>
                <button type="button" className={"min-h-11 disabled:opacity-50 " + textLink} disabled={!!pending}
                  onClick={() => { setVerify(false); setCode(""); setNotice(""); setError(""); }}>
                  {signup ? "Change details" : "Change email"}
                </button>
              </div>
              {!signup && <p className="mt-2 leading-relaxed">No email? We only send codes to addresses that have an account. Check the spelling, or <Link className={textLink} href={switchPage}>create an account</Link>.</p>}
            </div>
          )}
        </div>
      </div>
      <TrackScene className="sticky top-0 hidden h-[100dvh] split:block" />
    </main>
  );
}
