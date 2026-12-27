"use client";

import ProtectedRoute from "@/components/ProtectedRoute";
import { Toaster } from "sonner";

export default function ProjectLayout({ children }) {
    return (
        <ProtectedRoute requiredPermission="view_dataset">
            <div className="flex min-h-[100dvh] bg-background text-foreground">
                {children}
            </div>
            <Toaster />
        </ProtectedRoute>
    );
}
