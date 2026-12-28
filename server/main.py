import asyncio
import ctypes
import os
import platform
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware
from slowapi.util import get_remote_address

if platform.system() == "Darwin":
    # Fix for pyexpat on macOS Homebrew Python 3.14+ failing to load libexpat.1.dylib
    brew_expat = "/opt/homebrew/opt/expat/lib/libexpat.1.dylib"
    if os.path.exists(brew_expat):
        try:
            ctypes.CDLL(brew_expat)
        except OSError:
            pass

from app.api.v1.endpoints import (
    active_learning,
    annotations,
    annotations_analyze,
    auth,
    chat,
    collaboration,
    deployments,
    evaluation,
    inference,
    monitoring,
    plans,
    publishing,
    search,
    smart_annotation,
    training,
    video,
    webhooks,
)
from app.api.v1.endpoints import models as model_routes
from app.core.config import settings
from app.core.logging import logger
from app.core.security_headers import SecurityHeadersMiddleware
from app.db.session import initialize_database
from app.services import deployments as deployment_service
from app.services import upgrades

# Rate limiter — keyed by client IP
limiter = Limiter(key_func=get_remote_address, default_limits=["200/minute"])


async def housekeeping():
    """Delete captured images and prediction logs once they are out of date."""
    while True:
        try:
            await asyncio.to_thread(deployment_service.purge)
        except Exception:
            logger.exception("Housekeeping failed, trying again in an hour")
        await asyncio.sleep(3600)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Lifespan event handler for startup and shutdown"""
    # Startup
    logger.info("🚀 Starting NebulaML API...")
    initialize_database()
    tasks = [asyncio.create_task(housekeeping()), asyncio.create_task(upgrades.run_forever())]
    yield
    for task in tasks:
        task.cancel()
    logger.info("👋 Shutting down NebulaML API...")


app = FastAPI(
    title="NebulaML API",
    description="ML Model Training and Inference Platform",
    version="1.0.0",
    lifespan=lifespan
)

# Attach rate limiter state and error handler
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
app.add_middleware(SlowAPIMiddleware)

# Security headers (CSP, nosniff, frame-deny). Added before CORS so it runs
# outermost and stamps every response, including CORS preflights and errors.
app.add_middleware(SecurityHeadersMiddleware, hsts=settings.enable_hsts)

# CORS configuration
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.get_cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Create datasets directory if it doesn't exist
datasets_dir = Path("datasets")
datasets_dir.mkdir(exist_ok=True)

# Include routers
app.include_router(auth.router, prefix="/api/auth", tags=["auth"])
app.include_router(inference.router, prefix="/api/inference", tags=["Inference"])
app.include_router(deployments.router, prefix="/api/live", tags=["Live model"])
app.include_router(training.router, prefix="/api/training", tags=["Training"])
app.include_router(model_routes.router, prefix="/api/models", tags=["models"])
app.include_router(annotations.router, prefix="/api/annotations", tags=["Annotations"])
app.include_router(annotations_analyze.router, prefix="/api/annotations", tags=["Annotations"])
app.include_router(smart_annotation.router, prefix="/api/smart", tags=["Smart Tools"])
app.include_router(video.router, prefix="/api/video", tags=["Video"])
app.include_router(active_learning.router, prefix="/api/active-learning", tags=["Active Learning"])
app.include_router(monitoring.router, prefix="/api/monitoring", tags=["Monitoring"])
app.include_router(collaboration.router, prefix="/api/datasets", tags=["Collaboration"])
app.include_router(chat.router, prefix="/api/chat", tags=["Chat"])
app.include_router(search.router, prefix="/api/search", tags=["Semantic Search"])
app.include_router(evaluation.router, prefix="/api/evaluation", tags=["Evaluation"])
app.include_router(webhooks.router, prefix="/api/webhooks", tags=["Webhooks"])
app.include_router(plans.router, prefix="/api/plans", tags=["Plans"])
app.include_router(publishing.router, prefix="/api/publish", tags=["Publishing"])
# The only anonymous router in the application: no auth dependency anywhere
# in it, and the slug in the URL is the whole credential. Mounted under its
# own /api/public prefix so the boundary shows up in the route table rather
# than only in the module.
app.include_router(publishing.public_router, prefix="/api/public", tags=["Public"])

@app.get("/")
async def root():
    return {
        "message": "NebulaML API",
        "status": "running",
        "docs": "/docs"
    }

@app.get("/health")
async def health_check():
    return {"status": "healthy"}

