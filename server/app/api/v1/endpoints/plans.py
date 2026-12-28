"""The plan list, the caller's plan and usage, and assigning a plan."""

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.api.v1.endpoints.auth import get_current_user, require_permission
from app.core import plans
from app.core.logging import logger
from app.core.rbac import Permission
from app.db.session import db_cursor

router = APIRouter()


class AssignPlanRequest(BaseModel):
    account: str = Field(min_length=1, max_length=255)  # username or email address
    plan: Literal["free", "pro", "team"]


@router.get("")
def list_plans():
    """Every plan with its price and limits. Needs no sign-in."""
    return {"currency": "USD", "plans": plans.catalogue()}


@router.get("/me")
def my_plan(current_user: dict = Depends(get_current_user)):
    """The caller's plan, and how much of it is used."""
    plan = plans.get_plan(current_user.get("plan"))
    return {
        "plan": plans.asdict(plan),
        "unlimited": plans.is_unlimited(current_user.get("role")),
        "usage": plans.usage(current_user["id"]),
    }


@router.put("/assign")
def assign_plan(
    request: AssignPlanRequest,
    current_user: dict = Depends(require_permission(Permission.MANAGE_USERS)),
):
    """Put an account on a plan (admin only). There is no online payment, so
    this is how a paid plan starts and ends."""
    account = request.account.strip()
    column = "email" if "@" in account else "username"
    with db_cursor(dictionary=True, commit=True) as cursor:
        cursor.execute(f"SELECT id, username FROM users WHERE {column} = %s", (account,))
        user = cursor.fetchone()
        if not user:
            raise HTTPException(status_code=404, detail="No account has that username or email address")
        cursor.execute("UPDATE users SET plan = %s WHERE id = %s", (request.plan, user["id"]))
    logger.info("User %s put user %s on the %s plan", current_user["id"], user["id"], request.plan)
    return {"username": user["username"], "plan": request.plan}
