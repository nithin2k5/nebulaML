"""Per-project model licence policy.

A project's `license_policy` is either:

- "any": every registered model may be used (the default, and what every
  project had before the setting existed);
- "permissive": only models under a permissive licence (Apache-2.0, BSD,
  MIT) may be trained, served, exported or used to label. That rules out
  the ultralytics YOLO family, which is AGPL-3.0: shipping a model trained
  from it, or serving it over a network, carries AGPL obligations that a
  commercial product usually cannot meet.

The check is by the base model a run was trained from, since fine-tuned
weights inherit their base checkpoint's licence.
"""

from typing import Optional

from fastapi import HTTPException

POLICIES = ("any", "permissive")
DEFAULT_POLICY = "any"


def project_policy(dataset_id: Optional[str]) -> str:
    """The project's policy; "any" for no project or one without the setting."""
    if not dataset_id:
        return DEFAULT_POLICY
    from app.services.database import DatasetService

    policy = DatasetService.get_license_policy(dataset_id)
    return policy if policy in POLICIES else DEFAULT_POLICY


def blocked_reason(model_name: str, policy: str) -> Optional[str]:
    """Why *model_name* may not be used under *policy*, or None if it may."""
    if policy != "permissive":
        return None
    from app.services.model_registry import MODEL_REGISTRY, is_permissive

    if is_permissive(model_name):
        return None
    info = MODEL_REGISTRY.get(model_name)
    licence = info.license if info else "an unknown licence"
    return (
        f"{model_name} is under {licence}, and this project only allows "
        "permissively licensed models (Apache-2.0, BSD, MIT)"
    )


def require_model_allowed(dataset_id: Optional[str], model_name: str) -> None:
    """403 if the project's policy rules out *model_name*."""
    reason = blocked_reason(model_name, project_policy(dataset_id))
    if reason:
        raise HTTPException(status_code=403, detail=reason)


def require_run_allowed(job: dict) -> None:
    """403 if the run's base model is ruled out by its project's policy.

    A project switched to "permissive" after training YOLO runs keeps those
    runs (they can still be inspected and evaluated) but can no longer serve,
    export or label with them.
    """
    base = (job.get("config") or {}).get("model_name", "")
    require_model_allowed(job.get("dataset_id"), base)
