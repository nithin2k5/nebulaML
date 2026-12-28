"""
Authentication routes for login, register, and user management
"""

import re
import secrets
import uuid
from datetime import datetime, timedelta
from typing import Literal, Optional

import mysql.connector
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, EmailStr, field_validator
from slowapi import Limiter
from slowapi.util import get_remote_address

from app.core.email import send_otp_email
from app.core.logging import logger
from app.core.rbac import (
    REFRESH_TOKEN_EXPIRE_DAYS,
    Permission,
    Role,
    create_access_token,
    create_refresh_token,
    decode_access_token,
    decode_refresh_token,
    get_role_permissions,
    has_permission,
)
from app.db.session import db_cursor, get_db_connection, migrate_users_otp_columns
from app.services.refresh_tokens import RefreshTokenService

limiter = Limiter(key_func=get_remote_address)

router = APIRouter()
security = HTTPBearer(auto_error=False)


_USERNAME_RE = re.compile(r"^[a-z0-9_]+$")

# Sign-in is passwordless, so the OTP *is* the credential: it must come from a
# CSPRNG, not `random`, whose Mersenne Twister state is recoverable from enough
# observed outputs. An attacker can mint codes at will by POSTing /login.
_OTP_DIGITS = 6
_OTP_LOWER = 10 ** (_OTP_DIGITS - 1)


def _generate_otp() -> str:
    """Mint a cryptographically random 6-digit one-time code."""
    return str(secrets.randbelow(9 * _OTP_LOWER) + _OTP_LOWER)


# A 6-digit code is only 10^6 wide, so the rate limit on /verify is not by
# itself enough — an attacker with a pool of IPs can still walk the space
# inside the 10-minute window. Burning the code after a handful of wrong
# guesses bounds the attempt count per *code* rather than per caller.
MAX_OTP_ATTEMPTS = 5


# Pydantic models
class UserRegister(BaseModel):
    username: str
    email: EmailStr
    role: Literal["user", "viewer"] = Role.USER

    @field_validator("username")
    @classmethod
    def validate_username(cls, v: str) -> str:
        if not v:
            raise ValueError("Username cannot be empty")
        if not _USERNAME_RE.match(v):
            raise ValueError(
                "Username may only contain lowercase letters, digits, and underscores"
            )
        return v


class UserLogin(BaseModel):
    email: str

class UserVerify(BaseModel):
    email: str
    otp: str

class EmailRequest(BaseModel):
    email: EmailStr


class UserResponse(BaseModel):
    id: int
    username: str
    email: str
    role: str
    permissions: list[str]
    created_at: str
    email_alerts: bool


class TokenResponse(BaseModel):
    access_token: str
    token_type: str
    user: dict
    # Optional so the model still validates for callers that do not mint a
    # refresh token (the API-key path, for one).
    refresh_token: Optional[str] = None


class RefreshRequest(BaseModel):
    refresh_token: str


def _issue_token_pair(user: dict) -> dict:
    """Build the standard login response: a short access token plus a rotating
    refresh token recorded server-side."""
    access_token = create_access_token(
        data={"user_id": user["id"], "username": user["username"], "role": user["role"]}
    )
    payload = {
        "access_token": access_token,
        "token_type": "bearer",
        "user": {
            "id": user["id"],
            "username": user["username"],
            "email": user.get("email"),
            "role": user["role"],
            "permissions": get_role_permissions(user["role"]),
        },
    }
    try:
        jti = RefreshTokenService.issue(user["id"], REFRESH_TOKEN_EXPIRE_DAYS)
        payload["refresh_token"] = create_refresh_token(user["id"], jti)
    except Exception as e:
        # A failure here must not block sign-in; the client falls back to
        # prompting for re-login when the access token expires.
        logger.error(f"Could not issue refresh token for user {user['id']}: {e}")
    return payload


# Dependency to get current user from token or API key
def get_current_user(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security)
):
    """Get current authenticated user via JWT or X-API-Key"""
    user_id = None

    api_key = request.headers.get("X-API-Key")
    if api_key:
        import hashlib

        from app.services.database import ApiKeyService
        key_hash = hashlib.sha256(api_key.encode()).hexdigest()
        key_data = ApiKeyService.get_api_key_by_hash(key_hash)
        if not key_data:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid API Key"
            )
        user_id = key_data["user_id"]
    elif credentials:
        token = credentials.credentials
        payload = decode_access_token(token)
        if not payload:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or expired token"
            )
        user_id = payload.get("user_id")

    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not authenticated. Provide Bearer token or X-API-Key header."
        )

    # Get user from database.
    #
    # This runs on every authenticated request, so it is the worst place in the
    # app to leak a pooled connection: the previous version closed only on the
    # success path, and a query that raised left the connection checked out
    # forever. Ten of those exhaust the default pool of 10 and the API stops
    # serving entirely. db_cursor() returns it in a finally.
    try:
        with db_cursor(dictionary=True) as cursor:
            cursor.execute("SELECT * FROM users WHERE id = %s", (user_id,))
            user = cursor.fetchone()
    except RuntimeError as exc:
        # db_cursor raises this when the pool cannot hand out a connection.
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database connection failed"
        ) from exc
    except mysql.connector.Error as e:
        logger.error("get_current_user: could not load user %s: %s", user_id, e)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Error fetching user"
        ) from e

    # Raised outside the try: a bare `except Exception` around this used to
    # catch the 401 below — HTTPException is an Exception — and re-raise it as
    # a 500, so a token for a deleted account reported a server error.
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found"
        )

    return user


# Dependency to check permissions
def require_permission(permission: str):
    """Decorator to require specific permission"""
    async def permission_checker(current_user: dict = Depends(get_current_user)):
        user_role = current_user.get("role")
        if not has_permission(user_role, permission):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Permission denied. Required: {permission}"
            )
        return current_user
    return permission_checker


def _store_sign_in_code(cursor, user_id: int) -> str:
    code = _generate_otp()
    cursor.execute(
        "UPDATE users SET verification_code = %s, verification_code_expires = %s, "
        "verification_purpose = 'sign_in' WHERE id = %s",
        (code, datetime.now() + timedelta(minutes=10), user_id),
    )
    return code


@router.post("/register")
@limiter.limit("5/minute")
async def register(request: Request, user_data: UserRegister):
    """Register a new user"""
    connection = get_db_connection()
    if not connection:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database connection failed"
        )

    try:
        cursor = connection.cursor(dictionary=True)

        # Check if username exists
        cursor.execute("SELECT id FROM users WHERE username = %s "
                       "UNION SELECT id FROM pending_registrations WHERE username = %s AND email <> %s",
                       (user_data.username, user_data.username, user_data.email))
        if cursor.fetchone():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Username already exists"
            )

        # Check if email exists in users table
        cursor.execute("SELECT id FROM users WHERE email = %s", (user_data.email,))
        existing = cursor.fetchone()
        if existing:
            # Saying so would tell anyone who has an account here. The answer
            # is the same, and the code signs the owner in to that account.
            otp_code = _store_sign_in_code(cursor, existing["id"])
            connection.commit()
            cursor.close()
            send_otp_email(user_data.email, otp_code)
            return {"message": "OTP sent to email", "email": user_data.email}

        # Generate OTP
        otp_code = _generate_otp()
        otp_expiry = datetime.now() + timedelta(minutes=10)

        # Check if email exists in pending, update or insert
        cursor.execute("SELECT id FROM pending_registrations WHERE email = %s", (user_data.email,))
        pending_user = cursor.fetchone()

        if pending_user:
            cursor.execute(
                """
                UPDATE pending_registrations
                SET username = %s, role = %s, verification_code = %s, verification_code_expires = %s
                WHERE id = %s
                """,
                (user_data.username, user_data.role, otp_code, otp_expiry, pending_user['id'])
            )
        else:
            cursor.execute(
                """
                INSERT INTO pending_registrations (username, email, role, verification_code, verification_code_expires)
                VALUES (%s, %s, %s, %s, %s)
                """,
                (user_data.username, user_data.email, user_data.role, otp_code, otp_expiry)
            )
        connection.commit()

        cursor.close()

        # Send Email
        send_otp_email(user_data.email, otp_code)

        # Return success message instead of token (since we need verify step)
        return {
            "message": "OTP sent to email",
            "email": user_data.email
        }

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Registration failed: {str(e)}"
        ) from e
    finally:
        # Return the pooled connection no matter how we leave.
        if connection is not None:
            try:
                connection.close()
            except Exception:
                pass


@router.post("/login")
@limiter.limit("5/minute")
async def login(request: Request, credentials: UserLogin, background_tasks: BackgroundTasks):
    """Login user and return OTP message or token for fast pass"""
    connection = get_db_connection()
    if not connection:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database connection failed"
        )

    try:
        try:
            migrate_users_otp_columns(connection)
        except mysql.connector.Error as mig_err:
            logger.error("OTP column migration failed: %s", mig_err)
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Database schema update failed. Check server logs.",
            ) from mig_err

        cursor = connection.cursor(dictionary=True)
        cursor.execute("SELECT * FROM users WHERE email = %s", (credentials.email,))
        user = cursor.fetchone()


        if user:
            # Generate OTP only for accounts that actually exist. The
            # response below is identical either way so the endpoint can't
            # be used to enumerate which emails are registered.
            otp_code = _store_sign_in_code(cursor, user["id"])
            connection.commit()
            # Afterwards, or the wait for the mail server gives the answer away.
            background_tasks.add_task(send_otp_email, credentials.email, otp_code)

        cursor.close()

        return {
            "message": "If an account exists for this email, an OTP has been sent",
            "email": credentials.email
        }


    except HTTPException:
        raise
    except Exception as e:
        logger.exception("login failed")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Login failed: {str(e)}"
        ) from e
    finally:
        # Return the pooled connection no matter how we leave.
        if connection is not None:
            try:
                connection.close()
            except Exception:
                pass


def _otp_matches(stored: Optional[str], supplied: str) -> bool:
    """Compare a stored OTP against a supplied one in constant time."""
    if not stored:
        return False
    return secrets.compare_digest(str(stored), supplied)


def _register_failed_attempt(connection, cursor, table: str, row: dict) -> None:
    """Count a wrong guess against the stored code, burning it past the budget.

    Expiring the code rather than locking the account keeps this from being a
    denial-of-service lever: the legitimate owner just requests a new one,
    while the attacker's search is capped at MAX_OTP_ATTEMPTS per code.
    """
    # A table name cannot be bound as a parameter, so it is interpolated —
    # allowlist it rather than trusting every future call site.
    if table not in ("users", "pending_registrations"):
        raise ValueError(f"refusing to record an attempt against table {table!r}")

    attempts = (row.get("verification_attempts") or 0) + 1
    try:
        if attempts >= MAX_OTP_ATTEMPTS:
            cursor.execute(
                f"UPDATE {table} SET verification_code = NULL, "  # noqa: S608 - fixed literals
                "verification_code_expires = NULL, verification_attempts = 0 WHERE id = %s",
                (row["id"],),
            )
            logger.warning(
                "OTP for %s id=%s burned after %d failed attempts",
                table, row["id"], attempts,
            )
        else:
            cursor.execute(
                f"UPDATE {table} SET verification_attempts = %s WHERE id = %s",  # noqa: S608
                (attempts, row["id"]),
            )
        connection.commit()
    except mysql.connector.Error as e:
        # Never let bookkeeping turn a rejected code into a 500 — the caller
        # still gets its 400 either way.
        logger.error("Could not record failed OTP attempt on %s: %s", table, e)


# Both verify failure modes answer with this single message. Distinguishing
# "wrong code" from "no such account" here would hand back exactly the account
# enumeration oracle that /login goes out of its way not to expose.
_OTP_REJECTED = "Invalid or expired code"


def _check_account_code(connection, cursor, user_id: int, code: str, purpose: str) -> dict:
    """The user row if *code* is the one sent for *purpose*; 400 otherwise.

    A code proves only that its reader has the inbox it went to, so one sent
    to the old address must not confirm a new one.
    """
    cursor.execute(
        "SELECT * FROM users WHERE id = %s AND verification_purpose = %s AND verification_code_expires > NOW()",
        (user_id, purpose),
    )
    user = cursor.fetchone()
    if not user or not _otp_matches(user["verification_code"], code):
        if user:
            _register_failed_attempt(connection, cursor, "users", user)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=_OTP_REJECTED)
    return user


@router.post("/verify", response_model=TokenResponse)
@limiter.limit("5/minute")
async def verify_otp(request: Request, verify_data: UserVerify):
    """Verify OTP and return access token"""
    connection = get_db_connection()
    if not connection:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database connection failed"
        )

    try:
        cursor = connection.cursor(dictionary=True)
        cursor.execute(
            "SELECT * FROM pending_registrations WHERE email = %s AND verification_code_expires > NOW()",
            (verify_data.email,)
        )
        pending_user = cursor.fetchone()
        if pending_user and not _otp_matches(pending_user.get("verification_code"), verify_data.otp):
            _register_failed_attempt(
                connection, cursor, "pending_registrations", pending_user
            )
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail=_OTP_REJECTED
            )

        if pending_user:
            # Older pending rows predate validation of public signup roles.
            if pending_user["role"] not in (Role.USER, Role.VIEWER):
                raise HTTPException(status_code=400, detail="Please register again.")
            # Move to users table
            dummy_hash = "otp_auth_only"
            cursor.execute(
                """
                INSERT INTO users (username, email, password_hash, role)
                VALUES (%s, %s, %s, %s)
                """,
                (pending_user["username"], pending_user["email"], dummy_hash, pending_user["role"])
            )
            user_id = cursor.lastrowid

            cursor.execute("DELETE FROM pending_registrations WHERE id = %s", (pending_user["id"],))
            connection.commit()

            cursor.execute("SELECT * FROM users WHERE id = %s", (user_id,))
            user = cursor.fetchone()
        else:
            cursor.execute(
                "SELECT * FROM users WHERE email = %s AND verification_code_expires > NOW() "
                "AND verification_purpose = 'sign_in'",
                (verify_data.email,)
            )
            user = cursor.fetchone()

            if not user or not _otp_matches(user.get("verification_code"), verify_data.otp):
                if user:
                    _register_failed_attempt(connection, cursor, "users", user)
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST, detail=_OTP_REJECTED
                )

            # Clear the OTP and reset the attempt budget for the next one.
            cursor.execute(
                "UPDATE users SET verification_code = NULL, verification_code_expires = NULL, "
                "verification_attempts = 0 WHERE id = %s",
                (user["id"],)
            )
            connection.commit()

        return _issue_token_pair(user)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Verification failed: {str(e)}"
        ) from e
    finally:
        cursor.close()
        connection.close()


@router.post("/resend-otp")
@limiter.limit("3/minute")
async def resend_otp(request: Request, body: EmailRequest, background_tasks: BackgroundTasks):
    """Resend OTP to existing user or pending registration"""
    connection = get_db_connection()
    if not connection:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Database connection failed")

    try:
        cursor = connection.cursor(dictionary=True)
        # Check users table first (for login flow)
        cursor.execute("SELECT id FROM users WHERE email = %s", (body.email,))
        user = cursor.fetchone()

        otp_code = None
        if user:
            otp_code = _store_sign_in_code(cursor, user["id"])
        else:
            # Check pending_registrations
            cursor.execute("SELECT id FROM pending_registrations WHERE email = %s", (body.email,))
            pending_user = cursor.fetchone()
            if pending_user:
                otp_code = _generate_otp()
                cursor.execute(
                    "UPDATE pending_registrations SET verification_code = %s, verification_code_expires = %s WHERE id = %s",
                    (otp_code, datetime.now() + timedelta(minutes=10), pending_user["id"])
                )

        connection.commit()
        # The answer is the same for an unknown address, as it is for /login.
        if otp_code:
            background_tasks.add_task(send_otp_email, body.email, otp_code)

        return {"message": "OTP resent successfully"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=f"Failed to resend OTP: {str(e)}") from e
    finally:
        cursor.close()
        connection.close()


@router.get("/me", response_model=UserResponse)
async def get_me(current_user: dict = Depends(get_current_user)):
    """Get current user information"""
    return {
        "id": current_user["id"],
        "username": current_user["username"],
        "email": current_user["email"],
        "role": current_user["role"],
        "permissions": get_role_permissions(current_user["role"]),
        "created_at": str(current_user["created_at"]),
        "email_alerts": bool(current_user["email_alerts"]),
    }


class EmailAlertsRequest(BaseModel):
    enabled: bool


@router.put("/me/email-alerts")
def set_email_alerts(request: EmailAlertsRequest, current_user: dict = Depends(get_current_user)):
    """Turn training and plan emails on or off. Sign-in codes are always sent."""
    with db_cursor(commit=True) as cursor:
        cursor.execute("UPDATE users SET email_alerts = %s WHERE id = %s", (request.enabled, current_user["id"]))
    return {"email_alerts": request.enabled}


class UpdateProfileRequest(BaseModel):
    username: str

    @field_validator("username")
    @classmethod
    def validate_username(cls, v: str) -> str:
        if not v:
            raise ValueError("Username cannot be empty")
        if not _USERNAME_RE.match(v):
            raise ValueError(
                "Username may only contain lowercase letters, digits, and underscores"
            )
        return v


@router.put("/me")
async def update_profile(
    update: UpdateProfileRequest,
    current_user: dict = Depends(get_current_user),
):
    """Update current user's username"""
    if update.username == current_user["username"]:
        return {"message": "No changes made", "username": current_user["username"]}

    connection = get_db_connection()
    if not connection:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database connection failed",
        )

    try:
        cursor = connection.cursor(dictionary=True)

        # Uniqueness check across both tables
        cursor.execute(
            "SELECT id FROM users WHERE username = %s AND id != %s "
            "UNION SELECT id FROM pending_registrations WHERE username = %s",
            (update.username, current_user["id"], update.username),
        )
        if cursor.fetchone():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Username already taken",
            )

        cursor.execute(
            "UPDATE users SET username = %s WHERE id = %s",
            (update.username, current_user["id"]),
        )
        connection.commit()
        cursor.close()

        return {"message": "Profile updated", "username": update.username}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to update profile: {str(e)}",
        ) from e
    finally:
        # Return the pooled connection no matter how we leave.
        if connection is not None:
            try:
                connection.close()
            except Exception:
                pass


class EmailChangeVerifyCurrent(BaseModel):
    otp: str
    new_email: EmailStr


class EmailChangeVerifyNew(BaseModel):
    otp: str


@router.post("/me/change-email/request-current")
@limiter.limit("3/minute")
async def request_change_email_current(request: Request, current_user: dict = Depends(get_current_user)):
    """Send OTP to current email to initiate email change"""
    connection = get_db_connection()
    if not connection:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Database connection failed")

    try:
        cursor = connection.cursor()
        otp_code = _generate_otp()
        otp_expiry = datetime.now() + timedelta(minutes=10)

        cursor.execute(
            "UPDATE users SET verification_code = %s, verification_code_expires = %s, "
            "verification_purpose = 'change_email' WHERE id = %s",
            (otp_code, otp_expiry, current_user["id"])
        )
        connection.commit()
        cursor.close()

        send_otp_email(current_user["email"], otp_code)
        return {"message": "OTP sent to current email"}
    except Exception as e:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=f"Failed to send OTP: {str(e)}") from e
    finally:
        # Return the pooled connection no matter how we leave.
        if connection is not None:
            try:
                connection.close()
            except Exception:
                pass


@router.post("/me/change-email/verify-current")
@limiter.limit("5/minute")
async def verify_change_email_current(request: Request, body: EmailChangeVerifyCurrent, current_user: dict = Depends(get_current_user)):
    """Verify current email OTP and send OTP to new email"""
    connection = get_db_connection()
    if not connection:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Database connection failed")

    try:
        cursor = connection.cursor(dictionary=True)
        _check_account_code(connection, cursor, current_user["id"], body.otp, "change_email")

        cursor.execute("SELECT id FROM users WHERE email = %s UNION SELECT id FROM pending_registrations WHERE email = %s", (body.new_email, body.new_email))
        if cursor.fetchone():
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Email is already in use")

        new_otp_code = _generate_otp()
        new_otp_expiry = datetime.now() + timedelta(minutes=10)

        cursor.execute(
            "UPDATE users SET verification_code = %s, verification_code_expires = %s, pending_email = %s, "
            "verification_purpose = 'new_email', verification_attempts = 0 WHERE id = %s",
            (new_otp_code, new_otp_expiry, body.new_email, current_user["id"])
        )
        connection.commit()
        cursor.close()

        send_otp_email(body.new_email, new_otp_code)
        return {"message": "OTP sent to new email"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=f"Failed to verify and send OTP: {str(e)}") from e
    finally:
        # Return the pooled connection no matter how we leave.
        if connection is not None:
            try:
                connection.close()
            except Exception:
                pass


@router.post("/me/change-email/verify-new")
@limiter.limit("5/minute")
async def verify_change_email_new(request: Request, body: EmailChangeVerifyNew, current_user: dict = Depends(get_current_user)):
    """Verify new email OTP and update email"""
    connection = get_db_connection()
    if not connection:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Database connection failed")

    try:
        cursor = connection.cursor(dictionary=True)
        user = _check_account_code(connection, cursor, current_user["id"], body.otp, "new_email")
        new_email = user["pending_email"]

        cursor.execute(
            "UPDATE users SET email = %s, verification_code = NULL, verification_code_expires = NULL, "
            "verification_attempts = 0, pending_email = NULL WHERE id = %s",
            (new_email, current_user["id"])
        )
        connection.commit()
        cursor.close()

        return {"message": "Email updated successfully", "email": new_email}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=f"Failed to verify new email: {str(e)}") from e
    finally:
        # Return the pooled connection no matter how we leave.
        if connection is not None:
            try:
                connection.close()
            except Exception:
                pass


@router.get("/me/stats")
async def get_my_stats(current_user: dict = Depends(get_current_user)):
    """Get activity stats for the current user"""
    connection = get_db_connection()
    if not connection:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database connection failed",
        )

    try:
        cursor = connection.cursor(dictionary=True)

        cursor.execute(
            "SELECT COUNT(*) AS cnt FROM datasets WHERE user_id = %s",
            (current_user["id"],),
        )
        projects_owned = cursor.fetchone()["cnt"]

        cursor.execute(
            "SELECT COUNT(*) AS cnt FROM project_members WHERE user_id = %s",
            (current_user["id"],),
        )
        projects_member = cursor.fetchone()["cnt"]

        cursor.execute(
            """
            SELECT COUNT(*) AS cnt FROM annotations a
            JOIN datasets d ON a.dataset_id = d.id
            WHERE d.user_id = %s
            """,
            (current_user["id"],),
        )
        annotations_count = cursor.fetchone()["cnt"]

        cursor.close()

        return {
            "projects_owned": projects_owned,
            "projects_member": projects_member,
            "annotations_saved": annotations_count,
        }
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to fetch stats: {str(e)}",
        ) from e
    finally:
        # Return the pooled connection no matter how we leave.
        if connection is not None:
            try:
                connection.close()
            except Exception:
                pass


@router.get("/permissions")
async def get_my_permissions(current_user: dict = Depends(get_current_user)):
    """Get current user's permissions"""
    permissions = get_role_permissions(current_user["role"])
    return {
        "role": current_user["role"],
        "permissions": permissions
    }


@router.post("/extend-session", response_model=TokenResponse)
async def extend_session(current_user: dict = Depends(get_current_user)):
    """Mint a fresh pair from a still-valid access token.

    Kept for the existing "extend session?" prompt in the UI. Note this cannot
    outlive a stolen access token the way it used to: the access token it
    requires now expires in an hour rather than a week.
    """
    return _issue_token_pair(current_user)


@router.post("/refresh", response_model=TokenResponse)
@limiter.limit("30/minute")
async def refresh_tokens(request: Request, body: RefreshRequest):
    """Exchange a refresh token for a new access + refresh pair.

    The presented refresh token is consumed. Replaying one that has already
    been rotated is treated as theft and revokes every refresh token the user
    holds — see RefreshTokenService.rotate.
    """
    payload = decode_refresh_token(body.refresh_token)
    if not payload:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired refresh token",
        )

    user_id = payload.get("user_id")
    jti = payload.get("jti")
    if not user_id or not jti:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Malformed refresh token"
        )

    try:
        new_jti = RefreshTokenService.rotate(jti, user_id, REFRESH_TOKEN_EXPIRE_DAYS)
    except Exception as e:
        logger.error(f"Refresh rotation failed for user {user_id}: {e}")
        raise HTTPException(status_code=500, detail="Could not refresh session") from e

    if not new_jti:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Refresh token is no longer valid. Please sign in again.",
        )

    connection = get_db_connection()
    if not connection:
        raise HTTPException(status_code=500, detail="Database connection failed")
    try:
        cursor = connection.cursor(dictionary=True)
        cursor.execute(
            "SELECT id, username, email, role FROM users WHERE id = %s", (user_id,)
        )
        user = cursor.fetchone()
        cursor.close()
    finally:
        connection.close()

    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User not found")

    access_token = create_access_token(
        data={"user_id": user["id"], "username": user["username"], "role": user["role"]}
    )
    return {
        "access_token": access_token,
        "refresh_token": create_refresh_token(user["id"], new_jti),
        "token_type": "bearer",
        "user": {
            "id": user["id"],
            "username": user["username"],
            "email": user["email"],
            "role": user["role"],
            "permissions": get_role_permissions(user["role"]),
        },
    }


@router.post("/logout")
async def logout(body: Optional[RefreshRequest] = None,
                 current_user: dict = Depends(get_current_user)):
    """Revoke the caller's refresh tokens.

    The access token itself is stateless and stays valid until it expires —
    which is now an hour, not a week. Clients must still discard it locally.
    """
    revoked = 0
    try:
        if body and body.refresh_token:
            payload = decode_refresh_token(body.refresh_token)
            if payload and payload.get("jti"):
                RefreshTokenService.revoke(payload["jti"])
                revoked = 1
        else:
            revoked = RefreshTokenService.revoke_all_for_user(current_user["id"])
    except Exception as e:
        logger.error(f"Logout revocation failed for user {current_user['id']}: {e}")

    return {"success": True, "revoked": revoked}


@router.get("/users")
async def list_users(
    current_user: dict = Depends(require_permission(Permission.MANAGE_USERS))
):
    """List all users (Admin only)"""
    connection = get_db_connection()
    if not connection:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database connection failed"
        )

    try:
        cursor = connection.cursor(dictionary=True)
        cursor.execute("SELECT id, username, email, role, created_at FROM users")
        users = cursor.fetchall()
        cursor.close()

        return {"users": users}
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error fetching users: {str(e)}"
        ) from e
    finally:
        # Return the pooled connection no matter how we leave.
        if connection is not None:
            try:
                connection.close()
            except Exception:
                pass


@router.get("/users/by-username/{username}")
async def get_user_by_username(
    username: str,
    current_user: dict = Depends(get_current_user),
):
    """Find a user by their username (any authenticated user)"""
    if not _USERNAME_RE.match(username):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid username format",
        )

    connection = get_db_connection()
    if not connection:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database connection failed",
        )

    try:
        cursor = connection.cursor(dictionary=True)
        cursor.execute(
            "SELECT id, username FROM users WHERE username = %s",
            (username,),
        )
        user = cursor.fetchone()
        cursor.close()

        if not user:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="User not found",
            )

        return user
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error fetching user: {str(e)}",
        ) from e
    finally:
        # Return the pooled connection no matter how we leave.
        if connection is not None:
            try:
                connection.close()
            except Exception:
                pass


@router.put("/users/{user_id}/role")
async def update_user_role(
    user_id: int,
    new_role: str,
    current_user: dict = Depends(require_permission(Permission.MANAGE_USERS))
):
    """Update user role (Admin only)"""
    if new_role not in [Role.ADMIN, Role.USER, Role.VIEWER]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid role"
        )

    connection = get_db_connection()
    if not connection:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database connection failed"
        )

    try:
        cursor = connection.cursor()
        cursor.execute(
            "UPDATE users SET role = %s WHERE id = %s",
            (new_role, user_id)
        )
        connection.commit()
        cursor.close()

        return {"message": f"User role updated to {new_role}"}
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error updating role: {str(e)}"
        ) from e
    finally:
        # Return the pooled connection no matter how we leave.
        if connection is not None:
            try:
                connection.close()
            except Exception:
                pass


@router.delete("/users/{user_id}")
def delete_user(
    user_id: int,
    current_user: dict = Depends(require_permission(Permission.MANAGE_USERS))
):
    """Delete a user, their projects and every file those hold (Admin only).

    Models they trained in somebody else's project go to that project's owner.
    """
    if user_id == current_user["id"]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot delete your own account"
        )

    # Both import this module.
    from app.api.v1.endpoints import training
    from app.services import storage

    try:
        with db_cursor() as cursor:
            cursor.execute("SELECT id FROM datasets WHERE user_id = %s", (user_id,))
            projects = {row[0] for row in cursor.fetchall()}
            folders = storage.account_folders(cursor, user_id)
        # A run still in progress would write its files back after this.
        if any(
            job.get("status") in ("pending", "running")
            and (job.get("user_id") == user_id or job.get("dataset_id") in projects)
            for job in training.job_snapshot(active_only=True).values()
        ):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Training is still running for this account. Cancel it first."
            )
        with db_cursor(commit=True) as cursor:
            # Runs trained in someone else's project stay with that project.
            # Deleting the user would delete them and lose the owner the models.
            cursor.execute("""
                SELECT j.id, d.user_id FROM training_jobs j JOIN datasets d ON d.id = j.dataset_id
                WHERE j.user_id = %s AND NOT (d.user_id <=> %s) FOR UPDATE
            """, (user_id, user_id))
            kept = dict(cursor.fetchall())
            for job_id, owner_id in kept.items():
                cursor.execute("UPDATE training_jobs SET user_id = %s WHERE id = %s", (owner_id, job_id))
            cursor.execute("DELETE FROM users WHERE id = %s", (user_id,))
            if not cursor.rowcount:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
        for job_id, job in list(training.training_jobs.items()):
            if job_id in kept:
                job["user_id"] = kept[job_id]
            elif job.get("user_id") == user_id:
                training.training_jobs.pop(job_id, None)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error deleting user: {str(e)}"
        ) from e

    failed = storage.remove(folders)
    if failed:
        return {
            "message": f"User deleted, but {len(failed)} folders could not be removed. "
                       "The server log lists them."
        }
    return {"message": "User deleted successfully"}


# ---------------------------------------------------------------------------
# API Key Management
# ---------------------------------------------------------------------------

class ApiKeyCreate(BaseModel):
    name: str

@router.post("/api-keys")
async def create_api_key(
    request: ApiKeyCreate,
    current_user: dict = Depends(get_current_user)
):
    """Generate a new permanent API key"""
    import hashlib

    from app.services.database import ApiKeyService

    # Generate a random 32-byte hex string
    raw_key = secrets.token_hex(32)
    key_hash = hashlib.sha256(raw_key.encode()).hexdigest()
    key_id = str(uuid.uuid4())

    success = ApiKeyService.create_api_key(
        key_id=key_id,
        user_id=current_user["id"],
        name=request.name,
        key_hash=key_hash
    )
    if not success:
        raise HTTPException(status_code=500, detail="Failed to create API key")

    # Only return the raw key once
    return {
        "id": key_id,
        "name": request.name,
        "api_key": raw_key
    }

@router.get("/api-keys")
async def list_api_keys(current_user: dict = Depends(get_current_user)):
    """List all API keys for the current user"""
    from app.services.database import ApiKeyService
    keys = ApiKeyService.get_user_api_keys(current_user["id"])
    return {"api_keys": keys}

@router.delete("/api-keys/{key_id}")
async def delete_api_key(key_id: str, current_user: dict = Depends(get_current_user)):
    """Revoke an API key"""
    from app.services.database import ApiKeyService
    success = ApiKeyService.delete_api_key(key_id, current_user["id"])
    if not success:
        raise HTTPException(status_code=404, detail="API Key not found")
    return {"success": True, "message": "API key deleted"}
