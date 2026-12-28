"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUp, Cpu, ImageIcon, ScanLine, Sparkles, Code } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { API_ENDPOINTS } from "@/lib/config";
import { Button } from "./ui/button";

const questions = [
  [ImageIcon, "How do I label my first dataset?"],
  [Cpu, "Which model should I train?"],
  [ScanLine, "How do I test a model on video?"],
  [Code, "How do I call the prediction API?"],
];

export default function ChatbotTab({ compact = false, projectId }) {
  const { token } = useAuth();
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const log = useRef(null);
  const request = useRef(null);

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages, pending]);

  async function send(value) {
    if (!value.trim() || pending) return;
    const thread = [...messages, { role: "user", content: value.trim() }];
    setMessages(thread);
    setInput("");
    setError("");
    setPending(true);
    request.current = new AbortController();
    const timer = setTimeout(() => request.current.abort(), 60000);
    try {
      const response = await fetch(API_ENDPOINTS.CHAT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ messages: thread, dataset_id: projectId }),
        signal: request.current.signal,
      });
      if (!response.ok) throw new Error();
      // Keep API metadata out of the next request's string-only message schema.
      const { content } = await response.json();
      if (!content) throw new Error();
      setMessages([...thread, { role: "assistant", content }]);
    } catch {
      setMessages(messages);
      setInput(value);
      setError("The assistant couldn’t respond. Your message is ready to retry.");
    } finally {
      clearTimeout(timer);
      setPending(false);
    }
  }

  return (
    <section className={compact ? "flex min-h-0 flex-1 flex-col" : "mx-auto flex h-[calc(100dvh-8rem)] min-h-[420px] max-w-3xl flex-col"}>
      <div ref={log} className="flex-1 overflow-y-auto px-1 py-3">
        {!messages.length && <div className={compact ? "p-3" : "grid min-h-full content-center justify-items-center"}>
          {!compact && <Sparkles className="mb-5 text-primary" size={36} />}
          <h2 className={compact ? "font-semibold" : "page-heading text-center"}>How can I help?</h2>
          <div className={compact ? "mt-3 grid gap-2" : "mt-7 grid w-full gap-3 sm:grid-cols-2"}>
            {questions.map(([Icon, question]) => (
              <button onClick={() => send(question)} key={question}
                className="flex items-center gap-3 rounded-lg border bg-card p-4 text-left text-sm font-medium transition hover:border-primary/40 hover:bg-accent">
                <Icon size={18} className="shrink-0 text-primary" />{question}
              </button>
            ))}
          </div>
        </div>}
        <div role="log" aria-label="Conversation" className="space-y-4 text-sm leading-relaxed">
          {messages.map(({ role, content }, i) => (
            <div key={i} className={role === "user" ? "ml-auto w-fit max-w-[90%] rounded-xl bg-accent p-4" : "rounded-xl border bg-card p-4"}>
              <p className="mb-1 text-xs font-semibold text-primary">{role === "user" ? "You" : "Nebula AI"}</p>
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{content}</p>
            </div>
          ))}
          {pending && <p role="status" className="text-muted-foreground">Thinking…</p>}
        </div>
      </div>
      {error && <p role="alert" className="py-2 text-sm text-destructive">{error}</p>}
      <form className="mt-2 flex items-end gap-2 rounded-xl border border-input bg-card p-2 shadow-sm focus-within:ring-2 focus-within:ring-primary"
        onSubmit={event => { event.preventDefault(); send(input); }}>
        <textarea value={input} onChange={e => setInput(e.target.value)} maxLength={8000} rows={2} readOnly={pending}
          aria-label="Message the assistant" placeholder="Ask Nebula AI…" className="flex-1 resize-none p-2 text-sm outline-none"
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              send(input);
            }
          }} />
        <Button size="icon" aria-label="Send message" disabled={!input.trim() || pending}><ArrowUp /></Button>
      </form>
      <p className="mt-3 text-center text-xs text-muted-foreground">Check important details before using AI suggestions.</p>
    </section>
  );
}
