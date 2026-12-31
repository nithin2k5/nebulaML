import { freshToken } from "./session";

export const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "support@seefold.ai";

export const API_ENDPOINTS = {
    PLANS: {
        ME: `${API_BASE_URL}/api/plans/me`,
        ASSIGN: `${API_BASE_URL}/api/plans/assign`,
    },
    DATASETS: {
        OVERVIEW: (id) => `${API_BASE_URL}/api/annotations/datasets/${id}/overview`,
        CARDS: `${API_BASE_URL}/api/annotations/datasets/cards`,
        LIST: `${API_BASE_URL}/api/annotations/datasets/list`,
        SUMMARY: `${API_BASE_URL}/api/annotations/datasets/summary`,
        CREATE: `${API_BASE_URL}/api/annotations/datasets/create`,
        GET: (id) => `${API_BASE_URL}/api/annotations/datasets/${id}`,
        GET_UNANNOTATED_IMAGES: (id) => `${API_BASE_URL}/api/annotations/datasets/${id}/unannotated-images`,
        DELETE: (id) => `${API_BASE_URL}/api/annotations/datasets/${id}`,
        GALLERY: (id) => `${API_BASE_URL}/api/annotations/datasets/${id}/gallery`,
        DELETE_IMAGE: (datasetId, imageId) => `${API_BASE_URL}/api/annotations/datasets/${datasetId}/images/${imageId}`,
        PROGRESS: (id) => `${API_BASE_URL}/api/annotations/datasets/${id}/progress`,
        STATS: (id) => `${API_BASE_URL}/api/annotations/datasets/${id}/stats`,
        UPDATE: (id) => `${API_BASE_URL}/api/annotations/datasets/${id}`,
        CLASSES: (id) => `${API_BASE_URL}/api/annotations/datasets/${id}/classes`,
        CLASS: (id, index) => `${API_BASE_URL}/api/annotations/datasets/${id}/classes/${index}`,
        CLASSES_MERGE: (id) => `${API_BASE_URL}/api/annotations/datasets/${id}/classes/merge`,
        UPLOAD: (id) => `${API_BASE_URL}/api/annotations/datasets/${id}/upload`,
        IMPORT: (id) => `${API_BASE_URL}/api/annotations/datasets/${id}/import`,
        EXPORT: (id) => `${API_BASE_URL}/api/annotations/datasets/${id}/export`,
        EXPORT_STATUS: (id, jobId) => `${API_BASE_URL}/api/annotations/datasets/${id}/export-status/${jobId}`,
        ANALYZE: (id) => `${API_BASE_URL}/api/annotations/datasets/${id}/analyze`,
        QUALITY_HISTORY: (id) => `${API_BASE_URL}/api/annotations/datasets/${id}/quality-history`,
        DOWNLOAD_FORMAT: (id, format) => `${API_BASE_URL}/api/annotations/datasets/${id}/download-format?format=${format}`,
        MEMBERS: (id) => `${API_BASE_URL}/api/datasets/${id}/members`,
        MEMBER_REMOVE: (id, userId) => `${API_BASE_URL}/api/datasets/${id}/members/${userId}`,
        INVITATION: (id, invitationId) => `${API_BASE_URL}/api/datasets/${id}/invitations/${invitationId}`,
        ACTIVITY: (id) => `${API_BASE_URL}/api/datasets/${id}/activity`,
        ACCEPT_INVITE: `${API_BASE_URL}/api/datasets/invites/accept`,
    },
    WEBHOOKS: {
        EVENTS: `${API_BASE_URL}/api/webhooks/events`,
        LIST: (datasetId) => `${API_BASE_URL}/api/webhooks/${datasetId}`,
        CREATE: `${API_BASE_URL}/api/webhooks`,
        UPDATE: (id) => `${API_BASE_URL}/api/webhooks/${id}`,
        DELETE: (id) => `${API_BASE_URL}/api/webhooks/${id}`,
        TEST: (id) => `${API_BASE_URL}/api/webhooks/${id}/test`,
    },
    ANNOTATIONS: {
        GET_IMAGE: (datasetId, filename, token) => `${API_BASE_URL}/api/annotations/image/${datasetId}/${filename}${token ? `?token=${freshToken(token)}` : ''}`,
        // Downscaled copy for grids and filmstrips, cached on disk server-side.
        // Width must be one of THUMBNAIL_WIDTHS in the annotations endpoints.
        GET_THUMBNAIL: (datasetId, filename, token, width = 160) => `${API_BASE_URL}/api/annotations/image/${datasetId}/${filename}?w=${width}${token ? `&token=${freshToken(token)}` : ''}`,
        GET_ANNOTATION: (datasetId, imageId) => `${API_BASE_URL}/api/annotations/annotations/${datasetId}/${imageId}`,
        SAVE: `${API_BASE_URL}/api/annotations/save`,
        PROPAGATE_TO_ALL: `${API_BASE_URL}/api/annotations/annotations/propagate-to-all`,
        AUTO_LABEL: `${API_BASE_URL}/api/annotations/auto-label`,
        AUTO_LABEL_STATUS: (datasetId, jobId) => `${API_BASE_URL}/api/annotations/datasets/${datasetId}/auto-label-status/${jobId}`,
        UNCERTAINTY: (datasetId) => `${API_BASE_URL}/api/annotations/datasets/${datasetId}/uncertainty`,
        EXPORT_STATUS: (datasetId, jobId) => `${API_BASE_URL}/api/annotations/datasets/${datasetId}/export-status/${jobId}`,
        DOWNLOAD: (datasetId) => `${API_BASE_URL}/api/annotations/datasets/${datasetId}/download`,
    },

    TRAINING: {
        START_FROM_DATASET: `${API_BASE_URL}/api/training/start-from-dataset`,
        START_MICRO: `${API_BASE_URL}/api/training/start-micro`,
        VERSIONS_GENERATE: `${API_BASE_URL}/api/training/versions/generate`,
        VERSIONS_LIST: (id) => `${API_BASE_URL}/api/training/versions/list/${id}`,
        QUEUE_STATUS: `${API_BASE_URL}/api/training/queue-status`,
        JOBS: `${API_BASE_URL}/api/training/jobs`,
        STATUS: (id) => `${API_BASE_URL}/api/training/status/${id}`,
        JOB: (id) => `${API_BASE_URL}/api/training/job/${id}`,
        CANCEL: (id) => `${API_BASE_URL}/api/training/cancel/${id}`,
        JOB_METRICS: (id) => `${API_BASE_URL}/api/training/job/${id}/metrics`,
        // TrainingTab has always called TRAINING.STREAM, which was never
        // defined here — so it threw on every running job and the catch logged
        // it, leaving the dashboard's live progress permanently blank. The
        // server route exists (GET /job/{job_id}/stream).
        STREAM: (id) => `${API_BASE_URL}/api/training/job/${id}/stream`,
        TERMINATE: (id) => `${API_BASE_URL}/api/training/job/${id}`,
        PREVIEW_AUGMENTATION: `${API_BASE_URL}/api/training/preview-augmentation`,
        PREFLIGHT: (datasetId) => `${API_BASE_URL}/api/training/preflight/${datasetId}`,
        CONFUSION_MATRIX: (jobId) => `${API_BASE_URL}/api/training/job/${jobId}/confusion-matrix`,
        PER_CLASS_METRICS: (jobId) => `${API_BASE_URL}/api/training/job/${jobId}/per-class-metrics`,
        PRESETS: `${API_BASE_URL}/api/training/presets`,
        AUTO_RETRAIN_CONFIG: `${API_BASE_URL}/api/training/auto-retrain-config`,
        AUTO_RETRAIN_CONFIG_GET: (datasetId) => `${API_BASE_URL}/api/training/auto-retrain-config/${datasetId}`,
        MODEL_REGISTRY: `${API_BASE_URL}/api/training/model-registry`,
    },
    SMART: {
        PREPARE: `${API_BASE_URL}/api/smart/prepare`,
        SEGMENT: `${API_BASE_URL}/api/smart/segment`,
        ZERO_SHOT: `${API_BASE_URL}/api/smart/zero-shot`,
    },
    MODELS: {
        LIST: `${API_BASE_URL}/api/models/list`,
        DELETE: (name) => `${API_BASE_URL}/api/models/delete/${name}`,
        DOWNLOAD: (name) => `${API_BASE_URL}/api/models/download/${name}`,
        EXPORT: (name, format) => `${API_BASE_URL}/api/models/export/${name}?format=${format}`,
        INFO: (name) => `${API_BASE_URL}/api/models/info/${name}`,
    },
    INFERENCE: {
        PREDICT: `${API_BASE_URL}/api/inference/predict`,
        PREDICT_BATCH: `${API_BASE_URL}/api/inference/predict-batch`,
        LIST: `${API_BASE_URL}/api/inference/models`,
    },
    LIVE: {
        MODEL: (datasetId) => `${API_BASE_URL}/api/live/${datasetId}`,
        CAPTURE: (datasetId) => `${API_BASE_URL}/api/live/${datasetId}/capture`,
        CHECK: (datasetId) => `${API_BASE_URL}/api/live/${datasetId}/check`,
        CHECK_OF: (datasetId, jobId) => `${API_BASE_URL}/api/live/${datasetId}/check/${jobId}`,
        PREDICT: (datasetId) => `${API_BASE_URL}/api/live/${datasetId}/predict`,
    },
    AUTH: {
        ME: `${API_BASE_URL}/api/auth/me`,
        UPDATE_PROFILE: `${API_BASE_URL}/api/auth/me`,
        STATS: `${API_BASE_URL}/api/auth/me/stats`,
        EMAIL_ALERTS: `${API_BASE_URL}/api/auth/me/email-alerts`,
        API_KEYS: `${API_BASE_URL}/api/auth/api-keys`,
        API_KEYS_REVOKE: (id) => `${API_BASE_URL}/api/auth/api-keys/${id}`,
    },
    HEALTH: `${API_BASE_URL}/health`,
    CHAT: `${API_BASE_URL}/api/chat`,
    VIDEO: {
        EXTRACT_FRAMES: `${API_BASE_URL}/api/video/extract-frames`,
    },
    ACTIVE_LEARNING: {
        COLLECT: `${API_BASE_URL}/api/active-learning/collect`,
        COLLECT_STATUS: (datasetId) => `${API_BASE_URL}/api/active-learning/collect-status/${datasetId}`,
        UNCERTAIN: (datasetId) => `${API_BASE_URL}/api/active-learning/uncertain/${datasetId}`,
        APPROVE: `${API_BASE_URL}/api/active-learning/approve`,
        REJECT: `${API_BASE_URL}/api/active-learning/reject`,
    },
    EVALUATION: {
        RUN: `${API_BASE_URL}/api/evaluation/run`,
        STATUS: (evaluationId) => `${API_BASE_URL}/api/evaluation/status/${evaluationId}`,
        LATEST: (jobId) => `${API_BASE_URL}/api/evaluation/latest/${jobId}`,
        GET: (evaluationId) => `${API_BASE_URL}/api/evaluation/${evaluationId}`,
        IMAGES: (evaluationId, params = '') =>
            `${API_BASE_URL}/api/evaluation/${evaluationId}/images${params}`,
        IMAGE: (evaluationId, imageId) =>
            `${API_BASE_URL}/api/evaluation/${evaluationId}/image/${imageId}`,
        COMPARE: (a, b, metric = 'mAP50') =>
            `${API_BASE_URL}/api/evaluation/compare/${a}/${b}?metric=${metric}`,
        HISTORY: (jobId) => `${API_BASE_URL}/api/evaluation/job/${jobId}/history`,
    },
    SEARCH: {
        BUILD_INDEX: (datasetId, force = false) =>
            `${API_BASE_URL}/api/search/index/${datasetId}${force ? '?force=true' : ''}`,
        INDEX_STATUS: (jobId) => `${API_BASE_URL}/api/search/index-status/${jobId}`,
        COVERAGE: (datasetId) => `${API_BASE_URL}/api/search/status/${datasetId}`,
        TEXT: `${API_BASE_URL}/api/search/text`,
        SIMILAR: `${API_BASE_URL}/api/search/similar`,
        DUPLICATES: (datasetId, threshold = 0.95) =>
            `${API_BASE_URL}/api/search/duplicates/${datasetId}?threshold=${threshold}`,
        CLUSTERS: (datasetId, clusters = 8) =>
            `${API_BASE_URL}/api/search/clusters/${datasetId}?clusters=${clusters}`,
    },
    PUBLISH: {
        CREATE: `${API_BASE_URL}/api/publish`,
        LIST: (datasetId) => `${API_BASE_URL}/api/publish/dataset/${datasetId}`,
        UPDATE: (publicationId) => `${API_BASE_URL}/api/publish/${publicationId}`,
        REVOKE: (publicationId) => `${API_BASE_URL}/api/publish/${publicationId}`,
    },
    // Anonymous endpoints. No Authorization header belongs on any of these —
    // the slug in the path is the whole credential, and sending a token would
    // only put one in a log that does not need it.
    PUBLIC: {
        CARD: (slug) => `${API_BASE_URL}/api/public/datasets/${slug}`,
        IMAGE: (slug, index) =>
            `${API_BASE_URL}/api/public/datasets/${slug}/image/${index}`,
        DOWNLOAD: (slug, format) =>
            `${API_BASE_URL}/api/public/datasets/${slug}/download?format=${format}`,
    },
    MONITORING: {
        LOG: `${API_BASE_URL}/api/monitoring/log`,
        STATS: (datasetId) => `${API_BASE_URL}/api/monitoring/stats/${datasetId}`,
        DRIFT: (datasetId) => `${API_BASE_URL}/api/monitoring/drift/${datasetId}`,
    },
};
