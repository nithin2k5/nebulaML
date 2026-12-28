"use client";

import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState, PageHeader } from "@/components/ui/page";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { toast } from 'sonner';
import { Download, Trash2, RefreshCw } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { API_ENDPOINTS } from "@/lib/config";
import { useConfirm } from "@/components/ui/confirm-dialog";

export default function ModelsTab() {
  const confirm = useConfirm();
  const { token } = useAuth();
  const [models, setModels] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const fetchModels = useCallback(async () => {
    setIsLoading(true);
    try {
      const response = await fetch(API_ENDPOINTS.MODELS.LIST, {
        headers: { "Authorization": `Bearer ${token}` }
      });
      if (!response.ok) throw new Error();
      const data = await response.json();
      setFailed(false);
      setModels(data.models || []);
    } catch (error) {
      console.error("Error fetching models:", error);
      setFailed(true);
    } finally {
      setIsLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (token) fetchModels();
  }, [token, fetchModels]);

  const handleDownload = async (modelName) => {
    try {
      const response = await fetch(API_ENDPOINTS.MODELS.DOWNLOAD(modelName), {
        headers: { "Authorization": `Bearer ${token}` }
      });
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${modelName}_best.pt`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
      toast.success(`Downloading ${modelName}...`);
    } catch (error) {
      toast.error("Download failed. Backend may be unreachable.");
    }
  };

  const handleDelete = async (modelName) => {
    if (!(await confirm({
      title: "Delete model",
      description: `"${modelName}" will be permanently removed. Anything deployed against it will stop working.`,
      confirmLabel: "Delete",
    }))) return;
    try {
      const response = await fetch(API_ENDPOINTS.MODELS.DELETE(modelName), { 
        method: "DELETE",
        headers: { "Authorization": `Bearer ${token}` }
      });
      if (response.ok) {
        toast.success(`"${modelName}" deleted`);
        fetchModels();
      } else {
        toast.error("Delete failed");
      }
    } catch (error) {
      toast.error("Delete failed: " + error.message);
    }
  };

  const formatFileSize = (bytes) => {
    if (bytes === 0) return "0 B";
    const k = 1024;
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + ["B", "KB", "MB", "GB"][i];
  };

  return (
    <div>
      <PageHeader as="h1" title="Model registry" actions={
        <Button onClick={fetchModels} disabled={isLoading} variant="outline">
          <RefreshCw className={isLoading ? "animate-spin" : ""} /> Refresh
        </Button>
      }>Trained weights from every project you can open.</PageHeader>

      {isLoading ? (
        <div role="status" aria-label="Loading models" className="space-y-3">
          {[...Array(3)].map((_, i) => <Skeleton key={i} className="h-20" />)}
        </div>
      ) : failed ? <p role="alert">Couldn’t load the registry. Use Refresh to try again.</p> : models.length > 0 ? (
        <ul className="border-t border-input">
          {models.map(model => (
            <li key={model.name} className="grid items-center gap-x-10 gap-y-4 border-b py-6 lg:grid-cols-[minmax(0,1fr)_auto_auto]">
              <div className="min-w-0">
                <h2 className="truncate font-mono text-lg font-medium" title={model.name}>{model.name}</h2>
                <p className="mt-1 text-[15px] text-muted-foreground">{[model.base_model, model.license].filter(Boolean).join(" · ") || "PyTorch weights"}</p>
                {model.license_blocked && <p className="mt-2 text-sm text-amber-800">{model.license_blocked}</p>}
              </div>
              <dl className="grid grid-cols-3 gap-x-6 text-[15px] sm:gap-x-10 lg:w-[380px]">
                {[["mAP@50", model.metrics ? Number(model.metrics.mAP50 || 0).toFixed(3) : "—"], ["Size", formatFileSize(model.size)],
                  ["Created", new Date(model.created * 1000).toLocaleDateString()]].map(([label, value]) => (
                  <div key={label}><dt className="text-sm text-muted-foreground">{label}</dt><dd className="mt-0.5 font-medium tabular-nums">{value}</dd></div>
                ))}
              </dl>
              <div className="flex items-center gap-1">
                <Button disabled={!!model.license_blocked} onClick={() => handleDownload(model.name)} variant="outline" size="sm"><Download /> Download</Button>
                <Button onClick={() => handleDelete(model.name)} variant="ghost" size="icon" aria-label={"Delete " + model.name} className="hover:bg-red-50 hover:text-destructive"><Trash2 /></Button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState as="h2" title="No models yet">Train a model in one of your projects and its weights will be listed here.</EmptyState>
      )}
    </div>
  );
}
