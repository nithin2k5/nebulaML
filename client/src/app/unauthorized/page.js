import { LockKeyhole } from "lucide-react";
import StatusPage from "@/components/StatusPage";

export const metadata = { title: "Access restricted · NebulaML" };

export default function UnauthorizedPage() {
  return (
    <StatusPage title="Access restricted" icon={LockKeyhole}>
      This account doesn’t have permission to open this page. Ask the project owner to check your access.
    </StatusPage>
  );
}
