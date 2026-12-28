import json
import uuid
from datetime import datetime, timedelta
from typing import Literal

import jwt
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.api.v1.endpoints.auth import get_current_user
from app.core import plans
from app.core.access import require_role, role_at_least
from app.core.config import settings
from app.core.email import send_project_invite_email
from app.core.rbac import TOKEN_TYPE_CLAIM, TOKEN_TYPE_INVITE
from app.db.session import db_cursor, get_db_connection
from app.services.database import DatasetService

router = APIRouter()

class AddMemberRequest(BaseModel):
    query: str  # username or email address
    role: Literal["viewer", "annotator", "admin"]

@router.get("/{dataset_id}/members")
async def get_members(dataset_id: str, current_user: dict = Depends(get_current_user)):
    conn = get_db_connection()
    if not conn:
        raise HTTPException(status_code=500, detail="Database connection failed")

    try:
        cursor = conn.cursor(dictionary=True)
        # Check if user has access to dataset (owner or existing member)
        cursor.execute("SELECT user_id FROM datasets WHERE id = %s", (dataset_id,))
        ds = cursor.fetchone()
        if not ds:
            raise HTTPException(status_code=404, detail="Dataset not found")

        role = require_role(dataset_id, current_user['id'], ds['user_id'], "viewer")

        # Get all members
        query = """
            SELECT pm.id, pm.user_id, pm.role, u.email, u.username
            FROM project_members pm
            JOIN users u ON pm.user_id = u.id
            WHERE pm.dataset_id = %s
        """
        cursor.execute(query, (dataset_id,))
        members = cursor.fetchall()

        # Add owner explicitly
        cursor.execute("SELECT id, email, username FROM users WHERE id = %s", (ds['user_id'],))
        owner = cursor.fetchone()
        if owner:
            # Check if owner is already in members list to avoid duplicates
            if not any(m['user_id'] == owner['id'] for m in members):
                members.insert(0, {
                    "id": f"owner_{owner['id']}",
                    "user_id": owner['id'],
                    "role": "owner",
                    "email": owner['email'],
                    "username": owner['username']
                })

        invitations = []
        if role_at_least(role, "admin"):
            cursor.execute("""
                SELECT id, email, role, expires_at FROM project_invitations
                WHERE dataset_id = %s AND expires_at > UTC_TIMESTAMP() ORDER BY created_at, email
            """, (dataset_id,))
            invitations = [{**row, "expires_at": row["expires_at"].isoformat() + "Z"} for row in cursor.fetchall()]

        return {"members": members, "invitations": invitations}
    finally:
        conn.close()

@router.post("/{dataset_id}/members")
async def add_member(dataset_id: str, req: AddMemberRequest, current_user: dict = Depends(get_current_user)):
    conn = get_db_connection()
    if not conn:
        raise HTTPException(status_code=500, detail="Database connection failed")

    try:
        cursor = conn.cursor(dictionary=True)
        # Verify permissions (must be owner or admin)
        cursor.execute("SELECT user_id, name FROM datasets WHERE id = %s", (dataset_id,))
        ds = cursor.fetchone()
        if not ds:
            raise HTTPException(status_code=404, detail="Dataset not found")

        require_role(dataset_id, current_user['id'], ds['user_id'], "admin")

        # Resolve the target user by email or username
        query = req.query.strip()
        if "@" in query:
            cursor.execute("SELECT id, email FROM users WHERE email = %s", (query,))
        else:
            cursor.execute("SELECT id, email FROM users WHERE username = %s", (query,))
        target_user = cursor.fetchone()

        if not target_user:
            raise HTTPException(status_code=404, detail="User not found")

        invite_email = target_user["email"]

        if target_user['id'] == ds['user_id']:
            raise HTTPException(status_code=400, detail="Cannot invite the project owner")

        cursor.execute("SELECT id FROM project_members WHERE dataset_id = %s AND user_id = %s", (dataset_id, target_user['id']))
        if cursor.fetchone():
            raise HTTPException(status_code=400, detail="User is already a member")

        # Accepting checks again; this saves sending an invitation nobody can use.
        plans.check_teammates(cursor, dataset_id, ds['user_id'])

        # A new invitation replaces an earlier one, whose link stops working.
        invite_id = str(uuid.uuid4())
        expires = datetime.utcnow() + timedelta(days=7)
        cursor.execute("DELETE FROM project_invitations WHERE dataset_id = %s AND email = %s", (dataset_id, invite_email))
        cursor.execute(
            "INSERT INTO project_invitations (id, dataset_id, email, role, expires_at) VALUES (%s, %s, %s, %s, %s)",
            (invite_id, dataset_id, invite_email, req.role, expires)
        )

        # Generate JWT invite token
        invite_data = {
            "jti": invite_id,
            "dataset_id": dataset_id,
            "dataset_name": ds['name'],
            "email": invite_email,
            "role": req.role,
            "exp": expires,
            # Invites are signed with the same key and algorithm as access and
            # refresh tokens, so the type claim is the only thing that stops
            # one being presented in place of another.
            TOKEN_TYPE_CLAIM: TOKEN_TYPE_INVITE,
        }
        token = jwt.encode(invite_data, settings.secret_key, algorithm=settings.algorithm)
        invite_link = f"{settings.frontend_url}/project/invite?token={token}"

        inviter_name = current_user.get("username") or current_user.get("email")

        success = send_project_invite_email(
            to_email=invite_email,
            inviter_name=inviter_name,
            project_name=ds['name'],
            role=req.role,
            invite_link=invite_link
        )

        if not success:
            raise HTTPException(status_code=500, detail="Failed to dispatch invitation email")

        # Log activity
        cursor.execute(
            "INSERT INTO activity_logs (dataset_id, user_id, action, details) VALUES (%s, %s, %s, %s)",
            (dataset_id, current_user['id'], "invite_sent", json.dumps({"target_email": invite_email, "role": req.role}))
        )

        conn.commit()
        return {"success": True, "message": "Invitation sent successfully"}
    except HTTPException:
        conn.rollback()
        raise
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=500, detail=str(e)) from e
    finally:
        conn.close()

class AcceptInviteRequest(BaseModel):
    token: str

@router.post("/invites/accept")
async def accept_invite(req: AcceptInviteRequest, current_user: dict = Depends(get_current_user)):
    try:
        payload = jwt.decode(req.token, settings.secret_key, algorithms=[settings.algorithm])
        if payload.get(TOKEN_TYPE_CLAIM) != TOKEN_TYPE_INVITE:
            # An access or refresh token verifies against this key too.
            raise HTTPException(status_code=400, detail="Invalid invite link.")
        email = payload.get("email")
        dataset_id = payload.get("dataset_id")

        if not email or email.lower() != current_user.get("email", "").lower():
            raise HTTPException(status_code=403, detail="This invite was sent to a different email address. Please login with the correct account.")
    except HTTPException:
        raise
    except jwt.ExpiredSignatureError as exc:
        raise HTTPException(status_code=400, detail="Invite link has expired.") from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid invite link.") from exc

    conn = get_db_connection()
    if not conn:
        raise HTTPException(status_code=500, detail="Database connection failed")

    try:
        cursor = conn.cursor(dictionary=True)

        # Check if already a member
        cursor.execute("SELECT id FROM project_members WHERE dataset_id = %s AND user_id = %s", (dataset_id, current_user['id']))
        if cursor.fetchone():
            return {"success": True, "message": "Already a member", "dataset_id": dataset_id}

        # The row is locked, so one link cannot be used twice at the same time.
        cursor.execute(
            "SELECT role FROM project_invitations "
            "WHERE id = %s AND dataset_id = %s AND email = %s AND expires_at > UTC_TIMESTAMP() FOR UPDATE",
            (payload.get("jti"), dataset_id, email)
        )
        invitation = cursor.fetchone()
        if not invitation:
            raise HTTPException(status_code=400, detail="This invitation was used, cancelled or replaced. Ask the project owner for a new one.")
        role = invitation["role"]

        # Verify dataset still exists
        cursor.execute("SELECT user_id FROM datasets WHERE id = %s", (dataset_id,))
        ds = cursor.fetchone()
        if not ds:
            raise HTTPException(status_code=404, detail="Dataset no longer exists")
        plans.check_teammates(cursor, dataset_id, ds["user_id"])

        cursor.execute(
            "INSERT INTO project_members (dataset_id, user_id, role) VALUES (%s, %s, %s)",
            (dataset_id, current_user['id'], role)
        )

        cursor.execute("DELETE FROM project_invitations WHERE id = %s", (payload["jti"],))

        # Log activity
        cursor.execute(
            "INSERT INTO activity_logs (dataset_id, user_id, action, details) VALUES (%s, %s, %s, %s)",
            (dataset_id, current_user['id'], "member_joined", json.dumps({"role": role}))
        )

        conn.commit()
        return {"success": True, "message": "Successfully joined the project", "dataset_id": dataset_id}
    except HTTPException:
        conn.rollback()
        raise
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=500, detail=str(e)) from e
    finally:
        conn.close()

@router.delete("/{dataset_id}/members/{user_id}")
async def remove_member(dataset_id: str, user_id: int, current_user: dict = Depends(get_current_user)):
    conn = get_db_connection()
    if not conn:
        raise HTTPException(status_code=500, detail="Database connection failed")

    try:
        cursor = conn.cursor(dictionary=True)
        # Verify permissions
        cursor.execute("SELECT user_id FROM datasets WHERE id = %s", (dataset_id,))
        ds = cursor.fetchone()
        if not ds:
            raise HTTPException(status_code=404, detail="Dataset not found")

        # can remove oneself, otherwise need admin/owner
        if current_user['id'] != user_id:
            require_role(dataset_id, current_user['id'], ds['user_id'], "admin")

        cursor.execute("DELETE FROM project_members WHERE dataset_id = %s AND user_id = %s", (dataset_id, user_id))
        # Otherwise an unused invitation would let them straight back in.
        cursor.execute(
            "DELETE i FROM project_invitations i JOIN users u ON u.email = i.email WHERE i.dataset_id = %s AND u.id = %s",
            (dataset_id, user_id)
        )

        # Log activity
        cursor.execute(
            "INSERT INTO activity_logs (dataset_id, user_id, action, details) VALUES (%s, %s, %s, %s)",
            (dataset_id, current_user['id'], "member_removed", json.dumps({"target_user_id": user_id}))
        )

        conn.commit()
        return {"success": True}
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=500, detail=str(e)) from e
    finally:
        conn.close()

@router.delete("/{dataset_id}/invitations/{invitation_id}")
def cancel_invitation(dataset_id: str, invitation_id: str, current_user: dict = Depends(get_current_user)):
    dataset = DatasetService.get_metadata(dataset_id)
    if not dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")
    require_role(dataset_id, current_user["id"], dataset["user_id"], "admin")
    with db_cursor(dictionary=True, commit=True) as cursor:
        cursor.execute("SELECT email FROM project_invitations WHERE id = %s AND dataset_id = %s FOR UPDATE",
                       (invitation_id, dataset_id))
        invitation = cursor.fetchone()
        if not invitation:
            raise HTTPException(status_code=404, detail="This invitation was already used or cancelled")
        cursor.execute("DELETE FROM project_invitations WHERE id = %s", (invitation_id,))
        cursor.execute(
            "INSERT INTO activity_logs (dataset_id, user_id, action, details) VALUES (%s, %s, %s, %s)",
            (dataset_id, current_user["id"], "invite_cancelled", json.dumps({"target_email": invitation["email"]}))
        )
    return {"success": True}

@router.get("/{dataset_id}/activity")
async def get_activity(dataset_id: str, current_user: dict = Depends(get_current_user)):
    conn = get_db_connection()
    if not conn:
        raise HTTPException(status_code=500, detail="Database connection failed")

    try:
        cursor = conn.cursor(dictionary=True)
        # permission check
        cursor.execute("SELECT user_id FROM datasets WHERE id = %s", (dataset_id,))
        ds = cursor.fetchone()
        if not ds:
            raise HTTPException(status_code=404, detail="Dataset not found")

        require_role(dataset_id, current_user['id'], ds['user_id'], "viewer")

        query = """
            SELECT a.id, a.action, a.details, a.created_at, u.username, u.email
            FROM activity_logs a
            LEFT JOIN users u ON a.user_id = u.id
            WHERE a.dataset_id = %s
            ORDER BY a.created_at DESC
            LIMIT 50
        """
        cursor.execute(query, (dataset_id,))
        logs = cursor.fetchall()

        # Parse details JSON
        import json
        for log in logs:
            if log['details'] and isinstance(log['details'], str):
                try:
                    log['details'] = json.loads(log['details'])
                except ValueError:
                    pass
            # Convert datetime to ISO string
            if hasattr(log['created_at'], 'isoformat'):
                log['created_at'] = log['created_at'].isoformat()

        return {"activity": logs}
    finally:
        conn.close()
