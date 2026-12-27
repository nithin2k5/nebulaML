"use client";

import { createContext, useContext } from "react";

// Let the shared assistant mount its button inside an editing toolbar.
export const AssistantLauncherContext = createContext(null);

export function AssistantLauncher() {
  const attach = useContext(AssistantLauncherContext);
  return <span ref={attach} className="flex items-center" />;
}
