"use client";
// Force update

import { useState, useEffect, useRef, useCallback, Suspense, useMemo } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { toast } from 'sonner';
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import AutoLabelModal from "@/components/project/AutoLabelModal";
import { API_ENDPOINTS } from "@/lib/config";
import {
  Save, Trash2, Upload, ChevronLeft, ChevronRight, Home,
  Download, ZoomIn, ZoomOut, RotateCcw, Maximize, Check, Copy, Clipboard, Sparkles, Cpu,
  MousePointer2, Square, Hexagon, GitCommit, Wand2, Eraser, CopyPlus, Layers, AlertTriangle
} from "lucide-react";
import { showError } from "@/lib/errors";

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
// Focus (and select) the text field of the index-th box in the sidebar list.
function focusBoxText(index) {
  const el = document.querySelector(`[data-box-text="${index}"]`);
  if (el) { el.focus(); el.select(); }
}

const annotationSignature = (boxList, status) =>
  JSON.stringify({ status, boxes: boxList });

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
      errors.push("Extreme aspect ratio — likely an accidental stroke.");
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
  const latestImageIndexRequested = useRef(currentImageIndex);
  const [boxHistory, setBoxHistory] = useState([]);
  const [selectedClass, setSelectedClass] = useState(0);
  const [isDrawing, setIsDrawing] = useState(false);
  const [startPos, setStartPos] = useState(null);
  const [currentBox, setCurrentBox] = useState(null);
  const [selectedSplit, setSelectedSplit] = useState(null);
  const [stats, setStats] = useState(null);
  // Box texts typed or loaded this session, offered as suggestions.
  const [knownTexts, setKnownTexts] = useState([]);
  const pendingTextFocusRef = useRef(false);
  const drawCanvasRef = useRef(null);
  const rememberBoxTexts = useCallback((texts) => {
    const fresh = texts.map(t => (t || '').trim()).filter(Boolean);
    if (!fresh.length) return;
    setKnownTexts(prev => {
      const merged = [...new Set([...fresh, ...prev])];
      return merged.length === prev.length && merged.every((t, i) => t === prev[i]) ? prev : merged.slice(0, 500);
    });
  }, []);
  const [zoom, setZoom] = useState(1);
  const [saveStatus, setSaveStatus] = useState(null); // 'saving' | 'saved' | 'error' | null
  const [reviewStatus, setReviewStatus] = useState('annotated'); // 'unlabeled' | 'predicted' | 'annotated' | 'reviewed'
  const [toastMessage, setToastMessage] = useState(null);
  const [showAutoLabel, setShowAutoLabel] = useState(false);
  const [isZeroShotLoading, setIsZeroShotLoading] = useState(false);
  const [zeroShotPrompt, setZeroShotPrompt] = useState("");
  const [copiedBoxes, setCopiedBoxes] = useState(null);
  const initialFilterParam = searchParams.get('filter') || searchParams.get('tab') || 'all';
  const initialFilter = initialFilterParam === 'unannotated' ? 'unlabeled' : initialFilterParam;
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

  const getFilteredIndex = useCallback((originalIndex) => {
    return filteredImages.findIndex(img => img.originalIndex === originalIndex);
  }, [filteredImages]);

  const currentFilteredIndex = getFilteredIndex(currentImageIndex);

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
    setToastMessage({ message, type });
    setTimeout(() => setToastMessage(null), 3000);
  }, []);

  // Initialization useEffect moved below fetchDataset to prevent ReferenceError (TDZ)

  const fetchStats = useCallback(async () => {
    if (!datasetId || !token) return;
    try {
      const response = await fetch(API_ENDPOINTS.DATASETS.STATS(datasetId), {
        headers: { "Authorization": `Bearer ${token}` }
      });
      if (response.ok) setStats(await response.json());
    } catch (error) {
      console.error("Error fetching stats:", error);
    }
  }, [datasetId, token]);

  useEffect(() => {
    if (!datasetId || !token) return;
    fetchStats();
    const interval = setInterval(fetchStats, 5000);
    return () => clearInterval(interval);
  }, [datasetId, token, fetchStats]);

  useEffect(() => {
    if (images.length > 0 && currentImageIndex < images.length) {
      latestImageIndexRequested.current = currentImageIndex;
      loadImage(currentImageIndex);
      setZoom(1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentImageIndex, images.length]);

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
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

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
          showToast('Canceled drawing', 'info');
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
          if (success) showToast('Annotations saved!');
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
            showToast('Undo successful');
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

  const fetchUnannotatedImages = useCallback(async () => {
    if (!datasetId || !token) return;
    try {
      const response = await fetch(API_ENDPOINTS.DATASETS.GET_UNANNOTATED_IMAGES(datasetId), {
        headers: { "Authorization": `Bearer ${token}` }
      });
      if (!response.ok) return;
      const data = await response.json();
      const unannotatedList = (data.images || []).map(img => ({
        ...img,
        status: 'unlabeled',
        annotated: false
      }));

      setImages(prevImages => {
        if (!prevImages || prevImages.length === 0) {
          return unannotatedList;
        }
        const unannotatedIds = new Set(unannotatedList.map(img => img.id));
        const updated = prevImages.map(img => {
          if (unannotatedIds.has(img.id)) {
            return { ...img, status: 'unlabeled', annotated: false };
          } else if (img.status === 'unlabeled' || (!img.status && !img.annotated)) {
            return { ...img, status: 'annotated', annotated: true };
          }
          return img;
        });

        const existingIds = new Set(updated.map(img => img.id));
        for (const uImg of unannotatedList) {
          if (!existingIds.has(uImg.id)) {
            updated.push(uImg);
          }
        }
        return updated;
      });
    } catch (error) {
      console.error("Error fetching unannotated images:", error);
    }
  }, [datasetId, token]);

  const fetchDataset = useCallback(async () => {
    if (!datasetId || !token) return;
    try {
      const response = await fetch(API_ENDPOINTS.DATASETS.GET(datasetId), {
        headers: { "Authorization": `Bearer ${token}` }
      });
      if (!response.ok) throw new Error(`Failed to fetch dataset: ${response.status}`);
      const data = await response.json();
      setDataset(data);
      
      if (filterStatus === 'unlabeled' || filterStatus === 'unannotated') {
        try {
          const unannotatedRes = await fetch(API_ENDPOINTS.DATASETS.GET_UNANNOTATED_IMAGES(datasetId), {
            headers: { "Authorization": `Bearer ${token}` }
          });
          if (unannotatedRes.ok) {
            const unannotatedData = await unannotatedRes.json();
            const unannotatedList = (unannotatedData.images || []).map(img => ({
              ...img,
              status: 'unlabeled',
              annotated: false
            }));
            const unannotatedIds = new Set(unannotatedList.map(img => img.id));
            const merged = (data.images || []).map(img => {
              if (unannotatedIds.has(img.id)) {
                return { ...img, status: 'unlabeled', annotated: false };
              }
              return img.status ? img : { ...img, status: img.annotated ? 'annotated' : 'unlabeled' };
            });
            setImages(merged);
            return;
          }
        } catch (e) {
          console.error("Failed separate fetch of unannotated images:", e);
        }
      }
      setImages(data.images || []);
    } catch (error) {
      console.error("Error fetching dataset:", error);
      showToast("Error loading dataset. Make sure backend is running.", 'error');
    }
  }, [datasetId, token, showToast, filterStatus]);

  useEffect(() => {
    if (datasetId) {
      fetchDataset();
      fetchStats();
    }
  }, [datasetId, fetchDataset, fetchStats]);

  // Fetch unannotated images separately whenever switching to the unlabeled / unannotated tab
  useEffect(() => {
    if ((filterStatus === 'unlabeled' || filterStatus === 'unannotated') && datasetId && token) {
      fetchUnannotatedImages();
    }
  }, [filterStatus, datasetId, token, fetchUnannotatedImages]);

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
    try {
      const response = await fetch(API_ENDPOINTS.ANNOTATIONS.GET_ANNOTATION(datasetId, img.id), {
        headers: { "Authorization": `Bearer ${token}` }
      });
      if (latestImageIndexRequested.current !== index) return;
      if (response.ok) {
        const data = await response.json();
        const fetchedBoxes = data.boxes || [];
        rememberBoxTexts(fetchedBoxes.map(b => b.text));
        boxesRef.current = fetchedBoxes;
        setBoxes(fetchedBoxes);
        setReviewStatus(data.status || 'annotated');
        savedSnapshotRef.current = annotationSignature(fetchedBoxes, data.status || 'annotated');
        setAnnotationType(data.annotation_type || (dataset?.type?.toLowerCase().includes('class') ? 'classification' : 'detection'));
      } else {
        boxesRef.current = [];
        setBoxes([]);
        setReviewStatus('unlabeled');
        savedSnapshotRef.current = annotationSignature([], 'unlabeled');
      }
    } catch (error) {
      if (latestImageIndexRequested.current === index) {
        boxesRef.current = [];
        setBoxes([]);
        setReviewStatus('unlabeled');
        savedSnapshotRef.current = annotationSignature([], 'unlabeled');
      }
    } finally {
      if (latestImageIndexRequested.current === index) {
        isImageLoadingRef.current = false;
        // Arrived here by pressing Enter on the last text field of the
        // previous image: carry on typing in this image's first box.
        if (pendingTextFocusRef.current) {
          pendingTextFocusRef.current = false;
          setTimeout(() => focusBoxText(0), 50);
        }
      }
    }
    setSelectedSplit(img.split || null);
  }, [datasetId, images, token, dataset?.type, rememberBoxTexts]);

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
        showToast(`✅ ${data.uploaded} image${data.uploaded !== 1 ? 's' : ''} uploaded!`);
        fetchDataset();
      } else {
        throw new Error(data.detail || "Upload failed");
      }
    } catch (error) {
      showToast(`❌ Upload error: ${error.message}`, 'error');
    }
  };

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
  }, []);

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
      toast.info('Draw a box or add foreground points first');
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
        toast.error('Smart selection failed — try again');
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
      toast.warning('Add at least one foreground point or draw a box first');
      return;
    }

    if (metadata && metadata.area < 100) {
      toast.warning('Selection too small — refine with foreground points');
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

    toast.success('Smart selection saved!');
    drawCanvas();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataset, selectedClass]);

  const handleAiReset = useCallback(() => {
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
    drawCanvasRef.current?.();
  }, []);

  const handleZeroShot = async () => {
    if (!zeroShotPrompt.trim()) {
      toast.warning("Please enter a text prompt first.");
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
          toast.success(`Found ${newBoxes.length} objects for "${zeroShotPrompt}"`);
        } else {
          toast.info(`No objects found for "${zeroShotPrompt}"`);
        }
      }
    } catch (err) {
      showError(err, "Zero-shot failed");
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

  useEffect(() => {
    const handleDoubleClick = (e) => {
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
        drawCanvasRef.current?.();
      }
    };
    const canvas = canvasRef.current;
    if (canvas) canvas.addEventListener('dblclick', handleDoubleClick);
    return () => { if (canvas) canvas.removeEventListener('dblclick', handleDoubleClick); }
  }, [activeTool, dataset, selectedClass]);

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
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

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
        ctx.font = `bold ${fontSize}px Inter, system-ui, sans-serif`;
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
            ctx.strokeStyle = '#c084fc';
            ctx.lineWidth = 2 * scale;
            ctx.fillStyle = 'rgba(192, 132, 252, 0.15)';
            ctx.fillRect(minX, minY, maxX - minX, maxY - minY);
            ctx.strokeRect(minX, minY, maxX - minX, maxY - minY);
          } else {
            // 'mask' = filled polygon, 'polygon' = outline only
            ctx.strokeStyle = hoverInside ? '#f87171' : '#c084fc';
            ctx.lineWidth = (hoverInside ? 2.5 : 2) * scale;
            ctx.fillStyle = viewMode === 'polygon'
              ? 'rgba(192, 132, 252, 0.08)'
              : (hoverInside ? 'rgba(239, 68, 68, 0.25)' : 'rgba(192, 132, 252, 0.35)');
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
            ctx.fillStyle = dragIdx === vi ? '#f97316' : '#c084fc';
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
        ctx.strokeStyle = '#a78bfa';
        ctx.lineWidth = 2 * scale;
        ctx.setLineDash([6 * scale, 4 * scale]);
        ctx.strokeRect(currentBox.x, currentBox.y, currentBox.width, currentBox.height);
        ctx.fillStyle = 'rgba(167, 139, 250, 0.1)';
        ctx.fillRect(currentBox.x, currentBox.y, currentBox.width, currentBox.height);
        ctx.setLineDash([]);
      }
    } catch (error) {
      console.error("Error drawing canvas:", error);
    }
  }, [currentBox, isDrawing, getClassColor]);
  // Handlers created before drawCanvas exists (or kept across renders) call
  // it through this ref, so they always draw with the current state rather
  // than the drawCanvas of the render they were made in.
  useEffect(() => { drawCanvasRef.current = drawCanvas; }, [drawCanvas]);

  useEffect(() => {
    if (canvasRef.current && imageRef.current?.complete) drawCanvas();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxes, currentBox, isDrawing, currentPoints, activeTool, hoveredBoxIndex, selectedBoxIndex]);

  useEffect(() => {
    if (imageRef.current && imageRef.current.complete && canvasRef.current) drawCanvas();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentImageIndex]);

  // Auto-save useEffect moved below handleSaveAnnotations to prevent ReferenceError (TDZ)

  const handleSaveAnnotations = useCallback(async (statusOverride = null) => {
    if (!images[currentImageIndex] || !dataset || !token) return false;

    // CRITICAL: If the image annotations are still loading from the API,
    // never auto-save since it would overwrite the DB with our temporary empty state!
    if (isImageLoadingRef.current) return false;

    setSaveStatus('saving');

    const naturalWidth = imageRef.current?.naturalWidth || 0;
    const naturalHeight = imageRef.current?.naturalHeight || 0;

    // Safety check: Don't save if dimensions are invalid (prevent div by zero in backend)
    if (naturalWidth === 0 || naturalHeight === 0) {
      console.warn("Cannot save annotations: Image dimensions not available");
      setSaveStatus(null);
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
        savedSnapshotRef.current = annotationSignature(currentBoxesToSave, newStatus);
        setSaveStatus('saved');
        setReviewStatus(newStatus);
        // Update the status of the current image in the images array
        setImages(prevImages => prevImages.map((image, idx) =>
          idx === currentImageIndex ? { ...image, status: newStatus } : image
        ));
        setTimeout(() => setSaveStatus(null), 2000);
        await fetchStats();
        return true;
      } else {
        setSaveStatus('error');
        setTimeout(() => setSaveStatus(null), 3000);
        return false;
      }
    } catch (error) {
      setSaveStatus('error');
      setTimeout(() => setSaveStatus(null), 3000);
      return false;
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
          (data.skipped > 0 ? ` (${data.skipped} already annotated — skipped)` : '')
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
        showError(e);
      }
    } finally {
      setIsPropagating(false);
    }
  }, [dataset, token, images, currentImageIndex, datasetId, propagateMode, annotationType, fetchDataset, fetchStats]);

  // Auto-save when the annotations actually differ from what was last saved.
  //
  // This used to gate on `saveStatus`, which made it re-save forever. saveStatus
  // returns to null 2s after a successful save while the debounce is 1s, so the
  // cycle was: save → 'saved' (effect returns early) → 2s later null → schedule
  // → save again, about every three seconds for as long as an image with any box
  // was open, with nobody touching anything. Each pass cost a POST /save — which
  // re-reads the dataset, re-checks the role on its own connection, upserts, and
  // rewrites the YOLO label file — plus the fetchStats() that follows it.
  //
  // Comparing against the last persisted state fixes that and subsumes the two
  // special cases the old version needed: a freshly loaded image is never dirty,
  // and an image that loaded empty and unlabelled stays that way untouched.
  useEffect(() => {
    if (isImageLoadingRef.current) return;
    if (!datasetId || !images[currentImageIndex]) return;
    if (annotationSignature(boxes, reviewStatus) === savedSnapshotRef.current) return;

    const timeoutId = setTimeout(() => {
      handleSaveAnnotations();
    }, 1000); // 1s debounce

    return () => clearTimeout(timeoutId);
  }, [boxes, reviewStatus, datasetId, images, currentImageIndex, handleSaveAnnotations]);

  // "Done annotating": save the open image only if it changed (saving an
  // untouched empty image would change its status), then go straight to
  // freezing a version, the step that comes after labelling.
  const goCreateVersion = useCallback(async () => {
    if (!datasetId) return;
    if (images[currentImageIndex] && annotationSignature(boxes, reviewStatus) !== savedSnapshotRef.current) {
      await handleSaveAnnotations();
    }
    router.push(`/project/${datasetId}?tab=generate`);
  }, [datasetId, images, currentImageIndex, boxes, reviewStatus, handleSaveAnnotations, router]);

  // When the last image gets its labels, say what comes next, once.
  const prevAnnotatedRef = useRef(null);
  useEffect(() => {
    if (!stats) return;
    const done = stats.annotated_images || 0;
    const total = stats.total_images || 0;
    const prev = prevAnnotatedRef.current;
    prevAnnotatedRef.current = done;
    if (prev !== null && prev < total && done >= total && total > 0) {
      toast.success("Every image is labelled", {
        description: "Next: create a version, which freezes these labels for training.",
        action: { label: "Create version", onClick: goCreateVersion },
        duration: 10000,
      });
    }
  }, [stats, goCreateVersion]);

  const handleNavigation = async (direction) => {
    await handleSaveAnnotations();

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
  // Typing heat numbers box after box: Enter moves to the next box's text
  // (Shift+Enter to the previous); Enter on the last one saves and opens the
  // next image. Numbers already typed are offered as suggestions, since the
  // same heat number appears on many captures.
  const handleBoxTextKeyDown = (e, index) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    rememberBoxTexts([e.currentTarget.value]);
    if (e.shiftKey) {
      if (index > 0) focusBoxText(index - 1);
      return;
    }
    if (index < boxesRef.current.length - 1) {
      focusBoxText(index + 1);
    } else {
      pendingTextFocusRef.current = true;
      // On the last image there is no next one to land in; don't let a later,
      // unrelated image load grab the focus.
      setTimeout(() => { pendingTextFocusRef.current = false; }, 3000);
      e.currentTarget.blur();
      handleNavigation('next');
    }
  };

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
  const counts = images.reduce((acc, img) => {
    const status = img.status || 'unlabeled';
    acc[status] = (acc[status] || 0) + 1;
    acc.all = (acc.all || 0) + 1;
    return acc;
  }, { all: 0, unlabeled: 0, predicted: 0, annotated: 0, reviewed: 0 });

  if (!dataset) {
    return (
      <div className="min-h-screen bg-black text-foreground flex items-center justify-center">
        <div className="text-center">
          <div className="w-16 h-16 border-4 border-primary border-t-transparent rounded-full animate-spin mx-auto mb-4" />
          <p className="text-muted-foreground">Loading dataset...</p>
        </div>
      </div>
    );
  }

  if (!dataset.classes || dataset.classes.length === 0) {
    return (
      <div className="min-h-screen bg-black text-foreground flex items-center justify-center">
        <div className="text-center">
          <p className="text-muted-foreground mb-4">Error: Dataset has no classes defined</p>
          <Button onClick={() => router.push('/dashboard')} className="bg-primary hover:bg-primary/90">
            <Home className="mr-2" /> Return to Dashboard
          </Button>
        </div>
      </div>
    );
  }

  const currentImage = images[currentImageIndex];

  return (
    <div className="h-screen bg-black text-foreground overflow-hidden flex flex-col">
      {/* Toast Notification */}
      {toastMessage && (
        <div className={`fixed top-4 right-4 z-[100] px-4 py-3 rounded-xl shadow-2xl text-sm font-medium animate-slide-up backdrop-blur-xl border ${toastMessage.type === 'error'
          ? 'bg-red-500/20 border-red-500/30 text-red-200'
          : 'bg-emerald-500/20 border-emerald-500/30 text-emerald-200'
          }`}>
          {toastMessage.message}
        </div>
      )}

      {/* Header */}
      <header className="border-b border-white/5 bg-zinc-950/90 backdrop-blur-xl shrink-0 z-50 h-[56px]">
        <div className="px-4 h-full">
          <div className="flex items-center justify-between h-full">
            <div className="flex items-center gap-3">
              <Button
                onClick={() => {
                  if (datasetId) router.push(`/project/${datasetId}`);
                  else router.push('/dashboard');
                }}
                variant="ghost"
                size="sm"
                className="text-gray-400 hover:text-white"
              >
                <ChevronLeft className="mr-1" />
                Back
              </Button>
              <div className="h-6 w-px bg-white/10" />
              <div>
                <h1 className="text-sm font-semibold">{dataset?.name || 'Loading...'}</h1>
                <p className="text-[11px] text-muted-foreground flex items-center gap-1.5">
                  <span className={filterStatus !== 'all' ? 'text-indigo-400 font-medium' : ''}>
                    {currentFilteredIndex + 1} / {filteredImages.length}
                  </span>
                  {filterStatus !== 'all' && <span className="text-gray-600 text-[10px] uppercase">({filterStatus})</span>}
                  {selectedSplit && <span className="ml-1">• <span className="capitalize">{selectedSplit}</span></span>}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {/* Save Status Indicator */}
              {saveStatus && (
                <Badge variant="outline" className={`text-xs ${saveStatus === 'saving' ? 'border-amber-500/30 text-amber-400' :
                  saveStatus === 'saved' ? 'border-emerald-500/30 text-emerald-400' :
                    'border-red-500/30 text-red-400'
                  }`}>
                  {saveStatus === 'saving' ? '● Saving...' : saveStatus === 'saved' ? '✓ Saved' : '✕ Error'}
                </Badge>
              )}

              {stats && (
                <Badge variant="outline" className="border-white/10 text-xs">
                  {stats.annotated_images || 0}/{stats.total_images || 0} done
                </Badge>
              )}
              {datasetId && stats && (
                <Button
                  size="sm"
                  onClick={goCreateVersion}
                  disabled={!stats.annotated_images}
                  title={stats.annotated_images ? "Save and create a version to train on" : "Label at least one image first"}
                  className={`h-7 text-xs ${stats.total_images > 0 && stats.annotated_images >= stats.total_images
                    ? "bg-emerald-600 hover:bg-emerald-500 text-white"
                    : "bg-white/10 hover:bg-white/15 text-gray-200"}`}
                >
                  Done annotating <ChevronRight className="w-3.5 h-3.5 ml-1" /> Create version
                </Button>
              )}
              <Badge className="bg-indigo-500/20 text-indigo-300 border-indigo-500/30 text-xs">
                {boxesRef.current.length} box{boxesRef.current.length !== 1 ? 'es' : ''}
              </Badge>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 min-h-0 overflow-hidden">
        <div className="grid grid-cols-[280px_1fr_280px] h-full">

          {/* Left Sidebar - Filters & Classes */}
          <div className="border-r border-white/10 bg-black/60 backdrop-blur-xl flex flex-col h-full shadow-2xl relative z-10">

            {/* Filter Section */}
            <div className="p-5 border-b border-white/10 space-y-4">
              <div>
                <h3 className="font-medium text-xs text-gray-500 uppercase tracking-wider mb-2 px-1">Filter Images</h3>
                <Select value={filterStatus} onValueChange={setFilterStatus}>
                  <SelectTrigger className="w-full h-8 text-xs bg-white/5 border-white/10">
                    <SelectValue placeholder="Filter status" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">
                      <div className="flex items-center justify-between w-full min-w-[140px]">
                        <span>All Images</span>
                        <span className="text-xs text-muted-foreground ml-2">{counts.all}</span>
                      </div>
                    </SelectItem>
                    <SelectItem value="unlabeled">
                      <div className="flex items-center justify-between w-full min-w-[140px]">
                        <span className="flex items-center gap-2"><span className="w-1.5 h-1.5 rounded-full bg-gray-500" /> Unlabeled / Unannotated</span>
                        <span className="text-xs text-muted-foreground ml-2">{counts.unlabeled}</span>
                      </div>
                    </SelectItem>
                    <SelectItem value="predicted">
                      <div className="flex items-center justify-between w-full min-w-[140px]">
                        <span className="flex items-center gap-2"><span className="w-1.5 h-1.5 rounded-full bg-purple-500" /> Predicted</span>
                        <span className="text-xs text-muted-foreground ml-2">{counts.predicted}</span>
                      </div>
                    </SelectItem>
                    <SelectItem value="annotated">
                      <div className="flex items-center justify-between w-full min-w-[140px]">
                        <span className="flex items-center gap-2"><span className="w-1.5 h-1.5 rounded-full bg-indigo-500" /> Annotated</span>
                        <span className="text-xs text-muted-foreground ml-2">{counts.annotated}</span>
                      </div>
                    </SelectItem>
                    <SelectItem value="reviewed">
                      <div className="flex items-center justify-between w-full min-w-[140px]">
                        <span className="flex items-center gap-2"><span className="w-1.5 h-1.5 rounded-full bg-emerald-500" /> Reviewed</span>
                        <span className="text-xs text-muted-foreground ml-2">{counts.reviewed}</span>
                      </div>
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Quick Train Button */}
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full h-8 text-xs border-dashed border-white/20 hover:border-emerald-500/50 hover:bg-emerald-500/10 hover:text-emerald-400 mb-2"
                  onClick={async () => {
                    if (!datasetId) return;
                    const toastId = toast.loading("Starting micro-training...");
                    try {
                      const formData = new FormData();
                      // dataset_yaml is handled by backend for existing datasets
                      formData.append("dataset_id", datasetId);
                      formData.append("model_name", "yolov8n.pt");
                      formData.append("epochs", "10"); // Micro training
                      formData.append("batch_size", "16");
                      formData.append("img_size", "416"); // Smaller for speed
                      formData.append("device", "cpu"); // Force CPU if needed or auto

                      // We need a way to tell backend to use existing dataset content
                      // For now, let's assume standard training endpoint handles 'dataset_id' 
                      // If not, we might need a specific/new endpoint or modify the existing one.
                      // Let's modify the existing start endpoint to accept dataset_id instead of yaml upload

                      const res = await fetch(API_ENDPOINTS.TRAINING.START_MICRO, {
                        method: "POST",
                        headers: { "Authorization": `Bearer ${token}` },
                        body: formData // Content-Type header specific for FormData not needed, browser sets it
                      });

                      if (res.ok) {
                        const data = await res.json();
                        toast.dismiss(toastId);
                        toast.success(`Micro-training started! (Job: ${data.job_id})`);
                      } else {
                        throw new Error("Failed to start");
                      }
                    } catch (e) {
                      console.error(e);
                      toast.dismiss(toastId);
                      toast.error("Failed to start micro-training");
                    }
                  }}
                >
                  <Cpu className="w-3 h-3 mr-1.5" />
                  Train Assistant (10 ep)
                </Button>

                <Button
                  variant="outline"
                  size="sm"
                  className="w-full h-8 text-xs border-dashed border-white/20 hover:border-indigo-500/50 hover:bg-indigo-500/10 hover:text-indigo-400"
                  onClick={async () => {
                    if (!datasetId) return;
                    const toastId = toast.loading("Analyzing dataset uncertainty...");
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

                        setImages(sorted);
                        setCurrentImageIndex(0);
                        setFilterStatus('unlabeled'); // Switch to unlabeled to see the sorted ones
                        toast.dismiss(toastId);
                        toast.success(`Sorted by uncertainty! (${data.analyzed_count} images analyzed)`);
                      } else {
                        toast.dismiss(toastId);
                        toast.info("No unlabeled images to analyze");
                      }
                    } catch (e) {
                      console.error(e);
                      toast.dismiss(toastId);
                      toast.error("Failed to analyze uncertainty");
                    }
                  }}
                >
                  <Sparkles className="w-3 h-3 mr-1.5" />
                  Active Learning Sort
                </Button>
              </div>

              <div className="pt-2 border-t border-white/5 space-y-2">
                {activeTool === 'ai' ? (
                  <div className="space-y-3" key={aiStateVersion}>
                    <p className="text-[10px] text-purple-400 font-semibold uppercase tracking-wider px-1">Smart Selection</p>

                    <div className="grid grid-cols-4 gap-1.5">
                      {[
                        { id: 'box', label: 'Draw Box', icon: '⬚', key: 'D' },
                        { id: 'polygon', label: 'Polygon', icon: '⬡', key: 'L' },
                        { id: 'fg', label: 'Foreground', icon: '+', key: 'F' },
                        { id: 'bg', label: 'Background', icon: '−', key: 'B' },
                      ].map(t => (
                        <button
                          key={t.id}
                          onClick={() => setAiSubTool(t.id)}
                          className={`relative flex flex-col items-center justify-center p-2 rounded-lg border text-center transition-all ${aiSubTool === t.id
                            ? t.id === 'fg' ? 'bg-emerald-600/30 border-emerald-500/60 text-emerald-300'
                              : t.id === 'bg' ? 'bg-red-600/30 border-red-500/60 text-red-300'
                                : 'bg-orange-600/30 border-orange-500/60 text-orange-300'
                            : 'bg-black/30 border-white/5 text-gray-500 hover:text-gray-300 hover:bg-white/5'}`}
                        >
                          <span className="text-sm font-bold leading-none mb-0.5">{t.icon}</span>
                          <span className="text-[9px] font-medium">{t.label}</span>
                          <span className="absolute top-0.5 right-1 text-[8px] opacity-40 font-mono">{t.key}</span>
                        </button>
                      ))}
                    </div>

                    <div className={`px-1 py-1.5 rounded-lg border text-center transition-colors ${
                      aiProcessing ? 'bg-purple-500/10 border-purple-500/20' :
                      aiMaskPolygonRef.current ? 'bg-emerald-500/10 border-emerald-500/30' :
                      aiRoughBoxRef.current ? 'bg-orange-500/10 border-orange-500/20' :
                      'bg-black/30 border-white/5'
                    }`}>
                      {aiProcessing ? (
                        <span className="text-[10px] text-purple-400 animate-pulse">Analyzing selection…</span>
                      ) : aiMaskPolygonRef.current ? (
                        <span className="text-[10px] text-emerald-400 font-medium">✓ Ready — F/B to refine, Enter to confirm</span>
                      ) : aiRoughBoxRef.current ? (
                        <span className="text-[10px] text-orange-300">Box drawn — click foreground points to refine</span>
                      ) : (
                        <span className="text-[10px] text-gray-500">
                          {aiSubTool === 'box' ? 'Drag a region, or switch to fg and click directly' : aiSubTool === 'polygon' ? 'Click points to draw a polygon around the object' : aiSubTool === 'fg' ? 'Left-click: foreground · Right-click: background' : 'Click outside the object to exclude'}
                        </span>
                      )}
                    </div>

                    {(aiPointsRef.current.length > 0 || aiRoughBoxRef.current) && (
                      <div className="flex gap-1 flex-wrap text-[9px] text-gray-500 px-1">
                        {aiRoughBoxRef.current && <span className="px-1.5 py-0.5 bg-orange-500/10 border border-orange-500/20 rounded text-orange-400">box</span>}
                        {aiPointsRef.current.filter(p => p.type === 'fg').length > 0 && (
                          <span className="px-1.5 py-0.5 bg-emerald-500/10 border border-emerald-500/20 rounded text-emerald-400">+{aiPointsRef.current.filter(p => p.type === 'fg').length} fg</span>
                        )}
                        {aiPointsRef.current.filter(p => p.type === 'bg').length > 0 && (
                          <span className="px-1.5 py-0.5 bg-red-500/10 border border-red-500/20 rounded text-red-400">−{aiPointsRef.current.filter(p => p.type === 'bg').length} bg</span>
                        )}
                        {aiMetadataRef.current?.confidence != null && (
                          <span className="px-1.5 py-0.5 bg-purple-500/10 border border-purple-500/20 rounded text-purple-300 ml-auto">
                            {Math.round(aiMetadataRef.current.confidence * 100)}% conf
                          </span>
                        )}
                      </div>
                    )}

                    {/* View mode toggle */}
                    {aiMaskPolygonRef.current && (
                      <div className="space-y-1">
                        <p className="text-[10px] text-gray-500 px-1">View</p>
                        <div className="grid grid-cols-3 gap-1">
                          {[
                            { id: 'mask', label: 'Mask' },
                            { id: 'polygon', label: 'Outline' },
                            { id: 'box', label: 'BBox' },
                          ].map(v => (
                            <button
                              key={v.id}
                              onClick={() => { setAiViewMode(v.id); drawCanvas(); }}
                              className={`py-1 rounded text-[9px] font-medium border transition-all ${
                                aiViewMode === v.id
                                  ? 'bg-purple-600/30 border-purple-500/60 text-purple-200'
                                  : 'bg-black/30 border-white/5 text-gray-500 hover:text-gray-300 hover:bg-white/5'
                              }`}
                            >
                              {v.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Class assignment — shown when a mask is ready */}
                    {aiMaskPolygonRef.current && dataset?.classes?.length > 0 && (
                      <div className="space-y-1">
                        <p className="text-[10px] text-gray-500 px-1">Assign class</p>
                        <div className="flex flex-wrap gap-1">
                          {dataset.classes.map((cls, idx) => (
                            <button
                              key={idx}
                              onClick={() => setSelectedClass(idx)}
                              className={`px-2 py-0.5 rounded text-[10px] font-medium border transition-all ${
                                selectedClass === idx
                                  ? 'bg-purple-600/40 border-purple-500/60 text-purple-200'
                                  : 'bg-black/30 border-white/10 text-gray-400 hover:text-gray-200 hover:bg-white/5'
                              }`}
                            >
                              {cls}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        onClick={handleAiAccept}
                        disabled={!aiMaskPolygonRef.current || aiProcessing}
                        className="flex flex-col items-center justify-center py-2 rounded-lg border border-emerald-500/40 bg-emerald-600/20 text-emerald-300 hover:bg-emerald-600/30 disabled:opacity-30 disabled:cursor-not-allowed text-[9px] font-medium transition-all"
                        title="Accept selection (Enter)"
                      >
                        <span className="text-base leading-none mb-0.5">✓</span>Accept
                      </button>
                      <button
                        onClick={handleAiUndo}
                        disabled={aiHistoryRef.current.length === 0 || aiProcessing}
                        className="flex flex-col items-center justify-center py-2 rounded-lg border border-white/10 bg-white/5 text-gray-400 hover:text-gray-200 hover:bg-white/10 disabled:opacity-30 disabled:cursor-not-allowed text-[9px] font-medium transition-all"
                      >
                        <span className="text-base leading-none mb-0.5">↩</span>Undo
                      </button>
                      <button
                        onClick={handleAiReset}
                        className="flex flex-col items-center justify-center py-2 rounded-lg border border-white/10 bg-white/5 text-gray-400 hover:text-red-400 hover:border-red-500/30 hover:bg-red-500/10 text-[9px] font-medium transition-all"
                        title="Reset selection (R/Esc)"
                      >
                        <span className="text-base leading-none mb-0.5">✕</span>Reset
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="text-[10px] text-gray-500 mt-1 text-center flex items-center justify-center h-8">
                    {activeTool === 'polygon' ? "Click points to define polygon, click start to finish" :
                      activeTool === 'box' ? "Click and drag to draw a bounding box" :
                        activeTool === 'joint' ? "Click to place a keypoint/joint" :
                          "Click or drag on an annotation to move it"}
                  </p>
                )}
              </div>

            </div>

            <div className="flex-1 overflow-y-auto custom-scrollbar p-6 bg-zinc-950/30 backdrop-blur-xl">
              {/* Tools Selection */}
              <div>
                <h3 className="font-medium text-xs text-gray-500 uppercase tracking-wider mb-3 px-1">Tools</h3>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    onClick={() => { setActiveTool('select'); setIsDrawing(false); currentPointsRef.current = []; setCurrentPoints([]); cursorPosRef.current = null; }}
                    className={`flex flex-col items-center justify-center p-2 rounded-lg transition-all border ${activeTool === 'select' ? 'bg-indigo-600 text-white shadow-sm border-transparent' : 'bg-black/40 text-gray-400 hover:text-gray-200 hover:bg-white/5 border-white/5'}`}
                    title="Select & Move: Click or drag shapes"
                  >
                    <MousePointer2 className="w-4 h-4 mb-1" />
                    <span className="text-[10px] font-medium">Select</span>
                  </button>
                  <button
                    onClick={() => { setActiveTool('box'); setIsDrawing(false); currentPointsRef.current = []; setCurrentPoints([]); setCurrentBox(null); setStartPos(null); cursorPosRef.current = null; }}
                    className={`flex flex-col items-center justify-center p-2 rounded-lg transition-all border ${activeTool === 'box' ? 'bg-indigo-600 text-white shadow-sm border-transparent' : 'bg-black/40 text-gray-400 hover:text-gray-200 hover:bg-white/5 border-white/5'}`}
                    title="Bounding Box: Click and drag to draw a box"
                  >
                    <Square className="w-4 h-4 mb-1" />
                    <span className="text-[10px] font-medium">Box</span>
                  </button>
                  <button
                    onClick={() => { setActiveTool('polygon'); setIsDrawing(false); currentPointsRef.current = []; setCurrentPoints([]); cursorPosRef.current = null; }}
                    className={`flex flex-col items-center justify-center p-2 rounded-lg transition-all border ${activeTool === 'polygon' ? 'bg-indigo-600 text-white shadow-sm border-transparent' : 'bg-black/40 text-gray-400 hover:text-gray-200 hover:bg-white/5 border-white/5'}`}
                    title="Polygon/Line: Click to add points, click start to finish"
                  >
                    <Hexagon className="w-4 h-4 mb-1" />
                    <span className="text-[10px] font-medium">Draw Lines</span>
                  </button>
                  <button
                    onClick={() => { setActiveTool('joint'); setIsDrawing(false); currentPointsRef.current = []; setCurrentPoints([]); cursorPosRef.current = null; }}
                    className={`flex flex-col items-center justify-center p-2 rounded-lg transition-all border ${activeTool === 'joint' ? 'bg-indigo-600 text-white shadow-sm border-transparent' : 'bg-black/40 text-gray-400 hover:text-gray-200 hover:bg-white/5 border-white/5'}`}
                    title="Joint Lines (Keypoints): Click to place a joint"
                  >
                    <GitCommit className="w-4 h-4 mb-1" />
                    <span className="text-[10px] font-medium">Joints</span>
                  </button>
                  <button
                    onClick={() => { setActiveTool('eraser'); setIsDrawing(false); currentPointsRef.current = []; setCurrentPoints([]); cursorPosRef.current = null; }}
                    className={`flex flex-col items-center justify-center p-2 rounded-lg transition-all border ${activeTool === 'eraser' ? 'bg-red-600 text-white shadow-sm border-transparent' : 'bg-black/40 text-gray-400 hover:text-gray-200 hover:bg-white/5 border-white/5'}`}
                    title="Eraser: Click on an annotation to remove it"
                  >
                    <Eraser className="w-4 h-4 mb-1" />
                    <span className="text-[10px] font-medium">Eraser</span>
                  </button>
                  <button
                    onClick={() => { setActiveTool('ai'); setIsDrawing(false); currentPointsRef.current = []; setCurrentPoints([]); setCurrentBox(null); }}
                    className={`flex flex-col items-center justify-center p-2 rounded-lg transition-all col-span-3 border border-dashed ${activeTool === 'ai' ? 'bg-purple-600 text-white shadow-sm border-transparent' : 'bg-black/40 text-purple-400 hover:text-purple-300 hover:bg-white/5 border-white/5'}`}
                    title="AI Mode: Click an object to auto-segment"
                  >
                    <Wand2 className="w-4 h-4 mb-1" />
                    <span className="text-[10px] font-medium">AI Smart Mode</span>
                  </button>
                  <button
                    onClick={() => { setActiveTool('zeroshot'); setIsDrawing(false); currentPointsRef.current = []; setCurrentPoints([]); setCurrentBox(null); }}
                    className={`flex flex-col items-center justify-center p-2 rounded-lg transition-all col-span-3 border border-dashed ${activeTool === 'zeroshot' ? 'bg-fuchsia-600 text-white shadow-sm border-transparent' : 'bg-black/40 text-fuchsia-400 hover:text-fuchsia-300 hover:bg-white/5 border-white/5'}`}
                    title="Zero-Shot Magic: Find objects using text prompts"
                  >
                    <Sparkles className="w-4 h-4 mb-1" />
                    <span className="text-[10px] font-medium">Text to Box (Zero-Shot)</span>
                  </button>
                </div>
              </div>

              {activeTool === 'zeroshot' && (
                <div className="mt-4 p-3 bg-fuchsia-500/10 border border-fuchsia-500/20 rounded-lg">
                  <h3 className="font-medium text-[11px] text-fuchsia-300 uppercase tracking-wider mb-2">Zero-Shot Annotator</h3>
                  <p className="text-[10px] text-fuchsia-200/70 mb-3 leading-tight">
                    Powered by Vision-Language Models. Type what you want to find (e.g. &quot;cars&quot;, &quot;red shirt&quot;).
                  </p>
                  <div className="flex gap-2">
                    <Input
                      value={zeroShotPrompt}
                      onChange={e => setZeroShotPrompt(e.target.value)}
                      onKeyDown={e => e.key === 'Enter' && handleZeroShot()}
                      placeholder="Find all..."
                      className="bg-black/40 border-fuchsia-500/30 text-xs h-8 text-white focus-visible:ring-fuchsia-500"
                    />
                    <Button 
                      onClick={handleZeroShot}
                      disabled={isZeroShotLoading}
                      className="h-8 px-3 bg-fuchsia-600 hover:bg-fuchsia-500 text-white text-xs"
                    >
                      {isZeroShotLoading ? <span className="animate-spin mr-1">⚪</span> : <Sparkles className="w-3 h-3 mr-1" />}
                      Find
                    </Button>
                  </div>
                </div>
              )}

              {/* Annotation Mode Toggle */}
              <div>
                <h3 className="font-medium text-xs text-gray-500 uppercase tracking-wider mb-2 px-1">Mode</h3>
                <div className="flex bg-black/40 rounded-lg p-1 border border-white/5">
                  <button
                    onClick={() => setAnnotationType('detection')}
                    className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-all ${annotationType === 'detection' ? 'bg-indigo-600 text-white shadow-sm' : 'text-gray-400 hover:text-gray-200 hover:bg-white/5'}`}
                  >
                    Detection
                  </button>
                  <button
                    onClick={() => setAnnotationType('classification')}
                    className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-all ${annotationType === 'classification' ? 'bg-emerald-600 text-white shadow-sm' : 'text-gray-400 hover:text-gray-200 hover:bg-white/5'}`}
                  >
                    Classification
                  </button>
                </div>
              </div>

              <div>
                <h3 className="font-medium text-xs text-gray-500 uppercase tracking-wider mb-2 px-1">
                  {annotationType === 'classification' ? 'Assign Labels' : 'Classes'}
                </h3>
                {dataset?.classes?.map((cls, idx) => {
                  const color = getClassColor(idx);
                  const isAssigned = annotationType === 'classification' && boxes.some(b => b.class_name === cls);

                  return (
                    <button
                      key={idx}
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
                      className={`w-full text-left px-3 py-2 rounded-lg text-sm transition-all flex items-center justify-between gap-2 mb-1 ${isAssigned
                        ? 'bg-emerald-500/20 border border-emerald-500/50 text-emerald-300'
                        : selectedClass === idx
                          ? 'bg-white/10 text-white border border-transparent'
                          : 'hover:bg-white/5 text-gray-400 hover:text-gray-200 border border-transparent'
                        }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="w-3 h-3 rounded-sm flex-shrink-0" style={{ backgroundColor: color.stroke }} />
                        <span className="truncate">{cls}</span>
                      </div>
                      <span className="text-[10px] text-gray-600 flex-shrink-0">{idx + 1}</span>
                    </button>
                  );
                })}
              </div>

              <div className="pt-3 border-t border-white/5">
                <h3 className="font-medium text-xs text-gray-500 uppercase tracking-wider mb-2 px-1">Shortcuts</h3>
                <div className="text-[11px] text-gray-500 space-y-1.5 px-1">
                  {[
                    ["Navigate", "← →"],
                    ["Save", "S"],
                    ["Delete last", "Del"],
                    ["Undo", "⌘Z"],
                    ["Select class", "1-9"],
                    ["Copy all boxes", "⌘C"],
                    ["Paste onto image", "⌘V"],
                    ["Cancel drawing", "Esc"],
                  ].map(([label, keys]) => (
                    <div key={label} className="flex justify-between gap-2">
                      <span>{label}</span>
                      <kbd className="bg-white/5 px-1.5 py-0.5 rounded text-gray-400 shrink-0">{keys}</kbd>
                    </div>
                  ))}
                </div>
                {activeTool === 'ai' && (
                  <div className="mt-3 pt-3 border-t border-white/5">
                    <h4 className="font-medium text-[10px] text-gray-500 uppercase tracking-wider mb-2 px-1">Smart tool</h4>
                    <div className="text-[11px] text-gray-500 space-y-1.5 px-1">
                      {[
                        ["Accept mask", "Enter"],
                        ["Lasso", "L"],
                        ["Add region", "F"],
                        ["Remove region", "B"],
                        ["Reset", "R"],
                      ].map(([label, keys]) => (
                        <div key={label} className="flex justify-between gap-2">
                          <span>{label}</span>
                          <kbd className="bg-white/5 px-1.5 py-0.5 rounded text-gray-400 shrink-0">{keys}</kbd>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Center - Canvas */}
          <div className="bg-zinc-900/50 relative flex flex-col h-full overflow-hidden">
            <div ref={containerRef} className="flex-1 flex items-center justify-center p-4 overflow-hidden relative">
              {currentImage ? (
                <div className="relative w-full h-full flex items-center justify-center" style={{ transform: `scale(${zoom})`, transition: 'transform 0.2s ease' }}>
                  <img
                    ref={imageRef}
                    src={API_ENDPOINTS.ANNOTATIONS.GET_IMAGE(datasetId, currentImage.filename, token)}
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
                    className={`border border-white/5 shadow-2xl rounded bg-black ${annotationType === 'detection'
                        ? activeTool === 'ai'
                          ? aiSubTool === 'box' ? 'cursor-crosshair' : 'cursor-cell'
                          : 'cursor-crosshair'
                        : 'cursor-default pointer-events-none'}`}
                    style={{ maxWidth: '100%', maxHeight: '100%', display: 'block' }}
                  />
                </div>
              ) : (
                <div className="text-center">
                  <p className="text-muted-foreground mb-4">
                    {filterStatus !== 'all' ? `No ${filterStatus} images found` : "No images available"}
                  </p>
                  <Button onClick={() => fileInputRef.current?.click()}>Upload Images</Button>
                  <Input ref={fileInputRef} type="file" multiple accept="image/*" onChange={handleUploadImages} className="hidden" />
                </div>
              )}
            </div>

            {/* Zoom Controls */}
            <div className="absolute bottom-20 right-4 flex flex-col gap-1 z-20">
              <Button variant="ghost" size="icon" aria-label="Zoom in" onClick={() => handleZoom(0.25)} className="h-8 w-8 bg-black/60 backdrop-blur-sm border border-white/10 text-white hover:bg-white/10">
                <ZoomIn className="w-3.5 h-3.5" />
              </Button>
              <Button variant="ghost" size="icon" aria-label="Zoom out" onClick={() => handleZoom(-0.25)} className="h-8 w-8 bg-black/60 backdrop-blur-sm border border-white/10 text-white hover:bg-white/10">
                <ZoomOut className="w-3.5 h-3.5" />
              </Button>
              <Button variant="ghost" size="icon" aria-label="Reset zoom" onClick={() => setZoom(1)} className="h-8 w-8 bg-black/60 backdrop-blur-sm border border-white/10 text-white hover:bg-white/10">
                <Maximize className="w-3.5 h-3.5" />
              </Button>
            </div>

            {/* Bottom Navigation + Thumbnails */}
            {images.length > 0 && (
              <div className="border-t border-white/5 bg-zinc-950/80 backdrop-blur-sm shrink-0">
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
                    <div
                      key={img.id || `img-${idx}`}
                      onClick={async () => {
                        await handleSaveAnnotations();
                        const originalIdx = img.originalIndex;
                        setCurrentImageIndex(originalIdx);
                      }}
                      className={`flex-shrink-0 w-12 h-12 rounded-lg overflow-hidden border-2 transition-all hover:opacity-100 relative ${img.originalIndex === currentImageIndex
                        ? 'border-indigo-500 opacity-100 scale-105'
                        : 'border-white/5 opacity-50 hover:border-white/20'
                        }`}
                    >
                      <img
                        src={API_ENDPOINTS.ANNOTATIONS.GET_THUMBNAIL(datasetId, img.filename, token, 160)}
                        alt={img.original_name}
                        className="w-full h-full object-cover"
                        loading="lazy"
                      />
                      {/* Status Dot */}
                      {img.status && img.status !== 'unlabeled' && (
                        <div className={`absolute bottom-1 right-1 w-2 h-2 rounded-full ring-1 ring-black ${img.status === 'predicted' ? 'bg-purple-500' :
                          img.status === 'annotated' ? 'bg-indigo-500' :
                            img.status === 'reviewed' ? 'bg-emerald-500' : 'bg-gray-500'
                          }`} />
                      )}
                    </div>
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
                    <div className="w-full text-center text-xs text-gray-500 py-4">
                      No images match filter &quot;{filterStatus}&quot;
                    </div>
                  )}
                </div>

                {/* Navigation */}
                <div className="h-10 flex items-center justify-between px-4 border-t border-white/5">
                  <Button
                    onClick={() => handleNavigation('prev')}
                    disabled={currentFilteredIndex <= 0}
                    variant="ghost" size="sm" className="h-7 text-xs text-gray-400"
                  >
                    <ChevronLeft className="mr-1" /> Prev
                  </Button>
                  <span className="text-xs text-gray-500 truncate max-w-[200px]">{currentImage?.original_name}</span>
                  <Button
                    onClick={() => handleNavigation('next')}
                    disabled={currentFilteredIndex >= filteredImages.length - 1}
                    variant="ghost" size="sm" className="h-7 text-xs text-gray-400"
                  >
                    Next <ChevronRight className="ml-1" />
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* Right Sidebar - Annotations & Actions */}
          <div className="border-l border-white/10 bg-black/60 backdrop-blur-xl p-5 overflow-y-auto custom-scrollbar space-y-6 shadow-2xl relative z-10">
            {/* Review Controls */}
            <div className="p-4 bg-white/5 backdrop-blur-md rounded-xl border border-white/10 space-y-3 mb-4 shadow-inner">
              <h3 className="font-medium text-xs text-gray-500 uppercase tracking-wider mb-2">Review</h3>
              <Button
                onClick={() => handleSaveAnnotations('reviewed')}
                className={`w-full h-8 text-xs ${reviewStatus === 'reviewed' ? 'bg-emerald-600 hover:bg-emerald-500' : 'bg-white/10 hover:bg-white/20'}`}
              >
                <Check className="mr-1.5" />
                {reviewStatus === 'reviewed' ? 'Reviewed' : 'Mark as Reviewed'}
              </Button>
            </div>

            <div className="space-y-2">
              {/* Split Selection */}
              <div>
                <h3 className="font-medium text-xs text-gray-500 uppercase tracking-wider mb-2 px-1">Dataset Split</h3>
                <Select value={selectedSplit || "unassigned"} onValueChange={(val) => {
                  setSelectedSplit(val === "unassigned" ? null : val);
                  showToast(`Assigned to ${val === "unassigned" ? "none" : val} split`);
                }}>
                  <SelectTrigger className="w-full h-8 text-xs bg-white/5 border-white/10">
                    <SelectValue placeholder="Assign Split" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unassigned">Unassigned (Auto)</SelectItem>
                    <SelectItem value="train">Train</SelectItem>
                    <SelectItem value="valid">Validation</SelectItem>
                    <SelectItem value="test">Test</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="grid grid-cols-2 gap-2 mt-4">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 text-xs border border-white/5"
                  onClick={() => {
                    setCopiedBoxes(boxes);
                    showToast(`Copied ${boxes.length} boxes`);
                  }}
                >
                  <Copy className="mr-1.5" /> Copy
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 text-xs border border-white/5"
                  disabled={!copiedBoxes}
                  onClick={() => {
                    if (copiedBoxes) {
                      setBoxHistory(prev => [...prev, boxes]);
                      const merged = [...boxes, ...copiedBoxes];
                      boxesRef.current = merged;
                      setBoxes(merged);
                      showToast(`Pasted ${copiedBoxes.length} boxes`);
                    }
                  }}
                >
                  <Clipboard className="mr-1.5" /> Paste
                </Button>
              </div>

              <Button onClick={async () => {
                const success = await handleSaveAnnotations();
                if (success) showToast("Annotations saved!");
                else showToast("Failed to save", 'error');
              }} className="w-full bg-indigo-600 hover:bg-indigo-500 h-9 text-sm">
                <Save className="mr-2 w-3.5 h-3.5" /> Save
              </Button>
              {/* Apply to All Images */}
              <Button
                onClick={() => setShowPropagateModal(true)}
                disabled={boxes.length === 0}
                className="w-full h-9 text-sm bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-500 hover:to-orange-500 disabled:opacity-40 disabled:cursor-not-allowed border-0"
              >
                <CopyPlus className="mr-2 w-3.5 h-3.5" /> Apply to All Images
              </Button>
              <Button
                onClick={() => setShowAutoLabel(true)}
                className="w-full bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 h-9 text-sm border-0"
              >
                <Sparkles className="mr-2 w-3.5 h-3.5" /> Auto Label
              </Button>
              <Button
                onClick={goCreateVersion}
                disabled={!datasetId}
                variant="outline"
                className="w-full border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-300 h-9 text-sm"
              >
                <GitCommit className="mr-2 w-3.5 h-3.5" /> Done: Create Version
              </Button>
              {boxes.length > 0 && (
                <Button
                  onClick={handleClearAllBoxes}
                  variant="outline"
                  className="w-full border-red-500/30 bg-red-500/10 hover:bg-red-500/20 text-red-300 h-9 text-sm transition-colors"
                >
                  <Trash2 className="mr-2 w-3.5 h-3.5 text-red-400" /> Clear Current Image
                </Button>
              )}
              {boxHistory.length > 0 && (
                <Button
                  onClick={() => {
                    const lastState = boxHistory[boxHistory.length - 1];
                    setBoxes(lastState);
                    setBoxHistory(prev => prev.slice(0, -1));
                    showToast('Undo successful');
                  }}
                  variant="ghost"
                  className="w-full border border-white/5 h-9 text-sm text-gray-400"
                >
                  <RotateCcw className="mr-2 w-3.5 h-3.5" /> Undo
                </Button>
              )}
            </div>

            {/* Annotations List */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <h3 className="font-medium text-xs text-gray-500 uppercase tracking-wider">Annotations</h3>
                <Badge variant="outline" className="text-[10px] h-5 border-white/10">{boxes.length}</Badge>
              </div>

              <datalist id="box-text-suggestions">
                {knownTexts.map(t => <option key={t} value={t} />)}
              </datalist>
              {boxes.some(b => b.text) && (
                <p className="text-[10px] text-gray-500 mb-1.5">
                  Enter jumps to the next box, then the next image.
                </p>
              )}
              <div className="space-y-1.5">
                {boxes.length > 0 ? (
                  boxes.map((box, index) => {
                    const color = getClassColor(box.class_id);
                    return (
                      <div key={index} className="flex items-center justify-between p-2 bg-white/[0.03] rounded-lg border border-white/5 hover:border-white/10 transition-colors group">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 mb-0.5">
                            <div className="w-2.5 h-2.5 rounded-sm flex-shrink-0" style={{ backgroundColor: color.stroke }} />
                            <span className="font-medium text-xs truncate">{box.class_name}</span>
                          </div>
                          <p className="text-[10px] text-gray-600 pl-4">
                            {Math.round(box.width)} × {Math.round(box.height)}
                          </p>
                          <input
                            type="text"
                            value={box.text || ""}
                            maxLength={64}
                            onFocus={() => setBoxHistory(prev => [...prev, boxesRef.current])}
                            onChange={e => handleBoxTextChange(index, e.target.value)}
                            onKeyDown={e => handleBoxTextKeyDown(e, index)}
                            onBlur={e => rememberBoxTexts([e.target.value])}
                            data-box-text={index}
                            list="box-text-suggestions"
                            autoComplete="off"
                            title="Enter: next box (or next image after the last). Shift+Enter: previous box."
                            placeholder="Text in box (optional)"
                            aria-label={`Text written in ${box.class_name} box`}
                            className="mt-1 ml-4 w-[calc(100%-1rem)] bg-black/30 border border-white/10 px-1.5 py-0.5 text-[11px] font-mono text-gray-200 placeholder:text-gray-600 focus:outline-none focus:border-indigo-400/60"
                          />
                        </div>
                        <Button
                          onClick={() => handleDeleteBox(index)}
                          variant="ghost"
                          size="icon"
                          aria-label="Delete annotation"
                          className="h-6 w-6 text-gray-600 hover:text-red-400 opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0"
                        >
                          <Trash2 className="w-3 h-3" />
                        </Button>
                      </div>
                    );
                  })
                ) : (
                  <div className="text-center py-6 border border-dashed border-white/5 rounded-lg">
                    <p className="text-xs text-gray-600">Draw boxes on the image</p>
                  </div>
                )}
              </div>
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

      {/* ── Propagate-to-All Confirmation Modal ── */}
      {showPropagateModal && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center">
          {/* Backdrop */}
          <div
            className="absolute inset-0 bg-black/70 backdrop-blur-sm"
            onClick={() => !isPropagating && setShowPropagateModal(false)}
          />
          {/* Panel */}
          <div className="relative z-10 w-[420px] bg-zinc-900 border border-white/10 rounded-2xl shadow-2xl p-6 flex flex-col gap-5">
            {/* Header */}
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center flex-shrink-0">
                <CopyPlus className="w-5 h-5 text-amber-400" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-white">Apply Annotations to All Images</h2>
                <p className="text-xs text-gray-400 mt-0.5">
                  Copy the <span className="text-white font-medium">{boxes.length} box{boxes.length !== 1 ? 'es' : ''}</span> from
                  this image to the same relative positions in every other image.
                </p>
              </div>
            </div>

            {/* Mode selector */}
            <div className="space-y-2">
              <p className="text-xs font-medium text-gray-500 uppercase tracking-wider">Apply Mode</p>
              <div className="grid grid-cols-1 gap-2">
                <button
                  onClick={() => setPropagateMode('skip_annotated')}
                  className={`flex items-start gap-3 p-3 rounded-xl border text-left transition-all ${
                    propagateMode === 'skip_annotated'
                      ? 'border-indigo-500/60 bg-indigo-500/10'
                      : 'border-white/10 hover:border-white/20 bg-white/5'
                  }`}
                >
                  <div className={`w-4 h-4 rounded-full border-2 mt-0.5 flex-shrink-0 ${
                    propagateMode === 'skip_annotated' ? 'border-indigo-400 bg-indigo-400' : 'border-gray-600'
                  }`} />
                  <div>
                    <p className="text-sm font-medium text-white">Skip already-annotated images</p>
                    <p className="text-xs text-gray-500 mt-0.5">Only apply to unlabeled or AI-predicted images. Existing human annotations are preserved.</p>
                  </div>
                </button>

                <button
                  onClick={() => setPropagateMode('overwrite')}
                  className={`flex items-start gap-3 p-3 rounded-xl border text-left transition-all ${
                    propagateMode === 'overwrite'
                      ? 'border-red-500/60 bg-red-500/10'
                      : 'border-white/10 hover:border-white/20 bg-white/5'
                  }`}
                >
                  <div className={`w-4 h-4 rounded-full border-2 mt-0.5 flex-shrink-0 ${
                    propagateMode === 'overwrite' ? 'border-red-400 bg-red-400' : 'border-gray-600'
                  }`} />
                  <div>
                    <p className="text-sm font-medium text-white">Overwrite all images</p>
                    <p className="text-xs text-gray-500 mt-0.5">Replace annotations on every image, including those already labelled. This cannot be undone.</p>
                  </div>
                </button>
              </div>
            </div>

            {/* Warning */}
            {propagateMode === 'overwrite' && (
              <div className="flex items-start gap-2 p-3 rounded-xl bg-red-500/10 border border-red-500/30">
                <AlertTriangle className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" />
                <p className="text-xs text-red-300">
                  This will permanently replace existing annotations on <span className="font-semibold">all {images.length - 1}</span> other images.
                </p>
              </div>
            )}

            {/* Scope summary */}
            <div className="text-xs text-gray-500 bg-white/5 rounded-xl px-4 py-3 border border-white/5">
              <span className="text-gray-300 font-medium">{images.length - 1}</span> image{images.length - 1 !== 1 ? 's' : ''} will be affected
              {propagateMode === 'skip_annotated'
                ? ' (unlabeled / predicted only)'
                : ' (all images, regardless of status)'
              }.
            </div>

            {/* Actions */}
            <div className="flex gap-2 pt-1">
              <Button
                variant="ghost"
                className="flex-1 border border-white/10 hover:bg-white/5 text-gray-300"
                onClick={() => setShowPropagateModal(false)}
                disabled={isPropagating}
              >
                Cancel
              </Button>
              <Button
                onClick={handlePropagateToAll}
                disabled={isPropagating}
                className={`flex-1 h-9 text-sm border-0 ${
                  propagateMode === 'overwrite'
                    ? 'bg-red-600 hover:bg-red-500'
                    : 'bg-indigo-600 hover:bg-indigo-500'
                }`}
              >
                {isPropagating ? (
                  <><div className="w-3.5 h-3.5 mr-2 border-2 border-white border-t-transparent rounded-full animate-spin" /> Applying...</>
                ) : (
                  <><Layers className="mr-2 w-3.5 h-3.5" /> Apply Now</>
                )}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function AnnotatePage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-black flex items-center justify-center font-mono text-violet-500 uppercase text-xs tracking-widest cursor-crosshair">
        <div className="flex items-center gap-3">
          <div className="w-1.5 h-1.5 bg-violet-500 animate-pulse" />
          [ SYS_INIT... ANNOTATION_CORE_LOADING ]
        </div>
      </div>
    }>
      <AnnotationToolContent />
    </Suspense>
  );
}
