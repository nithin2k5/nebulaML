"use client";

import { PageHeader } from "@/components/ui/page";
import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ArrowRight, Trash2 } from "lucide-react";
import { API_ENDPOINTS } from "@/lib/config";
import { toast } from 'sonner';
import { toastError } from "@/lib/plans";
import { useAuth } from "@/context/AuthContext";
import { useConfirm } from "@/components/ui/confirm-dialog";

function formatDistanceToNow(isoOrDate) {
    const diffSec = (new Date(isoOrDate).getTime() - Date.now()) / 1000;
    const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
    const a = Math.abs(diffSec);
    if (a < 60) return rtf.format(Math.round(diffSec), "second");
    const diffMin = diffSec / 60;
    if (Math.abs(diffMin) < 60) return rtf.format(Math.round(diffMin), "minute");
    const diffHour = diffSec / 3600;
    if (Math.abs(diffHour) < 24) return rtf.format(Math.round(diffHour), "hour");
    const diffDay = diffSec / 86400;
    if (Math.abs(diffDay) < 7) return rtf.format(Math.round(diffDay), "day");
    const diffWeek = diffSec / 604800;
    if (Math.abs(diffWeek) < 5) return rtf.format(Math.round(diffWeek), "week");
    const diffMonth = diffSec / (30.44 * 86400);
    if (Math.abs(diffMonth) < 12) return rtf.format(Math.round(diffMonth), "month");
    return rtf.format(Math.round(diffSec / (365.25 * 86400)), "year");
}

export default function ProjectTeam({ dataset }) {
    const confirm = useConfirm();
    const { token } = useAuth();
    const canInvite = ["owner", "admin"].includes(dataset.your_role);
    const [members, setMembers] = useState([]);
    const [invitations, setInvitations] = useState([]);
    const [activities, setActivities] = useState([]);
    const [loading, setLoading] = useState(true);
    
    const [newMemberQuery, setNewMemberQuery] = useState("");
    const [newMemberRole, setNewMemberRole] = useState("annotator");
    const [addingMember, setAddingMember] = useState(false);

    const fetchData = useCallback(async () => {
        try {
            const [memRes, actRes] = await Promise.all([
                fetch(API_ENDPOINTS.DATASETS.MEMBERS(dataset.id), { headers: { "Authorization": `Bearer ${token}` } }),
                fetch(API_ENDPOINTS.DATASETS.ACTIVITY(dataset.id), { headers: { "Authorization": `Bearer ${token}` } })
            ]);

            if (memRes.ok) {
                const md = await memRes.json();
                setMembers(md.members || []);
                setInvitations(md.invitations || []);
            }
            if (actRes.ok) {
                const ad = await actRes.json();
                setActivities(ad.activity || []);
            }
        } catch (e) {
            console.error(e);
            toast.error("Failed to load team data");
        } finally {
            setLoading(false);
        }
    }, [dataset.id, token]);

    useEffect(() => {
        fetchData();
    }, [fetchData]);

    const handleAddMember = async (e) => {
        e.preventDefault();
        if (!newMemberQuery.trim()) return;

        setAddingMember(true);
        try {
            const res = await fetch(API_ENDPOINTS.DATASETS.MEMBERS(dataset.id), {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${token}`
                },
                body: JSON.stringify({ query: newMemberQuery.trim(), role: newMemberRole })
            });

            if (res.ok) {
                toast.success("Invitation sent successfully");
                setNewMemberQuery("");
                fetchData();
            } else {
                const err = await res.json();
                toastError(res.status, typeof err.detail === "string" ? err.detail : "Failed to add member");
            }
        } catch (e) {
            toast.error("Error: " + e.message);
        } finally {
            setAddingMember(false);
        }
    };

    const remove = async (url, question, done) => {
        if (!(await confirm(question))) return;

        try {
            const res = await fetch(url, {
                method: "DELETE",
                headers: { "Authorization": `Bearer ${token}` }
            });

            if (res.ok) {
                toast.success(done);
            } else {
                const err = await res.json();
                toast.error(err.detail || "That did not work. Try again.");
            }
            fetchData();
        } catch (e) {
            toast.error("Error: " + e.message);
        }
    };

    const handleRemoveMember = (userId) => remove(API_ENDPOINTS.DATASETS.MEMBER_REMOVE(dataset.id, userId), {
        title: "Remove member",
        description: "They lose access to this project immediately.",
        confirmLabel: "Remove",
    }, "Member removed");

    const handleCancelInvitation = (invitation) => remove(API_ENDPOINTS.DATASETS.INVITATION(dataset.id, invitation.id), {
        title: "Cancel invitation",
        description: `The link sent to ${invitation.email} stops working.`,
        cancelLabel: "Keep it",
        confirmLabel: "Cancel invitation",
    }, "Invitation cancelled");

    const formatAction = (log) => {
        switch (log.action) {
            case 'member_added':
                return `Added ${log.details?.target_email} as ${log.details?.role}`;
            case 'invite_sent':
                return `Invited ${log.details?.target_email} as ${log.details?.role}`;
            case 'invite_cancelled':
                return `Cancelled the invitation for ${log.details?.target_email}`;
            case 'member_joined':
                return `Joined the project as ${log.details?.role}`;
            case 'member_removed':
                return `Removed user ${log.details?.target_user_id} from the project`;
            case 'class_added':
                return `Added the class "${log.details?.name}"`;
            case 'class_renamed':
                return `Renamed the class "${log.details?.from}" to "${log.details?.to}"`;
            case 'class_deleted':
                return `Deleted the class "${log.details?.name}" and ${log.details?.result?.boxes_dropped ?? 0} of its boxes`;
            case 'classes_merged':
                return `Merged ${(log.details?.sources || []).join(", ")} into "${log.details?.target}"`;
            case 'model_live':
                return `Made ${log.details?.model || "a model"} live${log.details?.accepted_worse ? ", although it did worse than the one before" : ""}`;
            case 'project_updated':
                return `Updated the project ${(log.details?.fields || []).join(" and ")}`;
            default:
                return log.action.replace(/_/g, " ");
        }
    };

    if (loading) return <p role="status" className="py-10 text-muted-foreground">Loading team…</p>;

    return (
        <div className="pb-10">
            <PageHeader title="Team">People who can open this project, and what they have changed.</PageHeader>
            {canInvite && (
                <form onSubmit={handleAddMember} className="mb-14 grid items-end gap-4 border-y border-input py-7 sm:grid-cols-[minmax(0,1fr)_180px_auto]">
                    <div>
                        <Label htmlFor="member">Username or email</Label>
                        <Input type="text" id="member" className="mt-2" placeholder="name@company.com" value={newMemberQuery}
                            onChange={e => setNewMemberQuery(e.target.value)} required />
                    </div>
                    <div>
                        <Label htmlFor="member-role" className="mb-2 block">Role</Label>
                        <Select value={newMemberRole} onValueChange={setNewMemberRole}>
                            <SelectTrigger id="member-role"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value="admin">Admin</SelectItem>
                                <SelectItem value="annotator">Annotator</SelectItem>
                                <SelectItem value="viewer">Viewer</SelectItem>
                            </SelectContent>
                        </Select>
                    </div>
                    <Button type="submit" disabled={addingMember}>{addingMember ? "Inviting…" : "Invite"} <ArrowRight /></Button>
                </form>
            )}
            <div className="grid gap-x-16 gap-y-14 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                <section className="min-w-0">
                    <h3 className="section-heading border-b border-input pb-4">Members</h3>
                    <ul>
                        {members.map(member => (
                            <li key={member.id} className="flex min-h-[76px] items-center gap-5 border-b py-3">
                                <div className="min-w-0 flex-1">
                                    <p className="truncate text-[17px] font-medium">{member.username}</p>
                                    <p className="truncate text-[15px] text-muted-foreground">{member.email}</p>
                                </div>
                                <span className="text-[15px] capitalize">{member.role}</span>
                                {canInvite && (member.role !== "owner" ? (
                                    <Button variant="ghost" size="icon" className="hover:text-destructive" aria-label={"Remove " + member.username} onClick={() => handleRemoveMember(member.user_id)}><Trash2 /></Button>
                                ) : <span aria-hidden="true" className="w-9" />)}
                            </li>
                        ))}
                        {members.length === 0 && <li className="py-5 text-muted-foreground">No team members found.</li>}
                    </ul>
                    {invitations.length > 0 && <>
                        <h3 className="section-heading mt-12 border-b border-input pb-4">Waiting for an answer</h3>
                        <ul>
                            {invitations.map(invitation => (
                                <li key={invitation.id} className="flex min-h-[76px] items-center gap-5 border-b py-3">
                                    <div className="min-w-0 flex-1">
                                        <p className="truncate text-[17px] font-medium">{invitation.email}</p>
                                        <p className="text-[15px] text-muted-foreground">Expires {formatDistanceToNow(invitation.expires_at)}</p>
                                    </div>
                                    <span className="text-[15px] capitalize">{invitation.role}</span>
                                    <Button variant="ghost" size="icon" className="hover:text-destructive" aria-label={"Cancel the invitation for " + invitation.email} onClick={() => handleCancelInvitation(invitation)}><Trash2 /></Button>
                                </li>
                            ))}
                        </ul>
                    </>}
                </section>
                <section className="min-w-0">
                    <h3 className="section-heading border-b border-input pb-4">Activity</h3>
                    <ul className="max-h-[560px] overflow-y-auto">
                        {activities.map(log => (
                            <li key={log.id} className="border-b py-3.5 text-[15px] leading-relaxed">
                                <span className="font-medium">{log.username || "System"}</span>
                                <span className="text-muted-foreground"> · {formatDistanceToNow(log.created_at)}</span>
                                <p className="[overflow-wrap:anywhere]">{formatAction(log)}</p>
                            </li>
                        ))}
                        {activities.length === 0 && <li className="py-5 text-muted-foreground">No recent activity.</li>}
                    </ul>
                </section>
            </div>
        </div>
    );
}
