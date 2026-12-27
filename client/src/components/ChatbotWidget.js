"use client";

import { useState, useRef, useEffect } from "react";
import { Send, Sparkles, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { motion, AnimatePresence } from "framer-motion";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";

import { useAuth } from "@/context/AuthContext";
import { API_ENDPOINTS } from "@/lib/config";

/** The project id when the user is looking at a project, else null. */
function projectIdFromPath(pathname) {
  const match = /^\/project\/([^/?#]+)/.exec(pathname || "");
  return match ? decodeURIComponent(match[1]) : null;
}

export default function ChatbotWidget({ launcher }) {
  const inline = Boolean(launcher);
  const [isOpen, setIsOpen] = useState(false);
  const pathname = usePathname();
  const { token } = useAuth();
  
  const [messages, setMessages] = useState([
    {
      role: "assistant",
      content: "Hello! I am Nebula AI. How can I accelerate your ML pipeline today?",
    },
  ]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const messagesEndRef = useRef(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    if (isOpen) {
      scrollToBottom();
    }
  }, [messages, isOpen]);

  // Do not render on landing pages
  if (pathname === "/" || pathname === "/home" || pathname === "/login" || pathname === "/register") {
    return null;
  }
  // Every call this widget makes is authenticated, so offering it to a
  // signed-out visitor — on a published dataset page, say — would only
  // produce 401s. The token is the real condition; the paths above are the
  // marketing pages, where a signed-in user should not see it either.
  if (!token || (pathname === "/annotate" && !inline)) {
    return null;
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!input.trim() || isLoading) return;

    const userMessage = { role: "user", content: input.trim() };
    const currentMessages = [...messages, userMessage];
    setMessages(currentMessages);
    setInput("");
    setIsLoading(true);

    try {
      const response = await fetch(API_ENDPOINTS.CHAT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": token ? `Bearer ${token}` : ""
        },
        body: JSON.stringify({
          messages: currentMessages,
          // Taken from the route rather than passed in: the widget is mounted
          // once globally, so the URL is the only thing that knows which
          // project the question is being asked from. The server re-checks
          // that the caller may read it.
          dataset_id: projectIdFromPath(pathname),
        })
      });

      if (!response.ok) throw new Error("Failed to get response");
      
      const data = await response.json();
      setMessages(prev => [...prev, data]);
    } catch (error) {
      console.error("Chat error:", error);
    } finally {
      setIsLoading(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e);
    }
  };

  const widget = (
    <div className={inline ? "flex items-center" : "fixed bottom-5 right-5 z-40 font-sans"}>
      {typeof document !== "undefined" && createPortal(<AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, y: 20, scale: 0.95, transformOrigin: "bottom right" }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.95 }}
            transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
            className="fixed bottom-20 right-4 z-50 w-[calc(100vw-2rem)] max-w-[420px] h-[550px] max-h-[calc(100dvh-110px)] rounded-xl bg-zinc-950 shadow-2xl overflow-hidden flex flex-col border border-white/[0.08]"
          >
            {/* Header */}
            <div className="relative p-5 border-b border-white/[0.05] flex items-center justify-between    overflow-hidden">
              <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(99,102,241,0.15),transparent_50%)]"></div>
              <div className="relative flex items-center gap-4 z-10">
                <div className="relative">
                  <div className="w-10 h-10 rounded-lg    flex items-center justify-center shadow-none shadow-none border border-white/20">
                    <Sparkles className="w-5 h-5 text-white" />
                  </div>
                </div>
                <div>
                  <h3 className="font-semibold text-white tracking-tight text-sm">Nebula AI</h3>
                  <p className="text-xs text-zinc-400">Workspace assistant</p>
                </div>
              </div>
              <button
                aria-label="Close assistant"
                onClick={() => setIsOpen(false)}
                className="relative z-10 w-8 h-8 rounded-lg bg-white/5 hover:bg-white/10 flex items-center justify-center text-gray-400 hover:text-white transition-colors border border-white/5"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Messages Area */}
            <div className="flex-1 overflow-y-auto p-5 custom-scrollbar space-y-6 relative">
              <div className="absolute inset-0 bg-grid-white/[0.01] bg-[length:20px_20px] pointer-events-none" />
              {messages.map((msg, idx) => (
                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.1 }}
                  key={idx}
                  className={cn(
                    "flex gap-3 w-full relative z-10",
                    msg.role === "assistant" ? "justify-start" : "justify-end"
                  )}
                >
                  {/* Assistant Avatar */}
                  {msg.role === "assistant" && (
                    <div className="w-7 h-7 rounded-lg bg-violet-400/20 flex items-center justify-center shrink-0 border border-violet-500/30 mt-1 shadow-none_0_15px_rgba(99,102,241,0.2)]">
                      <Sparkles className="w-3.5 h-3.5 text-violet-400" />
                    </div>
                  )}

                  {/* Message Bubble */}
                  <div
                    className={cn(
                      "px-4 py-3 rounded-lg max-w-[82%] text-[13px] leading-relaxed shadow-none",
                      msg.role === "assistant"
                        ? "bg-white/[0.03] border border-white/[0.05] text-gray-200 rounded-lg"
                        : "   text-white rounded-lg shadow-none"
                    )}
                  >
                    <div className="whitespace-pre-wrap">{msg.content}</div>
                  </div>
                </motion.div>
              ))}

              {isLoading && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  className="flex gap-3 w-full justify-start relative z-10"
                >
                  <div className="w-7 h-7 rounded-lg bg-violet-400/20 flex items-center justify-center shrink-0 border border-violet-500/30 mt-1 shadow-none_0_15px_rgba(99,102,241,0.2)]">
                    <Sparkles className="w-3.5 h-3.5 text-violet-400" />
                  </div>
                  <div className="px-4 py-3 rounded-lg bg-white/[0.03] border border-white/[0.05] flex items-center rounded-lg space-x-1.5">
                    <motion.div animate={{ opacity: [0.4, 1, 0.4] }} transition={{ repeat: Infinity, duration: 1.5, delay: 0 }} className="w-1.5 h-1.5 bg-indigo-400 rounded-lg" />
                    <motion.div animate={{ opacity: [0.4, 1, 0.4] }} transition={{ repeat: Infinity, duration: 1.5, delay: 0.2 }} className="w-1.5 h-1.5 bg-indigo-400 rounded-lg" />
                    <motion.div animate={{ opacity: [0.4, 1, 0.4] }} transition={{ repeat: Infinity, duration: 1.5, delay: 0.4 }} className="w-1.5 h-1.5 bg-indigo-400 rounded-lg" />
                  </div>
                </motion.div>
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Input Area */}
            <div className="p-4 bg-black/40 border-t border-white/[0.05] backdrop-blur-md">
              <form
                onSubmit={handleSubmit}
                className="relative flex items-end bg-white/[0.03] border border-white/[0.08] rounded-lg overflow-hidden focus-within:border-violet-500/50 focus-within:bg-white/[0.05] transition-all shadow-none"
              >
                <textarea
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={handleKeyDown}
                  aria-label="Message the assistant"
                  placeholder="Ask Nebula AI…"
                  className="w-full bg-transparent text-gray-200 placeholder:text-gray-500 px-4 py-3.5 focus:outline-none resize-none min-h-[52px] max-h-32 text-sm leading-relaxed"
                  rows={1}
                />
                <div className="p-2 shrink-0">
                  <motion.button
                    whileHover={{ scale: 1.05 }}
                    whileTap={{ scale: 0.95 }}
                    type="submit"
                    aria-label="Send message"
                    disabled={!input.trim() || isLoading}
                    className="w-9 h-9 rounded-lg flex items-center justify-center bg-violet-400 text-black disabled:opacity-40 disabled:bg-white/10 transition-colors shadow-none shadow-none"
                  >
                    <Send className="w-4 h-4 ml-0.5" />
                  </motion.button>
                </div>
              </form>
              <div className="mt-2 text-center">
                <span className="text-[10px] text-gray-500 font-medium tracking-wide">AI can make mistakes. Verify important info.</span>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>, document.body)}

      {/* Floating Action Button */}
      <motion.button
        whileHover={{ scale: 1.05 }}
        whileTap={{ scale: 0.95 }}
        onClick={() => setIsOpen(!isOpen)}
        aria-label="Workspace assistant"
        aria-expanded={isOpen}
        className={cn("grid place-items-center rounded-full border text-violet-300 hover:bg-violet-500/20",
          inline ? "h-9 w-9 border-transparent" : "h-12 w-12 bg-card shadow-lg")}
      >
        {isOpen ? <X size={18} /> : <Sparkles size={18} />}
      </motion.button>
    </div>
  );
  return inline ? createPortal(widget, launcher) : widget;
}
