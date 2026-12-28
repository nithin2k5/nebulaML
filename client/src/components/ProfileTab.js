"use client";

import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import EmailAlerts from "@/components/EmailAlerts";
import PlanUsage from "@/components/PlanUsage";
import { PageHeader, Stats } from "@/components/ui/page";
import { Check, X } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { API_BASE_URL, API_ENDPOINTS } from "@/lib/config";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

const USERNAME_RE = /^[a-z0-9_]+$/;

const ROLES = { admin: "Admin", user: "User", viewer: "Viewer" };

function InfoRow({ label, children }) {
    return (
        <div className="grid gap-x-8 gap-y-2 border-b py-5 sm:grid-cols-[180px_minmax(0,1fr)]">
            <span className="text-[15px] text-muted-foreground sm:leading-9">{label}</span>
            <div className="min-w-0 text-base">{children}</div>
        </div>
    );
}

export default function ProfileTab() {
    const { user, token, checkAuth } = useAuth();

    const [stats, setStats]             = useState(null);
    const [editingUsername, setEditing] = useState(false);
    const [newUsername, setNewUsername] = useState("");
    const [saving, setSaving]           = useState(false);
    const [usernameError, setUsernameError] = useState("");
    
    // Email change state
    const [editingEmail, setEditingEmail] = useState(false);
    const [emailStep, setEmailStep]       = useState(0);
    const [newEmail, setNewEmail]         = useState("");
    const [emailOtp, setEmailOtp]         = useState("");
    const [emailSaving, setEmailSaving]   = useState(false);
    const [emailError, setEmailError]     = useState("");

    // Fetch stats
    useEffect(() => {
        if (!token) return;
        fetch(API_ENDPOINTS.AUTH.STATS, { headers: { Authorization: `Bearer ${token}` } })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => d && setStats(d))
            .catch(() => {});
    }, [token]);

    const startEdit  = () => { setNewUsername(user?.username || ""); setUsernameError(""); setEditing(true); };
    const cancelEdit = () => { setEditing(false); setNewUsername(""); setUsernameError(""); };

    const extractError = (detail) => {
        if (typeof detail === "string") return detail;
        if (Array.isArray(detail)) return detail.map((d) => d.msg).join(", ");
        return "An error occurred";
    };

    const handleSave = async (e) => {
        e.preventDefault();
        setUsernameError("");
        const trimmed = newUsername.trim();
        if (!trimmed) return setUsernameError("Username cannot be empty");
        if (!USERNAME_RE.test(trimmed)) return setUsernameError("Only lowercase letters, digits, and underscores allowed");
        if (trimmed === user?.username) { cancelEdit(); return; }

        setSaving(true);
        try {
            const res  = await fetch(API_ENDPOINTS.AUTH.UPDATE_PROFILE, {
                method: "PUT",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                body: JSON.stringify({ username: trimmed }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(extractError(data.detail) || "Update failed");
            toast.success("Username updated");
            cancelEdit();
            await checkAuth();
        } catch (err) {
            setUsernameError(err.message);
        } finally {
            setSaving(false);
        }
    };

    const startEmailEdit = () => {
        setNewEmail("");
        setEmailOtp("");
        setEmailStep(0);
        setEmailError("");
        setEditingEmail(true);
    };

    const cancelEmailEdit = () => {
        setEditingEmail(false);
        setNewEmail("");
        setEmailOtp("");
        setEmailStep(0);
        setEmailError("");
    };

    const requestCurrentEmailOtp = async () => {
        setEmailError("");
        if (!newEmail || !newEmail.includes("@")) {
            return setEmailError("Please enter a valid new email address");
        }
        if (newEmail === user?.email) {
            return setEmailError("New email must be different from current email");
        }
        
        setEmailSaving(true);
        try {
            const res = await fetch(`${API_BASE_URL}/api/auth/me/change-email/request-current`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }
            });
            const text = await res.text();
            let data;
            try {
                data = JSON.parse(text);
            } catch (e) {
                throw new Error(`Failed to parse response (${res.status}): ${text.substring(0, 60)}`);
            }
            if (!res.ok) throw new Error(extractError(data.detail) || "Failed to request OTP");
            toast.success("We sent a code to your current email");
            setEmailStep(1);
        } catch (err) {
            setEmailError(err.message);
        } finally {
            setEmailSaving(false);
        }
    };

    const verifyCurrentEmailOtp = async () => {
        setEmailError("");
        if (emailOtp.length !== 6) return setEmailError("Enter the six-digit code.");
        
        setEmailSaving(true);
        try {
            const res = await fetch(`${API_BASE_URL}/api/auth/me/change-email/verify-current`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                body: JSON.stringify({ otp: emailOtp, new_email: newEmail })
            });
            const text = await res.text();
            let data;
            try {
                data = JSON.parse(text);
            } catch (e) {
                throw new Error(`Failed to parse response (${res.status}): ${text.substring(0, 60)}`);
            }
            if (!res.ok) throw new Error(extractError(data.detail) || "Verification failed");
            toast.success("We sent a code to your new email");
            setEmailOtp("");
            setEmailStep(2);
        } catch (err) {
            setEmailError(err.message);
        } finally {
            setEmailSaving(false);
        }
    };

    const verifyNewEmailOtp = async () => {
        setEmailError("");
        if (emailOtp.length !== 6) return setEmailError("Enter the six-digit code.");
        
        setEmailSaving(true);
        try {
            const res = await fetch(`${API_BASE_URL}/api/auth/me/change-email/verify-new`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                body: JSON.stringify({ otp: emailOtp })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(extractError(data.detail) || "Verification failed");
            toast.success("Email updated successfully");
            cancelEmailEdit();
            await checkAuth();
        } catch (err) {
            setEmailError(err.message);
        } finally {
            setEmailSaving(false);
        }
    };

    const role        = user?.role || "user";
    const memberSince = user?.created_at
        ? new Date(user.created_at).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })
        : null;

    return (
        <div>
            <PageHeader as="h1" title="Profile">Change how you sign in and how teammates see you.</PageHeader>
            <div className="grid gap-x-16 gap-y-14 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                <section className="min-w-0">
                    <h2 className="border-b border-input pb-6 text-[clamp(32px,4vw,56px)] font-semibold leading-none tracking-[-.052em] [overflow-wrap:anywhere]">{user?.username}</h2>
                        <div>
                            {/* Username */}
                            <InfoRow label="Username">
                                {editingUsername ? (
                                    <form onSubmit={handleSave} className="flex flex-col gap-2">
                                        <div className="flex gap-2">
                                            <Input
                                                value={newUsername}
                                                onChange={(e) => setNewUsername(e.target.value)}
                                                placeholder="lowercase_only"
                                                aria-invalid={!!usernameError} className={cn("max-w-xs flex-1", usernameError && "border-destructive")}
                                                autoFocus
                                            />
                                            <Button type="submit" size="icon" aria-label="Save name" className="h-11 w-11" disabled={saving}>
                                                <Check className="w-4 h-4" />
                                            </Button>
                                            <Button type="button" size="icon" aria-label="Cancel editing" variant="ghost" className="h-11 w-11" onClick={cancelEdit} disabled={saving}>
                                                <X className="w-4 h-4" />
                                            </Button>
                                        </div>
                                        {usernameError && (
                                            <p role="alert" className="text-sm text-destructive">{usernameError}</p>
                                        )}
                                        {!usernameError && (
                                            <p className="text-sm text-muted-foreground">Lowercase letters, digits and underscores only</p>
                                        )}
                                    </form>
                                ) : (
                                    <div className="flex items-center justify-between sm:justify-start gap-4">
                                        <span className="truncate">{user?.username}</span>
                                        <button
                                            onClick={startEdit}
                                            className="flex min-h-9 shrink-0 items-center gap-1.5 text-[15px] font-medium text-primary underline-offset-4 hover:underline"
                                        >
                                            Edit
                                        </button>
                                    </div>
                                )}
                            </InfoRow>

                            {/* Email */}
                            <InfoRow label="Email address">
                                {editingEmail ? (
                                    <div className="space-y-3 max-w-sm">
                                        {emailStep === 0 && (
                                            <div className="flex flex-col gap-2">
                                                <Input
                                                    type="email" aria-label="New email address" value={newEmail}
                                                    onChange={(e) => setNewEmail(e.target.value)}
                                                    placeholder="Enter new email address"
                                                    aria-invalid={!!emailError} className={cn("max-w-sm", emailError && "border-destructive")}
                                                    autoFocus
                                                />
                                                <div className="flex gap-2 pt-1">
                                                    <Button type="button" size="sm" onClick={requestCurrentEmailOtp} disabled={emailSaving}>
                                                        Verify current email
                                                    </Button>
                                                    <Button type="button" size="sm" variant="ghost" onClick={cancelEmailEdit} disabled={emailSaving}>
                                                        Cancel
                                                    </Button>
                                                </div>
                                            </div>
                                        )}
                                        {emailStep === 1 && (
                                            <div className="flex flex-col gap-2">
                                                <p className="text-sm text-muted-foreground">Enter the code sent to {user?.email}</p>
                                                <Input
                                                    aria-label="Verification code" inputMode="numeric" autoComplete="one-time-code" value={emailOtp}
                                                    onChange={(e) => setEmailOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
                                                    placeholder="Code from current email"
                                                    aria-invalid={!!emailError} className={cn("max-w-sm", emailError && "border-destructive")}
                                                    autoFocus
                                                />
                                                <div className="flex gap-2 pt-1">
                                                    <Button type="button" size="sm" onClick={verifyCurrentEmailOtp} disabled={emailSaving}>
                                                        Verify & Continue
                                                    </Button>
                                                    <Button type="button" size="sm" variant="ghost" onClick={cancelEmailEdit} disabled={emailSaving}>
                                                        Cancel
                                                    </Button>
                                                </div>
                                            </div>
                                        )}
                                        {emailStep === 2 && (
                                            <div className="flex flex-col gap-2">
                                                <p className="text-sm text-muted-foreground">Enter the code sent to {newEmail}</p>
                                                <Input
                                                    aria-label="Verification code" inputMode="numeric" autoComplete="one-time-code" value={emailOtp}
                                                    onChange={(e) => setEmailOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
                                                    placeholder="Code from new email"
                                                    aria-invalid={!!emailError} className={cn("max-w-sm", emailError && "border-destructive")}
                                                    autoFocus
                                                />
                                                <div className="flex gap-2 pt-1">
                                                    <Button type="button" size="sm" onClick={verifyNewEmailOtp} disabled={emailSaving}>
                                                        Confirm email change
                                                    </Button>
                                                    <Button type="button" size="sm" variant="ghost" onClick={cancelEmailEdit} disabled={emailSaving}>
                                                        Cancel
                                                    </Button>
                                                </div>
                                            </div>
                                        )}
                                        {emailError && (
                                            <p role="alert" className="text-sm text-destructive">{emailError}</p>
                                        )}
                                    </div>
                                ) : (
                                    <div className="flex items-center justify-between sm:justify-start gap-4">
                                        <span className="truncate">{user?.email}</span>
                                        <button
                                            onClick={startEmailEdit}
                                            className="flex min-h-9 shrink-0 items-center gap-1.5 text-[15px] font-medium text-primary underline-offset-4 hover:underline"
                                        >
                                            Edit
                                        </button>
                                    </div>
                                )}
                            </InfoRow>

                            {/* Role */}
                            <InfoRow label="Role">
                                <p className="sm:leading-9">{ROLES[role] || role} <span className="text-[15px] text-muted-foreground">· Managed by administrators</span></p>
                            </InfoRow>
                            <InfoRow label="Email alerts"><EmailAlerts /></InfoRow>
                            {memberSince && <InfoRow label="Member since"><p className="sm:leading-9">{memberSince}</p></InfoRow>}
                        </div>
                </section>

                <div className="min-w-0 space-y-12">
                    <PlanUsage />
                    {stats && (
                        <section>
                            <h2 className="section-heading mb-4">Your work</h2>
                            <Stats className="grid-cols-2 lg:grid-cols-2" items={[["Projects", stats.projects_owned?.toLocaleString()], ["Annotations", stats.annotations_saved?.toLocaleString()]]} />
                        </section>
                    )}
                    <section>
                        <h2 className="section-heading">Security</h2>
                        <p className="mt-2.5 text-[15px] leading-relaxed text-muted-foreground">
                            There is no password. We email a one-time code each time you sign in.
                        </p>
                        <ul className="mt-5 divide-y border-y text-[15px]">
                            {["Codes expire after 10 minutes", "Sessions auto-extend while active", "Sign-in is limited to 5 attempts per minute", "API keys are stored as hashes"]
                                .map(text => <li key={text} className="py-3">{text}</li>)}
                        </ul>
                    </section>
                </div>
            </div>
        </div>
    );
}
