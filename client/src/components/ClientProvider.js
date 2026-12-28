"use client";

import { AuthProvider } from "@/context/AuthContext";
import { usePathname } from "next/navigation";
import { useState } from "react";
import dynamic from "next/dynamic";
import { AssistantLauncherContext } from "@/context/AssistantLauncher";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";

const ChatbotWidget = dynamic(() => import("@/components/ChatbotWidget"), { ssr: false });

const Toaster = dynamic(() => import("sonner").then(mod => mod.Toaster), { ssr: false });

export default function ClientProvider({ children }) {
  const pathname = usePathname();
  const project = pathname.startsWith("/project/") && pathname !== "/project/invite";
  const [launcher, setLauncher] = useState(null);
  // ConfirmProvider wraps AuthProvider so the session-expiry prompt can use it too.
  return (
    <ConfirmProvider>
      <AuthProvider>
        <AssistantLauncherContext.Provider value={setLauncher}>
          {children}
        </AssistantLauncherContext.Provider>
        {(project || pathname === "/annotate" || pathname === "/dashboard") && <Toaster richColors position="top-right" />}
        {launcher && <ChatbotWidget key={pathname} launcher={launcher} />}
      </AuthProvider>
    </ConfirmProvider>
  );
}

