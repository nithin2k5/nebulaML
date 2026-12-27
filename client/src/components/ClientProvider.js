"use client";

import { AuthProvider } from "@/context/AuthContext";
import { useState } from "react";
import dynamic from "next/dynamic";
import { AssistantLauncherContext } from "@/context/AssistantLauncher";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";

const ChatbotWidget = dynamic(() => import("@/components/ChatbotWidget"), { ssr: false });

export default function ClientProvider({ children }) {
  const [launcher, setLauncher] = useState(null);
  // ConfirmProvider wraps AuthProvider so the session-expiry prompt can use it too.
  return (
    <ConfirmProvider>
      <AuthProvider>
        <AssistantLauncherContext.Provider value={setLauncher}>
          {children}
        </AssistantLauncherContext.Provider>
        <ChatbotWidget launcher={launcher} />
      </AuthProvider>
    </ConfirmProvider>
  );
}

