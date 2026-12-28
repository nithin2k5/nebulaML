"use client";

import { useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { API_ENDPOINTS } from "@/lib/config";
import { Button } from "@/components/ui/button";
import StatusPage from "@/components/StatusPage";
import { AlertCircle, Users } from "lucide-react";

export default function InviteClient() {
  const router = useRouter();
  const { token } = useAuth();
  const invite = useSearchParams().get("token");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function accept() {
    setPending(true);
    setError("");
    try {
      const response = await fetch(API_ENDPOINTS.DATASETS.ACCEPT_INVITE, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ token: invite }),
      });
      const data = await response.json();
      if (!response.ok || !data.dataset_id) {
        setError(typeof data.detail === "string" ? data.detail : "Ask the owner for a new invitation.");
        setPending(false);
        return;
      }
      router.replace("/project/" + encodeURIComponent(data.dataset_id));
    } catch {
      setError("Unable to reach the workspace. Check your connection and try again.");
      setPending(false);
    }
  }

  if (!invite) return (
    <StatusPage title="Incomplete invitation" icon={AlertCircle}>
      Open the full link from your email or ask the project owner for a new invitation.
    </StatusPage>
  );

  return (
    <StatusPage title="Join a project" icon={Users}
      action={<Button size="lg" onClick={accept} disabled={pending}>{pending ? "Joining…" : "Accept invitation"}</Button>}>
      You’ve been invited to collaborate on a NebulaML project.
      {error && <p className="mt-3 text-destructive" role="alert">{error}</p>}
    </StatusPage>
  );
}
