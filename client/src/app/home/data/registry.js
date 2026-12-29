// The model catalogue, mirrored from server/app/services/model_registry.py.
// Each model is [key, display name, parameters in millions, default image size, licence].
export const families = [
  { name: "Seefold Detect", backend: "seefold", task: "detect", models: [["seefold-n", "Seefold Detect N", 4.5, 640, "MIT"], ["seefold-s", "Seefold Detect S", 13.9, 640, "MIT"], ["seefold-m", "Seefold Detect M", 30.5, 640, "MIT"]] },
  { name: "YOLOv8", backend: "ultralytics", task: "detect", models: [["yolov8n.pt", "YOLOv8 N", 3.2, 640, "AGPL-3.0"], ["yolov8s.pt", "YOLOv8 S", 11.2, 640, "AGPL-3.0"], ["yolov8m.pt", "YOLOv8 M", 25.9, 640, "AGPL-3.0"], ["yolov8l.pt", "YOLOv8 L", 43.7, 640, "AGPL-3.0"], ["yolov8x.pt", "YOLOv8 X", 68.2, 640, "AGPL-3.0"]] },
  { name: "YOLOv9", backend: "ultralytics", task: "detect", models: [["yolov9c.pt", "YOLOv9 C", 25.3, 640, "AGPL-3.0"], ["yolov9e.pt", "YOLOv9 E", 57.3, 640, "AGPL-3.0"]] },
  { name: "YOLOv10", backend: "ultralytics", task: "detect", models: [["yolov10n.pt", "YOLOv10 N", 2.3, 640, "AGPL-3.0"], ["yolov10s.pt", "YOLOv10 S", 7.2, 640, "AGPL-3.0"], ["yolov10m.pt", "YOLOv10 M", 15.4, 640, "AGPL-3.0"], ["yolov10l.pt", "YOLOv10 L", 24.4, 640, "AGPL-3.0"], ["yolov10x.pt", "YOLOv10 X", 29.5, 640, "AGPL-3.0"]] },
  { name: "YOLO11", backend: "ultralytics", task: "detect", models: [["yolo11n.pt", "YOLO11 N", 2.6, 640, "AGPL-3.0"], ["yolo11s.pt", "YOLO11 S", 9.4, 640, "AGPL-3.0"], ["yolo11m.pt", "YOLO11 M", 20.1, 640, "AGPL-3.0"], ["yolo11l.pt", "YOLO11 L", 25.3, 640, "AGPL-3.0"], ["yolo11x.pt", "YOLO11 X", 56.9, 640, "AGPL-3.0"]] },
  { name: "YOLOv8-seg", backend: "ultralytics", task: "segment", models: [["yolov8n-seg.pt", "YOLOv8 N Segmentation", 3.4, 640, "AGPL-3.0"], ["yolov8s-seg.pt", "YOLOv8 S Segmentation", 11.8, 640, "AGPL-3.0"], ["yolov8m-seg.pt", "YOLOv8 M Segmentation", 27.3, 640, "AGPL-3.0"], ["yolov8l-seg.pt", "YOLOv8 L Segmentation", 46.0, 640, "AGPL-3.0"], ["yolov8x-seg.pt", "YOLOv8 X Segmentation", 71.8, 640, "AGPL-3.0"]] },
  { name: "YOLO11-seg", backend: "ultralytics", task: "segment", models: [["yolo11n-seg.pt", "YOLO11 N Segmentation", 3.4, 640, "AGPL-3.0"], ["yolo11s-seg.pt", "YOLO11 S Segmentation", 11.8, 640, "AGPL-3.0"], ["yolo11m-seg.pt", "YOLO11 M Segmentation", 27.3, 640, "AGPL-3.0"], ["yolo11l-seg.pt", "YOLO11 L Segmentation", 46.0, 640, "AGPL-3.0"], ["yolo11x-seg.pt", "YOLO11 X Segmentation", 71.8, 640, "AGPL-3.0"]] },
  { name: "RT-DETR", backend: "transformers", task: "detect", models: [["rtdetr-r18", "RT-DETR ResNet-18", 20, 640, "Apache-2.0"], ["rtdetr-r50", "RT-DETR ResNet-50", 42, 640, "Apache-2.0"], ["rtdetr-r101", "RT-DETR ResNet-101", 76, 640, "Apache-2.0"]] },
  { name: "RT-DETRv2", backend: "transformers", task: "detect", models: [["rtdetrv2-r18", "RT-DETRv2 ResNet-18", 20, 640, "Apache-2.0"], ["rtdetrv2-r50", "RT-DETRv2 ResNet-50", 43, 640, "Apache-2.0"], ["rtdetrv2-r101", "RT-DETRv2 ResNet-101", 76, 640, "Apache-2.0"]] },
  { name: "D-FINE", backend: "transformers", task: "detect", models: [["dfine-s", "D-FINE S", 10, 640, "Apache-2.0"], ["dfine-m", "D-FINE M", 19, 640, "Apache-2.0"], ["dfine-l", "D-FINE L", 31, 640, "Apache-2.0"], ["dfine-x", "D-FINE X", 62, 640, "Apache-2.0"]] },
  { name: "DETR", backend: "transformers", task: "detect", models: [["detr-r50", "DETR ResNet-50", 41, 800, "Apache-2.0"], ["detr-r101", "DETR ResNet-101", 60, 800, "Apache-2.0"]] },
  { name: "Conditional DETR", backend: "transformers", task: "detect", models: [["conditional-detr-r50", "Conditional DETR ResNet-50", 44, 800, "Apache-2.0"]] },
  { name: "Deformable DETR", backend: "transformers", task: "detect", models: [["deformable-detr", "Deformable DETR ResNet-50", 40, 800, "Apache-2.0"]] },
  { name: "YOLOS", backend: "transformers", task: "detect", models: [["yolos-tiny", "YOLOS Tiny", 6.5, 512, "Apache-2.0"], ["yolos-small", "YOLOS Small", 30.7, 800, "Apache-2.0"]] },
  { name: "Faster R-CNN", backend: "torchvision", task: "detect", models: [["fasterrcnn-resnet50", "Faster R-CNN ResNet-50", 41.8, 800, "BSD-3-Clause"], ["fasterrcnn-mobilenet", "Faster R-CNN MobileNetV3", 19.4, 800, "BSD-3-Clause"]] },
  { name: "FCOS", backend: "torchvision", task: "detect", models: [["fcos-resnet50", "FCOS ResNet-50", 32.3, 800, "BSD-3-Clause"]] },
  { name: "RetinaNet", backend: "torchvision", task: "detect", models: [["retinanet-resnet50", "RetinaNet ResNet-50", 34.0, 800, "BSD-3-Clause"]] },
  { name: "SSD", backend: "torchvision", task: "detect", models: [["ssd-vgg16", "SSD VGG-16", 35.6, 300, "BSD-3-Clause"], ["ssdlite-mobilenet", "SSDLite MobileNetV3", 3.4, 320, "BSD-3-Clause"]] },
  { name: "TrOCR", backend: "transformers", task: "ocr", models: [["trocr-small-handwritten", "TrOCR Small (handwritten)", 62, 384, "Unspecified"], ["trocr-base-handwritten", "TrOCR Base (handwritten)", 334, 384, "MIT"]] },
];

export const modelCount = families.reduce((n, f) => n + f.models.length, 0);
