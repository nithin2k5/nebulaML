"use client";

import useDatasetExport from "@/lib/useDatasetExport";
import ProjectFolder from "./ProjectFolder";
import WorkspaceImage from "@/components/WorkspaceImage";
import { useAuth } from "@/context/AuthContext";

import { useState, useEffect, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { EmptyState, PageHeader } from "@/components/ui/page";
import { Progress } from "@/components/ui/progress";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { API_ENDPOINTS } from "@/lib/config";
import { cn } from "@/lib/utils";
import { toast } from 'sonner';
import { toastError } from "@/lib/plans";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  Plus, LayoutGrid, List, MoreHorizontal, Trash2, Download
} from "lucide-react";

export default function DatasetsTab({ initialCreate = false }) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("updated");
  const [compact, setCompact] = useState(false);
  const [creating, setCreating] = useState(false);
  const [failed, setFailed] = useState(false);
  const confirm = useConfirm();
  const [datasets, setDatasets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [newDataset, setNewDataset] = useState({ name: "", description: "", classes: "" });
  const handleExport = useDatasetExport();
  const [showCreate, setShowCreate] = useState(initialCreate);
  const router = useRouter();
  const { token, hasPermission } = useAuth();
  const canCreate = hasPermission("create_dataset");

  const fetchDatasets = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const headers = { "Authorization": `Bearer ${token}` };
      const response = await fetch(API_ENDPOINTS.DATASETS.CARDS, { headers });
      if (!response.ok) throw new Error("Failed to fetch");
      const { datasets } = await response.json();
      setDatasets(datasets);
    } catch (error) {
      setFailed(true);
      toast.error("Couldn’t load your projects.");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (token) fetchDatasets();
  }, [token, fetchDatasets]);

  const handleCreateDataset = async () => {
    if (!newDataset.name.trim()) {
      toast.error("Dataset name is required");
      return;
    }

    const classesArray = newDataset.classes
      .split(",")
      .map(c => c.trim())
      .filter(c => c.length > 0);

    if (classesArray.length === 0) {
      toast.error("At least one class is required");
      return;
    }

    if (creating) return;
    if (new Set(classesArray).size !== classesArray.length) {
      toast.error("Each class needs a unique name.");
      return;
    }
    setCreating(true);
    try {
      const response = await fetch(API_ENDPOINTS.DATASETS.CREATE, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({
          name: newDataset.name.trim(),
          description: newDataset.description.trim(),
          classes: classesArray,
        }),
      });

      if (response.ok) {
        const data = await response.json();
        toast.success(`Dataset "${newDataset.name}" created!`);
        setNewDataset({ name: "", description: "", classes: "" });
        setShowCreate(false);
        router.push(`/project/${data.dataset_id}`);
      } else {
        const err = await response.json();
        toastError(response.status, Array.isArray(err.detail) ? err.detail.map(item => item.msg).join(", ") : err.detail || "Create failed");
      }
    } catch (error) {
      toast.error("Error: " + error.message);
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (id, name) => {
    if (!(await confirm({
      title: "Delete dataset",
      description: `"${name}" and all of its images and annotations will be permanently removed.`,
      confirmLabel: "Delete",
    }))) return;
    try {
      const response = await fetch(API_ENDPOINTS.DATASETS.DELETE(id), {
        method: "DELETE",
        headers: { "Authorization": `Bearer ${token}` }
      });
      if (response.ok) {
        toast.success(`"${name}" deleted`);
        fetchDatasets();
      } else {
        toast.error("Delete failed");
      }
    } catch (error) {
      toast.error("Delete error: " + error.message);
    }
  };

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    const matches = datasets.filter(d =>
      [d.name, d.description, ...(d.classes || [])].some(value => value?.toLowerCase().includes(term))
    );
    if (sort === "name") matches.sort((a, b) => a.name.localeCompare(b.name));
    if (sort === "size") matches.sort((a, b) => b.stats.total_images - a.stats.total_images);
    return matches;
  }, [datasets, query, sort]);

  return (
    <section>
      <PageHeader as="h1" title="Projects" actions={
        canCreate && <Dialog open={showCreate} onOpenChange={setShowCreate}>
          <DialogTrigger asChild><Button className="gap-4">New project <Plus /></Button></DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Create a project</DialogTitle>
              <DialogDescription>Choose the objects you want to label. You can add more classes later.</DialogDescription>
            </DialogHeader>
            <form className="space-y-4" onSubmit={e => { e.preventDefault(); handleCreateDataset(); }}>
              {[
                ["name", "Project name", "Traffic signs"],
                ["description", "Description (optional)", "Street photos from downtown"],
                ["classes", "Classes, separated by commas", "Stop sign, speed limit, yield"]
              ].map(([field, label, placeholder]) => (
                <div key={field} className="space-y-2">
                  <Label htmlFor={field}>{label}</Label>
                  <Input id={field} maxLength={field === "name" ? 100 : undefined} placeholder={placeholder} required={field !== "description"}
                    value={newDataset[field]} onChange={e => setNewDataset({ ...newDataset, [field]: e.target.value })} />
                </div>
              ))}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setShowCreate(false)}>Cancel</Button>
                <Button disabled={creating}>{creating ? "Creating…" : "Create project"}</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      } />
      <div className="mb-8 flex flex-wrap items-center gap-2.5">
        <Input className="flex-1 min-w-48" type="search" aria-label="Search projects" placeholder="Search by name, description or class"
          value={query} onChange={e => setQuery(e.target.value)} />
        <select aria-label="Sort projects" value={sort} onChange={e => setSort(e.target.value)}
          className="h-11 rounded border border-input px-3 text-[15px]">
          <option value="updated">Recently updated</option>
          <option value="name">Name A–Z</option>
          <option value="size">Most images</option>
        </select>
        {[LayoutGrid, List].map((Icon, index) => (
          <Button key={index} size="icon" className="h-11 w-11" variant={compact === !!index ? "secondary" : "ghost"}
            aria-label={index ? "List view" : "Grid view"} aria-pressed={compact === !!index} onClick={() => setCompact(!!index)}>
            <Icon size={18} />
          </Button>
        ))}
      </div>
      {loading ? <p role="status">Loading projects…</p> : failed ? (
        <EmptyState as="h2" title="Projects are unavailable" action={<Button size="lg" onClick={fetchDatasets}>Try again</Button>}>Check your connection and try again.</EmptyState>
      ) : !visible.length ? (
        <EmptyState as="h2" title={datasets.length ? "No matching projects" : canCreate ? "No projects yet" : "Nothing shared yet"}
          action={datasets.length ? <Button variant="outline" onClick={() => setQuery("")}>Clear search</Button>
            : canCreate && <Button onClick={() => setShowCreate(true)}>Create project</Button>}>
          {datasets.length ? "Try a different name, description or class." : canCreate ? "Create your first project to start labeling images." : "No projects have been shared with you."}
        </EmptyState>
      ) : (
        <div className={cn("grid", compact ? "border-t" : "gap-x-8 gap-y-12 sm:grid-cols-2 xl:grid-cols-3")}>
          {visible.map(dataset => (
            <ProjectCard key={dataset.id} dataset={dataset} compact={compact} token={token}
              onExport={handleExport} onDelete={handleDelete} />
          ))}
        </div>
      )}
    </section>
  );
}

function ProjectCard({ dataset, compact, token, onExport, onDelete }) {
  const [broken, setBroken] = useState(false);
  const { id, name, classes, preview, stats, your_role: role } = dataset;
  const total = stats.total_images;
  const labeled = stats.annotated_images;
  const percent = total ? Math.min(100, Math.round(labeled * 100 / total)) : 0;
  return (
    <article className={cn("group relative min-w-0", compact && "border-b")}>
      <Link href={"/project/" + id} className={cn("block", compact && "flex items-center gap-5 py-4")}>
        <div className={cn("grid grid-rows-1 place-items-center overflow-hidden rounded bg-muted",
          compact ? "h-16 w-24 shrink-0" : "aspect-[3/2]")}>
          {preview && !broken ? (
            <WorkspaceImage loading="lazy" alt="" className="h-full min-h-0 w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
              src={API_ENDPOINTS.ANNOTATIONS.GET_THUMBNAIL(id, preview, token, 320)} onError={() => setBroken(true)} />
          ) : <ProjectFolder className={compact ? "w-10" : "w-24"} />}
        </div>
        <div className={cn("min-w-0 flex-1", compact ? "grid items-center gap-x-10 gap-y-2 pr-14 md:grid-cols-[1fr_220px]" : "pt-4")}>
          <div className="min-w-0">
            <h2 className={cn("truncate font-semibold tracking-[-.03em] group-hover:text-primary", compact ? "text-lg" : "text-[22px] leading-tight")}>{name}</h2>
            {!compact && <p className="mt-1 truncate text-[15px] text-muted-foreground">{dataset.description || "No description"}</p>}
            <p className={cn("truncate text-sm text-muted-foreground", compact ? "mt-0.5" : "mt-3")} title={classes.join(", ")}>
              {classes.slice(0, 3).join(", ")}{classes.length > 3 && ` and ${classes.length - 3} more`}
            </p>
          </div>
          <div className={cn(!compact && "mt-4")}>
            <Progress aria-label="Images labeled" value={percent} />
            <p className="mt-2 flex justify-between gap-3 text-sm tabular-nums text-muted-foreground">
              <span>{total ? `${labeled.toLocaleString()} of ${total.toLocaleString()} labeled` : "No images yet"}</span>
              {!!total && <span>{stats.reviewed_images.toLocaleString()} reviewed</span>}
            </p>
          </div>
        </div>
      </Link>
      {["admin", "owner"].includes(role) && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" className={cn("absolute right-3", compact ? "right-0 top-1/2 -translate-y-1/2" : "top-3")} aria-label={"Actions for " + name}>
              <MoreHorizontal size={18} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => onExport(id)}><Download size={16} /> Export</DropdownMenuItem>
            {role === "owner" && <DropdownMenuItem onSelect={() => onDelete(id, name)} className="text-red-700">
              <Trash2 size={16} /> Delete
            </DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </article>
  );
}
