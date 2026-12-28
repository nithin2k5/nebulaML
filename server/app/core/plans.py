"""Plans: what each one costs and allows, and the checks that enforce it.

`PLANS` is the only definition the server uses. The pricing page is static, so
it carries a copy in client/src/lib/plans.json; tests/test_plans.py fails if
the two differ.

The rules:

* Limits belong to the project's owner. A teammate who uploads into or trains
  a project uses the owner's allowance, not their own.
* A limit only ever refuses an addition. An account above its limit, after a
  downgrade or because it predates plans, keeps everything it has.
* Administrators have no limits, nor does a server that sets
  ENFORCE_PLAN_LIMITS=false.

Each check runs inside the transaction that makes the addition, after locking
the owner's row, so two simultaneous requests cannot both take the last place.
The counts are locking reads: a plain SELECT could be answered from a snapshot
taken before the lock was granted.
"""

from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from typing import NamedTuple, Optional

from fastapi import HTTPException

from app.core.config import settings
from app.db.session import db_cursor
from app.services import notifications


@dataclass(frozen=True)
class Plan:
    """A limit of None means there is none."""

    id: str
    name: str
    price: int  # US dollars per month
    projects: Optional[int]
    images: Optional[int]  # across all of the owner's projects
    training_runs: Optional[int]  # per calendar month, UTC
    teammates: Optional[int]  # per project, not counting the owner


DEFAULT_PLAN = "free"
PLANS = {
    plan.id: plan
    for plan in (
        Plan("free", "Free", 0, projects=3, images=1_000, training_runs=10, teammates=1),
        Plan("pro", "Pro", 19, projects=20, images=25_000, training_runs=100, teammates=3),
        Plan("team", "Team", 79, projects=None, images=200_000, training_runs=500, teammates=25),
    )
}


# Email the owner once this much of a limit is used.
ALERT_PERCENT = 80


class Usage(NamedTuple):
    """What an owner will have used of one limit once the addition is made."""

    owner_id: int
    plan: Plan
    resource: str  # the name of the limit on Plan
    used: int

    @property
    def limit(self) -> int:
        return getattr(self.plan, self.resource)


class PlanLimitError(HTTPException):
    """402, so a client can tell a plan limit from a missing permission."""

    def __init__(self, detail: str):
        super().__init__(status_code=402, detail=detail)


def catalogue() -> list:
    return [asdict(plan) for plan in PLANS.values()]


def get_plan(plan_id: Optional[str]) -> Plan:
    return PLANS.get(plan_id or DEFAULT_PLAN, PLANS[DEFAULT_PLAN])


def is_unlimited(role: Optional[str]) -> bool:
    return role == "admin" or not settings.enforce_plan_limits


def current_period() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m")


def _value(cursor) -> int:
    row = cursor.fetchone()
    if not row:
        return 0
    return int((next(iter(row.values())) if isinstance(row, dict) else row[0]) or 0)


def _lock_owner(cursor, owner_id: Optional[int]) -> Optional[Plan]:
    """Lock the owner's row and return their plan, or None if nothing limits them."""
    if owner_id is None or not settings.enforce_plan_limits:
        return None
    cursor.execute("SELECT plan, role FROM users WHERE id = %s FOR UPDATE", (owner_id,))
    row = cursor.fetchone()
    if not row:
        return None
    plan_id, role = (row["plan"], row["role"]) if isinstance(row, dict) else row
    return None if is_unlimited(role) else get_plan(plan_id)


def claim_alert(cursor, usage: Optional[Usage]) -> Optional[Usage]:
    """Return *usage* if its owner should be emailed about it, else None.

    At most once a month for each limit and plan. The claim is part of the
    addition's transaction, so pass the result to
    `notifications.plan_nearly_used` only after the commit.
    """
    if usage is None or usage.used * 100 < usage.limit * ALERT_PERCENT:
        return None
    cursor.execute(
        "INSERT IGNORE INTO plan_alerts (user_id, resource, period, plan) VALUES (%s, %s, %s, %s)",
        (usage.owner_id, usage.resource, current_period(), usage.plan.id),
    )
    return usage if cursor.rowcount == 1 else None


def check_projects(cursor, owner_id: Optional[int]) -> Optional[Usage]:
    """Refuse a new project over the owner's limit."""
    plan = _lock_owner(cursor, owner_id)
    if plan is None or plan.projects is None:
        return None
    cursor.execute("SELECT COUNT(*) FROM datasets WHERE user_id = %s LOCK IN SHARE MODE", (owner_id,))
    used = _value(cursor)
    if used >= plan.projects:
        raise PlanLimitError(
            f"The {plan.name} plan allows {plan.projects} projects and you have {used}. "
            "Delete a project or move to a larger plan."
        )
    return Usage(owner_id, plan, "projects", used + 1)


def check_images(cursor, dataset_id: str, adding: int) -> Optional[Usage]:
    """Refuse *adding* images if they would pass the project owner's limit."""
    if not settings.enforce_plan_limits:
        return None
    cursor.execute("SELECT user_id FROM datasets WHERE id = %s", (dataset_id,))
    owner_id = _value(cursor) or None
    plan = _lock_owner(cursor, owner_id)
    if plan is None or plan.images is None:
        return None
    cursor.execute(
        "SELECT SUM(total_images) FROM datasets WHERE user_id = %s LOCK IN SHARE MODE", (owner_id,)
    )
    used = _value(cursor)
    if used + adding > plan.images:
        left = max(0, plan.images - used)
        raise PlanLimitError(
            f"The project owner's {plan.name} plan holds {plan.images:,} images across all projects "
            + (f"and has room for {left:,} more, not {adding:,}. " if left else "and is full. ")
            + "Remove images or move to a larger plan."
        )
    return Usage(owner_id, plan, "images", used + adding)


def require_image_room(dataset_id: str, adding: int = 1) -> None:
    """The same check ahead of slow work. The insert checks again."""
    if not settings.enforce_plan_limits:
        return
    with db_cursor(commit=True) as cursor:
        check_images(cursor, dataset_id, adding)


def check_teammates(cursor, dataset_id: str, owner_id: Optional[int]) -> None:
    """Refuse another member on a project at its owner's limit."""
    plan = _lock_owner(cursor, owner_id)
    if plan is None or plan.teammates is None:
        return
    cursor.execute(
        "SELECT COUNT(*) FROM project_members WHERE dataset_id = %s AND user_id <> %s LOCK IN SHARE MODE",
        (dataset_id, owner_id),
    )
    if _value(cursor) >= plan.teammates:
        people = "1 teammate" if plan.teammates == 1 else f"{plan.teammates} teammates"
        raise PlanLimitError(
            f"The project owner's {plan.name} plan allows {people} per project, and this project "
            "is full. Remove someone or move to a larger plan."
        )


def reserve_training_run(owner_id: Optional[int]) -> None:
    """Count one run against the owner's month, or refuse it.

    Runs are kept in their own ledger because deleting a job deletes its row,
    which would otherwise hand the run back.
    """
    if owner_id is None:
        return
    period, alert = current_period(), None
    with db_cursor(commit=True) as cursor:
        plan = _lock_owner(cursor, owner_id)
        if plan is not None and plan.training_runs is not None:
            cursor.execute(
                "SELECT training_runs FROM plan_usage WHERE user_id = %s AND period = %s FOR UPDATE",
                (owner_id, period),
            )
            used = _value(cursor)
            if used >= plan.training_runs:
                raise PlanLimitError(
                    f"The project owner's {plan.name} plan includes {plan.training_runs} training runs "
                    "a month, and they are used. The count resets on the 1st (UTC), or move to a "
                    "larger plan."
                )
            alert = claim_alert(cursor, Usage(owner_id, plan, "training_runs", used + 1))
        cursor.execute(
            "INSERT INTO plan_usage (user_id, period, training_runs) VALUES (%s, %s, 1) "
            "ON DUPLICATE KEY UPDATE training_runs = training_runs + 1",
            (owner_id, period),
        )
    notifications.plan_nearly_used(alert)


def release_training_run(owner_id: Optional[int]) -> None:
    """Give a run back when it could not be started."""
    if owner_id is None:
        return
    with db_cursor(commit=True) as cursor:
        cursor.execute(
            "UPDATE plan_usage SET training_runs = training_runs - 1 "
            "WHERE user_id = %s AND period = %s AND training_runs > 0",
            (owner_id, current_period()),
        )


def usage(user_id: int) -> dict:
    """What the account uses today."""
    with db_cursor() as cursor:
        cursor.execute("SELECT COUNT(*), SUM(total_images) FROM datasets WHERE user_id = %s", (user_id,))
        projects, images = cursor.fetchone()
        cursor.execute(
            "SELECT training_runs FROM plan_usage WHERE user_id = %s AND period = %s",
            (user_id, current_period()),
        )
        return {"projects": int(projects), "images": int(images or 0), "training_runs": _value(cursor)}
