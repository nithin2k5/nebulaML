"use client";

import dynamic from "next/dynamic";
import { PanelSkeleton } from "@/components/ui/skeleton";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { API_ENDPOINTS } from "@/lib/config";
import { usePolling } from "@/lib/usePolling";
import { AssistantLauncher } from "@/context/AssistantLauncher";
import StatusPage from "@/components/StatusPage";
import { deriveStates, visibleSteps } from "@/lib/pipeline";
import ProjectNavigation, { MobileProjectMenu } from "@/components/project/ProjectNavigation";
import { ArrowRight, X, FolderSearch } from "lucide-react";
import { toast } from 'sonner';
import { useAuth } from "@/context/AuthContext";

// Components for each tab
import NextStepRail from "@/components/NextStepRail";
import ProjectOverview from "@/components/project/ProjectOverview";
const ProjectUpload = dynamic(() => import("@/components/project/ProjectUpload"), { loading: () => <PanelSkeleton /> });
const ProjectImages = dynamic(() => import("@/components/project/ProjectImages"), { loading: () => <PanelSkeleton /> });
const ProjectAnnotate = dynamic(() => import("@/components/project/ProjectAnnotate"), { loading: () => <PanelSkeleton /> });
const ProjectGenerate = dynamic(() => import("@/components/project/ProjectGenerate"), { loading: () => <PanelSkeleton /> });
const ProjectTrain = dynamic(() => import("@/components/project/ProjectTrain"), { loading: () => <PanelSkeleton /> });
const ProjectVersions = dynamic(() => import("@/components/project/ProjectVersions"), { loading: () => <PanelSkeleton /> });
const ProjectEvaluate = dynamic(() => import("@/components/project/ProjectEvaluate"), { loading: () => <PanelSkeleton /> });
const ProjectTest = dynamic(() => import("@/components/project/ProjectTest"), { loading: () => <PanelSkeleton /> });
const ProjectDeploy = dynamic(() => import("@/components/project/ProjectDeploy"), { loading: () => <PanelSkeleton /> });
const ProjectHealth = dynamic(() => import("@/components/project/ProjectHealth"), { loading: () => <PanelSkeleton /> });
const ProjectActiveLearning = dynamic(() => import("@/components/project/ProjectActiveLearning"), { loading: () => <PanelSkeleton /> });
const ProjectMonitoring = dynamic(() => import("@/components/project/ProjectMonitoring"), { loading: () => <PanelSkeleton /> });
const ProjectPublish = dynamic(() => import("@/components/project/ProjectPublish"), { loading: () => <PanelSkeleton /> });
const ProjectClasses = dynamic(() => import("@/components/project/ProjectClasses"), { loading: () => <PanelSkeleton /> });
const ProjectWebhooks = dynamic(() => import("@/components/project/ProjectWebhooks"), { loading: () => <PanelSkeleton /> });
const ProjectTeam = dynamic(() => import("@/components/project/ProjectTeam"), { loading: () => <PanelSkeleton /> });

export default function ProjectPage() {
    const params = useParams();
    const searchParams = useSearchParams();
    const router = useRouter();
    const [dataset, setDataset] = useState(null);
    const [loading, setLoading] = useState(true);
    const [stats, setStats] = useState(null);
    const [trainingJobs, setTrainingJobs] = useState([]);
    const [monitoringTotal, setMonitoringTotal] = useState(0);
    const [versionCount, setVersionCount] = useState(0);
    const [versionRefreshKey, setVersionRefreshKey] = useState(0);
    const requestedTab = searchParams.get("tab");
    const activeTab = visibleSteps(dataset?.your_role).some(step => step.id === requestedTab)
        ? requestedTab : "overview";
    const [completionBanner, setCompletionBanner] = useState(null);
    const runningIdsRef = useRef(new Set());
    const { token, loading: authLoading } = useAuth();

    // Update URL when tab changes
    const handleTabChange = (val) => {
        if (val === activeTab) return;
        router.push(`/project/${params.id}?tab=${val}`, { scroll: false });
    };

    const fetchDataset = useCallback(async (id) => {
        try {
            const res = await fetch(API_ENDPOINTS.DATASETS.OVERVIEW(id), {
                signal: AbortSignal.timeout(15000),
                headers: { "Authorization": `Bearer ${token}` }
            });
            if (!res.ok) throw new Error(res.status === 404 ? "Project not found" : "Check your connection and access.");
            const data = await res.json();
            setDataset(data);
            setVersionCount(data.version_count);
            setMonitoringTotal(data.monitoring_total);
            setStats(previous => ({ ...previous, total_images: data.total_images, annotated_images: data.annotated_images }));
        } catch (error) {
            console.error(error);
            toast.error("Failed to load project: " + error.message);
        } finally {
            setLoading(false);
        }
    }, [token]);

    const fetchTrainingJobs = useCallback(async (datasetId) => {
        try {
            const res = await fetch(`${API_ENDPOINTS.TRAINING.JOBS}?dataset_id=${encodeURIComponent(datasetId)}`, {
                headers: { "Authorization": `Bearer ${token}` }
            });
            if (res.ok) {
                const data = await res.json();
                const jobs = (data.jobs || []).filter(j => j.dataset_id === datasetId);
                setTrainingJobs(jobs);

                // Detect transition: running → completed
                const running = jobs.filter(j => j.status === "running" || j.status === "pending");
                const latest = jobs.find(job => runningIdsRef.current.has(job.job_id)
                    && ["completed", "success"].includes(job.status));
                if (latest) {
                    const mAP = latest?.results?.metrics?.["metrics/mAP50(B)"] ?? latest?.results?.map50 ?? null;
                    setCompletionBanner({ mAP, jobId: latest.job_id });
                }
                runningIdsRef.current = new Set(running.map(job => job.job_id));
            }
        } catch (e) { console.error(e); }
    }, [token]);

    useEffect(() => {
        if (params?.id && !authLoading) {
            if (token) {
                fetchDataset(params.id);
                fetchTrainingJobs(params.id);
            } else {
                setLoading(false);
            }
        }
    }, [params?.id, token, authLoading, fetchDataset, fetchTrainingJobs]);

    const fetchStats = useCallback(async (id) => {
        try {
            const res = await fetch(API_ENDPOINTS.DATASETS.STATS(id), {
                headers: { "Authorization": `Bearer ${token}` }
            });
            if (res.ok) setStats(await res.json());
        } catch (e) { console.error(e); }
    }, [token]);

    useEffect(() => {
        if (params?.id && token && ["overview", "generate"].includes(activeTab)) {
            fetchStats(params.id);
        }
    }, [params?.id, token, activeTab, fetchStats]);

    const trackRuns = activeTab === "train" || activeTab === "versions";
    usePolling(
        () => fetchTrainingJobs(params.id),
        {
            intervalMs: trackRuns ? 3000 : 8000,
            idleIntervalMs: trackRuns ? 30000 : 60000,
            active: trainingJobs.some(
                j => j.status === "running" || j.status === "pending"
            ),
            enabled: Boolean(params?.id && token),
            runImmediately: false, // the mount effect above already fetched
        }
    );



    useEffect(() => {
        if (!completionBanner) return;
        const timeout = setTimeout(() => setCompletionBanner(null), 30000);
        return () => clearTimeout(timeout);
    }, [completionBanner]);

    const completedJobs = useMemo(() => trainingJobs
        .filter(j => j.dataset_id === params.id && ["completed", "success"].includes(j.status))
        .sort((a, b) => new Date(b.created_at) - new Date(a.created_at)), [trainingJobs, params.id]);

    if (loading) return <div className="w-full p-8"><PanelSkeleton /></div>;
    if (!dataset) return (
        <StatusPage icon={FolderSearch} title="Project unavailable" href="/dashboard?tab=datasets" label="Open projects"
            action={<Button size="lg" onClick={() => { setLoading(true); fetchDataset(params.id); fetchTrainingJobs(params.id); }}>Try again</Button>}>
            Check your connection and the project link. If the problem persists, ask the owner to check your access.
        </StatusPage>
    );

    // Derived training job counts for pipeline
    const runningJobs   = trainingJobs.filter(j => j.status === 'running' || j.status === 'pending');
    const failedJobs    = trainingJobs.filter(j => j.status === 'failed');
    const hasModels     = completedJobs.length > 0;
    const isTraining    = runningJobs.length > 0;

    // One derivation for every step's state, from facts rather than from
    // whether a sibling step happens to have produced something.
    const stepStates = deriveStates({
        totalImages: stats?.total_images || 0,
        annotatedImages: stats?.annotated_images || 0,
        versionCount,
        completedJobs: completedJobs.length,
        runningJobs: runningJobs.length,
        failedJobs: failedJobs.length,
        monitoringTotal,
    });

    const canLabel = ["owner", "admin", "annotator"].includes(dataset.your_role);
    const canTrain = ["owner", "admin"].includes(dataset.your_role);
    return (
        <>
        <ProjectNavigation dataset={dataset} activeTab={activeTab} />
        <main className="flex h-[100dvh] min-w-0 flex-1 flex-col overflow-hidden">
            <header className="flex min-h-[68px] flex-wrap items-center gap-2.5 border-b px-3 py-2 sm:px-8 lg:px-12">
                <MobileProjectMenu dataset={dataset} activeTab={activeTab} />
                <h1 className="min-w-[6rem] flex-1 truncate text-[17px] font-semibold tracking-[-.03em]" title={dataset.name}>{dataset.name}</h1>
                <span className="hidden text-sm tabular-nums text-muted-foreground md:inline">
                    {stats?.total_images || 0} images · {dataset.classes?.length || 0} classes
                </span>
                {isTraining && canTrain && (
                    <Button size="sm" variant="outline" className="hidden sm:flex" onClick={() => handleTabChange("versions")}>
                        {runningJobs[0].status === "pending" ? "Training queued" : "Training " + Math.round(runningJobs[0].progress || 0) + "%"}
                    </Button>
                )}
                {failedJobs.length > 0 && !isTraining && !hasModels && canTrain && (
                    <Button size="sm" variant="outline" className="hidden text-red-700 sm:flex" onClick={() => handleTabChange("versions")}>
                        Training failed
                    </Button>
                )}
                {canLabel && stats?.total_images > 0 && (
                    <Button size="sm" onClick={() => router.push("/annotate?dataset=" + dataset.id)}><span className="hidden sm:inline">Open annotator</span><span className="sm:hidden">Annotate</span></Button>
                )}
                <AssistantLauncher />
            </header>
            {activeTab !== "overview" && (
                <NextStepRail role={dataset.your_role} stepStates={stepStates} activeTab={activeTab} onNavigate={handleTabChange} />
            )}
            <Tabs value={activeTab} onValueChange={handleTabChange} className="flex-1 flex flex-col min-h-0">
                {completionBanner && (
                    <div role="status" className="flex flex-wrap items-center justify-between gap-3 bg-primary px-4 py-2.5 text-white sm:px-8 lg:px-12">
                        <p className="font-medium">Training complete{completionBanner.mAP !== null && <span className="font-normal"> · mAP50 {(completionBanner.mAP * 100).toFixed(1)}%</span>}</p>
                        <div className="flex items-center gap-2">
                            <Button size="sm" className="border border-white/50 hover:bg-white hover:text-deep" onClick={() => { setCompletionBanner(null); handleTabChange('test'); }}>Test it</Button>
                            <Button size="sm" className="bg-white text-deep hover:bg-ice" onClick={() => { setCompletionBanner(null); handleTabChange('deploy'); }}>Deploy <ArrowRight /></Button>
                            <Button size="icon" aria-label="Dismiss notification" className="hover:bg-deep" onClick={() => setCompletionBanner(null)}><X /></Button>
                        </div>
                    </div>
                )}

                <div key={activeTab} className="flex-1 overflow-auto px-4 pb-20 pt-8 sm:px-8 lg:px-12 lg:pt-11">
                    <div className="mx-auto h-full max-w-[1360px]">
                        <TabsContent value="overview" className="mt-0 h-full">
                            <ProjectOverview dataset={dataset} stats={stats} trainingJobs={trainingJobs} stepStates={stepStates} onNavigate={handleTabChange} />
                        </TabsContent>

                        <TabsContent value="upload" className="mt-0 h-full">
                            <ProjectUpload dataset={dataset} onUploadComplete={() => fetchDataset(dataset.id)} onNavigate={handleTabChange} />
                        </TabsContent>

                        <TabsContent value="images" className="mt-0 h-full">
                            <ProjectImages onNavigate={handleTabChange} dataset={dataset} onRefresh={() => fetchDataset(dataset.id)} />
                        </TabsContent>

                        <TabsContent value="annotate" className="mt-0 h-full">
                            <ProjectAnnotate dataset={dataset} stats={stats} onNavigate={handleTabChange} />
                        </TabsContent>

                        <TabsContent value="health" className="mt-0 h-full">
                            <ProjectHealth params={params} />
                        </TabsContent>

                        <TabsContent value="generate" className="mt-0 h-full">
                            <ProjectGenerate dataset={dataset} stats={stats} onSplit={() => fetchStats(dataset.id)} onGenerate={() => { fetchDataset(dataset.id); setVersionRefreshKey(k => k + 1); handleTabChange('train'); }} />
                        </TabsContent>

                        <TabsContent value="versions" className="mt-0 h-full">
                            <ProjectVersions dataset={dataset} jobs={trainingJobs} fetchJobs={() => fetchTrainingJobs(dataset.id)} onDeploy={() => handleTabChange('deploy')} />
                        </TabsContent>

                        <TabsContent value="train" className="mt-0 h-full">
                            <ProjectTrain dataset={dataset} jobs={trainingJobs} activeJobs={runningJobs} fetchActiveJobs={() => fetchTrainingJobs(dataset.id)} onDatasetChange={() => fetchDataset(dataset.id)} versionRefreshKey={versionRefreshKey} onTrainingStarted={() => handleTabChange('versions')} onDeploy={() => handleTabChange('deploy')} />
                        </TabsContent>

                        <TabsContent value="evaluate" className="mt-0 h-full">
                            <ProjectEvaluate dataset={dataset} jobs={completedJobs} />
                        </TabsContent>

                        <TabsContent value="test" className="mt-0 h-full">
                            <ProjectTest dataset={dataset} jobs={trainingJobs} />
                        </TabsContent>

                        <TabsContent value="deploy" className="mt-0 h-full">
                            <ProjectDeploy dataset={dataset} jobs={completedJobs} onNavigate={handleTabChange} />
                        </TabsContent>

                        <TabsContent value="active-learning" className="mt-0 h-full">
                            <ProjectActiveLearning completedJobs={completedJobs} dataset={dataset} onNavigate={handleTabChange} />
                        </TabsContent>

                        <TabsContent value="monitoring" className="mt-0 h-full">
                            <ProjectMonitoring dataset={dataset} />
                        </TabsContent>

                        <TabsContent value="publish" className="mt-0 h-full">
                            <ProjectPublish dataset={dataset} onNavigate={handleTabChange} />
                        </TabsContent>

                        <TabsContent value="classes" className="mt-0 h-full">
                            <ProjectClasses dataset={dataset} onRefresh={() => { fetchDataset(dataset.id); fetchStats(dataset.id); }} />
                        </TabsContent>

                        <TabsContent value="webhooks" className="mt-0 h-full">
                            <ProjectWebhooks dataset={dataset} />
                        </TabsContent>

                        <TabsContent value="team" className="mt-0 h-full">
                            <ProjectTeam dataset={dataset} />
                        </TabsContent>
                    </div>
                </div>
            </Tabs>
        </main>
        </>
    );
}
