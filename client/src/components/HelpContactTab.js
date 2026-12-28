"use client";

import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { API_BASE_URL } from "@/lib/config";
import { useAuth } from "@/context/AuthContext";
import { toast } from "sonner";
import { ArrowRight, Plus } from "lucide-react";
import { PageHeader } from "@/components/ui/page";

const SUPPORT_EMAIL =
  process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "support@nebulaml.com";

const FAQ_ITEMS = [
  {
    question: "What models does NebulaML support?",
    answer:
      "For detection: YOLOv8 to YOLO11, RT-DETR, D-FINE, the DETR family, YOLOS, Faster R-CNN, FCOS, RetinaNet and SSD. YOLOv8 and YOLO11 also train segmentation, and TrOCR reads text.",
  },
  {
    question: "Can I export my datasets and models?",
    answer:
      "Yes. A project’s Version step exports labels as YOLO, COCO, Pascal VOC, CSV or CreateML. Download trained weights from Models, or export them for a device from Deploy.",
  },
  {
    question: "How does auto-labeling work?",
    answer:
      "Upload images to a project and open Annotate to generate labels with a model. Proposed boxes and masks can be accepted or adjusted before training.",
  },
  {
    question: "Where can I check if the platform is online?",
    answer:
      "Open Settings in the sidebar to see backend health and system status.",
  },
];

export default function HelpContactTab({ onNavigate }) {
  const { user } = useAuth();
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({
    name: "",
    email: "",
    subject: "",
    category: "general",
    message: "",
  });

  useEffect(() => {
    if (!user) return;
    setForm((prev) => ({
      ...prev,
      name: prev.name || user.username || "",
      email: prev.email || user.email || "",
    }));
  }, [user]);

  const quickLinks = [
    {
      title: "API documentation",
      description: "Explore REST endpoints and integration examples.",
      action: () => window.open(`${API_BASE_URL}/docs`, "_blank", "noopener,noreferrer"),
    },
    {
      title: "AI assistant",
      description: "Ask questions about training, datasets, and deployment.",
      action: () => onNavigate?.("chat"),
    },
    {
      title: "System status",
      description: "Check backend connectivity and platform health.",
      action: () => onNavigate?.("settings"),
    },
  ];

  const handleChange = (field, value) => {
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const trimmedMessage = form.message.trim();
    if (!form.name.trim() || !form.email.trim() || !trimmedMessage) {
      toast.error("Please fill in your name, email, and message.");
      return;
    }

    setSubmitting(true);
    const subject =
      form.subject.trim() ||
      `[NebulaML] ${form.category.replace(/_/g, " ")} inquiry`;
    const body = [
      `Name: ${form.name.trim()}`,
      `Email: ${form.email.trim()}`,
      `Category: ${form.category}`,
      "",
      trimmedMessage,
    ].join("\n");

    const mailto = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    window.location.href = mailto;
    toast.success("Opening your email app to send the message.");
    setSubmitting(false);
  };

  return (
    <div>
      <PageHeader as="h1" title="Help and contact">Read the documentation, ask the assistant or write to the team.</PageHeader>
      <div className="grid border-t border-input md:grid-cols-3">
        {quickLinks.map(({ title, description, action }) => (
          <button key={title} type="button" onClick={action}
            className="group flex items-start justify-between gap-5 border-b py-6 text-left hover:text-primary md:border-b-0 md:border-l md:px-7 md:first:border-l-0 md:first:pl-0">
            <span><span className="block text-xl font-semibold tracking-[-.03em]">{title}</span>
              <span className="mt-1.5 block text-[15px] leading-relaxed text-muted-foreground">{description}</span></span>
            <ArrowRight size={18} aria-hidden="true" className="mt-1.5 shrink-0 transition-transform group-hover:translate-x-1" />
          </button>
        ))}
      </div>

      <div className="mt-16 grid gap-x-16 gap-y-14 xl:grid-cols-2">
        <section className="min-w-0">
          <h2 className="section-heading mb-4">Common questions</h2>
          <div className="border-t border-input">
            {FAQ_ITEMS.map(({ question, answer }) => (
              <details key={question} className="group border-b">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-5 py-5 text-[17px] font-medium hover:text-primary [&::-webkit-details-marker]:hidden">
                  {question}<Plus size={18} aria-hidden="true" className="shrink-0 transition-transform group-open:rotate-45" />
                </summary>
                <p className="-mt-1 max-w-[60ch] pb-6 text-base leading-relaxed text-muted-foreground">{answer}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="min-w-0">
          <h2 className="section-heading mb-4">Contact us</h2>
          <p className="mb-7 border-t border-input pt-5 text-base leading-relaxed text-muted-foreground">
            The form opens your email app with the message filled in. You can also write to{" "}
            <a href={`mailto:${SUPPORT_EMAIL}`} className="text-primary underline underline-offset-4">{SUPPORT_EMAIL}</a>.
          </p>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="help-name">Name</Label>
                <Input
                  id="help-name"
                  value={form.name}
                  onChange={(e) => handleChange("name", e.target.value)}
                  placeholder="Your name"

                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="help-email">Email</Label>
                <Input
                  id="help-email"
                  type="email"
                  value={form.email}
                  onChange={(e) => handleChange("email", e.target.value)}
                  placeholder="you@example.com"

                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="help-category">Topic</Label>
              <Select
                value={form.category}
                onValueChange={(value) => handleChange("category", value)}
              >
                <SelectTrigger id="help-category">
                  <SelectValue placeholder="Select a topic" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="general">General question</SelectItem>
                  <SelectItem value="billing">Billing &amp; plans</SelectItem>
                  <SelectItem value="technical">Technical support</SelectItem>
                  <SelectItem value="bug">Report a bug</SelectItem>
                  <SelectItem value="feature">Feature request</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="help-subject">Subject (optional)</Label>
              <Input
                id="help-subject"
                value={form.subject}
                onChange={(e) => handleChange("subject", e.target.value)}
                placeholder="Brief summary"

              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="help-message">Message</Label>
              <textarea
                id="help-message"
                rows={5}
                value={form.message}
                onChange={(e) => handleChange("message", e.target.value)}
                placeholder="Describe your question or issue. Include your username for account problems."
                className="min-h-[140px] w-full resize-y rounded border border-input px-3 py-2.5 text-[15px] placeholder:text-muted-foreground focus-visible:border-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
              />
            </div>

            <Button size="lg" type="submit" disabled={submitting} className="gap-6">Send message <ArrowRight /></Button>
          </form>
        </section>
      </div>
    </div>
  );
}
