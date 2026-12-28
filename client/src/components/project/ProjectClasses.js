"use client";

import { Notice, PageHeader } from "@/components/ui/page";
import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Check, Pencil, Plus, Trash2, X } from "lucide-react";
import { API_ENDPOINTS } from "@/lib/config";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { useConfirm } from "@/components/ui/confirm-dialog";

const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? "" : /(s|x)$/.test(word) ? "es" : "s"}`;

/**
 * Class list editing for a project.
 *
 * Every annotation stores its class as an index into this list, so the server
 * rewrites all of them on a delete or merge. That is why each destructive
 * action here states the box count it is about to move or discard: the
 * instance counts are the only thing that makes "is this class a mistake?"
 * answerable, and they are what the confirmation is really asking about.
 */
export default function ProjectClasses({ dataset, onRefresh }) {
    const confirm = useConfirm();
    const { token } = useAuth();

    const [classes, setClasses] = useState([]);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);

    const [newClass, setNewClass] = useState("");
    const [editingIndex, setEditingIndex] = useState(null);
    const [editingName, setEditingName] = useState("");

    const [mergeSources, setMergeSources] = useState([]);
    const [mergeTarget, setMergeTarget] = useState("");

    const [projectName, setProjectName] = useState(dataset.name || "");
    const [projectDescription, setProjectDescription] = useState(dataset.description || "");

    const authHeaders = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
    };

    const fetchClasses = useCallback(async () => {
        try {
            const res = await fetch(API_ENDPOINTS.DATASETS.CLASSES(dataset.id), {
                headers: { Authorization: `Bearer ${token}` },
            });
            if (!res.ok) throw new Error("Request failed");
            const data = await res.json();
            setClasses(data.classes || []);
        } catch (e) {
            console.error(e);
            toast.error("Could not load the class list");
        } finally {
            setLoading(false);
        }
    }, [dataset.id, token]);

    useEffect(() => {
        fetchClasses();
    }, [fetchClasses]);

    useEffect(() => {
        setProjectName(dataset.name || "");
        setProjectDescription(dataset.description || "");
    }, [dataset.name, dataset.description]);

    /**
     * Run one class mutation and report what the server actually moved.
     *
     * The response carries the rewrite counts, so the toast can say "412 boxes
     * retargeted" rather than a bare "saved" — with an index rewrite that is
     * the only confirmation worth reading.
     */
    const mutate = async (url, method, body, describe) => {
        setBusy(true);
        try {
            const res = await fetch(url, {
                method,
                headers: authHeaders,
                ...(body ? { body: JSON.stringify(body) } : {}),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                toast.error(data.detail || "The change was rejected");
                return false;
            }
            toast.success(describe(data));
            await fetchClasses();
            // The class list lives on the dataset the rest of the page reads.
            onRefresh?.();
            return true;
        } catch (e) {
            toast.error("Error: " + e.message);
            return false;
        } finally {
            setBusy(false);
        }
    };

    const summarise = (data, lead) => {
        const parts = [lead];
        if (data.annotations_rewritten) {
            parts.push(`${plural(data.annotations_rewritten, "image")} rewritten`);
        }
        if (data.boxes_dropped) parts.push(`${plural(data.boxes_dropped, "box")} removed`);
        if (data.images_unlabelled) {
            parts.push(`${plural(data.images_unlabelled, "image")} now unlabeled`);
        }
        return parts.join(" · ");
    };

    const handleAdd = async (e) => {
        e.preventDefault();
        const name = newClass.trim();
        if (!name) return;
        const ok = await mutate(
            API_ENDPOINTS.DATASETS.CLASSES(dataset.id),
            "POST",
            { name },
            () => `Added "${name}"`
        );
        if (ok) setNewClass("");
    };

    const handleRename = async (index) => {
        const name = editingName.trim();
        if (!name || name === classes.find((c) => c.index === index)?.name) {
            setEditingIndex(null);
            return;
        }
        const ok = await mutate(
            API_ENDPOINTS.DATASETS.CLASS(dataset.id, index),
            "PATCH",
            { name },
            (data) => summarise(data, `Renamed to "${name}"`)
        );
        if (ok) setEditingIndex(null);
    };

    const handleDelete = async (cls) => {
        const confirmed = await confirm({
            title: `Delete "${cls.name}"?`,
            description: cls.instances
                ? `This also deletes ${plural(cls.instances, "box")} using it. Frozen versions keep their copy, so finished training runs are unaffected. This cannot be undone.`
                : "Nothing is annotated with this class, so no boxes are affected.",
            confirmLabel: "Delete class",
        });
        if (!confirmed) return;
        await mutate(
            API_ENDPOINTS.DATASETS.CLASS(dataset.id, cls.index),
            "DELETE",
            null,
            (data) => summarise(data, `Deleted "${cls.name}"`)
        );
    };

    const handleMerge = async () => {
        const target = Number(mergeTarget);
        const sources = mergeSources.filter((i) => i !== target);
        if (!sources.length || Number.isNaN(target)) return;

        const targetName = classes.find((c) => c.index === target)?.name;
        const moving = classes
            .filter((c) => sources.includes(c.index))
            .reduce((sum, c) => sum + c.instances, 0);

        const confirmed = await confirm({
            title: `Merge into "${targetName}"?`,
            description: `${plural(moving, "box")} move to "${targetName}" and ${plural(sources.length, "class")} disappear. No boxes are deleted, but the merge cannot be undone.`,
            confirmLabel: "Merge",
            // Nothing is discarded by a merge, so this is not a destructive prompt.
            variant: "default",
        });
        if (!confirmed) return;

        const ok = await mutate(
            API_ENDPOINTS.DATASETS.CLASSES_MERGE(dataset.id),
            "POST",
            { sources, target },
            (data) => summarise(data, `Merged into "${targetName}"`)
        );
        if (ok) {
            setMergeSources([]);
            setMergeTarget("");
        }
    };

    const handleSaveProject = async (e) => {
        e.preventDefault();
        const name = projectName.trim();
        if (!name) return;
        await mutate(
            API_ENDPOINTS.DATASETS.UPDATE(dataset.id),
            "PATCH",
            { name, description: projectDescription },
            () => "Project details saved"
        );
    };

    const toggleSource = (index) => {
        setMergeSources((prev) =>
            prev.includes(index) ? prev.filter((i) => i !== index) : [...prev, index]
        );
    };

    const totalInstances = classes.reduce((sum, c) => sum + c.instances, 0);
    const unused = classes.filter((c) => c.instances === 0);
    const mergeTargetChosen = mergeTarget !== "" && !Number.isNaN(Number(mergeTarget));
    const effectiveSources = mergeSources.filter((i) => i !== Number(mergeTarget));

  if (loading) return <p role="status" className="py-10 text-muted-foreground">Loading classes…</p>;

  return (
    <div className="pb-10">
      <PageHeader title="Classes">
        The {classes.length === 1 ? "one thing" : `${classes.length} things`} this project teaches a model to find, marked with {plural(totalInstances, "box")} so far.
      </PageHeader>
      <div className="grid gap-x-16 gap-y-14 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0">
          {unused.length > 0 && (
            <Notice className="border-t border-t-input" title={`${unused.map((c) => c.name).join(", ")} ${unused.length === 1 ? "has" : "have"} no boxes`}>
              The model still has to learn never to predict an unused class. Label some examples or delete it.
            </Notice>
          )}
          <ul className="border-t border-input">
            {classes.map((cls) => (
              <li key={cls.index} className="flex min-h-[72px] items-center gap-3 border-b py-3">
                <span className="w-7 shrink-0 font-mono text-sm text-muted-foreground" title="Class index">{cls.index}</span>
                {editingIndex === cls.index ? <>
                  <Input value={editingName} onChange={(e) => setEditingName(e.target.value)} autoFocus aria-label={`New name for ${cls.name}`}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleRename(cls.index);
                      if (e.key === "Escape") setEditingIndex(null);
                    }} />
                  <Button size="icon" className="shrink-0" disabled={busy} onClick={() => handleRename(cls.index)} aria-label="Save name"><Check /></Button>
                  <Button size="icon" variant="ghost" className="shrink-0" onClick={() => setEditingIndex(null)} aria-label="Cancel rename"><X /></Button>
                </> : <>
                  <span className="min-w-0 flex-1 truncate text-xl font-semibold tracking-[-.035em]">{cls.name}</span>
                  <span className={"shrink-0 text-[15px] tabular-nums " + (cls.instances === 0 ? "text-amber-700" : "text-muted-foreground")}>{cls.instances === 0 ? "Unused" : plural(cls.instances, "box")}</span>
                  <Button size="icon" variant="ghost" className="shrink-0" onClick={() => { setEditingIndex(cls.index); setEditingName(cls.name); }} aria-label={`Rename ${cls.name}`}><Pencil /></Button>
                  <Button size="icon" variant="ghost" className="shrink-0 hover:text-destructive" disabled={busy || classes.length === 1} onClick={() => handleDelete(cls)}
                    aria-label={`Delete ${cls.name}`} title={classes.length === 1 ? "A dataset must keep at least one class" : undefined}><Trash2 /></Button>
                </>}
              </li>
            ))}
          </ul>
          <form onSubmit={handleAdd} className="mt-6 flex gap-2.5">
            <Input value={newClass} onChange={(e) => setNewClass(e.target.value)} placeholder="Name of a new class" aria-label="New class name" />
            <Button type="submit" disabled={busy || !newClass.trim()}>Add <Plus /></Button>
          </form>
          <p className="mt-4 text-[15px] leading-relaxed text-muted-foreground">You can rename a class at any time. Frozen versions keep the names they were created with.</p>
        </div>

        <div className="space-y-14">
          <section>
            <h3 className="section-heading border-b border-input pb-4">Project details</h3>
            <form onSubmit={handleSaveProject} className="mt-6 space-y-5">
              <div>
                <Label htmlFor="project-name">Name</Label>
                <Input id="project-name" className="mt-2" value={projectName} onChange={(e) => setProjectName(e.target.value)} maxLength={100} />
              </div>
              <div>
                <Label htmlFor="project-description">Description</Label>
                <Input id="project-description" className="mt-2" value={projectDescription} onChange={(e) => setProjectDescription(e.target.value)} placeholder="What this project is for" />
              </div>
              <Button type="submit" disabled={busy || !projectName.trim() || (projectName === (dataset.name || "") && projectDescription === (dataset.description || ""))}>Save</Button>
            </form>
          </section>
          {classes.length > 1 && (
            <section>
              <h3 className="section-heading border-b border-input pb-4">Merge classes</h3>
              <p className="mt-4 text-[15px] leading-relaxed text-muted-foreground">For when two labels turn out to mean the same thing. Their boxes move to the class you keep.</p>
              <fieldset className="mt-5">
                <legend className="text-sm font-medium">Merge these</legend>
                <div className="mt-2 max-h-72 overflow-y-auto border-t">
                  {classes.map((cls) => (
                    <label key={cls.index} className={"flex min-h-12 items-center gap-3 border-b text-[15px] " + (cls.index === Number(mergeTarget) && mergeTargetChosen ? "text-muted-foreground" : "cursor-pointer")}>
                      <input type="checkbox" className="h-4 w-4" checked={mergeSources.includes(cls.index)} disabled={mergeTargetChosen && cls.index === Number(mergeTarget)} onChange={() => toggleSource(cls.index)} />
                      <span className="min-w-0 flex-1 truncate">{cls.name}</span>
                      <span className="tabular-nums text-muted-foreground">{cls.instances.toLocaleString()}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <Label id="merge-target" className="mb-2 mt-5 block">Into</Label>
              <Select value={mergeTarget} onValueChange={setMergeTarget}>
                <SelectTrigger aria-labelledby="merge-target"><SelectValue placeholder="Class to keep" /></SelectTrigger>
                <SelectContent>{classes.map((cls) => <SelectItem key={cls.index} value={String(cls.index)}>{cls.name}</SelectItem>)}</SelectContent>
              </Select>
              <Button variant="outline" className="mt-5" onClick={handleMerge} disabled={busy || !mergeTargetChosen || effectiveSources.length === 0}>
                {effectiveSources.length > 0 && mergeTargetChosen ? `Merge ${plural(effectiveSources.length, "class")}` : "Merge"}
              </Button>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
