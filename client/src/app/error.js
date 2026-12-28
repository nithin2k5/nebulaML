"use client";

import { AlertCircle } from "lucide-react";
import StatusPage from "@/components/StatusPage";
import { Button } from "@/components/ui/button";

export default function PageError({ reset }) {
  return (
    <StatusPage title="This page couldn’t load" icon={AlertCircle}
      action={<Button size="lg" onClick={reset}>Try again</Button>} href="/" label="Go to homepage">
      Please try again. If this keeps happening, contact your workspace administrator.
    </StatusPage>
  );
}
