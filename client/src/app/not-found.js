import { Search } from "lucide-react";
import StatusPage from "@/components/StatusPage";

export default function NotFound() {
  return (
    <StatusPage title="Page not found" icon={Search} href="/" label="Go to homepage">
      Check the address or start again from the homepage.
    </StatusPage>
  );
}
