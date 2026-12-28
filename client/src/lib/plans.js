import { toast } from "sonner";
import { SUPPORT_EMAIL } from "./config";
// A copy of PLANS in server/app/core/plans.py. tests/test_plans.py compares them.
import plans from "./plans.json";

export { plans };

/** What a plan allows, as [amount, what it is]. A limit of null means none. */
export function allowances(plan) {
  const row = (limit, one, many) => [limit === null ? "Unlimited" : limit.toLocaleString("en-US"), limit === 1 ? one : many];
  return [
    row(plan.projects, "project", "projects"),
    row(plan.images, "image in total", "images in total"),
    row(plan.training_runs, "training run a month", "training runs a month"),
    row(plan.teammates, "teammate per project", "teammates per project"),
  ];
}

export const contactAbout = plan => `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(`NebulaML ${plan.name} plan`)}`;

/** Show a failed request. The server answers 402 when a plan limit stopped it. */
export function toastError(status, message) {
  toast.error(message, status === 402 ? {
    duration: 12000,
    action: { label: "Compare plans", onClick: () => window.open("/pricing", "_blank") },
  } : undefined);
}
