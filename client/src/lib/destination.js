// Only return to workspace pages. Treat the query (including invite tokens) as opaque.
export function workspaceDestination(value) {
  if (typeof value === "string" && /^\/(dashboard|annotate|project\/[\w-]+)(\?[^#]*)?$/.test(value)) {
    return value;
  }
  return "/dashboard";
}
