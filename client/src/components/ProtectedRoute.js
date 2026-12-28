"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";

export default function ProtectedRoute({ children, requiredPermission = null }) {
  const router = useRouter();
  const { user, loading, hasPermission } = useAuth();

  useEffect(() => {
    if (!loading) {
      if (!user) {
        const next = window.location.pathname + window.location.search;
        router.replace("/login?next=" + encodeURIComponent(next));
      } else if (requiredPermission && !hasPermission(requiredPermission)) {
        router.replace("/unauthorized");
      }
    }
  }, [user, loading, requiredPermission, router, hasPermission]);

  if (loading) {
    return <p role="status" className="grid min-h-[100dvh] w-full place-items-center text-muted-foreground">Loading…</p>;
  }

  if (!user) {
    return null;
  }

  if (requiredPermission && !hasPermission(requiredPermission)) {
    return null;
  }

  return <>{children}</>;
}

