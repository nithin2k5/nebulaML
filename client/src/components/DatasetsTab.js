"use client";

import WorkspaceImage from "@/components/WorkspaceImage";
import { useAuth } from "@/context/AuthContext";

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Progress } from "@/components/ui/progress";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { API_ENDPOINTS } from "@/lib/config";
import { cn } from "@/lib/utils";
import { toast } from 'sonner';
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  Plus, LayoutGrid, List, MoreHorizontal, Folder, Trash2, Download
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
  const exportIntervalsRef = useRef([]);
  const [showCreate, setShowCreate] = useState(initialCreate);
  const router = useRouter();
  const { token } = useAuth();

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
      toast.error("Failed to fetch datasets");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (token) fetchDatasets();
  }, [token, fetchDatasets]);

  useEffect(() => {
    return () => {
      exportIntervalsRef.current.forEach(clearInterval);
    };
  }, []);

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
        // Mark first project for onboarding wizard
        if (typeof window !== "undefined" && !localStorage.getItem("nebula_first_project")) {
          localStorage.setItem("nebula_first_project", "1");
        }
        router.push(`/project/${data.dataset_id}`);
      } else {
        const err = await response.json();
        toast.error(err.detail || "Create failed");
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

  const handleExport = async (id) => {
    const toastId = toast.loading('Preparing export...', { description: '0%' });
    try {
      const response = await fetch(API_ENDPOINTS.DATASETS.EXPORT(id), {
        method: 'POST',
        headers: {
          "Authorization": `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({})
      });

      if (!response.ok) throw new Error("Export request failed");
      const data = await response.json();

      if (data.job_id) {
        const interval = setInterval(async () => {
          try {
            const statusRes = await fetch(API_ENDPOINTS.DATASETS.EXPORT_STATUS(id, data.job_id), {
              headers: { "Authorization": `Bearer ${token}` }
            });
            if (statusRes.ok) {
              const statusData = await statusRes.json();
              if (statusData.status === "completed") {
                clearInterval(interval);
                exportIntervalsRef.current = exportIntervalsRef.current.filter(i => i !== interval);
                toast.success("Export ready! Downloading...", { id: toastId });
                downloadDataset(id);
              } else if (statusData.status === "failed") {
                clearInterval(interval);
                exportIntervalsRef.current = exportIntervalsRef.current.filter(i => i !== interval);
                toast.error("Export failed: " + statusData.error, { id: toastId });
              } else {
                toast.loading('Preparing export...', { description: `${statusData.progress || 0}%`, id: toastId });
              }
            }
          } catch (err) {
            console.error("Polling error:", err);
          }
        }, 1000);
        exportIntervalsRef.current.push(interval);
      } else {
        toast.success("Export ready! Downloading...", { id: toastId });
        downloadDataset(id);
      }
    } catch (error) {
      toast.error("Export failed", { id: toastId });
    }
  };

  const downloadDataset = async (id) => {
    try {
      const downloadResponse = await fetch(API_ENDPOINTS.ANNOTATIONS.DOWNLOAD(id), {
        headers: { "Authorization": `Bearer ${token}` }
      });

      if (!downloadResponse.ok) throw new Error("Download failed");

      const blob = await downloadResponse.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `dataset_${id}_export.zip`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (error) {
      toast.error("Download failed");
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
    <section className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Projects</h1>
        <Dialog open={showCreate} onOpenChange={setShowCreate}>
          <DialogTrigger asChild><Button><Plus size={16} /> New project</Button></DialogTrigger>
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
                  <Input id={field} placeholder={placeholder} required={field !== "description"}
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
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input className="flex-1 min-w-48" type="search" aria-label="Search projects" placeholder="Search by name, description or class"
          value={query} onChange={e => setQuery(e.target.value)} />
        <select aria-label="Sort projects" value={sort} onChange={e => setSort(e.target.value)}
          className="h-10 rounded-lg border bg-zinc-900 px-3 text-sm">
          <option value="updated">Recently updated</option>
          <option value="name">Name A–Z</option>
          <option value="size">Most images</option>
        </select>
        {[LayoutGrid, List].map((Icon, index) => (
          <Button key={index} size="icon" variant={compact === !!index ? "secondary" : "ghost"}
            aria-label={index ? "List view" : "Grid view"} aria-pressed={compact === !!index} onClick={() => setCompact(!!index)}>
            <Icon size={18} />
          </Button>
        ))}
      </div>
      {loading ? <p role="status">Loading projects…</p> : failed ? (
        <Button variant="outline" onClick={fetchDatasets}>Retry loading projects</Button>
      ) : !visible.length ? (
        <div className="rounded-xl border border-dashed py-12 text-center space-y-4">
          <p>{datasets.length ? "No matching projects" : "Create your first project to start labeling images."}</p>
          {datasets.length ? <Button variant="outline" onClick={() => setQuery("")}>Clear search</Button>
            : <Button onClick={() => setShowCreate(true)}>Create project</Button>}
        </div>
      ) : (
        <div className={cn("grid gap-4", !compact && "md:grid-cols-2 xl:grid-cols-3")}>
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
    <article className="relative min-w-0 overflow-hidden rounded-xl border bg-card hover:border-violet-400/60">
      <Link href={"/project/" + id} className={cn("block focus-visible:ring-inset", compact && "flex items-center")}>
        <div className={cn("grid grid-rows-1 overflow-hidden place-items-center bg-gradient-to-tr from-violet-950 to-zinc-800",
          compact ? "ml-3 h-16 w-16 shrink-0 overflow-hidden rounded-lg" : "h-36")}>
          {preview && !broken ? (
            <WorkspaceImage loading="lazy" alt="" className="h-full w-full object-cover min-h-0"
              src={API_ENDPOINTS.ANNOTATIONS.GET_THUMBNAIL(id, preview, token, 320)} onError={() => setBroken(true)} />
          ) : <Folder className="text-violet-300" />}
        </div>
        <div className={cn("min-w-0 flex-1 space-y-2 p-4", compact && "pr-14")}>
          <h2 className="truncate font-semibold">{name}</h2>
          {!compact && <p className="truncate text-sm text-zinc-400">{dataset.description || "No description"}</p>}
          <p className="text-xs text-zinc-400">{total} images · {classes.length} classes · {stats.reviewed_images} reviewed</p>
          <div className="flex justify-between text-xs"><span>{labeled} labeled</span><span>{percent}%</span></div>
          <Progress aria-label="Images labeled" value={percent} />
          {!compact && <div className="flex gap-1 overflow-hidden">
            {classes.slice(0, 3).map((label, index) => <Badge key={index} variant="secondary" className="truncate">{label}</Badge>)}
            {classes.length > 3 && <Badge variant="outline">+{classes.length - 3}</Badge>}
          </div>}
        </div>
      </Link>
      {["admin", "owner"].includes(role) && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="secondary" size="icon" className="absolute top-2 right-2" aria-label={"Actions for " + name}>
              <MoreHorizontal size={18} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => onExport(id)}><Download size={16} /> Export</DropdownMenuItem>
            {role === "owner" && <DropdownMenuItem onSelect={() => onDelete(id, name)} className="text-red-400">
              <Trash2 size={16} /> Delete
            </DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </article>
  );
}
