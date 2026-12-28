"use client";

import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { toast } from 'sonner';
import {
  Database, Download, Trash2, RefreshCw,
  Box, Clock, HardDrive, Activity
} from "lucide-react";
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
    <div className="space-y-8 animate-fade-in text-foreground">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-3xl font-bold tracking-tight text-foreground">Model Registry</h2>
          <p className="text-muted-foreground mt-1">Versioning and artifact management for your models.</p>
        </div>
        <Button
          onClick={fetchModels}
          disabled={isLoading}
          variant="outline"
          className="border-border bg-muted hover:bg-muted text-foreground"
        >
          <RefreshCw className={`mr-2 ${isLoading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {[...Array(3)].map((_, i) => (
            <div key={i} className="h-52 rounded-lg bg-muted animate-shimmer border border-border" />
          ))}
        </div>
      ) : failed ? <p role="alert">Couldn’t load the registry. Use Refresh to try again.</p> : models.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {models.map((model, index) => (
            <div
              key={index}
              className="group relative rounded-lg bg-card backdrop-blur-md border border-border hover:border-primary/30 hover:bg-muted transition-all duration-300 flex flex-col overflow-hidden shadow-none"
            >
              <div className="p-6 flex-1">
                <div className="flex items-start justify-between mb-6">
                  <div className="w-12 h-12 rounded-lg bg-accent flex items-center justify-center text-primary group-hover:bg-accent group-hover:scale-110 transition-all duration-300">
                    <Box className="text-2xl" />
                  </div>
                  {!model.license_blocked && <Badge className="bg-emerald-500/10 text-emerald-700 border-emerald-500/20 hover:bg-emerald-500/20">
                    Ready
                  </Badge>}
                </div>

                <h3 className="font-bold text-lg mb-1 text-foreground truncate" title={model.name}>{model.name}</h3>
                <p className="text-sm text-muted-foreground font-mono mb-6">{[model.base_model, model.license].filter(Boolean).join(" · ") || "PyTorch weights"}</p>

                {model.license_blocked && <p className="mb-4 text-sm text-amber-800">{model.license_blocked}</p>}
                <div className="space-y-3 text-sm text-muted-foreground">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <HardDrive className="text-muted-foreground" />
                      <span>Size</span>
                    </div>
                    <span className="text-foreground font-medium">{formatFileSize(model.size)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Clock className="text-muted-foreground" />
                      <span>Created</span>
                    </div>
                    <span className="text-foreground">{new Date(model.created * 1000).toLocaleDateString()}</span>
                  </div>
                  {model.metrics && (
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Activity className="text-muted-foreground" />
                        <span>mAP@50</span>
                      </div>
                      <span className="text-emerald-700 font-mono">{Number(model.metrics?.mAP50 || 0).toFixed(3)}</span>
                    </div>
                  )}
                </div>
              </div>

              <div className="p-4 bg-muted border-t border-border flex items-center gap-3">
                <Button
                  disabled={!!model.license_blocked}
                  onClick={() => handleDownload(model.name)}
                  className="flex-1 bg-primary text-white hover:bg-blue-700"
                  size="sm"
                >
                  <Download className="mr-2" /> Download
                </Button>
                <Button
                  onClick={() => handleDelete(model.name)}
                  variant="ghost"
                  size="icon"
                  aria-label="Delete model"
                  className="text-muted-foreground hover:text-red-700 hover:bg-red-400/10 h-8 w-8"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="py-20 text-center rounded-lg border border-dashed border-border bg-muted">
          <div className="w-16 h-16 rounded-lg bg-accent flex items-center justify-center mx-auto mb-4 text-primary">
            <Database className="text-3xl" />
          </div>
          <h3 className="text-xl font-bold mb-2">Registry Empty</h3>
          <p className="text-muted-foreground">Train your first model to see artifacts here.</p>
        </div>
      )}
    </div>
  );
}
