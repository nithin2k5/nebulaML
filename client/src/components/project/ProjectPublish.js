"use client";

import { Choice, EmptyState, PageHeader, Section } from "@/components/ui/page";
import { useCallback, useEffect, useState } from "react";
import { ArrowRight, ArrowUpRight, Check, Copy, Trash2 } from "lucide-react";
import { toast } from "sonner";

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
import { Switch } from "@/components/ui/switch";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useAuth } from "@/context/AuthContext";
import { API_ENDPOINTS } from "@/lib/config";
import { cn } from "@/lib/utils";

// Offered to the publisher; the server keeps the authoritative allowlist.
const FORMATS = [
    { id: "yolo", label: "YOLO", hint: "The files exactly as training used them." },
    { id: "coco", label: "COCO", hint: "One JSON file with every image, box and class." },
];

const LICENSES = [
    "CC BY 4.0",
    "CC BY-SA 4.0",
    "CC BY-NC 4.0",
    "CC0 1.0",
    "MIT",
    "Apache-2.0",
    "All rights reserved",
];

const num = (value) => (value == null ? "—" : Number(value).toLocaleString());

export default function ProjectPublish({ dataset, onNavigate }) {
    const { token } = useAuth();
    const confirm = useConfirm();

    const [versions, setVersions] = useState([]);
    const [publications, setPublications] = useState([]);
    const [loading, setLoading] = useState(true);
    const [publishing, setPublishing] = useState(false);
    const [copied, setCopied] = useState(null);

    const [versionId, setVersionId] = useState("");
    const [title, setTitle] = useState(dataset?.name || "");
    const [description, setDescription] = useState("");
    const [license, setLicense] = useState(LICENSES[0]);
    const [allowDownloads, setAllowDownloads] = useState(true);
    const [formats, setFormats] = useState(FORMATS.map((f) => f.id));

    const headers = { Authorization: `Bearer ${token}` };

    const fetchVersions = useCallback(async () => {
        try {
            const res = await fetch(API_ENDPOINTS.TRAINING.VERSIONS_LIST(dataset.id), { headers });
            if (!res.ok) return;
            const data = await res.json();
            const list = data.versions || [];
            setVersions(list);
            setVersionId((current) => current || list[0]?.id || "");
        } catch (e) {
            console.error(e);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [dataset.id, token]);

    const fetchPublications = useCallback(async () => {
        try {
            const res = await fetch(API_ENDPOINTS.PUBLISH.LIST(dataset.id), { headers });
            if (res.ok) {
                const data = await res.json();
                setPublications(data.publications || []);
            }
        } catch (e) {
            console.error(e);
        } finally {
            setLoading(false);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [dataset.id, token]);

    useEffect(() => {
        if (!token) return;
        fetchVersions();
        fetchPublications();
    }, [token, fetchVersions, fetchPublications]);

    const publicUrl = (slug) =>
        typeof window === "undefined" ? `/d/${slug}` : `${window.location.origin}/d/${slug}`;

    const copyLink = async (slug) => {
        try {
            await navigator.clipboard.writeText(publicUrl(slug));
            setCopied(slug);
            setTimeout(() => setCopied(null), 2000);
        } catch {
            toast.error("Could not copy. The link is in the row below.");
        }
    };

    const publish = async () => {
        if (!versionId) {
            toast.error("Pick a version to publish");
            return;
        }
        if (!title.trim()) {
            toast.error("Give the published dataset a title");
            return;
        }
        // Publishing puts project data on the open internet under a link that
        // needs no account, so it is confirmed rather than one click away.
        const ok = await confirm({
            title: "Publish this dataset publicly?",
            description:
                "Anyone with the link will be able to view the dataset card and, if " +
                "downloads are on, download every image and label in this version, " +
                "no account needed. You can revoke the link at any time.",
            confirmLabel: "Publish",
            cancelLabel: "Cancel",
            variant: "default",
        });
        if (!ok) return;

        setPublishing(true);
        try {
            const res = await fetch(API_ENDPOINTS.PUBLISH.CREATE, {
                method: "POST",
                headers: { ...headers, "Content-Type": "application/json" },
                body: JSON.stringify({
                    dataset_id: dataset.id,
                    version_id: versionId,
                    title: title.trim(),
                    description: description.trim(),
                    license,
                    allow_downloads: allowDownloads,
                    formats,
                }),
            });
            const body = await res.json();
            if (res.ok) {
                toast.success("Published");
                setDescription("");
                fetchPublications();
                copyLink(body.slug);
            } else {
                toast.error(body.detail || "Could not publish");
            }
        } catch (e) {
            toast.error(String(e));
        } finally {
            setPublishing(false);
        }
    };

    const revoke = async (publication) => {
        const ok = await confirm({
            title: "Revoke this public link?",
            description:
                `"${publication.title}" will stop resolving for everyone immediately, and ` +
                "the prepared downloads are deleted. The link can never be reissued, so " +
                "anyone who saved it gets nothing. Copies already downloaded stay downloaded.",
            confirmLabel: "Revoke",
            cancelLabel: "Keep it live",
            variant: "destructive",
        });
        if (!ok) return;

        try {
            const res = await fetch(API_ENDPOINTS.PUBLISH.REVOKE(publication.id), {
                method: "DELETE",
                headers,
            });
            if (res.ok) {
                toast.success("Link revoked");
                fetchPublications();
            } else {
                toast.error("Could not revoke that link");
            }
        } catch (e) {
            toast.error(String(e));
        }
    };

    const toggleDownloads = async (publication) => {
        try {
            const res = await fetch(API_ENDPOINTS.PUBLISH.UPDATE(publication.id), {
                method: "PATCH",
                headers: { ...headers, "Content-Type": "application/json" },
                body: JSON.stringify({ allow_downloads: !publication.allow_downloads }),
            });
            if (res.ok) {
                fetchPublications();
            } else {
                toast.error("Could not change that setting");
            }
        } catch (e) {
            toast.error(String(e));
        }
    };

    const toggleFormat = (id) => {
        setFormats((current) =>
            current.includes(id)
                ? current.filter((f) => f !== id)
                : [...current, id]
        );
    };

  if (!versions.length && !loading) {
    return (
      <EmptyState as="h2" className="min-h-[360px]" title="Nothing to publish yet"
        action={onNavigate && <Button size="lg" className="gap-6" onClick={() => onNavigate("generate")}>Go to Version <ArrowRight /></Button>}>
        You publish a frozen version, so what people download never changes. Freeze one first.
      </EmptyState>
    );
  }

  return (
    <div className="pb-10">
      <PageHeader title="Publish">Share a frozen version with a public link. Nobody needs an account to open it.</PageHeader>

      <Section title="Version and license" summary="The link always points at the same frozen version, so a download next year is the same as today’s.">
        <div className="grid gap-5 sm:grid-cols-2 [&>div]:min-w-0">
          <div>
            <Label id="publish-version" className="mb-2 block">Version</Label>
            <Select value={versionId} onValueChange={setVersionId}>
              <SelectTrigger aria-labelledby="publish-version"><SelectValue placeholder="Pick a frozen version" /></SelectTrigger>
              <SelectContent>
                {versions.map((version) => (
                  <SelectItem key={version.id} value={version.id}>
                    Version {version.version_number}{version.name ? ` · ${version.name}` : ""}{version.total_images ? ` · ${version.total_images} images` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label id="publish-license" className="mb-2 block">License</Label>
            <Select value={license} onValueChange={setLicense}>
              <SelectTrigger aria-labelledby="publish-license"><SelectValue /></SelectTrigger>
              <SelectContent>{LICENSES.map((name) => <SelectItem key={name} value={name}>{name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        </div>
      </Section>

      <Section title="Public page" summary="What visitors read. The project’s own name stays private.">
        <Label htmlFor="publish-title">Title</Label>
        <Input id="publish-title" className="mt-2" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="What this dataset is called publicly" />
        <Label htmlFor="publish-description" className="mt-5 block">Description</Label>
        <textarea id="publish-description" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} rows={4}
          className="mt-2 w-full resize-y rounded border border-input px-3 py-2.5 text-[15px] placeholder:text-muted-foreground focus-visible:border-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
          placeholder="What is in it, how it was collected, how it should be used." />
      </Section>

      <Section title="Downloads" summary="Turn these off to show only the class list, the counts and a few preview images.">
        <div className="flex items-center justify-between gap-6 border-b pb-5">
          <Label htmlFor="allow-downloads" className="flex-1 cursor-pointer text-base font-medium">Allow downloads</Label>
          <Switch id="allow-downloads" checked={allowDownloads} onCheckedChange={setAllowDownloads} />
        </div>
        {FORMATS.map((format) => (
          <Choice key={format.id} className="disabled:opacity-50" selected={formats.includes(format.id)} disabled={!allowDownloads} onClick={() => toggleFormat(format.id)} title={format.label}>{format.hint}</Choice>
        ))}
        <Button size="lg" className="mt-7 gap-6" onClick={publish} disabled={publishing || !versionId || !title.trim()}>{publishing ? "Publishing…" : "Publish"} <ArrowRight /></Button>
      </Section>

      <section className="border-t border-input py-9">
        <h3 className="section-heading">Public links</h3>
        <p className="mb-5 mt-2 text-[15px] text-muted-foreground">A revoked link stops working for good and can’t be reissued.</p>
        {loading ? <p role="status" className="border-t py-5 text-muted-foreground">Loading…</p>
          : !publications.length ? <p className="border-t py-5 text-[17px]">Nothing published. This dataset is private.</p>
          : publications.map((publication) => {
            const live = publication.status === "live";
            return (
              <div key={publication.id} className="grid gap-x-8 gap-y-4 border-t py-5 xl:grid-cols-[minmax(0,1fr)_auto]">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                    <span className={cn("text-xl font-semibold tracking-[-.035em]", !live && "text-muted-foreground")}>{publication.title}</span>
                    <span className={cn("inline-flex items-center gap-2 text-sm font-medium", live ? "text-emerald-700" : "text-muted-foreground")}><span aria-hidden="true" className="h-2 w-2 bg-current" />{live ? "Live" : "Revoked"}</span>
                  </p>
                  {live && <code className="mt-2 block break-all font-mono text-sm">{publicUrl(publication.slug)}</code>}
                  <p className="mt-2 flex flex-wrap gap-x-5 text-[15px] tabular-nums text-muted-foreground">
                    <span>Version {publication.version_number ?? "?"}</span><span>{publication.license}</span>
                    <span>{num(publication.view_count)} views</span><span>{num(publication.download_count)} downloads</span>
                    <span>{publication.allow_downloads ? (publication.formats || []).map(f => f.toUpperCase()).join(", ") || "No formats" : "Downloads off"}</span>
                  </p>
                </div>
                {live && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="outline" size="sm" onClick={() => copyLink(publication.slug)}>{copied === publication.slug ? <><Check /> Copied</> : <><Copy /> Copy link</>}</Button>
                    <Button variant="outline" size="sm" asChild><a href={`/d/${publication.slug}`} target="_blank" rel="noreferrer">Open <ArrowUpRight /></a></Button>
                    <Button variant="ghost" size="sm" onClick={() => toggleDownloads(publication)}>{publication.allow_downloads ? "Turn downloads off" : "Turn downloads on"}</Button>
                    <Button variant="ghost" size="icon" className="hover:text-destructive" onClick={() => revoke(publication)} aria-label="Revoke link"><Trash2 /></Button>
                  </div>
                )}
              </div>
            );
          })}
      </section>
    </div>
  );
}
