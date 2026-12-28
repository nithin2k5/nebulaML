import { cn } from "@/lib/utils";

const states = {
  running: ["Running", "text-primary"],
  completed: ["Completed", "text-emerald-700"],
  success: ["Completed", "text-emerald-700"],
  failed: ["Failed", "text-destructive"],
  cancelled: ["Stopped", "text-muted-foreground"],
  pending: ["Pending", "text-amber-700"],
};

export default function RunStatus({ status, className }) {
  const [label, color] = states[status] || [status, "text-muted-foreground"];
  return (
    <span className={cn("inline-flex items-center gap-2 whitespace-nowrap text-sm font-medium", color, className)}>
      <span aria-hidden="true" className={cn("h-2 w-2 bg-current", status === "running" && "animate-pulse")} />{label}
    </span>
  );
}
