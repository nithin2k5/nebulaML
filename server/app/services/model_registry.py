"""
Model Registry — central catalog of all supported detection model backends.

Each model entry includes:
- display_name: Human-readable name shown in UI
- backend: "seefold" | "yolo" | "transformers" | "torchvision" | "ocr" ("rtdetr"
  is the old name for "transformers" and still dispatches there)
- license: "AGPL-3.0" | "Apache-2.0" | "BSD-3-Clause" | "MIT" | "Unspecified"
- params: approximate parameter count string
- description: short description
- default_imgsz: recommended image size
- checkpoint: the checkpoint identifier (e.g. HuggingFace model id or .pt filename)
- task: "detect", "segment" or "ocr" (text recognition)
- architecture: for Hugging Face models, the transformers `model_type`. Whether
  the installed transformers supports it decides if the model is offered.
- default_lr / default_epochs / default_batch: what the Train tab fills in when
  the model is picked. Transformer detectors want an order of magnitude lower
  learning rate than YOLO, and DETR needs far more epochs than its successors.

`task` is what keeps a model and the data it is pointed at in agreement. A
segmentation checkpoint trained against box labels does not fail loudly — it
trains on degenerate masks and reports metrics that look plausible — so the
task is recorded here, recorded on each frozen version, and checked before a
run starts.
"""
from dataclasses import dataclass
from functools import lru_cache
from typing import Dict, Optional, Tuple


@dataclass
class ModelInfo:
    key: str                    # unique key used as model_name in config
    display_name: str
    backend: str                # "seefold", "yolo", "transformers", "torchvision", "ocr"
    license: str
    params: str                 # e.g. "3.2M"
    description: str
    default_imgsz: int = 640
    checkpoint: str = ""        # backend-specific checkpoint id
    family: str = ""            # grouping label for UI (e.g. "YOLOv8", "RT-DETR", "Faster R-CNN")
    task: str = "detect"        # "detect" | "segment"
    architecture: str = ""      # transformers model_type, for Hugging Face checkpoints
    default_lr: Optional[float] = None
    default_epochs: Optional[int] = None
    default_batch: Optional[int] = None

MODEL_REGISTRY: Dict[str, ModelInfo] = {}

def _register(info: ModelInfo):
    MODEL_REGISTRY[info.key] = info

# ── Seefold Detect, this project's own detector (MIT) ────────────────
#
# The network and its training loop live in seefold_model.py and
# seefold_trainer.py, under this repository's licence. Training starts from
# torchvision's ImageNet backbones, so there are no ready-made weights: a
# project trains one before it can predict.
for variant, params, blurb in [
    ("n", "4.5M", "smallest and lightest, on a MobileNetV3 backbone"),
    ("s", "13.9M", "balanced, on a ResNet-18 backbone"),
    ("m", "30.5M", "largest, on a ResNet-50 backbone; wants a GPU"),
]:
    _register(ModelInfo(
        key=f"seefold-{variant}", display_name=f"Seefold Detect {variant.upper()}",
        backend="seefold", license="MIT", params=params,
        description=f"Seefold's own detector: {blurb}",
        checkpoint=f"seefold-{variant}", family="Seefold Detect",
        default_lr=1e-3, default_epochs=100, default_batch=8,
    ))

# ── YOLO models (AGPL-3.0) ──────────────────────────────────────────
for variant, params in [("n", "3.2M"), ("s", "11.2M"), ("m", "25.9M"), ("l", "43.7M"), ("x", "68.2M")]:
    _register(ModelInfo(
        key=f"yolov8{variant}.pt", display_name=f"YOLOv8 {variant.upper()}",
        backend="yolo", license="AGPL-3.0", params=params,
        description=f"YOLOv8 {variant.upper()} — {'Fastest' if variant=='n' else 'Fast' if variant=='s' else 'Balanced' if variant=='m' else 'Accurate' if variant=='l' else 'Most Accurate'}",
        checkpoint=f"yolov8{variant}.pt", family="YOLOv8"
    ))

for variant, params in [("c", "25.3M"), ("e", "57.3M")]:
    _register(ModelInfo(
        key=f"yolov9{variant}.pt", display_name=f"YOLOv9 {variant.upper()}",
        backend="yolo", license="AGPL-3.0", params=params,
        description=f"YOLOv9 {variant.upper()}",
        checkpoint=f"yolov9{variant}.pt", family="YOLOv9"
    ))

for variant, params in [("n", "2.3M"), ("s", "7.2M"), ("m", "15.4M"), ("l", "24.4M"), ("x", "29.5M")]:
    _register(ModelInfo(
        key=f"yolov10{variant}.pt", display_name=f"YOLOv10 {variant.upper()}",
        backend="yolo", license="AGPL-3.0", params=params,
        description=f"YOLOv10 {variant.upper()}",
        checkpoint=f"yolov10{variant}.pt", family="YOLOv10"
    ))

for variant, params in [("n", "2.6M"), ("s", "9.4M"), ("m", "20.1M"), ("l", "25.3M"), ("x", "56.9M")]:
    _register(ModelInfo(
        key=f"yolo11{variant}.pt", display_name=f"YOLO11 {variant.upper()}",
        backend="yolo", license="AGPL-3.0", params=params,
        description=f"YOLO11 {variant.upper()}",
        checkpoint=f"yolo11{variant}.pt", family="YOLO11"
    ))

# ── YOLO instance segmentation (AGPL-3.0) ───────────────────────────
#
# The annotator has always been able to draw polygons, and the export path has
# always written them in YOLO segmentation format — but the version generator
# reduced every instance to a bounding box, so polygon work could never reach
# training. These are the checkpoints that make it trainable; a `segment`
# version writes polygon label files and only these models accept it.
for family, prefix in [("YOLOv8-seg", "yolov8"), ("YOLO11-seg", "yolo11")]:
    for variant, params in [
        ("n", "3.4M"), ("s", "11.8M"), ("m", "27.3M"), ("l", "46.0M"), ("x", "71.8M")
    ]:
        _register(ModelInfo(
            key=f"{prefix}{variant}-seg.pt",
            display_name=f"{family.replace('-seg', '')} {variant.upper()} Segmentation",
            backend="yolo", license="AGPL-3.0", params=params,
            description=(
                f"{family.replace('-seg', '')} {variant.upper()} instance segmentation — "
                "predicts a mask per object, not just a box"
            ),
            checkpoint=f"{prefix}{variant}-seg.pt", family=family, task="segment"
        ))

# ── Hugging Face transformer detectors (Apache-2.0) ─────────────────
#
# All train and serve through one backend (transformers_trainer.py), loaded by
# AutoModelForObjectDetection. Licences are the ones each checkpoint's model
# card declares on the Hugging Face Hub.

def _hf(key, display_name, checkpoint, family, architecture, params, description,
        imgsz=640, lr=5e-5, epochs=50, batch=4):
    _register(ModelInfo(
        key=key, display_name=display_name, backend="transformers", license="Apache-2.0",
        params=params, description=description, default_imgsz=imgsz, checkpoint=checkpoint,
        family=family, architecture=architecture,
        default_lr=lr, default_epochs=epochs, default_batch=batch,
    ))


# RT-DETR: real-time DETR with a hybrid encoder; no NMS.
for variant, params, blurb in [
    ("r18", "20M", "fastest RT-DETR"),
    ("r50", "42M", "balanced speed and accuracy"),
    ("r101", "76M", "most accurate RT-DETR"),
]:
    _hf(f"rtdetr-{variant}", f"RT-DETR ResNet-{variant[1:]}", f"PekingU/rtdetr_{variant}vd",
        "RT-DETR", "rt_detr", params, f"RT-DETR with a ResNet-{variant[1:]} backbone — {blurb}",
        batch=8 if variant == "r18" else 4)

# RT-DETRv2: RT-DETR with a refined decoder and training recipe.
for variant, params in [("r18", "20M"), ("r50", "43M"), ("r101", "76M")]:
    _hf(f"rtdetrv2-{variant}", f"RT-DETRv2 ResNet-{variant[1:]}", f"PekingU/rtdetr_v2_{variant}vd",
        "RT-DETRv2", "rt_detr_v2", params,
        f"RT-DETRv2 with a ResNet-{variant[1:]} backbone — improved RT-DETR",
        batch=8 if variant == "r18" else 4)

# D-FINE: RT-DETR-style detector with fine-grained box refinement; the
# strongest real-time transformer detector here.
for variant, label, params in [
    ("small", "S", "10M"), ("medium", "M", "19M"), ("large", "L", "31M"), ("xlarge", "X", "62M"),
]:
    _hf(f"dfine-{variant[0] if variant != 'xlarge' else 'x'}", f"D-FINE {label}",
        f"ustc-community/dfine-{variant}-coco", "D-FINE", "d_fine", params,
        f"D-FINE {label} — fine-grained box regression, state of the art for its size",
        batch=8 if variant in ("small", "medium") else 4)

# DETR family: shortest-edge 800 processors, slower to converge than the
# real-time models above. DETR itself needs the most epochs by far.
_hf("detr-r50", "DETR ResNet-50", "facebook/detr-resnet-50", "DETR", "detr", "41M",
    "The original detection transformer — simple, but slow to converge; give it many epochs",
    imgsz=800, lr=1e-4, epochs=150, batch=2)
_hf("detr-r101", "DETR ResNet-101", "facebook/detr-resnet-101", "DETR", "detr", "60M",
    "DETR with a ResNet-101 backbone — slow to converge",
    imgsz=800, lr=1e-4, epochs=150, batch=2)
_hf("conditional-detr-r50", "Conditional DETR ResNet-50", "microsoft/conditional-detr-resnet-50",
    "Conditional DETR", "conditional_detr", "44M",
    "Conditional spatial queries — converges several times faster than DETR",
    imgsz=800, lr=1e-4, epochs=50, batch=2)
_hf("deformable-detr", "Deformable DETR ResNet-50", "SenseTime/deformable-detr",
    "Deformable DETR", "deformable_detr", "40M",
    "Multi-scale deformable attention — strong on small objects",
    imgsz=800, lr=1e-4, epochs=50, batch=2)

# YOLOS: a plain ViT used as a detector.
_hf("yolos-tiny", "YOLOS Tiny", "hustvl/yolos-tiny", "YOLOS", "yolos", "6.5M",
    "Plain Vision Transformer detector — tiny and simple", imgsz=512, epochs=100, batch=8)
_hf("yolos-small", "YOLOS Small", "hustvl/yolos-small", "YOLOS", "yolos", "30.7M",
    "Plain Vision Transformer detector", imgsz=800, epochs=100, batch=4)

# ── TorchVision models (BSD-3-Clause) ────────────────────────────────
_register(ModelInfo(
    key="fasterrcnn-resnet50", display_name="Faster R-CNN ResNet-50",
    backend="torchvision", license="BSD-3-Clause", params="41.8M",
    description="Faster R-CNN with ResNet-50 + FPN backbone",
    checkpoint="fasterrcnn_resnet50_fpn_v2", family="Faster R-CNN", default_imgsz=800
))
_register(ModelInfo(
    key="fasterrcnn-mobilenet", display_name="Faster R-CNN MobileNetV3",
    backend="torchvision", license="BSD-3-Clause", params="19.4M",
    description="Faster R-CNN with MobileNetV3-Large backbone — lightweight",
    checkpoint="fasterrcnn_mobilenet_v3_large_fpn", family="Faster R-CNN", default_imgsz=800
))
_register(ModelInfo(
    key="fcos-resnet50", display_name="FCOS ResNet-50",
    backend="torchvision", license="BSD-3-Clause", params="32.3M",
    description="FCOS anchor-free detector with ResNet-50 + FPN",
    checkpoint="fcos_resnet50_fpn", family="FCOS", default_imgsz=800
))
_register(ModelInfo(
    key="retinanet-resnet50", display_name="RetinaNet ResNet-50",
    backend="torchvision", license="BSD-3-Clause", params="34.0M",
    description="RetinaNet with ResNet-50 + FPN backbone",
    checkpoint="retinanet_resnet50_fpn_v2", family="RetinaNet", default_imgsz=800
))
_register(ModelInfo(
    key="ssd-vgg16", display_name="SSD VGG-16",
    backend="torchvision", license="BSD-3-Clause", params="35.6M",
    description="Single Shot Detector with VGG-16 backbone",
    checkpoint="ssd300_vgg16", family="SSD", default_imgsz=300
))
_register(ModelInfo(
    key="ssdlite-mobilenet", display_name="SSDLite MobileNetV3",
    backend="torchvision", license="BSD-3-Clause", params="3.4M",
    description="SSDLite with MobileNetV3-Large — fastest, edge-friendly",
    checkpoint="ssdlite320_mobilenet_v3_large", family="SSD", default_imgsz=320
))

# ── Helper functions ─────────────────────────────────────────────────

def get_model_info(model_name: str) -> Optional[ModelInfo]:
    """Lookup a model by its key. Returns None if not found."""
    return MODEL_REGISTRY.get(model_name)

def get_backend(model_name: str) -> str:
    """Return the backend type for a model key. Defaults to 'yolo' for .pt files."""
    info = MODEL_REGISTRY.get(model_name)
    if info:
        return info.backend
    # Fallback: if it ends with .pt and isn't registered, assume YOLO
    if model_name.endswith(".pt"):
        return "yolo"
    return "unknown"

def get_task(model_name: str) -> str:
    """Return the task a model key trains. Unknown keys are treated as detection.

    The name is the fallback signal because Ultralytics itself derives the task
    from the checkpoint filename, so an unregistered `*-seg.pt` really is a
    segmentation model.
    """
    info = MODEL_REGISTRY.get(model_name)
    if info:
        return info.task
    if "-seg" in model_name:
        return "segment"
    return "detect"


@lru_cache(maxsize=None)
def _object_detection_architectures() -> Optional[frozenset]:
    """model_types the installed transformers can load for object detection.

    None when transformers is not installed at all.
    """
    try:
        from transformers.models.auto.modeling_auto import (
            MODEL_FOR_OBJECT_DETECTION_MAPPING_NAMES,
        )
    except ImportError:
        return None
    return frozenset(MODEL_FOR_OBJECT_DETECTION_MAPPING_NAMES)


def model_availability(model_name: str) -> Tuple[bool, str]:
    """Whether this install can train the model, and if not, why not.

    A registered checkpoint whose architecture the installed transformers does
    not know (D-FINE and RT-DETRv2 are recent additions) would otherwise fail
    minutes into a run, after the job has taken a slot. Asking up front lets
    the Train tab grey it out and the API refuse it.
    """
    info = MODEL_REGISTRY.get(model_name)
    if info is not None and info.backend == "ocr":
        if _object_detection_architectures() is None:
            return False, "Needs the 'transformers' package, which is not installed"
        return True, ""
    if info is None or info.backend != "transformers" or not info.architecture:
        return True, ""
    supported = _object_detection_architectures()
    if supported is None:
        return False, "Needs the 'transformers' package, which is not installed"
    if info.architecture not in supported:
        try:
            import transformers
            version = transformers.__version__
        except Exception:  # pragma: no cover - import already proved possible
            version = "unknown"
        return False, (
            f"The installed transformers ({version}) has no {info.architecture} support; "
            "upgrade transformers to use this model"
        )
    return True, ""


# ── Text recognition (TrOCR) ─────────────────────────────────────────
#
# Reads the text inside a box: the second stage after a detector has found
# the heat number. Trains on an "ocr" version's crops (ocr_trainer.py).
# trocr-base-handwritten is MIT per its model card. The small checkpoint's
# card declares no licence (the TrOCR code is MIT), so it is registered as
# unspecified and is not offered to commercial-safe projects.

_register(ModelInfo(
    key="trocr-small-handwritten", display_name="TrOCR Small (handwritten)",
    backend="ocr", license="Unspecified", params="62M", task="ocr",
    description="Handwriting recognizer — fast; fine-tune on your own heat-number crops",
    checkpoint="microsoft/trocr-small-handwritten", family="TrOCR", default_imgsz=384,
    architecture="vision-encoder-decoder", default_lr=5e-5, default_epochs=30, default_batch=16,
))
_register(ModelInfo(
    key="trocr-base-handwritten", display_name="TrOCR Base (handwritten)",
    backend="ocr", license="MIT", params="334M", task="ocr",
    description="Handwriting recognizer — more accurate, needs a GPU to train comfortably",
    checkpoint="microsoft/trocr-base-handwritten", family="TrOCR", default_imgsz=384,
    architecture="vision-encoder-decoder", default_lr=3e-5, default_epochs=30, default_batch=8,
))


# Licences that allow closed-source commercial use and network serving without
# the source-disclosure obligations of AGPL.
PERMISSIVE_LICENSES = frozenset({"Apache-2.0", "BSD-3-Clause", "MIT"})


def is_permissive(model_name: str) -> bool:
    """True for a registered model under a permissive licence.

    An unregistered name is treated as not permissive: a project that asked for
    licence safety should not get it by default from a model nobody vetted.
    """
    info = MODEL_REGISTRY.get(model_name)
    return info is not None and info.license in PERMISSIVE_LICENSES


def get_models_by_task(task: str) -> list:
    """Return all models that train a given task."""
    return [m for m in MODEL_REGISTRY.values() if m.task == task]


def get_allowed_model_keys() -> set:
    """Return the set of all valid model keys."""
    return set(MODEL_REGISTRY.keys())

def get_models_by_backend(backend: str) -> list:
    """Return all models for a given backend."""
    return [m for m in MODEL_REGISTRY.values() if m.backend == backend]

def get_models_grouped_by_family() -> dict:
    """Return models grouped by family for UI display."""
    groups = {}
    for model in MODEL_REGISTRY.values():
        family = model.family or model.backend
        if family not in groups:
            groups[family] = []
        groups[family].append(model)
    return groups

def get_registry_for_api() -> list:
    """Return the full registry as a list of dicts for the API."""
    return [
        {
            "key": m.key,
            "display_name": m.display_name,
            "backend": m.backend,
            "license": m.license,
            "permissive": m.license in PERMISSIVE_LICENSES,
            "params": m.params,
            "description": m.description,
            "default_imgsz": m.default_imgsz,
            "family": m.family,
            "task": m.task,
            "default_lr": m.default_lr,
            "default_epochs": m.default_epochs,
            "default_batch": m.default_batch,
            "available": available,
            "unavailable_reason": reason,
        }
        for m in MODEL_REGISTRY.values()
        for available, reason in [model_availability(m.key)]
    ]
