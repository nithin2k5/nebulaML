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
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div role="status" className="text-center">
          <div className="w-9 h-9 border-2 border-primary border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
          <p className="text-muted-foreground">Loading...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return null;
  }

  if (requiredPermission && !hasPermission(requiredPermission)) {
    return null;
  }

  return <>{children}</>;
}

