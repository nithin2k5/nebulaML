// The order of the page and of its contents list.
// The header watches the ids "product", "workspace", "models" and "api", so avoid those here.
export const groups = [
  { title: "Start here", topics: [["quick-start", "Quick start"], ["roles", "Roles and permissions"], ["plan-limits", "Plan limits"]] },
  { title: "Build a model", topics: [["add-images", "Add images"], ["label-images", "Label images"], ["dataset-health", "Check your data"], ["dataset-versions", "Freeze a version"], ["train-model", "Train"], ["evaluate-model", "Evaluate"]] },
  { title: "Use your model", topics: [["live-model", "Live model"], ["safe-upgrades", "Safe upgrades"], ["prediction-api", "Prediction API"], ["read-text", "Read text"], ["export-model", "Run it on a device"], ["improve-model", "Monitor and improve"], ["webhooks", "Webhooks"], ["publish-dataset", "Publish a dataset"]] },
  { title: "Your own server", topics: [["install", "Install"], ["settings", "Settings"]] },
];
