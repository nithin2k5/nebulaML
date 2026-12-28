"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, FileArchive, FolderLock } from "lucide-react";
import StatusPage from "@/components/StatusPage";
import WorkspaceImage from "@/components/WorkspaceImage";
import WorkspaceShell from "@/components/WorkspaceShell";
import ClassInput, { addClasses } from "@/components/project/ClassInput";
import Dropzone, { FrameGap } from "@/components/project/Dropzone";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Facts, Notice } from "@/components/ui/page";
import { Progress } from "@/components/ui/progress";
import { useAuth } from "@/context/AuthContext";
import { ACCEPT, addFrames, importArchive, send, sortFiles, uploadImages } from "@/lib/addFiles";
import { API_ENDPOINTS } from "@/lib/config";
import { cn } from "@/lib/utils";

const EMPTY = { images: [], videos: [], archives: [], problems: [] };
const count = (n, one, many = one + "s") => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const title = "text-[clamp(34px,4.6vw,60px)] font-semibold leading-[1] tracking-[-.055em]";

/** "128 images, 1 video and a ZIP file" */
function summary({ images, videos, archives }) {
  const parts = [images.length && count(images.length, "image"), videos.length && count(videos.length, "video"), archives.length && "a ZIP file"].filter(Boolean);
  return parts.length > 1 ? parts.slice(0, -1).join(", ") + " and " + parts.at(-1) : parts[0] || "";
}

export default function NewProject() {
  const router = useRouter();
  const confirm = useConfirm();
  const { token, hasPermission } = useAuth();
  const [upload, setUpload] = useState(null); // stops the upload in progress
  const [files, setFiles] = useState(EMPTY);
  const [gap, setGap] = useState(30);
  const [name, setName] = useState("");
  const [classes, setClasses] = useState([]);
  const [draft, setDraft] = useState("");
  const [description, setDescription] = useState("");
  const [room, setRoom] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [project, setProject] = useState(null);
  // In the address, so that the browser's Back button returns to the images.
  const naming = useSearchParams().get("step") === "classes";
  const [started, setStarted] = useState(false);
  const step = project ? 2 : naming && started ? 1 : 0;
  const canCreate = hasPermission("create_dataset");

  // After a reload the chosen files are gone, so start with them again.
  useEffect(() => { if (naming && !started) window.history.replaceState(null, "", "/project/new"); }, [naming, started]);

  // Say that the plan is full now, not after the form is filled in.
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    fetch(API_ENDPOINTS.PLANS.ME, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal })
      .then(response => response.ok ? response.json() : Promise.reject())
      .then(({ plan, usage, unlimited }) => {
        const left = key => unlimited || plan[key] === null ? Infinity : Math.max(0, plan[key] - usage[key]);
        setRoom({ plan, projects: left("projects"), images: left("images") });
      })
      .catch(() => { /* The server checks the limits again when the project is created. */ });
    return () => controller.abort();
  }, [token]);

  if (!canCreate) return (
    <StatusPage icon={FolderLock} title="You can’t create projects" href="/dashboard?tab=datasets" label="Open projects">Your account can only open projects that others share with you.</StatusPage>
  );

  const full = room?.projects === 0;
  const chosen = files.images.length + files.videos.length + files.archives.length;
  const archive = files.archives[0];

  function add(list) {
    const more = sortFiles(list);
    setFiles({
      images: [...files.images, ...more.images], videos: [...files.videos, ...more.videos],
      archives: [...files.archives, ...more.archives].slice(0, 1),
      problems: [...more.problems, ...[...files.archives, ...more.archives].slice(1).map(file => `${file.name} was left out. Add one ZIP file at a time.`)],
    });
    if (!name && more.archives[0]) setName(more.archives[0].name.replace(/\.zip$/i, "").replace(/[_-]+/g, " ").trim().slice(0, 100));
  }

  function next() {
    setStarted(true);
    window.history.pushState(null, "", "/project/new?step=classes");
  }

  async function stopUpload() {
    const stop = await confirm({
      title: "Stop the upload?",
      description: "The images added so far stay in the project. You can add the rest later under Upload.",
      confirmLabel: "Stop and leave", cancelLabel: "Keep uploading",
    });
    if (stop) upload.abort();
    return stop;
  }

  async function create(event) {
    event.preventDefault();
    const list = addClasses(classes, draft);
    setClasses(list.classes);
    setDraft("");
    const problem = !name.trim() ? "Give the project a name." : /[/\\]/.test(name) ? "A project name can’t contain slashes."
      : !list.classes.length && !archive ? "Add at least one class, so there is something to label." : null;
    if (problem) {
      setError(new Error(problem));
      document.getElementById(!name.trim() || /[/\\]/.test(name) ? "name" : "class-name").focus();
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const { dataset_id } = await send(API_ENDPOINTS.DATASETS.CREATE, token, { name: name.trim(), description: description.trim(), classes: list.classes });
      if (chosen) setProject({ id: dataset_id, name: name.trim(), classes: list.classes });
      else router.replace(`/project/${dataset_id}?tab=upload`);
    } catch (failure) {
      setError(failure);
      setSaving(false);
    }
  }

  return (
    // A new key for each step starts it at the top.
    <WorkspaceShell activeTab="datasets" title="New project" pageKey={step} beforeLeave={upload && stopUpload}>
      <div className="mb-8 flex items-center justify-between gap-6 border-b lg:mb-11">
        <ol aria-label="Steps" className="flex gap-5 text-[15px] sm:gap-8">
          {["Images", "Classes", "Upload"].map((label, index) => (
            <li key={label} aria-current={step === index ? "step" : undefined}
              className={cn("-mb-px flex min-h-12 items-center border-b-2 border-transparent text-muted-foreground", step === index && "border-primary font-medium text-foreground")}>{label}</li>
          ))}
        </ol>
        {step < 2 && <Button asChild variant="ghost" className="-mr-3 px-3"><Link href="/dashboard?tab=datasets">Cancel</Link></Button>}
      </div>
      {full && step < 2 && (
        <div className="mb-8 border-t"><Notice tone="error" role="alert" title={`Your ${room.plan.name} plan is full`}>
          It includes {count(room.plan.projects, "project")}. <Link href="/pricing" className="font-medium text-primary underline underline-offset-4">Compare plans</Link> or delete a project you no longer need.
        </Notice></div>
      )}
      {step === 0 && <ChooseImages files={files} gap={gap} room={room} blocked={full} onAdd={add} onClear={() => setFiles(EMPTY)} onGap={setGap} onNext={next} />}
      {step === 1 && (
        <div className={cn("grid gap-x-16 gap-y-12", chosen && "xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]")}>
          <form onSubmit={create} noValidate className="min-w-0 max-w-xl">
            <button type="button" onClick={() => window.history.back()} className="-ml-1 mb-5 inline-flex min-h-11 items-center gap-2 px-1 text-[15px] font-medium text-primary hover:underline"><ArrowLeft size={16} /> Images</button>
            <h1 className={title}>What should it find?</h1>
            <div className="mt-9">
              <Label htmlFor="name">Project name</Label>
              <Input id="name" className="mt-2.5 h-12" maxLength={100} placeholder="Warehouse safety" autoComplete="off" autoFocus value={name} onChange={event => { setName(event.target.value); setError(null); }} />
            </div>
            <div className="mt-8">
              <ClassInput value={classes} onChange={list => { setClasses(list); setError(null); }} draft={draft} onDraft={setDraft}
                label={archive ? "Classes (optional)" : "Classes"}
                hint={archive ? "Leave this empty to use the class names in your ZIP file."
                  : "A class is one kind of object, such as forklift or helmet. Press Enter after each one. You can add more later."} />
            </div>
            <details className="mt-6">
              <summary className="inline-flex min-h-11 cursor-pointer items-center text-[15px] font-medium text-primary hover:underline">Add a description</summary>
              <Label htmlFor="description" className="sr-only">Description</Label>
              <Input id="description" className="mt-1 h-12" placeholder="Photos from the loading dock cameras" value={description} onChange={event => setDescription(event.target.value)} />
            </details>
            {error && <Problem error={error} className="mt-6 border-t" />}
            <Button size="lg" className="mt-8 h-auto min-h-[52px] gap-6 whitespace-normal py-2 text-left" disabled={saving || full}>
              {saving ? "Creating…" : chosen ? "Create project and upload" : "Create project"} <ArrowRight />
            </Button>
          </form>
          {chosen > 0 && <Preview files={files} />}
        </div>
      )}
      {step === 2 && <AddFiles project={project} files={files} gap={gap} token={token} onUpload={setUpload} />}
    </WorkspaceShell>
  );
}

function Problem({ error, title: heading = "The project was not created", ...props }) {
  return (
    <Notice tone="error" role="alert" title={error.status ? heading : error.message} {...props}>
      {error.status && <>{error.message}{error.status === 402 && <> <Link href="/pricing" target="_blank" className="font-medium text-primary underline underline-offset-4">Compare plans</Link></>}</>}
    </Notice>
  );
}

function Issues({ items }) {
  return items.length > 0 && (
    <details open className="mt-8 border-y border-destructive/40 py-4 text-[15px]">
      <summary className="cursor-pointer font-medium text-destructive">{count(items.length, "file")} left out</summary>
      <ul className="mt-3 max-h-48 space-y-1.5 overflow-auto">{items.map((message, index) => <li key={index}>{message}</li>)}</ul>
    </details>
  );
}

/** Addresses for local files, released when the files change. */
function useLocalUrls(files) {
  const [urls, setUrls] = useState([]);
  useEffect(() => {
    const made = files.map(file => URL.createObjectURL(file));
    setUrls(made);
    return () => made.forEach(url => URL.revokeObjectURL(url));
  }, [files]);
  return urls;
}

function ChooseImages({ files, gap, room, blocked, onAdd, onClear, onGap, onNext }) {
  const shown = useMemo(() => files.images.slice(0, 11), [files.images]);
  const urls = useLocalUrls(shown);
  const chosen = files.images.length + files.videos.length + files.archives.length;
  const over = room ? files.images.length - room.images : 0;
  const accept = `${ACCEPT.media},${ACCEPT.zip}`;
  if (!chosen) return (
    <>
      <Dropzone as="h1" className="min-h-[clamp(360px,52vh,560px)]" title="Start with your images" browse="Choose files" multiple accept={accept} disabled={blocked} onFiles={onAdd}>
        Drop photos, a whole folder or a video here. If your images are already labeled, drop the ZIP file with its YOLO or COCO labels.
      </Dropzone>
      <Issues items={files.problems} />
      <div className="mt-8 flex flex-wrap items-center justify-between gap-x-8 gap-y-3">
        <p className="max-w-[38em] text-[15px] leading-relaxed text-muted-foreground">JPG, PNG, GIF, BMP or WebP up to 50 MB each. MP4, MOV, AVI, MKV or WebM videos become images.</p>
        <Button variant="outline" size="lg" disabled={blocked} onClick={onNext}>Continue without images</Button>
      </div>
    </>
  );
  return (
    <>
      <h1 className={title} aria-live="polite">{summary(files).replace(/^a ZIP/, "One ZIP")} ready</h1>
      <p className="mt-4 text-[17px] text-muted-foreground">Nothing is uploaded until you create the project.</p>
      {over > 0 && (
        <div className="mt-8 border-t"><Notice title={`That is ${count(over, "image")} too many for your plan`}>
          Your {room.plan.name} plan has room for {count(room.images, "more image")}. Choose fewer, or <Link href="/pricing" target="_blank" className="font-medium text-primary underline underline-offset-4">compare plans</Link>.
        </Notice></div>
      )}
      {shown.length > 0 && (
        <ul className="mt-9 grid grid-cols-3 gap-2.5 sm:grid-cols-4 lg:grid-cols-6" aria-label="Chosen images">
          {shown.map((file, index) => (
            <li key={file.name + index} className="aspect-[4/3] overflow-hidden rounded bg-muted">
              {urls[index] && <WorkspaceImage src={urls[index]} alt={file.name} className="h-full w-full object-cover" />}
            </li>
          ))}
          {files.images.length > shown.length && <li className="grid aspect-[4/3] place-items-center rounded bg-ice text-center text-lg font-semibold tabular-nums text-deep">{(files.images.length - shown.length).toLocaleString("en-US")} more</li>}
        </ul>
      )}
      {[...files.archives, ...files.videos].length > 0 && (
        <ul className="mt-8 border-t" aria-label="Other files">
          {[...files.archives, ...files.videos].map((file, index) => (
            <li key={file.name + index} className="flex items-baseline justify-between gap-6 border-b py-3.5 text-[15px]">
              <span className="min-w-0 truncate font-medium">{file.name}</span><span className="shrink-0 tabular-nums text-muted-foreground">{(file.size / 1048576).toLocaleString("en-US", { maximumFractionDigits: 1 })} MB</span>
            </li>
          ))}
        </ul>
      )}
      {files.videos.length > 0 && <div className="mt-8 max-w-md"><FrameGap value={gap} onChange={onGap} /></div>}
      <Issues items={files.problems} />
      <div className="mt-10 flex flex-wrap items-center gap-3">
        <Button size="lg" className="gap-6" disabled={blocked || over > 0} onClick={onNext}>Continue <ArrowRight /></Button>
        <Button asChild variant="outline" size="lg" className="cursor-pointer focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2">
          <label>Add more<input type="file" className="sr-only" multiple accept={accept} onChange={event => { onAdd(Array.from(event.target.files)); event.target.value = ""; }} /></label>
        </Button>
        <Button variant="ghost" size="lg" onClick={onClear}>Start over</Button>
      </div>
    </>
  );
}

/** The person's own images, to look at while they decide on the classes. */
function Preview({ files }) {
  const items = useMemo(() => [...files.images, ...files.videos].slice(0, 30), [files]);
  const urls = useLocalUrls(items);
  const [index, setIndex] = useState(0);
  if (!items.length) return (
    <div className="brackets flex min-h-[260px] flex-col justify-end self-start p-6 sm:p-10">
      <FileArchive className="mb-auto text-primary" size={30} aria-hidden="true" />
      <p className="mt-10 text-xl font-semibold tracking-[-.03em] [overflow-wrap:anywhere]">{files.archives[0].name}</p>
      <p className="mt-2 max-w-[34em] text-[15px] leading-relaxed text-muted-foreground">Images and labels are read when you create the project. YOLO and COCO files are recognized for you.</p>
    </div>
  );
  const file = items[index];
  const video = index >= files.images.length;
  const Media = video ? "video" : WorkspaceImage;
  const move = by => setIndex((index + by + items.length) % items.length);
  return (
    <section aria-label="Your images" className="min-w-0 xl:sticky xl:top-8 xl:self-start">
      <div className="brackets p-3">
        <div className="grid h-[clamp(240px,50vh,520px)] grid-rows-1 place-items-center bg-muted">
          {urls[index] && <Media key={urls[index]} src={urls[index]} className="h-full min-h-0 w-full object-contain" {...(video ? { muted: true, controls: true, playsInline: true, "aria-label": file.name } : { alt: file.name })} />}
        </div>
      </div>
      <div className="mt-3 flex items-center justify-between gap-4">
        <p className="min-w-0 truncate text-[15px] text-muted-foreground">{file.name}</p>
        {items.length > 1 && (
          <div className="flex shrink-0 items-center gap-1">
            <span className="mr-2 text-sm tabular-nums text-muted-foreground">{index + 1} of {items.length}</span>
            <Button variant="outline" size="icon" className="h-11 w-11" aria-label="Previous image" onClick={() => move(-1)}><ChevronLeft /></Button>
            <Button variant="outline" size="icon" className="h-11 w-11" aria-label="Next image" onClick={() => move(1)}><ChevronRight /></Button>
          </div>
        )}
      </div>
    </section>
  );
}

/** Uploads what was chosen, then offers the next step. */
function AddFiles({ project, files, gap, token, onUpload }) {
  const router = useRouter();
  const [left, setLeft] = useState({ archives: files.archives, images: files.images, videos: files.videos });
  const [busy, setBusy] = useState(true);
  const [doing, setDoing] = useState("");
  const [percent, setPercent] = useState(null);
  const [total, setTotal] = useState({ images: 0, labels: 0, skipped: 0, classes: project.classes });
  const [issues, setIssues] = useState([]);
  const [failure, setFailure] = useState(null);
  const [names, setNames] = useState([]);
  const [draft, setDraft] = useState("");
  const begun = useRef(false);
  const saved = useRef(new Set());
  const heading = useRef(null);

  async function run(todo) {
    setBusy(true);
    setFailure(null);
    const rest = { ...todo };
    const controller = new AbortController();
    const { signal } = controller;
    onUpload(controller);
    try {
      if (rest.archives.length) {
        setDoing(`Reading ${rest.archives[0].name}`);
        const data = await importArchive(project.id, token, rest.archives[0], signal);
        rest.archives = [];
        setTotal(now => ({ ...now, images: now.images + data.images_imported, labels: data.annotations_imported, skipped: data.annotations_skipped, classes: data.classes }));
      }
      if (rest.images.length) {
        const all = rest.images.length;
        const report = done => { setDoing(`${done.toLocaleString("en-US")} of ${count(all, "image")}`); setPercent(done / all * 100); };
        report(0);
        const { added, problems, rest: unsent, error } = await uploadImages(project.id, token, rest.images, report, signal);
        rest.images = unsent;
        setTotal(now => ({ ...now, images: now.images + added }));
        setIssues(now => [...now, ...problems]);
        setPercent(null);
        if (error) throw error;
      }
      while (rest.videos.length) {
        const [video, ...others] = rest.videos;
        setDoing(`Taking frames from ${video.name}`);
        try {
          const added = await addFrames(project.id, token, video, gap, signal);
          setTotal(now => ({ ...now, images: now.images + added }));
        } catch (error) {
          if (error.status !== 400) throw error;
          setIssues(now => [...now, `${video.name}: ${error.message}`]); // trying again would not help
        }
        rest.videos = others;
      }
    } catch (error) {
      setFailure(error);
    } finally {
      onUpload(null);
      setLeft(rest);
      setBusy(false);
      heading.current?.focus();
    }
  }

  useEffect(() => {
    if (begun.current) return; // development renders effects twice
    begun.current = true;
    run(left);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!busy) return;
    const warn = event => event.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [busy]);

  async function saveNames(event) {
    event.preventDefault();
    const { classes } = addClasses(names, draft);
    if (!classes.length) return document.getElementById("class-name").focus();
    setNames(classes);
    setDraft("");
    setBusy(true);
    setDoing("Saving the classes");
    try {
      for (const name of classes) {
        if (saved.current.has(name)) continue; // from an attempt that stopped halfway
        await send(API_ENDPOINTS.DATASETS.CLASSES(project.id), token, { name });
        saved.current.add(name);
      }
    } catch (error) {
      setFailure(error);
      return setBusy(false);
    }
    run(left);
  }

  const unnamed = failure?.status === 422 && left.archives.length > 0;
  const open = tab => router.replace(`/project/${project.id}${tab ? "?tab=" + tab : ""}`);
  return (
    <div className="max-w-3xl">
      <h1 ref={heading} tabIndex={-1} className={cn(title, "outline-none [overflow-wrap:anywhere]")}>
        {busy ? "Adding your images" : unnamed ? "Name the classes" : failure ? "The upload stopped" : `${project.name} is ready`}
      </h1>
      {busy && (
        <div className="mt-10">
          <p role="status" className="text-[17px] font-medium tabular-nums [overflow-wrap:anywhere]">{doing}</p>
          {percent === null ? <div className="mt-4 h-1 overflow-hidden bg-secondary"><div className="h-full w-1/3 bg-primary motion-safe:animate-pulse" /></div>
            : <Progress className="mt-4" aria-label="Images uploaded" value={percent} />}
          <p className="mt-4 text-[15px] text-muted-foreground">Keep this page open until it finishes.</p>
        </div>
      )}
      {!busy && unnamed && (
        <form onSubmit={saveNames} className="mt-6 max-w-xl">
          <p className="mb-8 text-[17px] leading-relaxed text-muted-foreground">{failure.message} The project is created, and nothing is imported yet.</p>
          <ClassInput numbered value={names} onChange={setNames} draft={draft} onDraft={setDraft}
            hint="YOLO labels only hold numbers, starting at 0. Add the names in the same order." />
          <div className="mt-8 flex flex-wrap gap-3">
            <Button size="lg" className="gap-6">Import with these classes <ArrowRight /></Button>
            <Button type="button" variant="outline" size="lg" onClick={() => open("upload")}>Do this later</Button>
          </div>
        </form>
      )}
      {!busy && !unnamed && (
        <>
          {failure && <Problem error={failure} title="Some files were not added" className="mt-8 border-t" />}
          <Facts className="mt-9 border-t border-input" items={[
            ["Images added", total.images.toLocaleString("en-US")],
            ...(files.archives.length && !left.archives.length ? [["Labels imported", total.labels.toLocaleString("en-US")]] : []),
            ["Classes", total.classes.slice(0, 6).join(", ") + (total.classes.length > 6 ? ` and ${total.classes.length - 6} more` : "") || "None yet"],
          ]} />
          {total.skipped > 0 && <div className="mt-6 border-t"><Notice title={`${count(total.skipped, "label")} left out`}>Their class is not in this project, or they have no size.</Notice></div>}
          <Issues items={issues} />
          <div className="mt-10 flex flex-wrap gap-3">
            {failure && <Button size="lg" onClick={() => run(left)}>Try the rest again</Button>}
            {!failure && total.images > 0 && (total.labels > 0
              ? <Button size="lg" className="gap-6" onClick={() => open("health")}>Check the data <ArrowRight /></Button>
              : <Button size="lg" className="gap-6" onClick={() => router.replace("/annotate?dataset=" + project.id)}>Start labeling <ArrowRight /></Button>)}
            <Button variant="outline" size="lg" onClick={() => open(total.images ? "" : "upload")}>Open the project</Button>
          </div>
        </>
      )}
    </div>
  );
}
