"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, ArrowUp } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { API_ENDPOINTS } from "@/lib/config";
import { Button } from "./ui/button";

const questions = [
  "How do I label my first dataset?",
  "Which model should I train?",
  "How do I test a model on video?",
  "How do I call the prediction API?",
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
    <section className={compact ? "flex min-h-0 flex-1 flex-col" : "flex h-[calc(100dvh-12.5rem)] min-h-[420px] max-w-4xl flex-col"}>
      {!compact && <h1 className="sr-only">Assistant</h1>}
      <div ref={log} className="flex-1 overflow-y-auto px-1 py-3">
        {!messages.length && <div className={compact ? "" : "grid min-h-full content-end"}>
          <h2 className={compact ? "section-heading" : "text-[clamp(40px,5vw,72px)] font-semibold leading-[.95] tracking-[-.055em]"}>How can I help?</h2>
          <div className={compact ? "mt-4 border-t" : "mt-9 border-t border-input"}>
            {questions.map(question => (
              <button onClick={() => send(question)} key={question}
                className="group flex w-full items-center justify-between gap-4 border-b py-4 text-left text-[17px] hover:text-primary">
                {question}<ArrowRight size={17} aria-hidden="true" className="shrink-0 transition-transform group-hover:translate-x-1" />
              </button>
            ))}
          </div>
        </div>}
        <div role="log" aria-label="Conversation" className="space-y-7 text-base leading-relaxed">
          {messages.map(({ role, content }, i) => (
            <div key={i} className={role === "user" ? "ml-auto w-fit max-w-[85%] rounded bg-primary px-4 py-3 text-white" : "max-w-[68ch]"}>
              <p className={role === "user" ? "sr-only" : "mb-1.5 text-sm font-medium text-primary"}>{role === "user" ? "You" : "Seefold AI"}</p>
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{content}</p>
            </div>
          ))}
          {pending && <p role="status" className="text-muted-foreground">Thinking…</p>}
        </div>
      </div>
      {error && <p role="alert" className="py-2 text-sm text-destructive">{error}</p>}
      <form className="mt-2 flex items-end gap-2 rounded border border-input p-2 focus-within:border-primary focus-within:ring-1 focus-within:ring-primary"
        onSubmit={event => { event.preventDefault(); send(input); }}>
        <textarea value={input} onChange={e => setInput(e.target.value)} maxLength={8000} rows={2} readOnly={pending}
          aria-label="Message the assistant" placeholder="Ask Seefold AI…" className="flex-1 resize-none p-2 text-[15px] outline-none"
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              send(input);
            }
          }} />
        <Button size="icon" className="h-11 w-11" aria-label="Send message" disabled={!input.trim() || pending}><ArrowUp /></Button>
      </form>
      <p className="mt-3 text-sm text-muted-foreground">Check important details before using AI suggestions.</p>
    </section>
  );
}
