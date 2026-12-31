"use client";
import ProtectedRoute from "@/components/ProtectedRoute";
import StatusPage from "@/components/StatusPage";
import WorkspaceImage from "@/components/WorkspaceImage";
import AnnotationControls from "@/components/AnnotationControls";

import { useState, useEffect, useRef, useCallback, Suspense, useMemo } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { usePolling } from "@/lib/usePolling";
import { useAuth } from "@/context/AuthContext";
import { toast } from 'sonner';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import AutoLabelModal from "@/components/project/AutoLabelModal";
import { API_ENDPOINTS } from "@/lib/config";
import {
  AlertTriangle, ArrowLeft, ArrowRight, Check, Clipboard, Copy, Eraser, Eye, EyeOff, GitCommit, Hexagon, Maximize,
  MousePointer2, Redo2, Square, TextSearch, Trash2, Undo2, Wand2, X, ZoomIn, ZoomOut
} from "lucide-react";
import { Choice } from "@/components/ui/page";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

import {
  FIT, boundsOf, checked, colorOfClass, cornerAt, fitBox, handleAt, isBox, isInside, isSuggestion, labelAt,
  labelsFromServer, labelsFromText, labelsToSave, moveCorner, moveLabel, nextSuggestion, panBy, placePhoto,
  polygonLabel, resizeBox, spacedOut, withClass, zoomAt,
} from "@/lib/boxes";

// Filmstrip geometry. Thumbnails are a fixed 48px wide with a 4px gap, so the
// virtualised window can be computed exactly: spacers stand in for what is
// off-screen and the scrollbar keeps the length it would have had.
const THUMB_W = 48;
const THUMB_GAP = 4;
const THUMB_STRIDE = THUMB_W + THUMB_GAP;
const THUMB_OVERSCAN = 8;

// A stable signature of what was last persisted for an image. Auto-save
// compares against this rather than trying to infer intent from saveStatus.
const annotationSignature = (boxList, status, split, type) =>
  JSON.stringify({ status, boxes: boxList, split: split || null, type });

const TOOLS = [
  ["select", "Select", MousePointer2, "Click a label to move it, resize it or change its class", "V"],
  ["box", "Box", Square, "Drag across an object to draw a box", "B"],
  ["polygon", "Polygon", Hexagon, "Click around the object, then click the first point", "P"],
  ["ai", "Smart select", Wand2, "Click an object and a model outlines it", "W"],
  ["zeroshot", "Find by text", TextSearch, "Type a name and a model finds matching objects", "T"],
  ["joint", "Keypoint", GitCommit, "Click to place a keypoint", "K"],
  ["eraser", "Eraser", Eraser, "Click a shape to remove it", "E"],
];

// How near the first point a click closes a shape, in pixels of the screen.
const LASSO_REACH = 14;

const sizeOf = (element) => ({ width: element.clientWidth, height: element.clientHeight });

/** Where the photo is on the canvas, or null until it has loaded. */
const placeOn = (canvas, img, view) => canvas && img?.complete && img.naturalWidth > 0
  ? placePhoto(view, { width: img.naturalWidth, height: img.naturalHeight }, sizeOf(canvas)) : null;

function AnnotationToolContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { token } = useAuth();
  const datasetId = searchParams.get('dataset');

  const [dataset, setDataset] = useState(null);
  const [images, setImages] = useState([]);
  const [currentImageIndex, setCurrentImageIndex] = useState(0);
  const [boxes, setBoxes] = useState([]);
  const boxesRef = useRef([]);
  const isImageLoadingRef = useRef(true);
  // Signature of the annotation state the server last accepted, or null before
  // anything has loaded. Auto-save runs only when the current state differs.
  const savedSnapshotRef = useRef(null);
  const openImageRef = useRef(null);
  const requestNumber = useRef(0);
  const saving = useRef(null); // the save under way, to wait for
  const retryStatus = useRef(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [focus, setFocus] = useState(false);
  const [panel, setPanel] = useState(null);
  const [help, setHelp] = useState(false);
  const [display, setDisplay] = useState({ brightness: 100, contrast: 100 });
  const displayRef = useRef(display);
  displayRef.current = display;
  const [boxHistory, setBoxHistory] = useState([]);
  const [undone, setUndone] = useState([]); // what redo brings back
  const [selectedClass, setSelectedClass] = useState(0);
  const [selectedSplit, setSelectedSplit] = useState(null);
  const [stats, setStats] = useState(null);
  const [view, setView] = useState(FIT);
  const [hidden, setHidden] = useState(false); // labels, to see the photo alone
  const [stage, setStage] = useState(null);
  const [saveStatus, setSaveStatus] = useState(null); // 'saving' | 'saved' | 'error' | null
  const [reviewStatus, setReviewStatus] = useState('annotated'); // 'unlabeled' | 'predicted' | 'annotated' | 'reviewed'
  const [showAutoLabel, setShowAutoLabel] = useState(false);
  const [isZeroShotLoading, setIsZeroShotLoading] = useState(false);
  const [zeroShotPrompt, setZeroShotPrompt] = useState("");
  const [copiedBoxes, setCopiedBoxes] = useState(null);
  const initialFilterParam = searchParams.get('filter') || searchParams.get('tab') || 'all';
  const initialFilter = initialFilterParam === 'unannotated' ? 'unlabeled' : initialFilterParam;
  const initialImage = searchParams.get('image');
  const [filterStatus, setFilterStatus] = useState(initialFilter); // 'all', 'unlabeled', 'predicted', 'annotated', 'reviewed'
  const [annotationType, setAnnotationType] = useState('detection'); // 'detection' or 'classification'

  // Propagate-to-all feature
  const [showPropagateModal, setShowPropagateModal] = useState(false);
  const [propagateMode, setPropagateMode] = useState('skip_annotated'); // 'overwrite' | 'skip_annotated'
  const [isPropagating, setIsPropagating] = useState(false);

  const [activeTool, setActiveTool] = useState('box'); // 'select', 'box', 'polygon', 'joint', 'ai'
  const [hoveredBoxIndex, setHoveredBoxIndex] = useState(-1);
  const [selectedBoxIndex, setSelectedBoxIndex] = useState(-1);
  // Refs, not state, so that a moving pointer does not render the page again.
  const cursorPosRef = useRef(null);
  const overPhotoRef = useRef(false);
  const spaceRef = useRef(false);      // held down to move the photo
  const panRef = useRef(null);         // where the pointer was last while moving the photo
  const dragRef = useRef(null);        // the label being moved or resized
  const draftRef = useRef(null);       // the box being drawn
  const currentPointsRef = useRef([]); // the polygon being drawn
  const textEditRef = useRef(false);   // whether this visit to a text field can already be undone
  const scaleRef = useRef(1);          // pixels of the photo in one pixel of the screen
  const animFrameRef = useRef(null);   // rAF handle for throttling redraws

  const [aiSubTool, setAiSubTool] = useState('fg'); // 'box' | 'polygon' | 'fg' | 'bg'
  const aiStartRef = useRef('fg');                  // how the person last chose to start a selection
  const [aiProcessing, setAiProcessing] = useState(false);
  const [aiStateVersion, setAiStateVersion] = useState(0);

  const aiRoughBoxRef = useRef(null);       // {x1,y1,x2,y2} confirmed rough box in image px
  const aiBoxStartRef = useRef(null);       // drag start point {x,y}
  const aiCurrentBoxRef = useRef(null);     // live box while mouse is dragged
  const aiCurrentPolygonRef = useRef([]);     // live polygon points
  const aiPointsRef = useRef([]);           // [{x,y,type:'fg'|'bg'}] in image px
  const aiMaskPolygonRef = useRef(null);    // [{x,y}] contour from server
  const aiHistoryRef = useRef([]);          // undo stack: [{roughBox, points, maskPolygon}]
  const aiRequestIdRef = useRef(0);         // incremented per request to ignore stale responses
  const aiMetadataRef = useRef(null);       // {algo_version, area, etc} from last server response
  const aiHoverInsideMaskRef = useRef(false); // true when cursor is inside the current mask polygon
  const [aiViewMode, setAiViewMode] = useState('mask'); // what accepting saves: the outline ('mask') or a 'box'
  const aiViewModeRef = useRef('mask');
  const aiDragVertexIdxRef = useRef(-1); // index of vertex being dragged (-1 = none)

  // Render-sync refs so drawCanvas always reads current values without dep-array churn
  const activeToolRef = useRef(activeTool);
  const selectedBoxIndexRef = useRef(selectedBoxIndex);
  const hoveredBoxIndexRef = useRef(hoveredBoxIndex);
  const selectedClassRef = useRef(selectedClass);

  // Keep render-sync refs up to date every render (no useEffect needed)
  activeToolRef.current = activeTool;
  selectedBoxIndexRef.current = selectedBoxIndex;
  hoveredBoxIndexRef.current = hoveredBoxIndex;
  selectedClassRef.current = selectedClass;
  aiViewModeRef.current = aiViewMode;
  const viewRef = useRef(view);
  viewRef.current = view;
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;
  const statusRef = useRef(reviewStatus);
  statusRef.current = reviewStatus;

  // Filter images based on status
  const filteredImages = useMemo(() => {
    return images.map((img, idx) => ({ ...img, originalIndex: idx }))
      .filter(img => {
        if (filterStatus === 'all') return true;
        const status = img.status || 'unlabeled';
        return status === filterStatus;
      });
  }, [images, filterStatus]);

  // Only another image changes this: a renewed token must not load the same one again.
  const shownFile = images[currentImageIndex]?.filename;
  const imageUrl = useMemo(() => shownFile && API_ENDPOINTS.ANNOTATIONS.GET_IMAGE(datasetId, shownFile, token), [datasetId, shownFile, token]);

  const currentFilteredIndex = useMemo(() =>
    filteredImages.findIndex(img => img.originalIndex === currentImageIndex),
    [filteredImages, currentImageIndex]);

  // The filmstrip renders a window of thumbnails, not all of them (geometry
  // constants at the top of this file).
  const stripRef = useRef(null);
  const stripFrameRef = useRef(0);
  const [stripWindow, setStripWindow] = useState({ start: 0, end: 60 });

  const recomputeStripWindow = useCallback(() => {
    const el = stripRef.current;
    if (!el) return;
    const first = Math.floor(el.scrollLeft / THUMB_STRIDE);
    const across = Math.ceil(el.clientWidth / THUMB_STRIDE);
    setStripWindow({
      start: Math.max(0, first - THUMB_OVERSCAN),
      end: Math.min(filteredImages.length, first + across + THUMB_OVERSCAN),
    });
  }, [filteredImages.length]);

  const handleStripScroll = useCallback(() => {
    // One recompute per frame; a scroll event can fire far more often than that.
    if (stripFrameRef.current) return;
    stripFrameRef.current = requestAnimationFrame(() => {
      stripFrameRef.current = 0;
      recomputeStripWindow();
    });
  }, [recomputeStripWindow]);

  useEffect(() => {
    recomputeStripWindow();
  }, [recomputeStripWindow]);

  // Keep the selected thumbnail in view. Arrow-key navigation used to move the
  // canvas while leaving the strip wherever it was, so the highlight would walk
  // off the edge and stay there.
  useEffect(() => {
    const el = stripRef.current;
    if (!el || currentFilteredIndex < 0) return;
    const left = currentFilteredIndex * THUMB_STRIDE;
    if (left < el.scrollLeft || left + THUMB_STRIDE > el.scrollLeft + el.clientWidth) {
      el.scrollTo({ left: Math.max(0, left - el.clientWidth / 2), behavior: "smooth" });
    }
  }, [currentFilteredIndex]);

  // Warm the neighbouring images so Arrow-Right doesn't wait on a cold
  // download. The image route already sends `Cache-Control: private,
  // max-age=3600`, so a warmed image is served from cache and the only cost is
  // fetching it slightly sooner than it was needed anyway.
  const prefetchedRef = useRef(new Set());
  useEffect(() => {
    if (!datasetId || !token || currentFilteredIndex < 0) return;
    // Navigation walks the filtered list, so warm along that order: two ahead,
    // one behind, for going back over what you just labelled.
    const targets = [1, 2, -1]
      .map((offset) => filteredImages[currentFilteredIndex + offset])
      .filter(Boolean);

    for (const img of targets) {
      const url = API_ENDPOINTS.ANNOTATIONS.GET_IMAGE(datasetId, img.filename, token);
      if (prefetchedRef.current.has(url)) continue;
      prefetchedRef.current.add(url);
      // window.Image, not Image: this file imports a long list of lucide icons,
      // and an `Image` added to it would shadow the constructor silently.
      const warm = new window.Image();
      warm.src = url;
    }

    // Long sessions walk thousands of images; don't grow the set without bound.
    if (prefetchedRef.current.size > 300) prefetchedRef.current.clear();
  }, [datasetId, token, currentFilteredIndex, filteredImages]);

  const canvasRef = useRef(null);
  const attachCanvas = useCallback((node) => {
    canvasRef.current = node;
    setStage(node);
  }, []);
  const imageRef = useRef(null);
  const fileInputRef = useRef(null);

  // Toast helper
  const showToast = useCallback((message, type = 'success') => {
    // Centered, so it never covers Save in the panel on the right.
    toast[type](message, { position: "top-center" });
  }, []);

  // Initialization useEffect moved below fetchDataset to prevent ReferenceError (TDZ)

  const fetchStats = useCallback(async () => {
    if (!datasetId || !token) return;
    try {
      const response = await fetch(API_ENDPOINTS.DATASETS.PROGRESS(datasetId), {
        headers: { "Authorization": `Bearer ${token}` }
      });
      if (response.ok) setStats(await response.json());
    } catch (error) {
      console.error("Error fetching stats:", error);
    }
  }, [datasetId, token]);

  usePolling(fetchStats, {
    intervalMs: 30000,
    enabled: Boolean(datasetId && token),
  });

  useEffect(() => {
    if (images.length > 0 && currentImageIndex < images.length) {
      loadImage(currentImageIndex);
      setView(FIT);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentImageIndex, images[currentImageIndex]?.id]);

  // Keyboard shortcuts.
  //
  // Defined per render and reached through a ref, so the listener always runs
  // the current closure.
  const handleKeyDown = (e) => {
    if (e.target.closest?.("input,textarea,select,[contenteditable=true],[role=dialog],[role=listbox]") ||
        help || showPropagateModal || showAutoLabel || loadFailed) return;
    const key = e.key.toLowerCase();
    const run = (action) => { e.preventDefault(); action(); };

    // The browser keeps its own shortcuts, such as Ctrl R and Ctrl F.
    if (e.altKey) return;
    if (e.ctrlKey || e.metaKey) {
      if (key === "z") run(e.shiftKey ? redo : undo);
      else if (key === "y") run(redo);
      else if (key === "s") run(saveNow);
      else if (key === "c" && boxes.length && !String(window.getSelection())) run(copyLabels);
      else if (key === "v" && copiedBoxes?.length) run(pasteLabels);
      return;
    }

    // Enter and Space belong to a focused button, unless the pointer is on the photo.
    if ((key === "enter" || key === " ") && !overPhotoRef.current && e.target.closest?.("button,a")) return;
    // Holding one of these down would run through labels or images unseen.
    if (e.repeat && ["a", "enter", "delete", "backspace"].includes(key)) return e.preventDefault();

    if (activeTool === "ai") {
      const pick = { d: "box", l: "polygon", f: "fg", b: "bg" }[key];
      if (pick) return run(() => pickAiTool(pick));
      if (key === "r") return run(handleAiReset);
    }
    const tool = TOOLS.find(([, , , , shortcut]) => shortcut.toLowerCase() === key);
    if (tool) return run(() => pickTool(tool[0]));

    const number = /^[1-9]$/.test(key) && Number(key) - 1;
    if (number !== false && number < dataset?.classes?.length) return run(() => chooseClass(number));

    const actions = {
      "?": () => setHelp(true),
      " ": () => { spaceRef.current = true; showCursor("grab"); },
      arrowleft: () => handleNavigation(-1),
      arrowright: () => handleNavigation(1),
      s: saveNow,
      a: approve,
      n: () => reviewNext(boxesRef.current, selectedBoxIndex),
      h: () => setHidden(value => !value),
      "+": () => zoomBy(1.5),
      "=": () => zoomBy(1.5),
      "-": () => zoomBy(1 / 1.5),
      0: () => setView(FIT),
      enter: () => {
        if (activeTool === "ai") handleAiAccept();
        else if (activeTool === "polygon") finishPolygon();
        else if (selectedBoxIndex >= 0) acceptLabel(selectedBoxIndex);
      },
      escape: () => {
        if (panel) setPanel(null);
        else if (activeTool === "ai") handleAiReset();
        else if (currentPointsRef.current.length || draftRef.current) dropDraft();
        else setSelectedBoxIndex(-1);
      },
    };
    actions.delete = actions.backspace = () => {
      if (selectedBoxIndex >= 0) handleDeleteBox(selectedBoxIndex);
      else if (!boxes.length) return;
      else if (activeTool === "select") showToast("Select a label first", "info");
      else handleDeleteBox(boxes.length - 1);
    };
    if (Object.hasOwn(actions, key)) run(actions[key]);
  };

  const keyDownRef = useRef(handleKeyDown);
  useEffect(() => {
    keyDownRef.current = handleKeyDown;
  });
  useEffect(() => {
    const down = (e) => keyDownRef.current(e);
    const up = (e) => { if (e.type === "blur" || e.key === " ") spaceRef.current = false; };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', up);
    };
  }, []);

  const [datasetFailed, setDatasetFailed] = useState(false);
  const fetchDataset = useCallback(async ({ stay = false } = {}) => {
    if (!datasetId || !token) return;
    try {
      setDatasetFailed(false);
      const response = await fetch(API_ENDPOINTS.DATASETS.GET(datasetId), {
        signal: AbortSignal.timeout(15000),
        headers: { "Authorization": `Bearer ${token}` }
      });
      if (!response.ok) throw new Error(`Failed to fetch dataset: ${response.status}`);
      const data = await response.json();
      setDataset(data);
      // The detail endpoint already joins annotation status for every image.
      const rows = data.images || [];
      setImages(rows);
      if (stay) return;
      const asked = rows.findIndex(img => img.id === initialImage);
      const first = asked >= 0 ? asked : rows.findIndex(img => img.status === initialFilter);
      if (first >= 0) setCurrentImageIndex(first);
    } catch (error) {
      console.error("Error fetching dataset:", error);
      setDatasetFailed(true);
      toast.error("Could not load the project.");
    }
  }, [datasetId, token, initialFilter, initialImage]);

  useEffect(() => {
    if (datasetId) {
      fetchDataset();
    }
  }, [datasetId, fetchDataset]);

  const loadImage = useCallback(async (index) => {
    if (!images[index] || !datasetId || !token) return;

    // Instantly wipe old annotations synchronously so they don't ghost
    // over the new image while the network request is pending
    boxesRef.current = [];
    isImageLoadingRef.current = true;
    setBoxes([]);
    setBoxHistory([]);
    setUndone([]);
    setSelectedBoxIndex(-1);
    setHoveredBoxIndex(-1);
    currentPointsRef.current = [];
    draftRef.current = dragRef.current = null;
    setReviewStatus('unlabeled');

    const img = images[index];
    openImageRef.current = img.id;
    const request = ++requestNumber.current;
    setLoadFailed(false);
    setSaveStatus(null);
    retryStatus.current = null;
    try {
      const response = await fetch(API_ENDPOINTS.ANNOTATIONS.GET_ANNOTATION(datasetId, img.id), {
        headers: { Authorization: "Bearer " + token }
      });
      if (!response.ok) throw new Error("Could not load annotations");
      const data = await response.json();
      if (requestNumber.current !== request) return;
      const status = data.status || img.status || "unlabeled";
      const fetchedBoxes = labelsFromServer(data.boxes || [], status);
      const type = data.annotation_type || (dataset?.type?.toLowerCase().includes("class") ? "classification" : "detection");
      boxesRef.current = fetchedBoxes;
      setBoxes(fetchedBoxes);
      setReviewStatus(status);
      setAnnotationType(type);
      setSelectedSplit(img.split || null);
      savedSnapshotRef.current = annotationSignature(fetchedBoxes, status, img.split, type);
      isImageLoadingRef.current = false;
    } catch {
      // Keep saving disabled until we know what is already on the server.
      if (requestNumber.current === request) setLoadFailed(true);
    }
  }, [datasetId, images, token, dataset?.type]);

  const handleUploadImages = async (e) => {
    const files = Array.from(e.target.files);
    if (files.length === 0) return;
    e.target.value = '';

    if (!datasetId) {
      showToast("Error: Dataset ID not found", 'error');
      return;
    }

    const validTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/bmp', 'image/webp'];
    const invalidFiles = files.filter(file => {
      const type = file.type.toLowerCase();
      return !validTypes.some(validType => type.includes(validType.split('/')[1]));
    });

    if (invalidFiles.length > 0) {
      showToast(`Invalid files: ${invalidFiles.map(f => f.name).join(', ')}`, 'error');
      return;
    }

    const formData = new FormData();
    files.forEach(file => formData.append("files", file));

    try {
      const response = await fetch(API_ENDPOINTS.DATASETS.UPLOAD(datasetId), {
        method: "POST",
        headers: { "Authorization": `Bearer ${token}` },
        body: formData,
      });

      if (!response.ok) {
        const errorText = await response.text();
        let errorData;
        try { errorData = JSON.parse(errorText); } catch { errorData = { detail: errorText || `Server error: ${response.status}` }; }
        throw new Error(errorData.detail || `Upload failed: ${response.status}`);
      }

      const data = await response.json();
      if (data.success) {
        showToast(`${data.uploaded} image${data.uploaded !== 1 ? 's' : ''} uploaded`);
        fetchDataset();
      } else {
        throw new Error(data.detail || "Upload failed");
      }
    } catch (error) {
      showToast(`Upload failed: ${error.message}`, 'error');
    }
  };

  // A selection belongs to one image and one tool.
  useEffect(() => {
    clearAi();
    setAiSubTool(aiStartRef.current);
  }, [activeTool, currentImageIndex]);

  // Let the model read the photo as soon as Smart select is open on it, so the
  // first click is as quick as the next ones. Not while only passing by.
  const photoId = images[currentImageIndex]?.id;
  useEffect(() => {
    if (activeTool !== 'ai' || !photoId || !token) return;
    const leaving = new AbortController();
    const timer = setTimeout(() => {
      const form = new FormData();
      form.append('dataset_id', datasetId);
      form.append('image_id', String(photoId));
      fetch(API_ENDPOINTS.SMART.PREPARE, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form, signal: leaving.signal,
      }).catch(() => {}); // the click itself says when something is wrong
    }, 250);
    return () => {
      clearTimeout(timer);
      leaving.abort();
    };
  }, [activeTool, photoId, datasetId, token]);

  const callSmartSegment = useCallback(async (explicitSnapshot = null) => {
    if (!token || !datasetId) return;
    const img = images[currentImageIndex];
    if (!img) return;

    const snapshot = explicitSnapshot || {
      roughBox: aiRoughBoxRef.current ? { ...aiRoughBoxRef.current } : null,
      points: [...aiPointsRef.current],
    };

    if (!snapshot.roughBox && !snapshot.points.some(p => p.type === 'fg')) {
      handleAiUndo();
      toast.info('Draw a box or click the object first');
      return;
    }

    const naturalWidth = imageRef.current?.naturalWidth || 1;
    const naturalHeight = imageRef.current?.naturalHeight || 1;

    const requestId = ++aiRequestIdRef.current;
    setAiProcessing(true);

    try {
      const form = new FormData();
      form.append('dataset_id', datasetId);
      form.append('image_id', String(img.id));

      if (snapshot.roughBox) {
        form.append('box', JSON.stringify({
          x1: snapshot.roughBox.x1 / naturalWidth,
          y1: snapshot.roughBox.y1 / naturalHeight,
          x2: snapshot.roughBox.x2 / naturalWidth,
          y2: snapshot.roughBox.y2 / naturalHeight,
        }));
        form.append('x', String((snapshot.roughBox.x1 + snapshot.roughBox.x2) / 2 / naturalWidth));
        form.append('y', String((snapshot.roughBox.y1 + snapshot.roughBox.y2) / 2 / naturalHeight));
      } else if (snapshot.points.length > 0) {
        const first = snapshot.points.find(p => p.type === 'fg') || snapshot.points[0];
        form.append('x', String(first.x / naturalWidth));
        form.append('y', String(first.y / naturalHeight));
      }

      const fgPts = snapshot.points.filter(p => p.type === 'fg').map(p => ({ x: p.x / naturalWidth, y: p.y / naturalHeight }));
      const bgPts = snapshot.points.filter(p => p.type === 'bg').map(p => ({ x: p.x / naturalWidth, y: p.y / naturalHeight }));
      if (fgPts.length > 0) form.append('fg_points', JSON.stringify(fgPts));
      if (bgPts.length > 0) form.append('bg_points', JSON.stringify(bgPts));

      const res = await fetch(API_ENDPOINTS.SMART.SEGMENT, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });

      if (requestId !== aiRequestIdRef.current) {
        return;
      }

      const data = await res.json().catch(() => ({}));

      if (requestId !== aiRequestIdRef.current) {
        return;
      }

      if (!res.ok || !(data.polygon?.length >= 3)) {
        throw new Error(res.status === 422 && typeof data.detail === "string" ? data.detail : 'Smart selection failed. Try again.');
      }
      aiMaskPolygonRef.current = data.polygon;
      aiMetadataRef.current = { algo_version: data.algo_version, area: data.area, confidence: data.confidence ?? null };

      // Auto-switch to fg refinement mode so the next click adds points rather
      // than drawing a new rough box over the existing selection.
      setAiSubTool('fg');
      setAiStateVersion(v => v + 1);
      requestDraw();
    } catch (err) {
      if (requestId === aiRequestIdRef.current) {
        handleAiUndo(); // back to before the click that did not work
        toast.error(err.message);
      }
    } finally {
      if (requestId === aiRequestIdRef.current) {
        setAiProcessing(false);
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, datasetId, images, currentImageIndex]);

  const clearAi = () => {
    aiRoughBoxRef.current = aiCurrentBoxRef.current = aiBoxStartRef.current = null;
    aiCurrentPolygonRef.current = [];
    aiPointsRef.current = [];
    aiMaskPolygonRef.current = aiMetadataRef.current = null;
    aiHistoryRef.current = [];
    aiHoverInsideMaskRef.current = false;
    aiDragVertexIdxRef.current = -1;
    aiRequestIdRef.current++; // an answer still on its way is not wanted anymore
    setAiProcessing(false);
    setAiStateVersion(v => v + 1);
  };

  const handleAiReset = () => {
    clearAi();
    setAiSubTool(aiStartRef.current);
    requestDraw();
  };

  const pickAiTool = (tool) => {
    if (tool !== 'bg' && !aiMaskPolygonRef.current) aiStartRef.current = tool;
    aiCurrentPolygonRef.current = [];
    setAiSubTool(tool);
    requestDraw();
  };

  const handleAiAccept = () => {
    if (aiProcessing || !(aiMaskPolygonRef.current?.length >= 3)) return;
    const shape = polygonLabel(aiMaskPolygonRef.current, selectedClass, dataset.classes);
    if (!(shape.width > 0 && shape.height > 0)) {
      toast.warning('The selection is too small. Add more points on the object.');
      return;
    }
    const { points, ...frame } = shape;
    changeLabels([...boxesRef.current, {
      ...(aiViewMode === 'box' ? { ...frame, type: 'box' } : { ...frame, points }), ai_metadata: aiMetadataRef.current,
    }]);
    handleAiReset();
  };

  const handleZeroShot = async () => {
    if (!zeroShotPrompt.trim()) {
      toast.warning("Type what to look for first.");
      return;
    }
    if (!images[currentImageIndex] || !dataset) return;

    if (!dataset.classes?.length) {
      toast.warning("Add a class to this project first.");
      return;
    }

    setIsZeroShotLoading(true);
    try {
      const img = images[currentImageIndex];
      const form = new FormData();
      form.append('dataset_id', datasetId);
      form.append('image_id', String(img.id));
      form.append('text_prompt', zeroShotPrompt);

      const res = await fetch(API_ENDPOINTS.SMART.ZERO_SHOT, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error("The search did not work. Try again.");
      // The answer is about the image that was open when it was asked for.
      if (openImageRef.current !== img.id) return;

      const newBoxes = labelsFromText(data.detections, zeroShotPrompt, dataset.classes, selectedClass, boxesRef.current);
      if (newBoxes.length > 0) {
        changeLabels([...boxesRef.current, ...newBoxes]);
        toast.success(`Found ${newBoxes.length} as "${newBoxes[0].class_name}"`, { description: "Press N to check them one by one.", position: "top-center" });
      } else {
        toast.info(data.detections.length ? "Everything it found is labeled already" : `No objects found for "${zeroShotPrompt}"`);
      }
    } catch (err) {
      toast.error(err.message || 'Search failed');
    } finally {
      setIsZeroShotLoading(false);
    }
  };


  const handleAiUndo = () => {
    const last = aiHistoryRef.current.pop();
    if (!last) return;
    aiRequestIdRef.current++;
    setAiProcessing(false);
    aiRoughBoxRef.current = last.roughBox;
    aiPointsRef.current = last.points;
    aiMaskPolygonRef.current = last.maskPolygon;
    aiMetadataRef.current = last.metadata;
    aiCurrentPolygonRef.current = [];
    if (!last.maskPolygon) setAiSubTool(aiStartRef.current);
    setAiStateVersion(v => v + 1);
    requestDraw();
  };

  /** Where the pointer is on the photo, in its own pixels, or null while there is no photo. */
  const pointAt = (e) => {
    const canvas = canvasRef.current;
    const place = placeOn(canvas, imageRef.current, viewRef.current);
    if (!place) return null;
    const { naturalWidth: width, naturalHeight: height } = imageRef.current;
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left - place.left) / place.size;
    const y = (e.clientY - rect.top - place.top) / place.size;
    return {
      x: Math.max(0, Math.min(x, width)), y: Math.max(0, Math.min(y, height)), width, height,
      beside: Math.max(-x, x - width, -y, y - height) * place.size > 12,
    };
  };

  const showCursor = (cursor) => { if (canvasRef.current) canvasRef.current.style.cursor = cursor; };

  /** What of a label is under the pointer: a side or corner of a box, or a corner of a polygon. */
  const gripAt = (label, x, y) => {
    const reach = 8 * scaleRef.current;
    if (isBox(label)) return { handle: handleAt(label, x, y, reach), corner: -1 };
    return { handle: null, corner: label.points ? cornerAt(label.points, x, y, reach) : -1 };
  };

  const addLabel = (label) => changeLabels([...boxesRef.current, label]);

  const finishPolygon = () => {
    if (currentPointsRef.current.length < 3) return;
    addLabel(polygonLabel(currentPointsRef.current, selectedClass, dataset.classes));
    dropDraft();
  };

  const rememberAi = () => {
    aiHistoryRef.current = [...aiHistoryRef.current, {
      roughBox: aiRoughBoxRef.current, points: aiPointsRef.current,
      maskPolygon: aiMaskPolygonRef.current, metadata: aiMetadataRef.current,
    }];
  };

  const addAiPoint = (x, y, type) => {
    rememberAi();
    aiPointsRef.current = [...aiPointsRef.current, { x, y, type }];
    setAiStateVersion(v => v + 1);
    requestDraw();
    callSmartSegment();
  };

  /** Outline what is inside a roughly drawn frame, unless it was only a slip of the hand. */
  const startAiFrom = (x1, y1, x2, y2) => {
    const slip = 4 * scaleRef.current;
    if (x2 - x1 > slip && y2 - y1 > slip) {
      aiRoughBoxRef.current = { x1, y1, x2, y2 };
      setAiStateVersion(v => v + 1);
      callSmartSegment();
    } else {
      aiHistoryRef.current = aiHistoryRef.current.slice(0, -1);
    }
    requestDraw();
  };

  const pressWithAi = (x, y) => {
    const mask = aiMaskPolygonRef.current;
    if (mask && (aiSubTool === 'fg' || aiSubTool === 'bg')) {
      const corner = cornerAt(mask, x, y, 6 * scaleRef.current);
      if (corner >= 0) {
        rememberAi();
        aiDragVertexIdxRef.current = corner;
        return;
      }
    }
    if (aiSubTool === 'box') {
      rememberAi();
      aiBoxStartRef.current = { x, y };
      aiCurrentBoxRef.current = null;
    } else if (aiSubTool === 'polygon') {
      const lasso = aiCurrentPolygonRef.current;
      if (!lasso.length) {
        rememberAi();
        aiCurrentPolygonRef.current = [{ x, y }];
      } else if (lasso.length >= 3 && Math.hypot(x - lasso[0].x, y - lasso[0].y) < LASSO_REACH * scaleRef.current) {
        aiCurrentPolygonRef.current = [];
        const frame = boundsOf({ type: "polygon", points: lasso });
        startAiFrom(frame.x, frame.y, frame.x + frame.width, frame.y + frame.height);
      } else {
        aiCurrentPolygonRef.current = [...lasso, { x, y }];
      }
    } else {
      // Clicking inside the selection takes that part out again.
      const inside = aiSubTool === 'fg' && mask && isInside(x, y, mask);
      addAiPoint(x, y, inside ? 'bg' : aiSubTool);
    }
    requestDraw();
  };

  const handlePointerDown = (e) => {
    if (!e.isPrimary || !canvasRef.current) return;
    e.preventDefault();
    document.activeElement?.blur?.(); // or shortcuts would go to the field or button used last
    // Keeps a drag going when the pointer leaves the photo.
    canvasRef.current.setPointerCapture(e.pointerId);
    if (e.button === 1 || (e.button === 0 && spaceRef.current)) {
      panRef.current = { x: e.clientX, y: e.clientY };
      showCursor("grabbing");
      return;
    }
    // Labels drawn before the stored ones arrive would be wiped by them.
    if (e.button !== 0 || e.ctrlKey || annotationType !== 'detection' || isImageLoadingRef.current) return;
    const point = pointAt(e);
    if (!point) return;
    const { x, y, beside } = point;
    const scale = scaleRef.current;

    if (activeTool === 'box') {
      draftRef.current = { startX: x, startY: y, x, y };
      return;
    }
    if (activeTool === 'select') {
      // The handles of the selected label come first, also where others cover them.
      const labels = boxesRef.current;
      let index = labels[selectedBoxIndex] ? selectedBoxIndex : -1;
      let grip = index >= 0 ? gripAt(labels[index], x, y) : null;
      if (!grip || (!grip.handle && grip.corner < 0)) {
        index = beside ? -1 : labelAt(labels, x, y, 4 * scale);
        grip = { handle: null, corner: -1 };
      }
      setSelectedBoxIndex(index);
      if (index >= 0) dragRef.current = { index, x, y, ...grip, label: labels[index], before: labels, moved: false };
      return;
    }
    if (beside) return;

    if (activeTool === 'eraser') {
      const index = labelAt(boxesRef.current, x, y, 4 * scale);
      if (index >= 0) handleDeleteBox(index);
    } else if (activeTool === 'ai') {
      pressWithAi(x, y);
    } else if (activeTool === 'joint') {
      addLabel({ type: 'joint', x, y, width: 10, height: 10, class_id: selectedClass, class_name: dataset.classes[selectedClass] });
    } else if (activeTool === 'polygon') {
      const points = currentPointsRef.current;
      if (points.length > 2 && Math.hypot(x - points[0].x, y - points[0].y) < LASSO_REACH * scale) return finishPolygon();
      const last = points[points.length - 1];
      // The second press of a double click is not another point.
      if (!last || Math.hypot(x - last.x, y - last.y) > 3 * scale) currentPointsRef.current = [...points, { x, y }];
      requestDraw();
    }
  };

  const dragLabel = ({ x, y, width, height }) => {
    const drag = dragRef.current;
    const dx = x - drag.x, dy = y - drag.y;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 2 * scaleRef.current) return; // a click, not a drag
      drag.moved = true;
      setBoxHistory(prev => [...prev, drag.before]);
      setUndone([]);
    }
    const next = drag.corner >= 0 ? moveCorner(drag.label, drag.corner, x, y)
      : drag.handle ? resizeBox(drag.label, drag.handle, dx, dy, width, height)
        : moveLabel(drag.label, dx, dy, width, height);
    showLabels(boxesRef.current.map((label, i) => i === drag.index ? next : label));
  };

  const handlePointerMove = (e) => {
    if (!e.isPrimary) return;
    overPhotoRef.current = true;
    if (panRef.current) {
      const dx = e.clientX - panRef.current.x, dy = e.clientY - panRef.current.y;
      panRef.current = { x: e.clientX, y: e.clientY };
      setView(now => panBy(now, dx, dy, sizeOf(canvasRef.current)));
      return;
    }
    if (spaceRef.current) return showCursor("grab");
    const point = pointAt(e);
    if (!point || annotationType !== 'detection') return showCursor("default");
    const { x, y } = point;
    cursorPosRef.current = { x, y };

    if (activeTool === 'select') {
      if (dragRef.current) return dragLabel(point);
      const selected = boxesRef.current[selectedBoxIndex];
      const grip = selected && gripAt(selected, x, y);
      const under = point.beside ? -1 : labelAt(boxesRef.current, x, y, 4 * scaleRef.current);
      showCursor(grip?.handle ? `${grip.handle}-resize` : grip?.corner >= 0 ? "grab" : under >= 0 ? "move" : "default");
      if (under !== hoveredBoxIndex) setHoveredBoxIndex(under);
      return;
    }
    let cursor = "crosshair";
    if (draftRef.current) {
      draftRef.current = { ...draftRef.current, x, y };
    } else if (activeTool === 'ai') {
      const mask = aiMaskPolygonRef.current;
      if (aiDragVertexIdxRef.current >= 0 && mask) {
        cursor = "grabbing";
        aiMaskPolygonRef.current = mask.map((corner, i) => i === aiDragVertexIdxRef.current ? { x, y } : corner);
      } else if (aiBoxStartRef.current) {
        const start = aiBoxStartRef.current;
        aiCurrentBoxRef.current = {
          x1: Math.min(start.x, x), y1: Math.min(start.y, y), x2: Math.max(start.x, x), y2: Math.max(start.y, y),
        };
      } else if (mask && (aiSubTool === 'fg' || aiSubTool === 'bg')) {
        if (cornerAt(mask, x, y, 6 * scaleRef.current) >= 0) cursor = "grab";
        aiHoverInsideMaskRef.current = isInside(x, y, mask);
      }
    }
    showCursor(cursor);
    requestDraw();
  };

  const handlePointerUp = (e) => {
    if (!e.isPrimary) return;
    if (panRef.current) {
      panRef.current = null;
      showCursor(spaceRef.current ? "grab" : "default");
      return;
    }
    dragRef.current = null;
    aiDragVertexIdxRef.current = -1;

    if (aiBoxStartRef.current) {
      const frame = aiCurrentBoxRef.current;
      aiBoxStartRef.current = aiCurrentBoxRef.current = null;
      startAiFrom(frame?.x1 || 0, frame?.y1 || 0, frame?.x2 || 0, frame?.y2 || 0);
      return;
    }
    if (!draftRef.current) return;
    const { startX, startY } = draftRef.current;
    draftRef.current = null;
    const point = pointAt(e);
    if (point) {
      // Shorter than this on the screen is a click that slipped. Any other size
      // is allowed, because small objects need labels too.
      const slip = 4 * scaleRef.current;
      const width = Math.abs(point.x - startX), height = Math.abs(point.y - startY);
      const drawn = width >= slip && height >= slip && fitBox({
        type: 'box', x: Math.min(startX, point.x), y: Math.min(startY, point.y), width, height,
        class_id: selectedClass, class_name: dataset.classes[selectedClass],
      }, point.width, point.height);
      if (drawn) addLabel(drawn);
    }
    requestDraw();
  };

  /** The system took the pointer away, for example for a gesture: nothing was finished. */
  const handlePointerCancel = () => {
    panRef.current = dragRef.current = draftRef.current = null;
    aiBoxStartRef.current = aiCurrentBoxRef.current = null;
    aiDragVertexIdxRef.current = -1;
    requestDraw();
  };

  const handlePointerLeave = () => {
    overPhotoRef.current = false;
    cursorPosRef.current = null;
    aiHoverInsideMaskRef.current = false;
    setHoveredBoxIndex(-1);
    requestDraw();
  };

  const handleContextMenu = (e) => {
    e.preventDefault();
    const point = activeTool === 'ai' && annotationType === 'detection' && !isImageLoadingRef.current && pointAt(e);
    if (point && !point.beside) addAiPoint(point.x, point.y, 'bg');
  };

  const drawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const img = imageRef.current;
    const place = placeOn(canvas, img, viewRef.current);
    if (!place) return;

    // The canvas is as large as the stage, in the pixels of the screen, so
    // lines and text stay sharp however far in the photo is zoomed.
    const density = window.devicePixelRatio || 1;
    const { width, height } = sizeOf(canvas);
    const wide = Math.round(width * density), high = Math.round(height * density);
    if (canvas.width !== wide || canvas.height !== high) {
      canvas.width = wide;
      canvas.height = high;
    }
    const ctx = canvas.getContext('2d');
    // Everything below is drawn in pixels of the photo; `scale` of them are one pixel of the screen.
    const scale = scaleRef.current = 1 / place.size;
    const photo = { width: img.naturalWidth, height: img.naturalHeight };

    try {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, wide, high);
      ctx.setTransform(density * place.size, 0, 0, density * place.size, density * place.left, density * place.top);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, photo.width, photo.height);
      const { brightness, contrast } = displayRef.current;
      ctx.save();
      try {
        if (brightness !== 100 || contrast !== 100) {
          ctx.filter = "brightness(" + brightness + "%) contrast(" + contrast + "%)";
        }
        // Up close, show the real pixels instead of a blur.
        ctx.imageSmoothingEnabled = place.size < 4;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, 0, 0, photo.width, photo.height);
      } finally {
        ctx.restore();
      }

      // Read render-sync refs so drawCanvas never has stale state in its closure
      const activeTool = activeToolRef.current;
      const selectedBoxIndex = selectedBoxIndexRef.current;
      const hoveredBoxIndex = hoveredBoxIndexRef.current;
      const selectedClass = selectedClassRef.current;

      const drawLabel = (box, index) => {
        const color = colorOfClass(box.class_id);
        const isSelected = index === selectedBoxIndex;
        const isHovered = index === hoveredBoxIndex;

        // Light enough to see the object, and lightest where its edges are being set.
        ctx.fillStyle = color.fill.replace('0.35', isSelected ? '0.08' : isHovered ? '0.32' : '0.18');
        const outline = () => {
          if (isSelected) {
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 4 * scale;
            ctx.stroke();
          }
          ctx.strokeStyle = color.stroke;
          ctx.lineWidth = (isHovered && !isSelected ? 3 : 2) * scale;
          if (isSuggestion(box)) ctx.setLineDash([6 * scale, 4 * scale]);
          ctx.stroke();
          ctx.setLineDash([]);
        };

        ctx.beginPath();
        if (box.type === 'joint') {
          ctx.arc(box.x, box.y, (isSelected ? 6 : 4) * scale, 0, Math.PI * 2);
        } else if (isBox(box)) {
          ctx.rect(box.x, box.y, box.width, box.height);
        } else {
          (box.points || []).forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
          if (box.type === 'polygon') ctx.closePath();
        }
        if (box.type !== 'line') ctx.fill();
        outline();
      };

      const drawName = (box) => {
        const color = colorOfClass(box.class_id);
        const frame = boundsOf(box);
        const sure = isSuggestion(box) && box.confidence != null ? ` ${Math.round(box.confidence * 100)}%` : "";
        const labelText = (box.text ? `${box.class_name}: ${box.text}` : `${box.class_name}`) + sure;
        ctx.font = `500 ${13 * scale}px Geist, system-ui, sans-serif`;
        const labelWidth = ctx.measureText(labelText).width + 12 * scale;
        const labelHeight = 22 * scale;
        const lx = Math.max(0, Math.min(frame.x, photo.width - labelWidth));
        // If too close to the top, inside the box instead of above it.
        const ly = frame.y < labelHeight ? frame.y : frame.y - labelHeight;
        ctx.fillStyle = color.stroke;
        ctx.fillRect(lx, ly, labelWidth, labelHeight);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(labelText, lx + 6 * scale, ly + labelHeight - 6 * scale);
      };

      // What can be dragged to change the shape.
      const drawGrips = (box) => {
        const grips = isBox(box)
          ? [0, 0.5, 1].flatMap(v => [0, 0.5, 1].map(h => [h, v]))
            .filter(([h, v]) => (h !== 0.5 || box.width > 48 * scale) && (v !== 0.5 || box.height > 48 * scale) && (h !== 0.5 || v !== 0.5))
            .map(([h, v]) => ({ x: box.x + h * box.width, y: box.y + v * box.height }))
          : spacedOut(box.points || [], 10 * scale);
        const size = (isBox(box) ? 8 : 6) * scale;
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = colorOfClass(box.class_id).stroke;
        ctx.lineWidth = 1.5 * scale;
        grips.forEach(({ x, y }) => {
          ctx.fillRect(x - size / 2, y - size / 2, size, size);
          ctx.strokeRect(x - size / 2, y - size / 2, size, size);
        });
      };

      // Names go over all shapes, and the selected label over everything.
      if (!hiddenRef.current) {
        const labels = boxesRef.current;
        const selected = labels[selectedBoxIndex];
        labels.forEach((box, index) => { if (box !== selected) drawLabel(box, index); });
        labels.forEach(box => { if (box !== selected) drawName(box); });
        if (selected) {
          drawLabel(selected, selectedBoxIndex);
          drawName(selected);
          if (activeTool === 'select') drawGrips(selected);
        }
      }

      // Draw current polygon being drawn (read ref so paint matches clicks before React re-renders)
      const livePoly = currentPointsRef.current;
      if (activeTool === 'polygon' && livePoly.length > 0) {
        const color = colorOfClass(selectedClass);
        ctx.strokeStyle = color.stroke;
        ctx.lineWidth = 2 * scale;
        ctx.fillStyle = color.fill;
        ctx.beginPath();
        ctx.moveTo(livePoly[0].x, livePoly[0].y);
        for (let i = 1; i < livePoly.length; i++) {
          ctx.lineTo(livePoly[i].x, livePoly[i].y);
        }
        
        // draw to cursor
        const closeSnapDist = LASSO_REACH * scale;
        if (cursorPosRef.current) {
          ctx.lineTo(cursorPosRef.current.x, cursorPosRef.current.y);
          // Auto-preview closing line if close enough to start
          const firstPoint = livePoly[0];
          if (livePoly.length > 2) {
            const dist = Math.sqrt((cursorPosRef.current.x - firstPoint.x) ** 2 + (cursorPosRef.current.y - firstPoint.y) ** 2);
            if (dist < closeSnapDist) {
               ctx.lineTo(firstPoint.x, firstPoint.y);
               ctx.fillStyle = 'rgba(16, 185, 129, 0.4)'; // Turn green when closing
            }
          }
        }
        
        ctx.fill();
        ctx.stroke();

        livePoly.forEach((p, idx) => {
          ctx.beginPath();
          if (idx === 0) {
            ctx.arc(p.x, p.y, 3.5 * scale, 0, Math.PI * 2);
            ctx.fillStyle = '#10b981';
            ctx.fill();
            ctx.lineWidth = 1 * scale;
            ctx.strokeStyle = '#ffffff';
            ctx.stroke();
          } else {
            ctx.beginPath();
            ctx.arc(p.x, p.y, 2.5 * scale, 0, Math.PI * 2);
            ctx.fillStyle = '#ef4444';
            ctx.fill();
            ctx.lineWidth = 0.75 * scale;
            ctx.strokeStyle = '#000000';
            ctx.stroke();
          }
        });
      }

      if (activeTool === 'ai') {
        const roughBox = aiCurrentBoxRef.current || aiRoughBoxRef.current;
        const polygonPts = aiCurrentPolygonRef.current;
        const maskPolygon = aiMaskPolygonRef.current;
        const aiPts = aiPointsRef.current;

        if (polygonPts && polygonPts.length > 0) {
          ctx.save();
          ctx.strokeStyle = '#f97316';
          ctx.lineWidth = 1.5 * scale;
          ctx.setLineDash([5 * scale, 4 * scale]);
          ctx.beginPath();
          ctx.moveTo(polygonPts[0].x, polygonPts[0].y);
          for (let i = 1; i < polygonPts.length; i++) {
            ctx.lineTo(polygonPts[i].x, polygonPts[i].y);
          }
          if (cursorPosRef.current) {
            ctx.lineTo(cursorPosRef.current.x, cursorPosRef.current.y);
            if (polygonPts.length >= 3 && Math.hypot(cursorPosRef.current.x - polygonPts[0].x, cursorPosRef.current.y - polygonPts[0].y) < LASSO_REACH * scale) {
              ctx.lineTo(polygonPts[0].x, polygonPts[0].y);
            }
          }
          ctx.stroke();
          ctx.setLineDash([]);
          
          polygonPts.forEach((p, idx) => {
            ctx.beginPath();
            if (idx === 0) {
              ctx.arc(p.x, p.y, 3.5 * scale, 0, Math.PI * 2);
              ctx.fillStyle = '#f97316';
              ctx.fill();
            } else {
              ctx.arc(p.x, p.y, 2.5 * scale, 0, Math.PI * 2);
              ctx.fillStyle = '#f97316';
              ctx.fill();
            }
          });
          ctx.restore();
        }

        if (roughBox) {
          ctx.save();
          ctx.strokeStyle = '#f97316';
          ctx.lineWidth = 1.5 * scale;
          ctx.setLineDash([5 * scale, 4 * scale]);
          ctx.strokeRect(roughBox.x1, roughBox.y1, roughBox.x2 - roughBox.x1, roughBox.y2 - roughBox.y1);
          ctx.fillStyle = 'rgba(249, 115, 22, 0.06)';
          ctx.fillRect(roughBox.x1, roughBox.y1, roughBox.x2 - roughBox.x1, roughBox.y2 - roughBox.y1);
          ctx.setLineDash([]);
          ctx.restore();
        }

        if (maskPolygon && maskPolygon.length >= 3) {
          ctx.save();
          const hoverInside = aiHoverInsideMaskRef.current;
          const viewMode = aiViewModeRef.current;

          if (viewMode === 'box') {
            // Draw bounding box of the mask polygon
            const minX = Math.min(...maskPolygon.map(p => p.x));
            const maxX = Math.max(...maskPolygon.map(p => p.x));
            const minY = Math.min(...maskPolygon.map(p => p.y));
            const maxY = Math.max(...maskPolygon.map(p => p.y));
            ctx.strokeStyle = '#8fb0ff';
            ctx.lineWidth = 2 * scale;
            ctx.fillStyle = 'rgba(143, 176, 255, 0.15)';
            ctx.fillRect(minX, minY, maxX - minX, maxY - minY);
            ctx.strokeRect(minX, minY, maxX - minX, maxY - minY);
          } else {
            ctx.strokeStyle = hoverInside ? '#f87171' : '#8fb0ff';
            ctx.lineWidth = (hoverInside ? 2.5 : 2) * scale;
            ctx.fillStyle = hoverInside ? 'rgba(239, 68, 68, 0.25)' : 'rgba(143, 176, 255, 0.35)';
            ctx.beginPath();
            ctx.moveTo(maskPolygon[0].x, maskPolygon[0].y);
            for (let i = 1; i < maskPolygon.length; i++) ctx.lineTo(maskPolygon[i].x, maskPolygon[i].y);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
          }

          // Vertex handles for drag editing
          const dragIdx = aiDragVertexIdxRef.current;
          const shown = spacedOut(maskPolygon, 10 * scale);
          for (let vi = 0; vi < maskPolygon.length; vi++) {
            const vp = maskPolygon[vi];
            if (!shown.includes(vp) && dragIdx !== vi) continue;

            ctx.beginPath();
            ctx.arc(vp.x, vp.y, (dragIdx === vi ? 4 : 2) * scale, 0, Math.PI * 2);
            ctx.fillStyle = dragIdx === vi ? '#f97316' : '#8fb0ff';
            ctx.fill();
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1 * scale;
            ctx.stroke();
          }

          ctx.restore();
        }

        aiPts.forEach(pt => {
          ctx.save();
          const isFg = pt.type === 'fg';
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 4 * scale, 0, Math.PI * 2);
          ctx.fillStyle = isFg ? 'rgba(16, 185, 129, 0.9)' : 'rgba(239, 68, 68, 0.9)';
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1 * scale;
          ctx.stroke();
          ctx.fillStyle = '#ffffff';
          const dotFs = Math.round(7 * scale);
          ctx.font = `bold ${dotFs}px sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(isFg ? '+' : '−', pt.x, pt.y);
          ctx.restore();
        });
      }

      if (activeTool === 'box') {
        const draft = draftRef.current;
        const cursor = cursorPosRef.current;
        if (draft) {
          ctx.strokeStyle = colorOfClass(selectedClass).stroke;
          ctx.lineWidth = 2 * scale;
          ctx.strokeRect(draft.startX, draft.startY, draft.x - draft.startX, draft.y - draft.startY);
        } else if (cursor) {
          // Guides across the photo, to line up the first corner with the object.
          for (const [color, line] of [['rgba(0, 0, 0, 0.45)', 3], ['rgba(255, 255, 255, 0.9)', 1]]) {
            ctx.strokeStyle = color;
            ctx.lineWidth = line * scale;
            ctx.beginPath();
            ctx.moveTo(cursor.x, 0);
            ctx.lineTo(cursor.x, photo.height);
            ctx.moveTo(0, cursor.y);
            ctx.lineTo(photo.width, cursor.y);
            ctx.stroke();
          }
        }
      }
    } catch (error) {
      console.error("Error drawing canvas:", error);
    }
  }, []);

  const requestDraw = useCallback(() => {
    if (animFrameRef.current) return;
    animFrameRef.current = requestAnimationFrame(() => {
      animFrameRef.current = null;
      drawCanvas();
    });
  }, [drawCanvas]);

  useEffect(() => {
    requestDraw();
  }, [requestDraw, boxes, activeTool, hoveredBoxIndex, selectedBoxIndex, selectedClass, currentImageIndex, display, view, hidden, aiViewMode]);

  // The stage: scroll or pinch to zoom, and draw again when its size changes.
  useEffect(() => {
    if (!stage) return;
    const zoomWithWheel = (e) => {
      e.preventDefault();
      const rect = stage.getBoundingClientRect();
      // Limited, so one very large step cannot jump from the whole photo to a few pixels.
      const turned = Math.max(-500, Math.min(500, e.deltaY * (e.deltaMode === 1 ? 16 : 1)));
      const at = { x: e.clientX - rect.left - rect.width / 2, y: e.clientY - rect.top - rect.height / 2 };
      // A pinch arrives as a scroll with Ctrl held and much smaller steps.
      setView(now => zoomAt(now, Math.exp(-turned * (e.ctrlKey ? 0.01 : 0.0025)), at, sizeOf(stage)));
    };
    const resized = new ResizeObserver(requestDraw);
    resized.observe(stage);
    stage.addEventListener("wheel", zoomWithWheel, { passive: false });
    return () => {
      resized.disconnect();
      stage.removeEventListener("wheel", zoomWithWheel);
    };
  }, [stage, requestDraw]);

  // Auto-save useEffect moved below handleSaveAnnotations to prevent ReferenceError (TDZ)

  const handleSaveAnnotations = useCallback(async (statusOverride = null) => {
    if (!images[currentImageIndex] || !dataset || !token) return false;

    // CRITICAL: If the image annotations are still loading from the API,
    // never auto-save since it would overwrite the DB with our temporary empty state!
    while (saving.current) await saving.current;
    if (isImageLoadingRef.current || openImageRef.current !== images[currentImageIndex].id) return false;
    retryStatus.current = statusOverride;
    setSaveStatus("saving");

    const naturalWidth = imageRef.current?.naturalWidth || 0;
    const naturalHeight = imageRef.current?.naturalHeight || 0;

    // Safety check: Don't save if dimensions are invalid (prevent div by zero in backend)
    if (naturalWidth === 0 || naturalHeight === 0) {
      console.warn("Cannot save annotations: Image dimensions not available");
      setSaveStatus("error");
      return false;
    }

    const img = images[currentImageIndex];

    const allBoxes = boxesRef.current;
    const fitted = labelsToSave(allBoxes, annotationType, naturalWidth, naturalHeight);
    if (fitted.length !== allBoxes.length || fitted.some((box, i) => box !== allBoxes[i])) {
      boxesRef.current = fitted;
      setBoxes(fitted);
    }

    // Determine status: if override provided use it, otherwise keep current status unless it was 'predicted'/'unlabeled' then promote to 'annotated'
    const status = statusRef.current;
    let newStatus = statusOverride || status;
    const currentBoxesToSave = boxesRef.current;

    if (!statusOverride) {
      if (currentBoxesToSave.length > 0 && (status === 'unlabeled' || status === 'predicted')) {
        newStatus = 'annotated';
      } else if (currentBoxesToSave.length === 0) {
        // Approving an image with nothing on it says so on purpose. Saving it again keeps that.
        const approvedEmpty = status === 'reviewed' &&
          annotationSignature(currentBoxesToSave, status, selectedSplit, annotationType) === savedSnapshotRef.current;
        if (!approvedEmpty) newStatus = 'unlabeled';
      }
    }

    const send = async () => {
      try {
        const response = await fetch(API_ENDPOINTS.ANNOTATIONS.SAVE, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${token}`
          },
          body: JSON.stringify({
            dataset_id: datasetId,
            image_id: img.id,
            image_name: img.filename,
            width: naturalWidth || 0,
            height: naturalHeight || 0,
            boxes: currentBoxesToSave,
            split: selectedSplit || null,
            status: newStatus,
            annotation_type: annotationType
          })
        });

        if (response.ok) {
          savedSnapshotRef.current = annotationSignature(currentBoxesToSave, newStatus, selectedSplit, annotationType);
          retryStatus.current = null;
          setSaveStatus('saved');
          statusRef.current = newStatus;
          setReviewStatus(newStatus);
          // Update the status of the current image in the images array
          setImages(prevImages => prevImages.map((image, idx) =>
            idx === currentImageIndex ? { ...image, status: newStatus, split: selectedSplit } : image
          ));
          const result = await response.json();
          if (result.progress) setStats(result.progress);
          else void fetchStats();
          return true;
        } else {
          setSaveStatus('error');
          return false;
        }
      } catch (error) {
        setSaveStatus('error');
        return false;
      } finally {
        saving.current = null;
      }
    };
    saving.current = send();
    return saving.current;
  }, [datasetId, images, currentImageIndex, dataset, token, selectedSplit, annotationType, fetchStats]);

  // ── Propagate current annotations to all images in the dataset ──────────────
  const handlePropagateToAll = useCallback(async () => {
    if (!dataset || !token || !images[currentImageIndex]) return;
    const naturalWidth = imageRef.current?.naturalWidth || 0;
    const naturalHeight = imageRef.current?.naturalHeight || 0;
    if (naturalWidth === 0 || naturalHeight === 0) {
      toast.error('Image dimensions not available. Please wait for the image to load.');
      return;
    }
    const currentBoxes = boxesRef.current;
    if (currentBoxes.length === 0) {
      toast.error('No annotations to propagate. Draw at least one box first.');
      return;
    }

    setIsPropagating(true);
    const toastId = toast.loading('Applying annotations to all images...');
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 120000); // 2 minute timeout

      const response = await fetch(API_ENDPOINTS.ANNOTATIONS.PROPAGATE_TO_ALL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({
          dataset_id: datasetId,
          source_image_id: images[currentImageIndex].id,
          source_width: naturalWidth,
          source_height: naturalHeight,
          boxes: currentBoxes,
          mode: propagateMode,
          annotation_type: annotationType,
        }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);
      toast.dismiss(toastId);
      if (response.ok) {
        const data = await response.json();
        toast.success(
          `✅ Applied to ${data.applied} image${data.applied !== 1 ? 's' : ''}` +
          (data.skipped > 0 ? ` (${data.skipped} already labeled and skipped)` : '')
        );
        setShowPropagateModal(false);
        await fetchDataset();
        await fetchStats();
      } else {
        const err = await response.json().catch(() => ({}));
        toast.error(`Failed: ${err.detail || response.statusText}`);
      }
    } catch (e) {
      toast.dismiss(toastId);
      if (e.name === 'AbortError') {
        toast.error('Request timed out. Please try again.');
      } else {
        toast.error(`Error: ${e.message}`);
      }
    } finally {
      setIsPropagating(false);
    }
  }, [dataset, token, images, currentImageIndex, datasetId, propagateMode, annotationType, fetchDataset, fetchStats]);

  // Auto-save when the annotations actually differ from what was last saved.
  //
  useEffect(() => {
    if (isImageLoadingRef.current || saveStatus === "error") return;
    if (!datasetId || !images[currentImageIndex]) return;
    if (annotationSignature(boxes, reviewStatus, selectedSplit, annotationType) === savedSnapshotRef.current) return;

    const timeoutId = setTimeout(() => {
      handleSaveAnnotations();
    }, 1000); // 1s debounce

    return () => clearTimeout(timeoutId);
  }, [boxes, reviewStatus, selectedSplit, annotationType, saveStatus, datasetId, images, currentImageIndex, handleSaveAnnotations]);

  const readyToLeave = async () => {
    // While the stored labels are on their way, there is nothing here to lose.
    if (loadFailed || !images.length || isImageLoadingRef.current) return true;
    while (saving.current) await saving.current;
    if (saveStatus !== "error") {
      if (annotationSignature(boxesRef.current, statusRef.current, selectedSplit, annotationType) === savedSnapshotRef.current) return true;
      const sent = boxesRef.current;
      if (await handleSaveAnnotations()) return sent === boxesRef.current;
    }
    showToast("The last change is not saved yet. Retry saving first.", "error");
    return false;
  };

  /** The image before (-1) or after (1) this one in the list, also when this one has left the list. */
  const neighbour = (step) => {
    if (currentFilteredIndex >= 0) return filteredImages[currentFilteredIndex + step]?.originalIndex;
    const others = filteredImages.map(img => img.originalIndex);
    return step > 0 ? others.find(index => index > currentImageIndex) : others.findLast(index => index < currentImageIndex);
  };

  const handleNavigation = async (step) => {
    const target = neighbour(step);
    if (target !== undefined && await readyToLeave()) setCurrentImageIndex(target);
  };

  const showLabels = (labels) => {
    boxesRef.current = labels;
    setBoxes(labels);
  };

  /** Every change to the labels that can be undone goes through here. */
  const changeLabels = (labels) => {
    const before = boxesRef.current;
    setBoxHistory(prev => [...prev, before]);
    setUndone([]);
    showLabels(labels);
  };

  const undo = () => {
    if (activeTool === 'ai' && aiHistoryRef.current.length > 0) return handleAiUndo();
    if (currentPointsRef.current.length > 0) {
      currentPointsRef.current = currentPointsRef.current.slice(0, -1);
      return requestDraw();
    }
    if (!boxHistory.length) return;
    const now = boxesRef.current;
    setUndone(prev => [...prev, now]);
    showLabels(boxHistory[boxHistory.length - 1]);
    setBoxHistory(prev => prev.slice(0, -1));
    setSelectedBoxIndex(-1);
  };

  const redo = () => {
    if (!undone.length) return;
    const now = boxesRef.current;
    setBoxHistory(prev => [...prev, now]);
    showLabels(undone[undone.length - 1]);
    setUndone(prev => prev.slice(0, -1));
    setSelectedBoxIndex(-1);
  };

  const copyLabels = () => {
    setCopiedBoxes(boxes);
    showToast(`Copied ${boxes.length} label${boxes.length === 1 ? "" : "s"}`);
  };

  const pasteLabels = () => {
    changeLabels([...boxesRef.current, ...copiedBoxes]);
    showToast(`Pasted ${copiedBoxes.length} label${copiedBoxes.length === 1 ? "" : "s"}`);
  };

  /** Forget the shape being drawn. */
  const dropDraft = () => {
    draftRef.current = null;
    currentPointsRef.current = [];
    requestDraw();
  };

  const pickTool = (tool) => {
    setActiveTool(tool);
    dropDraft();
    if (tool !== 'select') setSelectedBoxIndex(-1);
    setHoveredBoxIndex(-1);
  };

  /** Select a label and bring it into view. */
  const chooseLabel = (index) => {
    if (activeTool !== 'select') pickTool('select');
    setSelectedBoxIndex(index);
    const size = sizeOf(canvasRef.current);
    const place = placeOn(canvasRef.current, imageRef.current, viewRef.current);
    if (!place || !boxesRef.current[index]) return;
    const { x, y, width, height } = boundsOf(boxesRef.current[index]);
    const across = place.left + (x + width / 2) * place.size, down = place.top + (y + height / 2) * place.size;
    if (across < 0 || down < 0 || across > size.width || down > size.height) {
      setView(now => panBy(now, size.width / 2 - across, size.height / 2 - down, size));
    }
  };

  const reviewNext = (labels, after) => {
    const next = nextSuggestion(labels, after);
    if (next >= 0) chooseLabel(next);
    else setSelectedBoxIndex(-1);
  };

  const acceptLabel = (index) => {
    if (!isSuggestion(boxesRef.current[index])) return;
    const next = boxesRef.current.map((label, i) => i === index ? checked(label) : label);
    changeLabels(next);
    reviewNext(next, index);
  };

  const acceptAll = () => {
    changeLabels(boxesRef.current.map(checked));
    setSelectedBoxIndex(-1);
  };

  const handleDeleteBox = (index) => {
    const wasSuggestion = isSuggestion(boxesRef.current[index]);
    const next = boxesRef.current.filter((_, i) => i !== index);
    changeLabels(next);
    setHoveredBoxIndex(-1);
    if (wasSuggestion && selectedBoxIndex === index) reviewNext(next, index - 1);
    else if (selectedBoxIndex === index) setSelectedBoxIndex(-1);
    else if (selectedBoxIndex > index) setSelectedBoxIndex(selectedBoxIndex - 1);
  };

  const setClassOf = (index, classId) =>
    changeLabels(boxesRef.current.map((label, i) => i === index ? withClass(label, classId, dataset.classes) : label));

  /** Pick a class to draw with. It also becomes the class of the selected label, or of the whole image. */
  const chooseClass = (classId) => {
    setSelectedClass(classId);
    const name = dataset.classes[classId];
    if (annotationType === 'classification') {
      const others = boxesRef.current.filter(label => label.class_name !== name);
      // The size means nothing here, but the server and the canvas expect one.
      changeLabels(others.length < boxesRef.current.length ? others
        : [...others, { x: 50, y: 50, width: 200, height: 50, class_id: classId, class_name: name }]);
    } else if (boxesRef.current[selectedBoxIndex] && boxesRef.current[selectedBoxIndex].class_id !== classId) {
      setClassOf(selectedBoxIndex, classId);
    }
  };

  const saveNow = async () => {
    if (await handleSaveAnnotations()) showToast("Annotations saved");
    else showToast("Failed to save", "error");
  };

  /** Everything on this image is right: accept what is left, mark it reviewed and go on. */
  const approve = async () => {
    if (isImageLoadingRef.current) return;
    const next = neighbour(1);
    if (boxesRef.current.some(isSuggestion)) acceptAll();
    if (!await handleSaveAnnotations('reviewed')) return showToast("Failed to save", "error");
    if (next !== undefined) setCurrentImageIndex(next);
    else showToast("Approved. That was the last image in this list.");
  };

  // The transcription of what is written in the box (a heat number, say).
  // Boxes with text become training samples in an OCR version.
  const handleBoxTextChange = (index, text) => {
    const next = boxesRef.current.map((b, i) => {
      if (i !== index) return b;
      const { text: _, ...rest } = b;
      return text ? { ...rest, text } : rest;
    });
    // One step to undo for each visit to the field, not one for each letter.
    if (textEditRef.current) showLabels(next);
    else changeLabels(next);
    textEditRef.current = true;
  };

  const handleClearAllBoxes = () => {
    if (boxesRef.current.length === 0) return;
    changeLabels([]);
    setSelectedBoxIndex(-1);
    setHoveredBoxIndex(-1);
    showToast("Cleared all annotations from current image");
  };

  const zoomBy = (factor) => setView(now => zoomAt(now, factor, { x: 0, y: 0 }, sizeOf(canvasRef.current)));

  // Calculate counts for filters
  const counts = useMemo(() => images.reduce((acc, img) => {
    const status = img.status || 'unlabeled';
    acc[status] = (acc[status] || 0) + 1;
    acc.all = (acc.all || 0) + 1;
    return acc;
  }, { all: 0, unlabeled: 0, predicted: 0, annotated: 0, reviewed: 0 }), [images]);

  if (!datasetId || (!dataset && datasetFailed)) {
    return (
      <StatusPage icon={AlertTriangle} title={datasetId ? "Project unavailable" : "Choose a project"}
        href="/dashboard?tab=datasets" label="Open projects"
        action={datasetId && <Button size="lg" onClick={fetchDataset}>Try again</Button>}>
        {datasetId ? "Check your connection or ask the owner to confirm your access." : "Open a project to start labeling its images."}
      </StatusPage>
    );
  }

  if (!dataset) {
    return <p role="status" className="grid min-h-[100dvh] place-items-center text-muted-foreground">Loading dataset…</p>;
  }

  if (!dataset.classes || dataset.classes.length === 0) {
    return (
      <StatusPage icon={AlertTriangle} title="No classes yet" href={`/project/${datasetId}?tab=classes`} label="Add classes">
        This project needs at least one class before you can label its images.
      </StatusPage>
    );
  }

  const currentImage = images[currentImageIndex];

  const trainAssistant = async () => {
    if (!datasetId) return;
    const toastId = toast.loading("Starting a quick training run…");
    try {
      const formData = new FormData();
      // dataset_yaml is handled by backend for existing datasets
      formData.append("dataset_id", datasetId);
      formData.append("model_name", "yolov8n.pt");
      formData.append("epochs", "10"); // Micro training
      formData.append("batch_size", "16");
      formData.append("img_size", "416"); // Smaller for speed
      formData.append("device", "cpu"); // Force CPU if needed or auto

      const res = await fetch(API_ENDPOINTS.TRAINING.START_MICRO, {
        method: "POST",
        headers: { "Authorization": `Bearer ${token}` },
        body: formData // Content-Type header specific for FormData not needed, browser sets it
      });

      if (res.ok) {
        const data = await res.json();
        toast.dismiss(toastId);
        toast.success("Quick training started. Find it under Training.");
      } else {
        throw new Error("Failed to start");
      }
    } catch (e) {
      console.error(e);
      toast.dismiss(toastId);
      toast.error("Could not start quick training");
    }
  };

  const sortByUncertainty = async () => {
    if (!datasetId) return;
    const toastId = toast.loading("Finding the hardest images…");
    try {
      // Fetch sorted images from backend
      const res = await fetch(API_ENDPOINTS.ANNOTATIONS.UNCERTAINTY(datasetId), {
        headers: { "Authorization": `Bearer ${token}` }
      });
      const data = await res.json();

      if (data.success && data.images.length > 0) {
        // Create a map of filename -> uncertainty score
        const uncertaintyMap = new Map(data.images.map(img => [img.filename, img.uncertainty_score]));

        // Sort current images based on the uncertainty map
        // Images not in the map (labeled ones) go to the end
        const sorted = [...images].sort((a, b) => {
          const scoreA = uncertaintyMap.get(a.filename) ?? -1;
          const scoreB = uncertaintyMap.get(b.filename) ?? -1;
          return scoreB - scoreA; // Descending
        });

        if (!await readyToLeave()) {
          toast.dismiss(toastId);
          return;
        }
        setImages(sorted);
        setCurrentImageIndex(0);
        setFilterStatus('unlabeled'); // Switch to unlabeled to see the sorted ones
        toast.dismiss(toastId);
        toast.success(`Hardest images first, from ${data.analyzed_count} analyzed`);
      } else {
        toast.dismiss(toastId);
        toast.info("No unlabeled images to analyze");
      }
    } catch (e) {
      console.error(e);
      toast.dismiss(toastId);
      toast.error("Could not analyze the images");
    }
  };

  const toCheck = boxes.filter(isSuggestion).length;
  const selected = boxes[selectedBoxIndex];
  const group = "border-t px-4 py-5";
  const groupTitle = "mb-2.5 text-sm font-medium";
  const segment = (active) => `min-h-9 flex-1 border-b-2 text-sm font-medium ${active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`;

  return (
    <div className="h-[100dvh] bg-background text-foreground overflow-hidden flex flex-col">
      <header className="z-40 flex min-h-[60px] shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b px-2 py-2 sm:px-4">
        <div className="flex min-w-0 items-center gap-2 sm:gap-4">
          <Button
            onClick={async () => {
              if (!await readyToLeave()) return;
              if (datasetId) router.push(`/project/${datasetId}`);
              else router.push('/dashboard');
            }}
            variant="ghost" size="icon" aria-label="Back to project"
          ><ArrowLeft /></Button>
          <div className="min-w-0">
            <h1 className="max-w-[44vw] truncate text-[17px] font-semibold leading-tight tracking-[-.03em] lg:max-w-xs">{dataset?.name}</h1>
            <p className="text-sm tabular-nums text-muted-foreground">
              {currentFilteredIndex >= 0 && `${currentFilteredIndex + 1} of `}{filteredImages.length}
              {filterStatus !== 'all' && <span className="text-primary"> {filterStatus}</span>}
              {selectedSplit && <span className="hidden capitalize sm:inline"> · {selectedSplit}</span>}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1 sm:gap-2">
          {stats && <span className="mr-3 hidden text-sm tabular-nums text-muted-foreground xl:inline">{stats.annotated_images} of {stats.total_images} labeled</span>}
          {saveStatus === "error" ? (
            <Button variant="destructive" size="sm" onClick={() => handleSaveAnnotations(retryStatus.current)}>Retry save</Button>
          ) : saveStatus && (
            <span role="status" className="px-1 text-sm">{saveStatus === "saving" ? "Saving…" : "Saved"}</span>
          )}
          <AnnotationControls focus={focus} setFocus={setFocus} panel={panel} setPanel={setPanel}
            help={help} setHelp={setHelp} display={display} setDisplay={setDisplay} />
        </div>
      </header>
      <main className="relative flex-1 min-h-0 overflow-hidden">
        {loadFailed && (
          <div role="alert" className="absolute inset-0 z-30 grid place-content-center gap-3 bg-white p-6">
            <p className="mb-3 text-3xl font-semibold tracking-[-.045em]">Could not load annotations</p>
            <Button onClick={() => loadImage(currentImageIndex)}>Retry loading</Button>
            <Button variant="outline" onClick={() => handleNavigation(1)}>Skip image</Button>
          </div>
        )}
        {panel && <button aria-label="Close panel" className="absolute inset-0 z-10 bg-navy/50 lg:hidden" onClick={() => setPanel(null)} />}
        <div className={focus ? "grid grid-rows-1 h-full" : "grid grid-rows-1 h-full lg:grid-cols-[252px_minmax(0,1fr)_288px]"}>
          {/* Tools and classes */}
          <div className={(panel === "tools" ? "block" : "hidden") + (focus ? "" : " lg:block") +
            " absolute inset-y-0 left-0 z-20 w-[min(300px,86vw)] overflow-y-auto border-r bg-muted lg:relative lg:w-auto"}>
            <div className="p-2">
              {TOOLS.map(([id, label, Icon, hint, shortcut]) => (
                <button key={id} type="button" onClick={() => pickTool(id)} aria-pressed={activeTool === id} title={hint}
                  className={`flex min-h-10 w-full items-center gap-3 rounded px-3 text-left text-[15px] [@media(pointer:coarse)]:min-h-11 ${activeTool === id ? "bg-primary font-medium text-white" : "hover:bg-ice hover:text-deep"}`}>
                  <Icon size={17} aria-hidden="true" /><span className="flex-1">{label}</span><kbd className={activeTool === id ? "border-white/40 bg-transparent text-white" : ""}>{shortcut}</kbd>
                </button>
              ))}
            </div>

            {activeTool === 'ai' ? (
              <div className={group + " space-y-5"} key={aiStateVersion}>
                <div>
                  <p className={groupTitle}>Smart select</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {[['fg', 'Include', 'F'], ['bg', 'Exclude', 'B'], ['box', 'Box', 'D'], ['polygon', 'Lasso', 'L']].map(([id, label, key]) => (
                      <button key={id} type="button" onClick={() => pickAiTool(id)} aria-pressed={aiSubTool === id}
                        className={`flex min-h-10 items-center justify-between gap-2 rounded border px-3 text-sm ${aiSubTool === id ? "border-primary bg-white font-medium text-primary" : "border-input hover:border-primary"}`}>
                        {label}<kbd>{key}</kbd>
                      </button>
                    ))}
                  </div>
                </div>
                <p role="status" className="text-sm leading-relaxed text-muted-foreground">
                  {aiProcessing ? "Finding the outline…"
                    : aiMaskPolygonRef.current ? "Ready. Include or exclude areas to refine it, or accept."
                    : aiRoughBoxRef.current ? "Box drawn. Click the object to refine it."
                    : aiSubTool === 'box' ? "Drag around the object."
                    : aiSubTool === 'polygon' ? "Click points around the object, then the first one again."
                    : aiSubTool === 'fg' ? "Click the object. Right-click areas to leave out."
                    : "Click areas to leave out."}
                  {(aiPointsRef.current.length > 0 || aiMetadataRef.current?.confidence != null) && (
                    <span className="mt-1 block tabular-nums">
                      {aiPointsRef.current.filter(p => p.type === 'fg').length} included, {aiPointsRef.current.filter(p => p.type === 'bg').length} excluded
                      {aiMetadataRef.current?.confidence != null && `, ${Math.round(aiMetadataRef.current.confidence * 100)}% confidence`}
                    </span>
                  )}
                </p>
                <div role="group" aria-label="Save the selection as" className="flex border-b">
                  {[['mask', 'Save outline'], ['box', 'Save box']].map(([id, label]) => (
                    <button key={id} type="button" aria-pressed={aiViewMode === id} onClick={() => setAiViewMode(id)} className={segment(aiViewMode === id)}>{label}</button>
                  ))}
                </div>
                <div className="flex gap-1.5">
                  <Button size="sm" className="flex-1" onClick={handleAiAccept} disabled={!aiMaskPolygonRef.current || aiProcessing} title="Accept selection (Enter)">Accept</Button>
                  <Button size="sm" variant="outline" onClick={handleAiUndo} disabled={aiHistoryRef.current.length === 0 || aiProcessing}>Undo</Button>
                  <Button size="sm" variant="outline" onClick={handleAiReset} title="Reset selection (R or Esc)">Reset</Button>
                </div>
              </div>
            ) : activeTool === 'zeroshot' ? (
              <form className={group} onSubmit={e => { e.preventDefault(); handleZeroShot(); }}>
                <label htmlFor="find-prompt" className={groupTitle + " block"}>Find by text</label>
                <Input id="find-prompt" autoFocus maxLength={120} value={zeroShotPrompt} onChange={e => setZeroShotPrompt(e.target.value)} placeholder="Such as red shirt" />
                <Button type="submit" size="sm" className="mt-2 w-full" disabled={isZeroShotLoading}>{isZeroShotLoading ? "Searching…" : "Find objects"}</Button>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">What it finds gets the class with that name, or the class chosen below.</p>
              </form>
            ) : (
              <p className={group + " text-sm leading-relaxed text-muted-foreground"}>
                {activeTool === 'select' && selected ? "Drag a handle to resize it. Choose a class below to change it. Delete removes it." :
                  activeTool === 'polygon' ? "Click around the object. Click the first point to finish." :
                  activeTool === 'box' ? "Drag across an object to draw a box." :
                    activeTool === 'joint' ? "Click to place a keypoint." :
                      activeTool === 'eraser' ? "Click a shape to remove it." :
                        "Click a label to move, resize or change it."}
              </p>
            )}

            <div className={group}>
              <h2 className={groupTitle}>{annotationType === 'classification' ? 'Labels for this image' : 'Classes'}</h2>
              <div className="-mx-2">
                {dataset?.classes?.map((cls, idx) => {
                  const color = colorOfClass(idx);
                  const isAssigned = annotationType === 'classification' && boxes.some(b => b.class_name === cls);
                  const isCurrent = annotationType === 'classification' ? isAssigned : (selected?.class_id ?? selectedClass) === idx;

                  return (
                    <button
                      key={idx}
                      type="button"
                      aria-pressed={isCurrent}
                      onClick={() => chooseClass(idx)}
                      className={`flex min-h-10 w-full items-center gap-3 rounded px-3 text-left text-[15px] [@media(pointer:coarse)]:min-h-11 ${isCurrent ? "bg-ice font-medium text-deep" : "hover:bg-ice"}`}
                    >
                      <span aria-hidden="true" className="h-3 w-3 shrink-0" style={{ backgroundColor: color.stroke }} />
                      <span className="min-w-0 flex-1 truncate">{cls}</span>
                      {idx < 9 && <kbd>{idx + 1}</kbd>}
                    </button>
                  );
                })}
              </div>
              <div role="group" aria-label="What to label" className="mt-4 flex border-b">
                <button type="button" aria-pressed={annotationType === 'detection'} onClick={() => setAnnotationType('detection')} className={segment(annotationType === 'detection')}>Objects</button>
                <button type="button" aria-pressed={annotationType === 'classification'} onClick={() => setAnnotationType('classification')} className={segment(annotationType === 'classification')}>Whole image</button>
              </div>
            </div>

            <div className={group}>
              <h2 className={groupTitle}>Images to show</h2>
              <Select value={filterStatus} onValueChange={setFilterStatus}>
                <SelectTrigger aria-label="Filter images"><SelectValue placeholder="Filter status" /></SelectTrigger>
                <SelectContent>
                  {[['all', 'All images'], ['unlabeled', 'Unlabeled'], ['predicted', 'Predicted'], ['annotated', 'Annotated'], ['reviewed', 'Reviewed']].map(([id, label]) => (
                    <SelectItem key={id} value={id}>{label} <span className="ml-1 tabular-nums opacity-70">{counts[id]}</span></SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button variant="link" size="sm" className="mt-2 h-auto min-h-9 justify-start whitespace-normal px-0 text-left" onClick={sortByUncertainty}>Show hardest images first</Button>
              <Button variant="link" size="sm" className="h-auto min-h-9 justify-start whitespace-normal px-0 text-left" title="Trains YOLOv8n for 10 epochs on this project’s labels" onClick={trainAssistant}>Train a quick helper model</Button>
            </div>
          </div>

          {/* Center - Canvas */}
          <div className="bg-muted relative flex flex-col min-w-0 min-h-0 h-full overflow-hidden">
            <div className="relative flex flex-1 items-center justify-center overflow-hidden">
              {currentImage ? (
                <>
                  <WorkspaceImage ref={imageRef} loading="eager" src={imageUrl} alt="" className="hidden"
                    onLoad={requestDraw} onError={() => showToast("This image could not be shown", "error")} />
                  <canvas
                    ref={attachCanvas}
                    aria-label={`Photo ${currentImage.original_name || currentImage.filename}`}
                    className="absolute inset-0 h-full w-full cursor-crosshair touch-none"
                    onMouseDown={(e) => e.preventDefault()}
                    onDoubleClick={() => activeTool === 'polygon' && finishPolygon()}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={handlePointerCancel}
                    onPointerLeave={handlePointerLeave}
                    onContextMenu={handleContextMenu}
                  />
                </>
              ) : (
                <div className="max-w-md">
                  <p className="mb-6 text-[clamp(32px,4vw,52px)] font-semibold leading-none tracking-[-.055em]">
                    {filterStatus !== 'all' ? `No ${filterStatus} images` : "No images yet"}
                  </p>
                  <Button onClick={() => fileInputRef.current?.click()}>Upload images</Button>
                  <Input ref={fileInputRef} type="file" multiple accept="image/*" onChange={handleUploadImages} className="hidden" />
                </div>
              )}
            </div>

            {/* Bottom Navigation + Thumbnails */}
            {images.length > 0 && (
              <div className="shrink-0 border-t bg-white">
                {/* Thumbnail Strip (Filtered) */}
                <div
                  ref={stripRef}
                  onScroll={handleStripScroll}
                  className="h-16 flex items-center gap-1 px-4 overflow-x-auto custom-scrollbar"
                >
                  {stripWindow.start > 0 && (
                    <div
                      aria-hidden="true"
                      className="flex-shrink-0"
                      style={{ width: stripWindow.start * THUMB_STRIDE - THUMB_GAP }}
                    />
                  )}
                  {filteredImages.slice(stripWindow.start, stripWindow.end).map((img, offset) => {
                    const idx = stripWindow.start + offset;
                    return (
                    <button
                      type="button"
                      key={img.id || `img-${idx}`}
                      aria-label={`${img.original_name || img.filename}, ${img.status || "unlabeled"}`}
                      aria-current={img.originalIndex === currentImageIndex ? "true" : undefined}
                      onClick={async () => {
                        if (!await readyToLeave()) return;
                        const originalIdx = img.originalIndex;
                        setCurrentImageIndex(originalIdx);
                      }}
                      className={`relative h-12 w-12 shrink-0 overflow-hidden rounded ${img.originalIndex === currentImageIndex
                        ? "outline outline-[3px] -outline-offset-[3px] outline-primary"
                        : "opacity-60 hover:opacity-100"}`}
                    >
                      <WorkspaceImage
                        src={API_ENDPOINTS.ANNOTATIONS.GET_THUMBNAIL(datasetId, img.filename, token, 160)}
                        alt=""
                        className="h-full w-full object-cover"
                        loading="lazy"
                      />
                      {img.status && img.status !== 'unlabeled' && (
                        <span className={`absolute bottom-0 right-0 h-2.5 w-2.5 border-l border-t border-white ${
                          { predicted: "bg-amber-500", annotated: "bg-primary", reviewed: "bg-emerald-500" }[img.status] || "bg-muted-foreground"}`} />
                      )}
                    </button>
                    );
                  })}
                  {stripWindow.end < filteredImages.length && (
                    <div
                      aria-hidden="true"
                      className="flex-shrink-0"
                      style={{ width: (filteredImages.length - stripWindow.end) * THUMB_STRIDE - THUMB_GAP }}
                    />
                  )}
                  {filteredImages.length === 0 && (
                    <div className="w-full text-center text-xs text-muted-foreground py-4">
                      No {filterStatus} images.
                    </div>
                  )}
                </div>

                {/* Navigation */}
                <div className="flex min-h-12 items-center justify-between gap-3 border-t px-2">
                  <Button onClick={() => handleNavigation(-1)} disabled={neighbour(-1) === undefined} variant="ghost" size="sm"><ArrowLeft /> Previous</Button>
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="hidden min-w-0 truncate text-sm text-muted-foreground sm:inline">{currentImage?.original_name}</span>
                    {currentImage && <div className="flex shrink-0">
                      {[["Zoom out (-)", ZoomOut, () => zoomBy(1 / 1.5)], ["Zoom in (+)", ZoomIn, () => zoomBy(1.5)], ["Show the whole photo (0)", Maximize, () => setView(FIT)],
                        [hidden ? "Show labels (H)" : "Hide labels (H)", hidden ? EyeOff : Eye, () => setHidden(!hidden)]].map(([label, Icon, action]) => (
                        <Button key={label} variant="ghost" size="icon" aria-label={label} title={label} onClick={action}><Icon /></Button>
                      ))}
                    </div>}
                  </div>
                  <Button onClick={() => handleNavigation(1)} disabled={neighbour(1) === undefined} variant="ghost" size="sm">Next <ArrowRight /></Button>
                </div>
              </div>
            )}
          </div>

          {/* Labels and actions */}
          <div className={(panel === "actions" ? "block" : "hidden") + (focus ? "" : " lg:block") +
            " absolute inset-y-0 right-0 z-20 w-[min(320px,90vw)] overflow-y-auto border-l bg-white lg:relative lg:w-auto"}>
            <div className="space-y-2 p-4">
              <Button size="lg" className="w-full" onClick={approve} title="Everything on this image is right">Approve and next <kbd className="border-white/40 bg-transparent text-white">A</kbd></Button>
              <Button variant="outline" className="w-full" onClick={saveNow}>Save <kbd>S</kbd></Button>
              {reviewStatus === 'reviewed' && <p className="flex items-center gap-2 pt-1 text-sm"><Check size={16} aria-hidden="true" /> Approved</p>}
            </div>

            <div className="border-t px-4 py-5">
              <div className="flex min-h-9 items-center justify-between">
                <h2 className="text-lg font-semibold tracking-[-.03em]">Labels <span className="ml-1 font-normal tabular-nums text-muted-foreground">{boxes.length}</span></h2>
                <div className="-mr-2 flex">
                  <Button variant="ghost" size="icon" onClick={undo} disabled={!boxHistory.length} aria-label="Undo" title="Undo (Ctrl or ⌘ Z)"><Undo2 /></Button>
                  <Button variant="ghost" size="icon" onClick={redo} disabled={!undone.length} aria-label="Redo" title="Redo (Ctrl or ⌘ Shift Z)"><Redo2 /></Button>
                </div>
              </div>
              {toCheck > 0 && (
                <div className="mt-2 flex items-center justify-between gap-2">
                  <p className="text-sm tabular-nums text-muted-foreground">{toCheck} to check</p>
                  <div className="flex gap-1.5">
                    <Button variant="outline" size="sm" onClick={() => reviewNext(boxes, selectedBoxIndex)} title="Next suggestion (N)">Next <kbd>N</kbd></Button>
                    <Button variant="outline" size="sm" onClick={acceptAll}>Accept all</Button>
                  </div>
                </div>
              )}
              {boxes.length > 0 ? (
                <ul className="mt-2 border-t">
                  {boxes.map((box, index) => (
                    <li key={index} onPointerEnter={() => setHoveredBoxIndex(index)} onPointerLeave={() => setHoveredBoxIndex(-1)}
                      className={`-mx-4 flex items-start gap-1.5 border-b px-4 py-2.5 ${selectedBoxIndex === index ? "bg-ice" : ""}`}>
                      <button type="button" onClick={() => chooseLabel(index)} aria-pressed={selectedBoxIndex === index}
                        aria-label={`Select ${box.class_name} label ${index + 1}`} title="Select on the photo" className="-ml-2 grid h-8 w-8 shrink-0 place-items-center">
                        <span aria-hidden="true" className="h-3 w-3" style={{ backgroundColor: colorOfClass(box.class_id).stroke }} />
                      </button>
                      <div className="min-w-0 flex-1">
                        <div className="flex min-h-8 items-center justify-between gap-2">
                          {annotationType === 'classification' ? <span className="truncate text-[15px] font-medium">{box.class_name}</span> : (
                            <select value={box.class_id} aria-label={`Class of label ${index + 1}`} title="Change the class" onFocus={() => setHoveredBoxIndex(index)}
                              onChange={e => { setClassOf(index, Number(e.target.value)); e.target.blur(); }}
                              className="min-w-0 flex-1 cursor-pointer truncate rounded bg-transparent text-[15px] font-medium hover:text-primary">
                              {/* Every class only in the row in use: long lists in many rows are slow. */}
                              {index === hoveredBoxIndex || index === selectedBoxIndex
                                ? dataset.classes.map((name, id) => <option key={id} value={id}>{name}</option>)
                                : <option value={box.class_id}>{box.class_name}</option>}
                            </select>
                          )}
                          <span className="shrink-0 text-[13px] tabular-nums text-muted-foreground">
                            {isSuggestion(box) && box.confidence != null ? `${Math.round(box.confidence * 100)}%` : `${Math.round(box.width)} × ${Math.round(box.height)}`}
                          </span>
                        </div>
                        {isSuggestion(box) ? (
                          <Button variant="link" size="sm" className="h-auto min-h-7 px-0" onClick={() => acceptLabel(index)}><Check /> Accept</Button>
                        ) : (
                          <input
                            type="text"
                            value={box.text || ""}
                            maxLength={64}
                            onFocus={() => { textEditRef.current = false; }}
                            onChange={e => handleBoxTextChange(index, e.target.value)}
                            placeholder="Add text it shows"
                            aria-label={`Text written in ${box.class_name} box`}
                            className="w-full border-b border-transparent bg-transparent py-1 text-sm placeholder:text-muted-foreground hover:border-input focus:border-primary focus:outline-none"
                          />
                        )}
                      </div>
                      <Button onClick={() => handleDeleteBox(index)} variant="ghost" size="icon" aria-label={`${isSuggestion(box) ? "Reject" : "Delete"} ${box.class_name} label ${index + 1}`}
                        className="-mr-2 h-8 w-8 text-muted-foreground hover:text-destructive">{isSuggestion(box) ? <X /> : <Trash2 />}</Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 border-t py-4 text-[15px] leading-relaxed text-muted-foreground">Nothing labeled on this image. Choose a class and draw on the photo.</p>
              )}
              <div className="mt-4 grid grid-cols-2 gap-2">
                <Button variant="outline" size="sm" onClick={copyLabels} disabled={!boxes.length}><Copy /> Copy</Button>
                <Button variant="outline" size="sm" disabled={!copiedBoxes?.length} onClick={pasteLabels}><Clipboard /> Paste</Button>
              </div>
            </div>

            <div className="border-t px-4 py-5">
              <h2 className="mb-2.5 text-sm font-medium" id="split-label">Use this image for</h2>
              <Select value={selectedSplit || "unassigned"} onValueChange={(val) => {
                setSelectedSplit(val === "unassigned" ? null : val);
                showToast(val === "unassigned" ? "Split chosen automatically" : `Assigned to the ${val === "val" ? "validation" : val} split`);
              }}>
                <SelectTrigger aria-labelledby="split-label"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="unassigned">Choose automatically</SelectItem>
                  <SelectItem value="train">Training</SelectItem>
                  <SelectItem value="val">Validation</SelectItem>
                  <SelectItem value="test">Test</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="border-t px-4 py-2">
              {[
                ["Auto-label images", async () => { if (await readyToLeave()) setShowAutoLabel(true); }],
                ["Copy these labels to every image", () => setShowPropagateModal(true), boxes.length === 0],
                ["Generate a version to train on", async () => {
                  if (!datasetId) return;
                  if (!await readyToLeave()) return;
                  router.push(`/project/${datasetId}?tab=generate`);
                }],
              ].map(([label, action, disabled]) => (
                <button key={label} type="button" disabled={disabled} onClick={action}
                  className="group flex min-h-12 w-full items-center justify-between gap-3 border-b text-left text-[15px] hover:text-primary disabled:pointer-events-none disabled:opacity-50">
                  {label}<ArrowRight size={16} aria-hidden="true" className="shrink-0 transition-transform group-hover:translate-x-1" />
                </button>
              ))}
              {boxes.length > 0 && (
                <button type="button" onClick={handleClearAllBoxes} className="min-h-12 w-full text-left text-[15px] text-destructive underline-offset-4 hover:underline">Clear this image</button>
              )}
            </div>
          </div>
        </div>
      </main>
      <AutoLabelModal
        isOpen={showAutoLabel}
        onClose={() => setShowAutoLabel(false)}
        datasetId={datasetId}
        classes={dataset.classes}
        images={images}
        onComplete={async () => {
          fetchStats();
          await fetchDataset({ stay: true });
          loadImage(currentImageIndex); // Reload current image if it was auto-labeled
        }}
      />

      <Dialog open={showPropagateModal} onOpenChange={open => !isPropagating && setShowPropagateModal(open)}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>Copy labels to every image</DialogTitle>
            <DialogDescription>
              Puts the {boxes.length} label{boxes.length !== 1 ? 's' : ''} from this image in the same place on your other images.
              Useful when the camera doesn’t move.
            </DialogDescription>
          </DialogHeader>
          <div className="border-t border-input">
            <Choice selected={propagateMode === 'skip_annotated'} title="Skip labeled images" onClick={() => setPropagateMode('skip_annotated')}>
              Only fills images that are unlabeled or have predicted labels. Your own labels stay as they are.
            </Choice>
            <Choice selected={propagateMode === 'overwrite'} title="Replace labels on every image" onClick={() => setPropagateMode('overwrite')}>
              Permanently replaces the labels on all {images.length - 1} other images. This can’t be undone.
            </Choice>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowPropagateModal(false)} disabled={isPropagating}>Cancel</Button>
            <Button variant={propagateMode === 'overwrite' ? "destructive" : "default"} onClick={handlePropagateToAll} disabled={isPropagating}>
              {isPropagating ? "Copying…" : propagateMode === 'overwrite' ? "Replace labels" : "Copy labels"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function AnnotatePage() {
  return (
    <Suspense fallback={<p role="status" className="grid min-h-[100dvh] place-items-center text-muted-foreground">Loading annotator…</p>}>
      <ProtectedRoute requiredPermission="view_dataset"><AnnotationToolContent /></ProtectedRoute>
    </Suspense>
  );
}
