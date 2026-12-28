"use client";

import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
    Mail, ShieldCheck, Calendar, KeyRound,
    Pencil, Check, X, FolderOpen, Users, Tag,
    Layers, Clock, Zap, Lock, CheckCircle2
} from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { API_BASE_URL, API_ENDPOINTS } from "@/lib/config";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

const USERNAME_RE = /^[a-z0-9_]+$/;

const ROLE_CONFIG = {
    admin:  { label: "Admin",  bg: "bg-blue-500/10 text-primary border-blue-500/20" },
    user:   { label: "User",   bg: "bg-zinc-500/10 text-foreground border-zinc-500/20" },
    viewer: { label: "Viewer", bg: "bg-gray-500/10 text-foreground border-gray-500/20" },
};

function StatCard({ icon: Icon, label, value }) {
    return (
        <div className="flex flex-col p-4 rounded-lg border border-border bg-card">
            <div className="flex items-center gap-2 mb-2">
                <Icon className="w-4 h-4 text-muted-foreground" />
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">{label}</p>
            </div>
            <p className="text-2xl font-semibold tabular-nums text-foreground">{value ?? "—"}</p>
        </div>
    );
}

function InfoRow({ icon: Icon, label, children }) {
    return (
        <div className="flex flex-col sm:flex-row sm:items-start gap-1 sm:gap-6 py-4 border-b border-border last:border-0">
            <div className="flex items-center gap-2 w-48 shrink-0 text-muted-foreground sm:mt-1.5">
                <Icon className="w-4 h-4" />
                <span className="text-sm font-medium">{label}</span>
            </div>
            <div className="flex-1 min-w-0">
                {children}
            </div>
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
            toast.success("Username updated ✓");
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
            toast.success("OTP sent to your current email");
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
            toast.success("OTP sent to your new email");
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
    const roleCfg     = ROLE_CONFIG[role] || ROLE_CONFIG.user;
    const initials    = user?.username?.slice(0, 2)?.toUpperCase() || "U";
    const memberSince = user?.created_at
        ? new Date(user.created_at).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })
        : null;

    return (
        <div className="space-y-6 max-w-5xl mx-auto">
            {/* Header Section */}
            <div className="pb-5 border-b border-border">
                <h1 className="text-2xl font-semibold text-foreground">Profile Settings</h1>
                <p className="text-sm text-muted-foreground mt-1">Manage your account details and security preferences.</p>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
                
                <div className="xl:col-span-2 space-y-6">
                    {/* User Hero Classic */}
                    <div className="rounded-lg border border-border bg-card p-6 flex flex-col sm:flex-row items-center gap-6">
                        <div className="w-20 h-20 rounded-lg bg-card border border-border flex items-center justify-center shrink-0 shadow-none">
                            <span className="text-foreground text-2xl font-medium select-none">{initials}</span>
                        </div>
                        <div className="text-center sm:text-left space-y-1.5 flex-1">
                            <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
                                <h2 className="text-xl font-semibold text-foreground tracking-tight">{user?.username}</h2>
                                <Badge variant="outline" className={cn("px-2 py-0.5", roleCfg.bg)}>
                                    {roleCfg.label}
                                </Badge>
                            </div>
                            <p className="text-sm text-muted-foreground">{user?.email}</p>
                            {memberSince && (
                                <p className="text-xs text-muted-foreground pt-1">Member since {memberSince}</p>
                            )}
                        </div>
                    </div>

                    {/* Account Details */}
                    <div className="rounded-lg border border-border bg-card">
                        <div className="px-6 py-4 border-b border-border">
                            <h3 className="text-base font-medium text-foreground">Account Details</h3>
                        </div>
                        <div className="px-6 py-2">
                            {/* Username */}
                            <InfoRow icon={Layers} label="Username">
                                {editingUsername ? (
                                    <form onSubmit={handleSave} className="flex flex-col gap-2">
                                        <div className="flex gap-2">
                                            <Input
                                                value={newUsername}
                                                onChange={(e) => setNewUsername(e.target.value)}
                                                placeholder="lowercase_only"
                                                className={cn(
                                                    "flex-1 bg-card border-border text-sm h-9 max-w-xs focus:ring-zinc-600 focus:border-zinc-500",
                                                    usernameError && "border-red-500/50 focus:border-red-500/50 focus:ring-red-500/20"
                                                )}
                                                autoFocus
                                            />
                                            <Button type="submit" size="icon" aria-label="Save name" className="h-9 w-9 bg-primary text-white hover:bg-blue-700" disabled={saving}>
                                                <Check className="w-4 h-4" />
                                            </Button>
                                            <Button type="button" size="icon" aria-label="Cancel editing" variant="ghost" className="h-9 w-9 text-muted-foreground hover:text-primary" onClick={cancelEdit} disabled={saving}>
                                                <X className="w-4 h-4" />
                                            </Button>
                                        </div>
                                        {usernameError && (
                                            <p className="text-xs text-red-700 mt-1">{usernameError}</p>
                                        )}
                                        {!usernameError && (
                                            <p className="text-[11px] text-muted-foreground mt-1.5">Lowercase letters, digits, underscores only</p>
                                        )}
                                    </form>
                                ) : (
                                    <div className="flex items-center justify-between sm:justify-start gap-4">
                                        <span className="text-sm font-medium text-foreground">{user?.username}</span>
                                        <button
                                            onClick={startEdit}
                                            className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors"
                                        >
                                            <Pencil className="w-3 h-3" /> Edit
                                        </button>
                                    </div>
                                )}
                            </InfoRow>

                            {/* Email */}
                            <InfoRow icon={Mail} label="Email Address">
                                {editingEmail ? (
                                    <div className="space-y-3 max-w-sm">
                                        {emailStep === 0 && (
                                            <div className="flex flex-col gap-2">
                                                <Input
                                                    type="email" aria-label="New email address" value={newEmail}
                                                    onChange={(e) => setNewEmail(e.target.value)}
                                                    placeholder="Enter new email address"
                                                    className={cn(
                                                        "bg-card border-border text-sm h-9 focus:ring-zinc-600 focus:border-zinc-500",
                                                        emailError && "border-red-500/50 focus:border-red-500/50 focus:ring-red-500/20"
                                                    )}
                                                    autoFocus
                                                />
                                                <div className="flex gap-2 pt-1">
                                                    <Button type="button" onClick={requestCurrentEmailOtp} className="h-8 text-xs bg-primary text-white hover:bg-blue-700" disabled={emailSaving}>
                                                        Verify Current Email
                                                    </Button>
                                                    <Button type="button" variant="ghost" onClick={cancelEmailEdit} className="h-8 text-xs text-muted-foreground hover:text-primary" disabled={emailSaving}>
                                                        Cancel
                                                    </Button>
                                                </div>
                                            </div>
                                        )}
                                        {emailStep === 1 && (
                                            <div className="flex flex-col gap-2">
                                                <p className="text-xs text-muted-foreground">Enter the OTP sent to {user?.email}</p>
                                                <Input
                                                    aria-label="Verification code" inputMode="numeric" autoComplete="one-time-code" value={emailOtp}
                                                    onChange={(e) => setEmailOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
                                                    placeholder="OTP for current email"
                                                    className={cn(
                                                        "bg-card border-border text-sm h-9 focus:ring-zinc-600 focus:border-zinc-500",
                                                        emailError && "border-red-500/50 focus:border-red-500/50 focus:ring-red-500/20"
                                                    )}
                                                    autoFocus
                                                />
                                                <div className="flex gap-2 pt-1">
                                                    <Button type="button" onClick={verifyCurrentEmailOtp} className="h-8 text-xs bg-primary text-white hover:bg-blue-700" disabled={emailSaving}>
                                                        Verify & Continue
                                                    </Button>
                                                    <Button type="button" variant="ghost" onClick={cancelEmailEdit} className="h-8 text-xs text-muted-foreground hover:text-primary" disabled={emailSaving}>
                                                        Cancel
                                                    </Button>
                                                </div>
                                            </div>
                                        )}
                                        {emailStep === 2 && (
                                            <div className="flex flex-col gap-2">
                                                <p className="text-xs text-muted-foreground">Enter the OTP sent to {newEmail}</p>
                                                <Input
                                                    aria-label="Verification code" inputMode="numeric" autoComplete="one-time-code" value={emailOtp}
                                                    onChange={(e) => setEmailOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
                                                    placeholder="OTP for new email"
                                                    className={cn(
                                                        "bg-card border-border text-sm h-9 focus:ring-zinc-600 focus:border-zinc-500",
                                                        emailError && "border-red-500/50 focus:border-red-500/50 focus:ring-red-500/20"
                                                    )}
                                                    autoFocus
                                                />
                                                <div className="flex gap-2 pt-1">
                                                    <Button type="button" onClick={verifyNewEmailOtp} className="h-8 text-xs bg-primary text-white hover:bg-blue-700" disabled={emailSaving}>
                                                        Confirm Email Change
                                                    </Button>
                                                    <Button type="button" variant="ghost" onClick={cancelEmailEdit} className="h-8 text-xs text-muted-foreground hover:text-primary" disabled={emailSaving}>
                                                        Cancel
                                                    </Button>
                                                </div>
                                            </div>
                                        )}
                                        {emailError && (
                                            <p className="text-xs text-red-700 mt-1">{emailError}</p>
                                        )}
                                    </div>
                                ) : (
                                    <div className="flex items-center justify-between sm:justify-start gap-4">
                                        <span className="text-sm text-foreground truncate">{user?.email}</span>
                                        <button
                                            onClick={startEmailEdit}
                                            className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors shrink-0"
                                        >
                                            <Pencil className="w-3 h-3" /> Edit
                                        </button>
                                    </div>
                                )}
                            </InfoRow>

                            {/* Role */}
                            <InfoRow icon={ShieldCheck} label="Role">
                                <div className="flex items-center gap-3">
                                    <Badge variant="outline" className={cn("px-2 py-0.5", roleCfg.bg)}>
                                        {roleCfg.label}
                                    </Badge>
                                    <span className="text-xs text-muted-foreground">Managed by administrators</span>
                                </div>
                            </InfoRow>
                        </div>
                    </div>
                </div>

                <div className="space-y-6">
                    {/* Stats */}
                    {stats && (
                        <div className="rounded-lg border border-border bg-card p-6">
                            <h3 className="text-base font-medium text-foreground mb-4">Activity Overview</h3>
                            <div className="grid grid-cols-2 gap-4">
                                <StatCard icon={FolderOpen} label="Projects" value={stats.projects_owned} />
                                <StatCard icon={Tag} label="Annotations" value={stats.annotations_saved} />
                            </div>
                        </div>
                    )}

                    {/* Security */}
                    <div className="rounded-lg border border-border bg-card p-6">
                        <div className="flex items-center gap-2 mb-4 text-foreground">
                            <KeyRound className="w-4 h-4 text-muted-foreground" />
                            <h3 className="text-base font-medium">Security</h3>
                        </div>
                        
                        <div className="rounded-lg border border-border bg-card p-4 mb-5">
                            <div className="flex items-center gap-3 mb-2">
                                <Mail className="w-4 h-4 text-muted-foreground" />
                                <p className="text-sm font-medium text-foreground">Email OTP Authentication</p>
                            </div>
                            <p className="text-xs text-muted-foreground leading-relaxed">
                                You use passwordless login. A secure one-time code is sent to your inbox each time you sign in.
                            </p>
                        </div>

                        <div className="space-y-3">
                            {[
                                { icon: Clock,        text: "OTP codes expire after 10 minutes" },
                                { icon: Zap,          text: "Sessions au while active" },
                                { icon: Lock,         text: "Rate limited to 5 attempts per minute" },
                                { icon: CheckCircle2, text: "Tokens never stored in plain text" },
                            ].map(({ icon: Icon, text }) => (
                                <div key={text} className="flex items-center gap-3 text-xs text-muted-foreground">
                                    <Icon className="w-3.5 h-3.5 text-muted-foreground" />
                                    <span>{text}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
