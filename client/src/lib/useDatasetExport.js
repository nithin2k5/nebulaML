"use client";

import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { API_ENDPOINTS } from "./config";

export default function useDatasetExport() {
  const { token } = useAuth();
  const active = useRef(new Map());
  useEffect(() => {
    const exports = active.current;
    return () => {
      for (const { controller, notification } of exports.values()) {
        controller.abort();
        toast.dismiss(notification);
      }
      exports.clear();
    };
  }, []);

  return async function exportDataset(id) {
    if (active.current.has(id)) return;
    const controller = new AbortController();
    const notification = toast.loading("Preparing dataset…");
    active.current.set(id, { controller, notification });
    const request = async (url, options) => {
      const response = await fetch(url, {
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        signal: controller.signal,
        ...options,
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(typeof data.detail === "string" ? data.detail : "Couldn’t export the dataset.");
      }
      return response;
    };
    try {
      const res = await request(API_ENDPOINTS.DATASETS.EXPORT(id), { method: "POST", body: "{}" });
      const { job_id } = await res.json();
      if (!job_id) throw new Error("The export did not start.");
      while (!controller.signal.aborted) {
        await new Promise(resolve => setTimeout(resolve, 1500));
        const status = await request(API_ENDPOINTS.DATASETS.EXPORT_STATUS(id, job_id));
        const job = await status.json();
        if (job.status === "completed") break;
        if (job.status === "failed") throw new Error(job.error || "Export failed.");
        toast.loading("Preparing dataset… " + Math.round(job.progress || 0) + "%", { id: notification });
      }
      const file = await request(API_ENDPOINTS.ANNOTATIONS.DOWNLOAD(id));
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await file.blob());
      link.download = "dataset_" + id + ".zip";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      toast.success("Dataset download started", { id: notification });
    } catch (error) {
      if (!controller.signal.aborted) toast.error(error.message, { id: notification });
    } finally {
      active.current.delete(id);
    }
  };
}
