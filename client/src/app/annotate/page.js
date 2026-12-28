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
  AlertTriangle, ArrowLeft, ArrowRight, Check, Clipboard, Copy, Eraser, GitCommit, Hexagon, Maximize,
  MousePointer2, RotateCcw, Square, TextSearch, Trash2, Wand2, ZoomIn, ZoomOut
} from "lucide-react";
import { Choice } from "@/components/ui/page";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

// --- Real-time annotation validation ---
const BOX_VALIDATION = {
  MIN_SIZE_PX: 10,
  MIN_ASPECT_RATIO: 0.05,  // prevents extreme slivers
  MAX_ASPECT_RATIO: 20.0,
  MIN_RELATIVE_SIZE: 0.001, // box must be >= 0.1% of image area
};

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

function validateBox(box, imageWidth, imageHeight) {
  const errors = [];
  const { x, y, width, height } = box;
  if (imageWidth > 0 && imageHeight > 0) {
    // Clamp coordinates to image boundaries rather than failing
    box.x = Math.max(0, Math.min(x, imageWidth));
    box.y = Math.max(0, Math.min(y, imageHeight));
    box.width = Math.min(width, imageWidth - box.x);
    box.height = Math.min(height, imageHeight - box.y);
    
    const relSize = (box.width * box.height) / (imageWidth * imageHeight);
    if (relSize < BOX_VALIDATION.MIN_RELATIVE_SIZE) {
      errors.push("Box is too small (< 0.1% of image area).");
    }
  }
  if (width < BOX_VALIDATION.MIN_SIZE_PX || height < BOX_VALIDATION.MIN_SIZE_PX) {
    errors.push(`Box is too small (minimum ${BOX_VALIDATION.MIN_SIZE_PX}px per side).`);
  }
  if (width > 0 && height > 0) {
    const ar = width / height;
    if (ar < BOX_VALIDATION.MIN_ASPECT_RATIO || ar > BOX_VALIDATION.MAX_ASPECT_RATIO) {
      errors.push("Extreme proportions, probably an accidental stroke.");
    }
  }
  return errors;
}

// ─────────────────────────────────────────────────────────────────────────────

// Helpers for polygon selection
const ptToSegmentDist = (px, py, vx, vy, wx, wy) => {
  const l2 = (wx - vx) ** 2 + (wy - vy) ** 2;
  if (l2 === 0) return Math.sqrt((px - vx) ** 2 + (py - vy) ** 2);
  let t = ((px - vx) * (wx - vx) + (py - vy) * (wy - vy)) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.sqrt((px - (vx + t * (wx - vx))) ** 2 + (py - (vy + t * (wy - vy))) ** 2);
};

const isPointInPolygon = (px, py, points) => {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const xi = points[i].x, yi = points[i].y;
    const xj = points[j].x, yj = points[j].y;
    const intersect = ((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
};

const isPointNearPolygon = (x, y, points, tolerance = 20) => {
  if (points.length < 2) return false;
  if (isPointInPolygon(x, y, points)) return true;
  for (let i = 0; i < points.length; i++) {
    const p1 = points[i];
    const p2 = points[(i + 1) % points.length];
    if (ptToSegmentDist(x, y, p1.x, p1.y, p2.x, p2.y) <= tolerance) return true;
  }
  return false;
};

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
  const requestNumber = useRef(0);
  const saving = useRef(false);
  const retryStatus = useRef(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [focus, setFocus] = useState(false);
  const [panel, setPanel] = useState(null);
  const [help, setHelp] = useState(false);
  const [display, setDisplay] = useState({ brightness: 100, contrast: 100 });
  const displayRef = useRef(display);
  displayRef.current = display;
  const [boxHistory, setBoxHistory] = useState([]);
  const [selectedClass, setSelectedClass] = useState(0);
  const [isDrawing, setIsDrawing] = useState(false);
  const [startPos, setStartPos] = useState(null);
  const [currentBox, setCurrentBox] = useState(null);
  const [selectedSplit, setSelectedSplit] = useState(null);
  const [stats, setStats] = useState(null);
  const [zoom, setZoom] = useState(1);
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
  const [currentPoints, setCurrentPoints] = useState([]);
  const [hoveredBoxIndex, setHoveredBoxIndex] = useState(-1);
  const [selectedBoxIndex, setSelectedBoxIndex] = useState(-1);
  const [dragOffset, setDragOffset] = useState(null);
  const cursorPosRef = useRef(null);  // ref, not state, to avoid re-renders on every mouse move
  const scaleRef = useRef(1);          // cached canvas-to-display scale, updated by ResizeObserver
  const animFrameRef = useRef(null);   // rAF handle for throttling mouse-move redraws
  const currentPointsRef = useRef([]); // sync with polygon clicks — state updates async; 2nd click used to see stale []

  const [aiSubTool, setAiSubTool] = useState('polygon'); // 'box' | 'polygon' | 'fg' | 'bg'
  const [aiProcessing, setAiProcessing] = useState(false);
  const [aiStateVersion, setAiStateVersion] = useState(0);

  const aiRoughBoxRef = useRef(null);       // {x1,y1,x2,y2} confirmed rough box in image px
  const aiBoxStartRef = useRef(null);       // drag start point {x,y}
  const aiCurrentBoxRef = useRef(null);     // live box while mouse is dragged
  const aiIsDrawingBoxRef = useRef(false);  // true while dragging rough box
  const aiIsDrawingPolygonRef = useRef(false);
  const aiCurrentPolygonRef = useRef([]);     // live polygon points
  const aiPointsRef = useRef([]);           // [{x,y,type:'fg'|'bg'}] in image px
  const aiMaskPolygonRef = useRef(null);    // [{x,y}] contour from server
  const aiHistoryRef = useRef([]);          // undo stack: [{roughBox, points, maskPolygon}]
  const aiRequestIdRef = useRef(0);         // incremented per request to ignore stale responses
  const aiMetadataRef = useRef(null);       // {algo_version, area, etc} from last server response
  const aiHoverInsideMaskRef = useRef(false); // true when cursor is inside the current mask polygon
  const [aiViewMode, setAiViewMode] = useState('mask'); // 'mask' | 'polygon' | 'box'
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
  const imageRef = useRef(null);
  const fileInputRef = useRef(null);
  const containerRef = useRef(null);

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
      setZoom(1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentImageIndex, images[currentImageIndex]?.id]);

  useEffect(() => {
    const handleResize = () => {
      const timeoutId = setTimeout(() => {
        if (canvasRef.current && imageRef.current?.complete) drawCanvas();
      }, 100);
      return () => clearTimeout(timeoutId);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxes, currentBox, isDrawing, currentPoints, activeTool, hoveredBoxIndex, selectedBoxIndex]);

  // Keyboard shortcuts.
  //
  // Defined per render and reached through a ref, so the listener always runs
  // the current closure. It used to be built inside an effect whose dependency
  // array listed six of the twelve values the handler reads, behind an
  // eslint-disable — `activeTool` among the missing ones, so switching tool and
  // then pressing Escape or Enter could act on the tool you had before.
  // Frequent `boxes` changes rebuilt the handler often enough to hide it most
  // of the time, which is the worst version of that bug to own.
  const handleKeyDown = (e) => {
    if (e.target.closest?.("input,textarea,select,[contenteditable=true],[role=dialog],[role=listbox]") ||
        help || showPropagateModal || showAutoLabel || loadFailed) return;
    if (e.key === "?") {
      e.preventDefault();
      setHelp(true);
      return;
    }
    if (e.key === "Escape" && panel) {
      setPanel(null);
      return;
    }

    switch (e.key) {
      case 'Enter':
        if (activeTool === 'ai' && aiMaskPolygonRef.current) {
          e.preventDefault();
          handleAiAccept();
        }
        break;
      case 'Escape':
        if (activeTool === 'ai') {
          aiRoughBoxRef.current = null;
          aiCurrentBoxRef.current = null;
          aiBoxStartRef.current = null;
          aiIsDrawingBoxRef.current = false;
          aiIsDrawingPolygonRef.current = false;
          aiCurrentPolygonRef.current = [];
          cursorPosRef.current = null;
          aiPointsRef.current = [];
          aiMaskPolygonRef.current = null;
          aiHistoryRef.current = [];
          aiMetadataRef.current = null;
          aiHoverInsideMaskRef.current = false;
          aiRequestIdRef.current++;
          setAiStateVersion(v => v + 1);
          setAiSubTool('polygon');
          drawCanvas();
        } else if (activeTool === 'polygon' && (isDrawing || currentPointsRef.current.length > 0)) {
          setIsDrawing(false);
          currentPointsRef.current = [];
          setCurrentPoints([]);
          cursorPosRef.current = null;
          showToast('Drawing canceled', 'info');
        } else if (isDrawing) {
          setIsDrawing(false);
          setStartPos(null);
          setCurrentBox(null);
        }
        break;
      case 'ArrowLeft':
        e.preventDefault();
        handleNavigation('prev');
        break;
      case 'ArrowRight':
        e.preventDefault();
        handleNavigation('next');
        break;
      case 's':
      case 'S':
        e.preventDefault();
        handleSaveAnnotations().then(success => {
          if (success) showToast('Annotations saved');
          else showToast('Failed to save', 'error');
        });
        break;
      case 'Delete':
      case 'Backspace':
        if (boxes.length > 0) {
          e.preventDefault();
          handleDeleteBox(boxes.length - 1);
          showToast('Last annotation deleted');
        }
        break;
      case 'z':
      case 'Z':
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          if (activeTool === 'ai' && aiHistoryRef.current.length > 0) {
            handleAiUndo();
          } else if (boxHistory.length > 0) {
            const lastState = boxHistory[boxHistory.length - 1];
            boxesRef.current = lastState;
            setBoxes(lastState);
            setBoxHistory(prev => prev.slice(0, -1));
            showToast('Undone');
          }
        }
        break;
      case 'c':
      case 'C':
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          if (boxes.length > 0) {
            setCopiedBoxes(boxes);
            showToast(`Copied ${boxes.length} annotations`);
          }
        }
        break;
      case 'v':
      case 'V':
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          if (copiedBoxes && copiedBoxes.length > 0) {
            setBoxHistory(prev => [...prev, boxesRef.current]);
            const newBoxes = [...boxesRef.current, ...copiedBoxes];
            boxesRef.current = newBoxes;
            setBoxes(newBoxes);
            showToast(`Pasted ${copiedBoxes.length} annotations`);
          }
        }
        break;
      case 'f':
      case 'F':
        if (activeTool === 'ai' && aiMaskPolygonRef.current) {
          e.preventDefault();
          setAiSubTool('fg');
          if (canvasRef.current) canvasRef.current.style.cursor = 'cell';
        }
        break;
      case 'l':
      case 'L':
        if (activeTool === 'ai') {
          e.preventDefault();
          setAiSubTool('polygon');
          if (canvasRef.current) canvasRef.current.style.cursor = 'crosshair';
        }
        break;
      case 'b':
      case 'B':
        if (activeTool === 'ai' && aiMaskPolygonRef.current) {
          e.preventDefault();
          setAiSubTool('bg');
          if (canvasRef.current) canvasRef.current.style.cursor = 'cell';
        }
        break;
      case 'r':
      case 'R':
      case 'd':
      case 'D':
        if (activeTool === 'ai') {
          e.preventDefault();
          aiRoughBoxRef.current = null;
          aiCurrentBoxRef.current = null;
          aiBoxStartRef.current = null;
          aiIsDrawingBoxRef.current = false;
          aiIsDrawingPolygonRef.current = false;
          aiCurrentPolygonRef.current = [];
          cursorPosRef.current = null;
          aiPointsRef.current = [];
          aiMaskPolygonRef.current = null;
          aiHistoryRef.current = [];
          aiMetadataRef.current = null;
          aiHoverInsideMaskRef.current = false;
          aiRequestIdRef.current++;
          setAiStateVersion(v => v + 1);
          setAiSubTool('polygon');
          if (canvasRef.current) canvasRef.current.style.cursor = 'crosshair';
          drawCanvas();
        }
        break;
      default:
        // Number keys 1-9 for class selection
        const num = parseInt(e.key);
        if (num >= 1 && num <= 9 && dataset?.classes?.length >= num) {
          e.preventDefault();
          setSelectedClass(num - 1);
        }
        break;
    }
  };

  const keyDownRef = useRef(handleKeyDown);
  useEffect(() => {
    keyDownRef.current = handleKeyDown;
  });
  useEffect(() => {
    const listener = (e) => keyDownRef.current(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const [datasetFailed, setDatasetFailed] = useState(false);
  const fetchDataset = useCallback(async () => {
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
    setReviewStatus('unlabeled');

    const img = images[index];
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
      const fetchedBoxes = data.boxes || [];
      const status = data.status || img.status || "unlabeled";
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

  const hasImages = images.length > 0;

  // Update scale cache whenever canvas is resized
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ro = new ResizeObserver(() => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 0 && canvas.width > 0) {
        scaleRef.current = canvas.width / rect.width;
      }
    });
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [hasImages]);

  useEffect(() => {
    if (activeTool !== 'ai') {
      aiRoughBoxRef.current = null;
      aiCurrentBoxRef.current = null;
      aiBoxStartRef.current = null;
      aiIsDrawingBoxRef.current = false;
      aiPointsRef.current = [];
      aiMaskPolygonRef.current = null;
      aiHistoryRef.current = [];
      aiRequestIdRef.current = 0;
      aiMetadataRef.current = null;
    }
  }, [activeTool, currentImageIndex]);

  const callSmartSegment = useCallback(async (explicitSnapshot = null) => {
    if (!token || !datasetId) return;
    const img = images[currentImageIndex];
    if (!img) return;

    const snapshot = explicitSnapshot || {
      roughBox: aiRoughBoxRef.current ? { ...aiRoughBoxRef.current } : null,
      points: [...aiPointsRef.current],
    };

    if (!snapshot.roughBox && !snapshot.points.some(p => p.type === 'fg')) {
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

      if (!res.ok) throw new Error('Server error');
      const data = await res.json();

      if (requestId !== aiRequestIdRef.current) {
        return;
      }

      if (data.polygon && data.polygon.length >= 3) {
        aiMaskPolygonRef.current = data.polygon;
        aiMetadataRef.current = {
          algo_version: data.algo_version || 'smart_seg_v3_strict',
          area: data.area || 0,
          confidence: data.confidence || 1.0,
        };
      } else if (data.box) {
        const b = data.box;
        aiMaskPolygonRef.current = [
          { x: b.x, y: b.y },
          { x: b.x + b.width, y: b.y },
          { x: b.x + b.width, y: b.y + b.height },
          { x: b.x, y: b.y + b.height },
        ];
        aiMetadataRef.current = {
          algo_version: data.algo_version || 'smart_seg_v3_strict',
          area: b.width * b.height,
          confidence: 0.5,
        };
      }

      // Auto-switch to fg refinement mode so the next click adds points rather
      // than drawing a new rough box over the existing selection.
      setAiSubTool('fg');
      setAiStateVersion(v => v + 1);
      drawCanvas();
    } catch (err) {
      if (requestId === aiRequestIdRef.current) {
        toast.error('Smart selection failed. Try again.');
      }
    } finally {
      if (requestId === aiRequestIdRef.current) {
        setAiProcessing(false);
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, datasetId, images, currentImageIndex]);

  const handleAiAccept = useCallback(() => {
    const polygon = aiMaskPolygonRef.current;
    const metadata = aiMetadataRef.current;
    const fgCount = aiPointsRef.current.filter(p => p.type === 'fg').length;
    const hasBox = !!aiRoughBoxRef.current;

    if (!polygon || polygon.length < 3) {
      toast.info('No selection to accept');
      return;
    }

    if (!hasBox && fgCount === 0) {
      toast.warning('Draw a box or click the object first');
      return;
    }

    if (metadata && metadata.area < 100) {
      toast.warning('The selection is too small. Add more points on the object.');
      return;
    }

    const className = (dataset?.classes && dataset.classes[selectedClass]) ? dataset.classes[selectedClass] : `class_${selectedClass}`;
    const minX = Math.min(...polygon.map(p => p.x));
    const maxX = Math.max(...polygon.map(p => p.x));
    const minY = Math.min(...polygon.map(p => p.y));
    const maxY = Math.max(...polygon.map(p => p.y));

    const newBox = {
      type: 'polygon',
      points: [...polygon],
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
      class_id: selectedClass,
      class_name: className,
      ai_metadata: metadata ? {
        algo_version: metadata.algo_version,
        area: metadata.area,
        confidence: metadata.confidence,
      } : null,
    };

    setBoxHistory(prev => [...prev, boxesRef.current]);
    const newBoxes = [...boxesRef.current, newBox];
    boxesRef.current = newBoxes;
    setBoxes(newBoxes);

    aiRoughBoxRef.current = null;
    aiCurrentBoxRef.current = null;
    aiPointsRef.current = [];
    aiMaskPolygonRef.current = null;
    aiHistoryRef.current = [];
    aiMetadataRef.current = null;
    setAiStateVersion(v => v + 1);
    setAiSubTool('polygon');

    toast.success('Smart selection saved');
    drawCanvas();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataset, selectedClass]);

  const handleAiReset = () => {
    aiRoughBoxRef.current = null;
    aiCurrentBoxRef.current = null;
    aiBoxStartRef.current = null;
    aiIsDrawingBoxRef.current = false;
    aiIsDrawingPolygonRef.current = false;
    aiCurrentPolygonRef.current = [];
    cursorPosRef.current = null;
    aiPointsRef.current = [];
    aiMaskPolygonRef.current = null;
    aiHistoryRef.current = [];
    aiMetadataRef.current = null;
    aiHoverInsideMaskRef.current = false;
    aiDragVertexIdxRef.current = -1;
    aiRequestIdRef.current++;
    setAiSubTool('polygon');
    setAiViewMode('mask');
    setAiStateVersion(v => v + 1);
    drawCanvas();
  };

  const handleZeroShot = async () => {
    if (!zeroShotPrompt.trim()) {
      toast.warning("Type what to look for first.");
      return;
    }
    if (!images[currentImageIndex] || !dataset) return;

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

      if (!res.ok) throw new Error("Zero-shot annotation failed");
      const data = await res.json();

      if (data.success && data.detections) {
        const newBoxes = data.detections.map(det => {
          let className = dataset?.classes?.[selectedClass] || "object";
          return {
            x: det.bbox[0],
            y: det.bbox[1],
            width: det.box_width,
            height: det.box_height,
            class_name: className,
            type: 'box',
            algo_version: 'florence-2'
          };
        });

        if (newBoxes.length > 0) {
          boxesRef.current = [...boxesRef.current, ...newBoxes];
          setBoxes(boxesRef.current);
          drawCanvas();
          toast.success(`Found ${newBoxes.length} object${newBoxes.length === 1 ? "" : "s"} for "${zeroShotPrompt}"`);
        } else {
          toast.info(`No objects found for "${zeroShotPrompt}"`);
        }
      }
    } catch (err) {
      toast.error(err.message || 'Search failed');
    } finally {
      setIsZeroShotLoading(false);
    }
  };


  const handleAiUndo = useCallback(() => {
    const hist = aiHistoryRef.current;
    if (hist.length === 0) {
      toast.info('Nothing to undo');
      return;
    }

    const prev = hist[hist.length - 1];
    aiHistoryRef.current = hist.slice(0, -1);
    aiRoughBoxRef.current = prev.roughBox;
    aiPointsRef.current = prev.points;
    aiMaskPolygonRef.current = prev.maskPolygon;
    aiMetadataRef.current = prev.metadata || null;
    setAiStateVersion(v => v + 1);

    drawCanvas();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const getCanvasCoordinates = (e) => {
    const canvas = canvasRef.current;
    if (!canvas || !e) return { x: 0, y: 0 };
    const img = imageRef.current;
    if (!img || !img.complete || img.naturalWidth === 0) return { x: 0, y: 0 };

    const rect = canvas.getBoundingClientRect();
    const styles = window.getComputedStyle(canvas);
    const borderLeft = parseFloat(styles.borderLeftWidth) || 0;
    const borderTop = parseFloat(styles.borderTopWidth) || 0;
    const displayWidth = rect.width - (parseFloat(styles.borderLeftWidth) || 0) - (parseFloat(styles.borderRightWidth) || 0);
    const scale = img.naturalWidth / displayWidth;
    const mouseX = e.clientX - rect.left - borderLeft;
    const mouseY = e.clientY - rect.top - borderTop;
    const imageX = mouseX * scale;
    const imageY = mouseY * scale;
    return {
      x: Math.max(0, Math.min(imageX, img.naturalWidth)),
      y: Math.max(0, Math.min(imageY, img.naturalHeight))
    };
  };

  const handleMouseDown = async (e) => {
    e.preventDefault();
    if (!canvasRef.current || !dataset) return;
    const { x, y } = getCanvasCoordinates(e);

    if (activeTool === 'eraser') {
      let clickedIndex = -1;
      for (let i = boxesRef.current.length - 1; i >= 0; i--) {
        const box = boxesRef.current[i];
        if (!box.type || box.type === 'box') {
          if (x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height) {
            clickedIndex = i;
            break;
          }
        } else if (box.type === 'joint') {
          if (Math.abs(x - box.x) < 10 && Math.abs(y - box.y) < 10) {
            clickedIndex = i;
            break;
          }
        } else if (box.type === 'polygon' || box.type === 'line') {
          if (box.points && box.points.length > 0) {
            if (isPointNearPolygon(x, y, box.points)) {
              clickedIndex = i;
              break;
            }
          }
        }
      }
      if (clickedIndex !== -1) {
        handleDeleteBox(clickedIndex);
        showToast('Annotation erased');
        drawCanvas();
      }
      return;
    }

    if (activeTool === 'select') {
      // Find if we clicked on an existing box/point
      let clickedIndex = -1;
      for (let i = boxesRef.current.length - 1; i >= 0; i--) {
        const box = boxesRef.current[i];
        if (!box.type || box.type === 'box') {
          if (x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height) {
            clickedIndex = i;
            break;
          }
        } else if (box.type === 'joint') {
          if (Math.abs(x - box.x) < 10 && Math.abs(y - box.y) < 10) {
            clickedIndex = i;
            break;
          }
        } else if (box.type === 'polygon' || box.type === 'line') {
          if (box.points && box.points.length > 0) {
            if (isPointNearPolygon(x, y, box.points)) {
              clickedIndex = i;
              break;
            }
          }
        }
      }
      setSelectedBoxIndex(clickedIndex);
      if (clickedIndex !== -1) {
        const box = boxesRef.current[clickedIndex];
        
        // Push state to history BEFORE modifying
        setBoxHistory(prev => [...prev, boxesRef.current]);

        // Check for vertex hits if it's a polygon/line
        if (box.type === 'polygon' || box.type === 'line') {
          const hitRadius = 12 * (scaleRef.current || 1);
          for (let vi = 0; vi < box.points.length; vi++) {
            const p = box.points[vi];
            if (Math.hypot(x - p.x, y - p.y) < hitRadius) {
              setIsDrawing(true);
              setDragOffset({ type: 'vertex', boxIndex: clickedIndex, index: vi, initialBox: { ...box } });
              return;
            }
          }
        }

        setIsDrawing(true);
        if (!box.type || box.type === 'box' || box.type === 'joint') {
          setDragOffset({ type: 'move', boxIndex: clickedIndex, dx: x - box.x, dy: y - box.y });
        } else if (box.type === 'polygon' || box.type === 'line') {
          setDragOffset({ type: 'move', boxIndex: clickedIndex, x, y }); // store initial click
        }
      } else {
        setIsDrawing(false);
      }
      drawCanvas();
      return;
    }

    if (activeTool === 'ai') {
      // Check if clicking near a mask polygon vertex → start vertex drag
      if (aiMaskPolygonRef.current && aiSubTool !== 'box') {
        const hitRadius = 12 * (scaleRef.current || 1);
        const poly = aiMaskPolygonRef.current;
        for (let vi = 0; vi < poly.length; vi++) {
          if (Math.hypot(x - poly[vi].x, y - poly[vi].y) < hitRadius) {
            aiDragVertexIdxRef.current = vi;
            return;
          }
        }
      }

      if (aiSubTool === 'box' || aiSubTool === 'polygon') {
        if (aiSubTool === 'box') {
          aiHistoryRef.current = [...aiHistoryRef.current, {
            roughBox: aiRoughBoxRef.current ? { ...aiRoughBoxRef.current } : null,
            points: [...aiPointsRef.current],
            maskPolygon: aiMaskPolygonRef.current ? [...aiMaskPolygonRef.current] : null,
            metadata: aiMetadataRef.current ? { ...aiMetadataRef.current } : null,
          }];
          aiBoxStartRef.current = { x, y };
          aiCurrentBoxRef.current = null;
          aiIsDrawingBoxRef.current = true;
        } else if (aiSubTool === 'polygon') {
          if (!aiIsDrawingPolygonRef.current) {
            aiHistoryRef.current = [...aiHistoryRef.current, {
              roughBox: aiRoughBoxRef.current ? { ...aiRoughBoxRef.current } : null,
              points: [...aiPointsRef.current],
              maskPolygon: aiMaskPolygonRef.current ? [...aiMaskPolygonRef.current] : null,
              metadata: aiMetadataRef.current ? { ...aiMetadataRef.current } : null,
            }];
            aiIsDrawingPolygonRef.current = true;
            aiCurrentPolygonRef.current = [{x, y}];
          } else {
            const startPt = aiCurrentPolygonRef.current[0];
            const currentScale = scaleRef.current || 1;
            if (startPt && Math.hypot(x - startPt.x, y - startPt.y) < 10 / currentScale && aiCurrentPolygonRef.current.length >= 3) {
              aiIsDrawingPolygonRef.current = false;
              const pts = aiCurrentPolygonRef.current;
              const minX = Math.min(...pts.map(p => p.x));
              const maxX = Math.max(...pts.map(p => p.x));
              const minY = Math.min(...pts.map(p => p.y));
              const maxY = Math.max(...pts.map(p => p.y));
              if (maxX - minX > 10 && maxY - minY > 10) {
                aiRoughBoxRef.current = {
                  x1: minX, y1: minY,
                  x2: maxX, y2: maxY,
                };
                aiCurrentPolygonRef.current = [];
                cursorPosRef.current = null;
                setAiStateVersion(v => v + 1);
                callSmartSegment();
              } else {
                aiCurrentPolygonRef.current = [];
                cursorPosRef.current = null;
              }
            } else {
              aiCurrentPolygonRef.current.push({x, y});
            }
          }
        }
        drawCanvas();
        return;
      }
      if (aiSubTool === 'fg' || aiSubTool === 'bg') {
        aiHistoryRef.current = [...aiHistoryRef.current, {
          roughBox: aiRoughBoxRef.current ? { ...aiRoughBoxRef.current } : null,
          points: [...aiPointsRef.current],
          maskPolygon: aiMaskPolygonRef.current ? [...aiMaskPolygonRef.current] : null,
          metadata: aiMetadataRef.current ? { ...aiMetadataRef.current } : null,
        }];
        // Clicking inside an existing selection → treat as background (remove that area)
        const clickedInsideMask =
          aiSubTool === 'fg' &&
          aiMaskPolygonRef.current &&
          isPointInPolygon(x, y, aiMaskPolygonRef.current);
        const pointType = clickedInsideMask ? 'bg' : aiSubTool;
        aiPointsRef.current = [...aiPointsRef.current, { x, y, type: pointType }];
        setAiStateVersion(v => v + 1);
        drawCanvas();
        callSmartSegment();
        return;
      }
    }

    if (activeTool === 'joint') {
      // Direct place joint
      const className = (dataset.classes && dataset.classes[selectedClass]) ? dataset.classes[selectedClass] : `class_${selectedClass}`;
      const newBox = { type: 'joint', x, y, width: 10, height: 10, class_id: selectedClass, class_name: className };
      setBoxHistory(prev => [...prev, boxesRef.current]);
      const newBoxes = [...boxesRef.current, newBox];
      boxesRef.current = newBoxes;
      setBoxes(newBoxes);
      drawCanvas();
      return;
    }

    if (activeTool === 'polygon') {
      const pts = currentPointsRef.current;
      const closeSnapPx = 22 * (scaleRef.current || 1);

      if (pts.length > 2) {
        const firstPoint = pts[0];
        const dist = Math.sqrt((x - firstPoint.x) ** 2 + (y - firstPoint.y) ** 2);
        if (dist < closeSnapPx) {
          const className = (dataset.classes && dataset.classes[selectedClass]) ? dataset.classes[selectedClass] : `class_${selectedClass}`;
          const minX = Math.min(...pts.map(p => p.x));
          const maxX = Math.max(...pts.map(p => p.x));
          const minY = Math.min(...pts.map(p => p.y));
          const maxY = Math.max(...pts.map(p => p.y));

          const newBox = {
            type: 'polygon',
            points: [...pts],
            x: minX,
            y: minY,
            width: maxX - minX,
            height: maxY - minY,
            class_id: selectedClass,
            class_name: className
          };

          setBoxHistory(prev => [...prev, boxesRef.current]);
          const newBoxes = [...boxesRef.current, newBox];
          boxesRef.current = newBoxes;
          setBoxes(newBoxes);
          setIsDrawing(false);
          currentPointsRef.current = [];
          setCurrentPoints([]);
          cursorPosRef.current = null;
          drawCanvas();
          return;
        }
      }

      if (pts.length === 0) {
        currentPointsRef.current = [{ x, y }];
        setCurrentPoints([{ x, y }]);
        setIsDrawing(true);
      } else {
        const lastPoint = pts[pts.length - 1];
        if (Math.abs(lastPoint.x - x) > 5 || Math.abs(lastPoint.y - y) > 5) {
          currentPointsRef.current = [...pts, { x, y }];
          setCurrentPoints([...currentPointsRef.current]);
        }
      }
      drawCanvas();
      return;
    }

    if (activeTool === 'box') {
      setIsDrawing(true);
      setStartPos({ x, y });
      setCurrentBox({ type: 'box', x, y, width: 0, height: 0, class_id: selectedClass });
    }
  };

  const handleMouseMove = (e) => {
    e.preventDefault();
    if (!canvasRef.current) return;
    const { x, y } = getCanvasCoordinates(e);

    // Hover logic for select tool
    if (activeTool === 'select' && !isDrawing) {
      let hovered = -1;
      for (let i = boxesRef.current.length - 1; i >= 0; i--) {
        const box = boxesRef.current[i];
        if (!box.type || box.type === 'box') {
          if (x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height) { hovered = i; break; }
        } else if (box.type === 'joint') {
          if (Math.abs(x - box.x) < 10 && Math.abs(y - box.y) < 10) { hovered = i; break; }
        } else if (box.type === 'polygon' || box.type === 'line') {
          if (box.points && box.points.length > 0) {
            if (isPointNearPolygon(x, y, box.points)) { hovered = i; break; }
          }
        }
      }
      if (hovered !== hoveredBoxIndex) {
        setHoveredBoxIndex(hovered);
        drawCanvas();
      }
    }

    // Dragging logic for select tool
    if (activeTool === 'select' && isDrawing && dragOffset && dragOffset.boxIndex !== undefined) {
      const boxIdx = dragOffset.boxIndex;
      const box = boxesRef.current[boxIdx];
      if (!box) return; // safety
      const newBoxes = [...boxesRef.current];
      
      if (dragOffset.type === 'vertex') {
        const newPoints = [...box.points];
        newPoints[dragOffset.index] = { x, y };
        newBoxes[boxIdx] = { 
          ...box, 
          points: newPoints,
          // Update bounding box
          x: Math.min(...newPoints.map(p => p.x)),
          y: Math.min(...newPoints.map(p => p.y)),
          width: Math.max(...newPoints.map(p => p.x)) - Math.min(...newPoints.map(p => p.x)),
          height: Math.max(...newPoints.map(p => p.y)) - Math.min(...newPoints.map(p => p.y))
        };
      } else if (dragOffset.type === 'move') {
        if (!box.type || box.type === 'box' || box.type === 'joint') {
          newBoxes[boxIdx] = { ...box, x: x - dragOffset.dx, y: y - dragOffset.dy };
        } else if ((box.type === 'polygon' || box.type === 'line') && dragOffset.x !== undefined) {
          const dx = x - dragOffset.x;
          const dy = y - dragOffset.y;
          newBoxes[boxIdx] = {
            ...box,
            points: box.points.map(p => ({ x: p.x + dx, y: p.y + dy })),
            x: box.x + dx,
            y: box.y + dy
          };
          setDragOffset({ ...dragOffset, x, y });
        }
      }
      
      boxesRef.current = newBoxes;
      setBoxes(newBoxes);
      drawCanvas();
      return;
    }

    if (activeTool === 'polygon' && currentPointsRef.current.length > 0) {
      cursorPosRef.current = { x, y };
      if (!animFrameRef.current) {
        animFrameRef.current = requestAnimationFrame(() => {
          animFrameRef.current = null;
          drawCanvas();
        });
      }
      return;
    }

    if (activeTool === 'ai') {
      // Vertex drag
      if (aiDragVertexIdxRef.current >= 0 && aiMaskPolygonRef.current) {
        if (canvasRef.current) canvasRef.current.style.cursor = 'grabbing';
        const newPoly = [...aiMaskPolygonRef.current];
        newPoly[aiDragVertexIdxRef.current] = { x, y };
        aiMaskPolygonRef.current = newPoly;
        if (!animFrameRef.current) {
          animFrameRef.current = requestAnimationFrame(() => {
            animFrameRef.current = null;
            drawCanvas();
          });
        }
        return;
      }

      if (aiIsDrawingBoxRef.current && aiBoxStartRef.current) {
        const sx = aiBoxStartRef.current.x;
        const sy = aiBoxStartRef.current.y;
        aiCurrentBoxRef.current = {
          x1: Math.min(sx, x), y1: Math.min(sy, y),
          x2: Math.max(sx, x), y2: Math.max(sy, y),
        };
        if (!animFrameRef.current) {
          animFrameRef.current = requestAnimationFrame(() => {
            animFrameRef.current = null;
            drawCanvas();
          });
        }
      } else if (aiIsDrawingPolygonRef.current) {
        cursorPosRef.current = { x, y };
        if (!animFrameRef.current) {
          animFrameRef.current = requestAnimationFrame(() => {
            animFrameRef.current = null;
            drawCanvas();
          });
        }
      } else if (aiMaskPolygonRef.current && (aiSubTool === 'fg' || aiSubTool === 'bg')) {
        // Check for proximity to vertex handles
        const poly = aiMaskPolygonRef.current;
        let nearVertex = false;
        for (let vi = 0; vi < poly.length; vi += 3) {
          if (Math.hypot(x - poly[vi].x, y - poly[vi].y) < 10) { nearVertex = true; break; }
        }
        // Dynamic cursor + hover highlight: change appearance when hovering inside existing mask
        const insideMask = isPointInPolygon(x, y, aiMaskPolygonRef.current);
        if (canvasRef.current) canvasRef.current.style.cursor = nearVertex ? 'grab' : 'crosshair';
        if (insideMask !== aiHoverInsideMaskRef.current) {
          aiHoverInsideMaskRef.current = insideMask;
          if (!animFrameRef.current) {
            animFrameRef.current = requestAnimationFrame(() => {
              animFrameRef.current = null;
              drawCanvas();
            });
          }
        }
      }
      return;
    }

    if (!isDrawing) return;

    if (activeTool === 'box' && startPos) {
      setCurrentBox({ x: startPos.x, y: startPos.y, width: x - startPos.x, height: y - startPos.y });
      drawCanvas();
    }
  };

  const handleMouseUp = (e) => {
    e.preventDefault();

    // End vertex drag
    if (aiDragVertexIdxRef.current >= 0) {
      aiDragVertexIdxRef.current = -1;
      drawCanvas();
      return;
    }

    // Poly is finished via double click or Enter key, but let's allow it to finish via context menu or something later. For now we use double click event.
    // So for polygon, up does nothing special unless it's select
    if (activeTool === 'select') {
      setIsDrawing(false);
      setDragOffset(null);
      return;
    }

    if (activeTool === 'ai' && (aiSubTool === 'box' || aiSubTool === 'polygon')) {
      if (aiSubTool === 'box' && aiIsDrawingBoxRef.current && aiBoxStartRef.current) {
        aiIsDrawingBoxRef.current = false;
        const { x, y } = getCanvasCoordinates(e);
        const startPt = aiBoxStartRef.current;
        const bw = Math.abs(x - startPt.x);
        const bh = Math.abs(y - startPt.y);
        if (bw > 10 && bh > 10) {
          aiRoughBoxRef.current = {
            x1: Math.min(startPt.x, x), y1: Math.min(startPt.y, y),
            x2: Math.max(startPt.x, x), y2: Math.max(startPt.y, y),
          };
          aiCurrentBoxRef.current = null;
          setAiStateVersion(v => v + 1);
          callSmartSegment();
        } else {
          aiCurrentBoxRef.current = null;
          drawCanvas();
        }
        aiBoxStartRef.current = null;
      }
      return;
    }

    if (activeTool !== 'box') return;

    if (!isDrawing || !startPos || !dataset || !canvasRef.current) {
      setIsDrawing(false); setStartPos(null); setCurrentBox(null);
      return;
    }

    const { x, y } = getCanvasCoordinates(e);
    const width = x - startPos.x;
    const height = y - startPos.y;

    if (Math.abs(width) > 5 && Math.abs(height) > 5) {
      const className = (dataset.classes && dataset.classes[selectedClass]) ? dataset.classes[selectedClass] : `class_${selectedClass}`;
      const candidateBox = {
        type: 'box',
        x: width < 0 ? startPos.x + width : startPos.x,
        y: height < 0 ? startPos.y + height : startPos.y,
        width: Math.abs(width),
        height: Math.abs(height),
        class_id: selectedClass,
        class_name: className,
      };

      const validationErrors = validateBox(
        candidateBox,
        imageRef.current?.naturalWidth || 0,
        imageRef.current?.naturalHeight || 0
      );

      if (validationErrors.length > 0) {
        validationErrors.slice(0, 2).forEach(err => toast.error(err));
        setCurrentBox(null);
        drawCanvas();
      } else {
        setBoxHistory(prev => [...prev, boxesRef.current]);
        const newBoxes = [...boxesRef.current, candidateBox];
        boxesRef.current = newBoxes;
        setBoxes(newBoxes);
        setTimeout(() => { setCurrentBox(null); drawCanvas(); }, 0);
      }
    } else {
      setCurrentBox(null);
      drawCanvas();
    }
    setIsDrawing(false);
    setStartPos(null);
  };

  const handleDoubleClick = () => {
    const pts = currentPointsRef.current;
    if (activeTool === 'polygon' && pts.length > 2) {
      const className = (dataset.classes && dataset.classes[selectedClass]) ? dataset.classes[selectedClass] : `class_${selectedClass}`;
      const minX = Math.min(...pts.map(p => p.x));
      const maxX = Math.max(...pts.map(p => p.x));
      const minY = Math.min(...pts.map(p => p.y));
      const maxY = Math.max(...pts.map(p => p.y));

      const newBox = {
        type: 'polygon',
        points: [...pts],
        x: minX,
        y: minY,
        width: maxX - minX,
        height: maxY - minY,
        class_id: selectedClass,
        class_name: className
      };

      setBoxHistory(prev => [...prev, boxesRef.current]);
      const newBoxes = [...boxesRef.current, newBox];
      boxesRef.current = newBoxes;
      setBoxes(newBoxes);
      setIsDrawing(false);
      currentPointsRef.current = [];
      setCurrentPoints([]);
      cursorPosRef.current = null;
      drawCanvas();
    }
  };

  // Color palette for classes
  const getClassColor = useCallback((classId) => {
    const colors = [
      { stroke: '#6366f1', fill: 'rgba(99,102,241,0.35)' },    // indigo
      { stroke: '#f43f5e', fill: 'rgba(244,63,94,0.35)' },     // rose
      { stroke: '#10b981', fill: 'rgba(16,185,129,0.35)' },    // emerald
      { stroke: '#f59e0b', fill: 'rgba(245,158,11,0.35)' },    // amber
      { stroke: '#8b5cf6', fill: 'rgba(139,92,246,0.35)' },    // violet
      { stroke: '#06b6d4', fill: 'rgba(6,182,212,0.35)' },     // cyan
      { stroke: '#ec4899', fill: 'rgba(236,72,153,0.35)' },    // pink
      { stroke: '#84cc16', fill: 'rgba(132,204,22,0.35)' },    // lime
      { stroke: '#ef4444', fill: 'rgba(239,68,68,0.35)' },     // red
      { stroke: '#3b82f6', fill: 'rgba(59,130,246,0.35)' },    // blue
    ];
    return colors[classId % colors.length];
  }, []);

  const drawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const img = imageRef.current;
    if (!canvas || !img || !img.complete || img.naturalWidth === 0) return;

    const ctx = canvas.getContext('2d');

    // Use cached scale — avoids layout reflow on every call
    const scale = scaleRef.current || 1;

    try {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const { brightness, contrast } = displayRef.current;
      ctx.save();
      try {
        if (brightness !== 100 || contrast !== 100) {
          ctx.filter = "brightness(" + brightness + "%) contrast(" + contrast + "%)";
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      } finally {
        ctx.restore();
      }

      // Read render-sync refs so drawCanvas never has stale state in its closure
      const activeTool = activeToolRef.current;
      const selectedBoxIndex = selectedBoxIndexRef.current;
      const hoveredBoxIndex = hoveredBoxIndexRef.current;
      const selectedClass = selectedClassRef.current;

      // Draw existing boxes with colored fills using the latest ref state
      boxesRef.current.forEach((box, index) => {
        const color = getClassColor(box.class_id);
        const isSelected = index === selectedBoxIndex;
        const isHovered = index === hoveredBoxIndex;

        // Increase opacity substantially for selected and slightly for hovered
        let currentFill = color.fill;
        if (isSelected) currentFill = currentFill.replace('0.35', '0.85');
        else if (isHovered) currentFill = currentFill.replace('0.35', '0.65');
        else currentFill = currentFill.replace('0.35', '0.45');
        
        ctx.fillStyle = currentFill;
        ctx.strokeStyle = isSelected ? '#ffffff' : (isHovered ? `${color.stroke}FF` : color.stroke);
        ctx.lineWidth = (isSelected ? 3 : (isHovered ? 2.5 : 2)) * scale;

        if (box.type === 'polygon' || box.type === 'line') {
          if (box.points && box.points.length > 0) {
            ctx.beginPath();
            ctx.moveTo(box.points[0].x, box.points[0].y);
            for (let i = 1; i < box.points.length; i++) {
              ctx.lineTo(box.points[i].x, box.points[i].y);
            }
            if (box.type === 'polygon') ctx.closePath();
            ctx.fill();
            ctx.stroke();

            if (isSelected) {
              ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
              ctx.lineWidth = 1 * scale;
              ctx.setLineDash([4 * scale, 4 * scale]);
              ctx.strokeRect(box.x, box.y, box.width, box.height);
              ctx.setLineDash([]);

              // Draw vertices for selected polygon
              box.points.forEach((p, idx) => {
                ctx.beginPath();
                ctx.arc(p.x, p.y, 4 * scale, 0, Math.PI * 2);
                ctx.fillStyle = '#ffffff';
                ctx.fill();
                ctx.strokeStyle = color.stroke;
                ctx.lineWidth = 1.5 * scale;
                ctx.stroke();
              });
            }
          }
        } else if (box.type === 'joint') {
          ctx.beginPath();
          ctx.arc(box.x, box.y, 4 * scale, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        } else {
          // Semi-transparent fill
          ctx.fillRect(box.x, box.y, box.width, box.height);
          // Stroke
          ctx.strokeRect(box.x, box.y, box.width, box.height);
        }

        // Label with background
        const labelText = box.text ? `${box.class_name}: ${box.text}` : `${box.class_name}`;
        const fontSize = Math.round(13 * scale);
        ctx.font = `500 ${fontSize}px Geist, system-ui, sans-serif`;
        const labelWidth = ctx.measureText(labelText).width + 12 * scale;
        const labelHeight = 22 * scale;

        // Label background — clamped so it never clips outside the canvas
        ctx.fillStyle = color.stroke;
        const radius = 4 * scale;
        // Clamp horizontally so label doesn't overflow the right edge
        const lx = Math.min(box.x, canvas.width - labelWidth);
        // If too close to top, render label BELOW the top edge instead
        const aboveBox = box.y - labelHeight;
        const ly = aboveBox < 0 ? box.y : aboveBox;
        ctx.beginPath();
        ctx.moveTo(lx + radius, ly);
        ctx.lineTo(lx + labelWidth - radius, ly);
        ctx.quadraticCurveTo(lx + labelWidth, ly, lx + labelWidth, ly + radius);
        ctx.lineTo(lx + labelWidth, ly + labelHeight);
        ctx.lineTo(lx, ly + labelHeight);
        ctx.lineTo(lx, ly + radius);
        ctx.quadraticCurveTo(lx, ly, lx + radius, ly);
        ctx.closePath();
        ctx.fill();

        // Label text (aligned to clamped background position)
        ctx.fillStyle = '#ffffff';
        ctx.fillText(labelText, lx + 6 * scale, ly + labelHeight - 6 * scale);
      });

      // Draw current polygon being drawn (read ref so paint matches clicks before React re-renders)
      const livePoly = currentPointsRef.current;
      if (activeTool === 'polygon' && livePoly.length > 0) {
        const color = getClassColor(selectedClass) || { stroke: '#8b5cf6', fill: 'rgba(139, 92, 246, 0.3)' };
        ctx.strokeStyle = color.stroke;
        ctx.lineWidth = 2 * scale;
        ctx.fillStyle = color.fill;
        ctx.beginPath();
        ctx.moveTo(livePoly[0].x, livePoly[0].y);
        for (let i = 1; i < livePoly.length; i++) {
          ctx.lineTo(livePoly[i].x, livePoly[i].y);
        }
        
        // draw to cursor
        const closeSnapDist = 22 * scale;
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
          if (aiIsDrawingPolygonRef.current && cursorPosRef.current) {
            ctx.lineTo(cursorPosRef.current.x, cursorPosRef.current.y);
            if (polygonPts.length >= 3 && Math.hypot(cursorPosRef.current.x - polygonPts[0].x, cursorPosRef.current.y - polygonPts[0].y) < 10 / scale) {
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
            // 'mask' = filled polygon, 'polygon' = outline only
            ctx.strokeStyle = hoverInside ? '#f87171' : '#8fb0ff';
            ctx.lineWidth = (hoverInside ? 2.5 : 2) * scale;
            ctx.fillStyle = viewMode === 'polygon'
              ? 'rgba(143, 176, 255, 0.08)'
              : (hoverInside ? 'rgba(239, 68, 68, 0.25)' : 'rgba(143, 176, 255, 0.35)');
            ctx.beginPath();
            ctx.moveTo(maskPolygon[0].x, maskPolygon[0].y);
            for (let i = 1; i < maskPolygon.length; i++) ctx.lineTo(maskPolygon[i].x, maskPolygon[i].y);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
          }

          // Vertex handles for drag editing
          const dragIdx = aiDragVertexIdxRef.current;
          for (let vi = 0; vi < maskPolygon.length; vi++) {
            const vp = maskPolygon[vi];
            // Show all dots if few, or every 2nd if many, to keep it "sharp" but usable
            if (maskPolygon.length > 100 && vi % 2 !== 0 && dragIdx !== vi) continue;
            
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

      // Draw current box being drawn
      if (currentBox && isDrawing && activeTool === 'box') {
        ctx.strokeStyle = '#8fb0ff';
        ctx.lineWidth = 2 * scale;
        ctx.setLineDash([6 * scale, 4 * scale]);
        ctx.strokeRect(currentBox.x, currentBox.y, currentBox.width, currentBox.height);
        ctx.fillStyle = 'rgba(143, 176, 255, 0.1)';
        ctx.fillRect(currentBox.x, currentBox.y, currentBox.width, currentBox.height);
        ctx.setLineDash([]);
      }
    } catch (error) {
      console.error("Error drawing canvas:", error);
    }
  }, [currentBox, isDrawing, getClassColor]);

  useEffect(() => {
    if (canvasRef.current && imageRef.current?.complete) drawCanvas();
  }, [drawCanvas, boxes, currentPoints, activeTool, hoveredBoxIndex, selectedBoxIndex, currentImageIndex, display]);

  // Auto-save useEffect moved below handleSaveAnnotations to prevent ReferenceError (TDZ)

  const handleSaveAnnotations = useCallback(async (statusOverride = null) => {
    if (!images[currentImageIndex] || !dataset || !token) return false;

    // CRITICAL: If the image annotations are still loading from the API,
    // never auto-save since it would overwrite the DB with our temporary empty state!
    if (isImageLoadingRef.current || saving.current) return false;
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

    // Pre-save validation: filter out any invalid boxes and warn the user
    const allBoxes = boxesRef.current;
    const validBoxes = allBoxes.filter(b => {
      if (b.type === 'polygon' || b.type === 'line' || b.type === 'joint') return true;
      return validateBox(b, naturalWidth, naturalHeight).length === 0;
    });
    if (validBoxes.length < allBoxes.length) {
      const skipped = allBoxes.length - validBoxes.length;
      toast.warning(`${skipped} invalid box${skipped !== 1 ? "es" : ""} were not saved.`);
      boxesRef.current = validBoxes;
      setBoxes(validBoxes);
    }

    // Determine status: if override provided use it, otherwise keep current status unless it was 'predicted'/'unlabeled' then promote to 'annotated'
    let newStatus = statusOverride || reviewStatus;
    const currentBoxesToSave = boxesRef.current;

    if (!statusOverride) {
      if (currentBoxesToSave.length > 0 && (reviewStatus === 'unlabeled' || reviewStatus === 'predicted')) {
        newStatus = 'annotated';
      } else if (currentBoxesToSave.length === 0) {
        newStatus = 'unlabeled';
      }
    }

    saving.current = true;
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
      saving.current = false;
    }
  }, [datasetId, images, currentImageIndex, dataset, token, reviewStatus, selectedSplit, annotationType, fetchStats]);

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
    if (loadFailed || !images.length) return true;
    if (saving.current || isImageLoadingRef.current || saveStatus === "error") return false;
    if (annotationSignature(boxesRef.current, reviewStatus, selectedSplit, annotationType) === savedSnapshotRef.current) return true;
    const sent = boxesRef.current;
    return await handleSaveAnnotations() && sent === boxesRef.current;
  };

  const handleNavigation = async (direction) => {
    if (!await readyToLeave()) return;

    let nextInternalIndex = -1;

    if (direction === 'next') {
      if (currentFilteredIndex < filteredImages.length - 1) {
        nextInternalIndex = filteredImages[currentFilteredIndex + 1].originalIndex;
      }
    } else {
      if (currentFilteredIndex > 0) {
        nextInternalIndex = filteredImages[currentFilteredIndex - 1].originalIndex;
      }
    }

    if (nextInternalIndex !== -1) {
      setCurrentImageIndex(nextInternalIndex);
    }
  };

  const handleDeleteBox = (index) => {
    setBoxHistory(prev => [...prev, boxesRef.current]);
    const newBoxes = boxesRef.current.filter((_, i) => i !== index);
    boxesRef.current = newBoxes;
    setBoxes(newBoxes);
    if (selectedBoxIndex === index) {
      setSelectedBoxIndex(-1);
    } else if (selectedBoxIndex > index) {
      setSelectedBoxIndex(selectedBoxIndex - 1);
    }
  };

  // The transcription of what is written in the box (a heat number, say).
  // Boxes with text become training samples in an OCR version.
  const handleBoxTextChange = (index, text) => {
    const newBoxes = boxesRef.current.map((b, i) => {
      if (i !== index) return b;
      const next = { ...b };
      if (text) next.text = text; else delete next.text;
      return next;
    });
    boxesRef.current = newBoxes;
    setBoxes(newBoxes);
  };

  const handleClearAllBoxes = () => {
    if (boxesRef.current.length === 0) return;
    setBoxHistory(prev => [...prev, boxesRef.current]);
    boxesRef.current = [];
    setBoxes([]);
    setSelectedBoxIndex(-1);
    setHoveredBoxIndex(-1);
    showToast("Cleared all annotations from current image");
  };

  const handleZoom = (delta) => {
    setZoom(prev => Math.max(0.5, Math.min(3, prev + delta)));
  };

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

  const pickTool = (tool) => {
    setActiveTool(tool);
    setIsDrawing(false);
    currentPointsRef.current = [];
    setCurrentPoints([]);
    if (["box", "ai", "zeroshot"].includes(tool)) setCurrentBox(null);
    if (tool === "box") setStartPos(null);
    if (!["ai", "zeroshot"].includes(tool)) cursorPosRef.current = null;
  };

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

  const undoLast = () => {
    const lastState = boxHistory[boxHistory.length - 1];
    boxesRef.current = lastState;
    setBoxes(lastState);
    setBoxHistory(prev => prev.slice(0, -1));
    showToast('Undone');
  };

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
              {currentFilteredIndex + 1} of {filteredImages.length}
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
            <Button variant="outline" onClick={() => handleNavigation("next")}>Skip image</Button>
          </div>
        )}
        {panel && <button aria-label="Close panel" className="absolute inset-0 z-10 bg-navy/50 lg:hidden" onClick={() => setPanel(null)} />}
        <div className={focus ? "grid grid-rows-1 h-full" : "grid grid-rows-1 h-full lg:grid-cols-[252px_minmax(0,1fr)_288px]"}>
          {/* Tools and classes */}
          <div className={(panel === "tools" ? "block" : "hidden") + (focus ? "" : " lg:block") +
            " absolute inset-y-0 left-0 z-20 w-[min(300px,86vw)] overflow-y-auto border-r bg-muted lg:relative lg:w-auto"}>
            <div className="p-2">
              {[
                ["select", "Select", MousePointer2, "Click or drag a shape to move it"],
                ["box", "Box", Square, "Drag across an object to draw a box"],
                ["polygon", "Polygon", Hexagon, "Click around the object, then click the first point"],
                ["joint", "Keypoint", GitCommit, "Click to place a keypoint"],
                ["eraser", "Eraser", Eraser, "Click a shape to remove it"],
                ["ai", "Smart select", Wand2, "Click an object and a model outlines it"],
                ["zeroshot", "Find by text", TextSearch, "Type a name and a model finds matching objects"],
              ].map(([id, label, Icon, hint]) => (
                <button key={id} type="button" onClick={() => pickTool(id)} aria-pressed={activeTool === id} title={hint}
                  className={`flex min-h-10 w-full items-center gap-3 rounded px-3 text-left text-[15px] [@media(pointer:coarse)]:min-h-11 ${activeTool === id ? "bg-primary font-medium text-white" : "hover:bg-ice hover:text-deep"}`}>
                  <Icon size={17} aria-hidden="true" />{label}
                </button>
              ))}
            </div>

            {activeTool === 'ai' ? (
              <div className={group + " space-y-5"} key={aiStateVersion}>
                <div>
                  <p className={groupTitle}>Smart select</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {[['box', 'Box', 'D'], ['polygon', 'Lasso', 'L'], ['fg', 'Include', 'F'], ['bg', 'Exclude', 'B']].map(([id, label, key]) => (
                      <button key={id} type="button" onClick={() => setAiSubTool(id)} aria-pressed={aiSubTool === id}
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
                    : aiSubTool === 'box' ? "Drag around the object, or choose Include and click it."
                    : aiSubTool === 'polygon' ? "Click points around the object."
                    : aiSubTool === 'fg' ? "Click the object. Right-click areas to leave out."
                    : "Click areas to leave out."}
                  {(aiPointsRef.current.length > 0 || aiMetadataRef.current?.confidence != null) && (
                    <span className="mt-1 block tabular-nums">
                      {aiPointsRef.current.filter(p => p.type === 'fg').length} included, {aiPointsRef.current.filter(p => p.type === 'bg').length} excluded
                      {aiMetadataRef.current?.confidence != null && `, ${Math.round(aiMetadataRef.current.confidence * 100)}% confidence`}
                    </span>
                  )}
                </p>
                {aiMaskPolygonRef.current && (
                  <div role="group" aria-label="Show selection as" className="flex border-b">
                    {[['mask', 'Mask'], ['polygon', 'Outline'], ['box', 'Box']].map(([id, label]) => (
                      <button key={id} type="button" aria-pressed={aiViewMode === id} onClick={() => { setAiViewMode(id); drawCanvas(); }} className={segment(aiViewMode === id)}>{label}</button>
                    ))}
                  </div>
                )}
                <div className="flex gap-1.5">
                  <Button size="sm" className="flex-1" onClick={handleAiAccept} disabled={!aiMaskPolygonRef.current || aiProcessing} title="Accept selection (Enter)">Accept</Button>
                  <Button size="sm" variant="outline" onClick={handleAiUndo} disabled={aiHistoryRef.current.length === 0 || aiProcessing}>Undo</Button>
                  <Button size="sm" variant="outline" onClick={handleAiReset} title="Reset selection (R or Esc)">Reset</Button>
                </div>
              </div>
            ) : activeTool === 'zeroshot' ? (
              <form className={group} onSubmit={e => { e.preventDefault(); handleZeroShot(); }}>
                <label htmlFor="find-prompt" className={groupTitle + " block"}>Find by text</label>
                <Input id="find-prompt" value={zeroShotPrompt} onChange={e => setZeroShotPrompt(e.target.value)} placeholder="Such as red shirt" />
                <Button type="submit" size="sm" className="mt-2 w-full" disabled={isZeroShotLoading}>{isZeroShotLoading ? "Searching…" : "Find objects"}</Button>
              </form>
            ) : (
              <p className={group + " text-sm leading-relaxed text-muted-foreground"}>
                {activeTool === 'polygon' ? "Click around the object. Click the first point to finish." :
                  activeTool === 'box' ? "Drag across an object to draw a box." :
                    activeTool === 'joint' ? "Click to place a keypoint." :
                      activeTool === 'eraser' ? "Click a shape to remove it." :
                        "Click or drag a shape to move it."}
              </p>
            )}

            <div className={group}>
              <h2 className={groupTitle}>{annotationType === 'classification' ? 'Labels for this image' : 'Classes'}</h2>
              <div className="-mx-2">
                {dataset?.classes?.map((cls, idx) => {
                  const color = getClassColor(idx);
                  const isAssigned = annotationType === 'classification' && boxes.some(b => b.class_name === cls);
                  const isCurrent = annotationType === 'classification' ? isAssigned : selectedClass === idx;

                  return (
                    <button
                      key={idx}
                      type="button"
                      aria-pressed={isCurrent}
                      onClick={() => {
                        setSelectedClass(idx);
                        if (annotationType === 'classification') {
                          // Toggle classification label
                          if (isAssigned) {
                            const newBoxes = boxes.filter(b => b.class_name !== cls);
                            boxesRef.current = newBoxes;
                            setBoxes(newBoxes);
                          } else {
                            // Provide dummy w/h coordinates to prevent errors in drawing/backend, even though backend ignores them
                            const newBox = { x: 50, y: 50, width: 200, height: 50, class_id: idx, class_name: cls };
                            const newBoxes = [...boxes, newBox];
                            boxesRef.current = newBoxes;
                            setBoxes(newBoxes);
                          }
                        }
                      }}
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
            <div ref={containerRef} className="flex-1 flex items-center justify-center p-4 overflow-hidden relative">
              {currentImage ? (
                <div className="relative w-full h-full flex items-center justify-center" style={{ transform: `scale(${zoom})`, transition: 'transform 0.2s ease' }}>
                  <WorkspaceImage
                    ref={imageRef}
                    loading="eager"
                    src={imageUrl}
                    alt="Annotate"
                    className="hidden"
                    onLoad={(e) => {
                      const canvas = canvasRef.current;
                      const img = e.target;
                      if (canvas && img.complete && img.naturalWidth > 0) {
                        canvas.width = img.naturalWidth;
                        canvas.height = img.naturalHeight;
                        canvas.style.maxWidth = '100%';
                        canvas.style.maxHeight = '100%';
                        canvas.style.width = 'auto';
                        canvas.style.height = 'auto';
                        canvas.style.display = 'block';
                        canvas.offsetHeight;
                        setTimeout(() => drawCanvas(), 50);
                      }
                    }}
                    onError={(e) => console.error("Image failed:", e)}
                  />
                  <canvas
                    ref={canvasRef}
                    onDoubleClick={handleDoubleClick}
                    onMouseDown={(e) => {
                      if (annotationType === 'detection') handleMouseDown(e);
                    }}
                    onMouseMove={(e) => {
                      if (annotationType === 'detection') handleMouseMove(e);
                    }}
                    onMouseUp={(e) => {
                      if (annotationType === 'detection') handleMouseUp(e);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      if (activeTool === 'ai' && annotationType === 'detection') {
                        const { x, y } = getCanvasCoordinates(e);
                        aiHistoryRef.current = [...aiHistoryRef.current, {
                          roughBox: aiRoughBoxRef.current ? { ...aiRoughBoxRef.current } : null,
                          points: [...aiPointsRef.current],
                          maskPolygon: aiMaskPolygonRef.current,
                        }];
                        aiPointsRef.current = [...aiPointsRef.current, { x, y, type: 'bg' }];
                        setAiStateVersion(v => v + 1);
                        drawCanvas();
                        callSmartSegment();
                      }
                    }}
                    onMouseLeave={() => {
                      if (annotationType === 'detection' && isDrawing && startPos) {
                        setIsDrawing(false); setStartPos(null); setCurrentBox(null); cursorPosRef.current = null;
                        setTimeout(() => drawCanvas(), 0);
                      }
                      if (annotationType === 'detection' && activeTool === 'polygon' && currentPointsRef.current.length > 0) {
                        cursorPosRef.current = null;
                        setTimeout(() => drawCanvas(), 0);
                      }
                      if (annotationType === 'detection' && activeTool === 'ai') {
                        if (aiIsDrawingBoxRef.current) {
                          aiIsDrawingBoxRef.current = false;
                          aiCurrentBoxRef.current = null;
                          aiBoxStartRef.current = null;
                          setTimeout(() => drawCanvas(), 0);
                        }
                        if (aiIsDrawingPolygonRef.current) {
                          cursorPosRef.current = null;
                          setTimeout(() => drawCanvas(), 0);
                        }
                        // Reset cursor to sub-tool default on leave
                        if (canvasRef.current) {
                          canvasRef.current.style.cursor = aiSubTool === 'box' ? 'crosshair' : 'cell';
                        }
                      }
                    }}
                    className={`bg-white ${annotationType === 'detection'
                        ? activeTool === 'ai'
                          ? aiSubTool === 'box' ? 'cursor-crosshair' : 'cursor-cell'
                          : 'cursor-crosshair'
                        : 'cursor-default pointer-events-none'}`}
                    style={{ maxWidth: '100%', maxHeight: '100%', display: 'block' }}
                  />
                </div>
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

            {currentImage && <div className="absolute bottom-[136px] right-4 z-20 flex flex-col rounded border border-input bg-white">
              {[["Zoom in", ZoomIn, () => handleZoom(0.25)], ["Zoom out", ZoomOut, () => handleZoom(-0.25)], ["Reset zoom", Maximize, () => setZoom(1)]].map(([label, Icon, action]) => (
                <Button key={label} variant="ghost" size="icon" aria-label={label} title={label} onClick={action}><Icon /></Button>
              ))}
            </div>}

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
                  <Button onClick={() => handleNavigation('prev')} disabled={currentFilteredIndex <= 0} variant="ghost" size="sm"><ArrowLeft /> Previous</Button>
                  <span className="min-w-0 truncate text-sm text-muted-foreground">{currentImage?.original_name}</span>
                  <Button onClick={() => handleNavigation('next')} disabled={currentFilteredIndex >= filteredImages.length - 1} variant="ghost" size="sm">Next <ArrowRight /></Button>
                </div>
              </div>
            )}
          </div>

          {/* Labels and actions */}
          <div className={(panel === "actions" ? "block" : "hidden") + (focus ? "" : " lg:block") +
            " absolute inset-y-0 right-0 z-20 w-[min(320px,90vw)] overflow-y-auto border-l bg-white lg:relative lg:w-auto"}>
            <div className="space-y-2 p-4">
              <Button size="lg" className="w-full" onClick={async () => {
                const success = await handleSaveAnnotations();
                if (success) showToast("Annotations saved");
                else showToast("Failed to save", 'error');
              }}>Save <kbd className="border-white/40 bg-transparent text-white">S</kbd></Button>
              <Button variant={reviewStatus === 'reviewed' ? "secondary" : "outline"} className="w-full" onClick={() => handleSaveAnnotations('reviewed')}>
                {reviewStatus === 'reviewed' ? <><Check /> Reviewed</> : "Mark as reviewed"}
              </Button>
            </div>

            <div className="border-t px-4 py-5">
              <div className="flex min-h-9 items-center justify-between">
                <h2 className="text-lg font-semibold tracking-[-.03em]">Labels <span className="ml-1 font-normal tabular-nums text-muted-foreground">{boxes.length}</span></h2>
                {boxHistory.length > 0 && <Button variant="ghost" size="sm" onClick={undoLast}><RotateCcw /> Undo</Button>}
              </div>
              {boxes.length > 0 ? (
                <ul className="mt-2 border-t">
                  {boxes.map((box, index) => (
                    <li key={index} className="flex items-start gap-3 border-b py-3">
                      <span aria-hidden="true" className="mt-1.5 h-3 w-3 shrink-0" style={{ backgroundColor: getClassColor(box.class_id).stroke }} />
                      <div className="min-w-0 flex-1">
                        <p className="flex items-baseline justify-between gap-2">
                          <span className="truncate text-[15px] font-medium">{box.class_name}</span>
                          <span className="shrink-0 text-[13px] tabular-nums text-muted-foreground">{Math.round(box.width)} × {Math.round(box.height)}</span>
                        </p>
                        <input
                          type="text"
                          value={box.text || ""}
                          maxLength={64}
                          onFocus={() => setBoxHistory(prev => [...prev, boxesRef.current])}
                          onChange={e => handleBoxTextChange(index, e.target.value)}
                          placeholder="Add text it shows"
                          aria-label={`Text written in ${box.class_name} box`}
                          className="mt-0.5 w-full border-b border-transparent bg-transparent py-1 text-sm placeholder:text-muted-foreground hover:border-input focus:border-primary focus:outline-none"
                        />
                      </div>
                      <Button onClick={() => handleDeleteBox(index)} variant="ghost" size="icon" aria-label={`Delete ${box.class_name} label ${index + 1}`} className="-my-1 -mr-2 text-muted-foreground hover:text-destructive"><Trash2 /></Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 border-t py-4 text-[15px] leading-relaxed text-muted-foreground">Nothing labeled on this image. Choose a class and draw on the photo.</p>
              )}
              <div className="mt-4 grid grid-cols-2 gap-2">
                <Button variant="outline" size="sm" onClick={() => {
                  setCopiedBoxes(boxes);
                  showToast(`Copied ${boxes.length} label${boxes.length === 1 ? "" : "s"}`);
                }}><Copy /> Copy</Button>
                <Button variant="outline" size="sm" disabled={!copiedBoxes} onClick={() => {
                  if (copiedBoxes) {
                    setBoxHistory(prev => [...prev, boxes]);
                    const merged = [...boxes, ...copiedBoxes];
                    boxesRef.current = merged;
                    setBoxes(merged);
                    showToast(`Pasted ${copiedBoxes.length} label${copiedBoxes.length === 1 ? "" : "s"}`);
                  }
                }}><Clipboard /> Paste</Button>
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
                ["Auto-label all images", async () => { if (await readyToLeave()) setShowAutoLabel(true); }],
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
        onComplete={() => {
          fetchStats();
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
