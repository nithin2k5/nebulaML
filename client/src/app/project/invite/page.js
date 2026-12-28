import { Suspense } from "react";
import InviteClient from "./InviteClient";

export const dynamic = "force-dynamic";

function InviteFallback() {
  return <p role="status" className="grid min-h-[100dvh] w-full place-items-center text-muted-foreground">Loading…</p>;
}

export default function InvitePage() {
  return (
    <Suspense fallback={<InviteFallback />}>
      <InviteClient />
    </Suspense>
  );
}
