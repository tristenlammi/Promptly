"""Admin API — user management + the model pool the admin can assign from.

All endpoints here require ``role == "admin"`` via ``require_admin``.
Non-admin callers get a 403.
"""
from __future__ import annotations

import csv
import io
import json
import logging
import secrets
import uuid
from datetime import datetime, timezone

from fastapi import (
    APIRouter,
    Body,
    Depends,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
    status,
)
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.admin.schemas import (
    AdminModelOption,
    AdminUserCreate,
    AdminUserResponse,
    AdminUserUpdate,
    AdminUserUsageDay,
    AdminUserUsageResponse,
    AuthEventResponse,
    PasswordResetRequest,
)
from app.auth.email_address import normalise_email, shown_email
from app.auth.audit import (
    EVENT_DISABLE,
    EVENT_ENABLE,
    EVENT_FORCE_LOGOUT_ALL,
    EVENT_PASSWORD_RESET_BY_ADMIN,
    EVENT_USERS_IMPORTED,
    EVENT_EMAIL_CHANGED,
    EVENT_ROLE_CHANGED,
    EVENT_USER_CREATED,
    EVENT_UNLOCK,
    record_event,
    safe_dict,
)
from app.auth.deps import require_admin
from app.auth.events import AuthEvent
from app.auth.models import User
from app.auth.schemas import NEW_MEMBER_HIDDEN_NAV
from app.auth.utils import ahash_password
from app.billing.usage import check_budget
from app.database import get_db
from app.files.quota import get_quota
from app.files.system_folders import seed_system_folders
from app.items.service import install_defaults as install_default_apps
from app.models_config.models import ModelProvider, shared_pool

router = APIRouter()
logger = logging.getLogger("promptly.admin")

# Analytics + observability live in their own modules to keep this
# file focused on user/account management. Both routers share the
# same admin auth gating and get nested under ``/api/admin``.
from app.admin.analytics import router as _analytics_router  # noqa: E402
from app.admin.observability_router import router as _observability_router  # noqa: E402

router.include_router(_analytics_router)
router.include_router(_observability_router)


# --------------------------------------------------------------------
# Users
# --------------------------------------------------------------------
async def _user_responses(
    db: AsyncSession, users: list[User]
) -> list[AdminUserResponse]:
    """Build admin responses with each user's group memberships attached."""
    from collections import defaultdict

    from app.groups.models import UserGroupMember

    ids = [u.id for u in users]
    member_map: dict[uuid.UUID, list[uuid.UUID]] = defaultdict(list)
    if ids:
        rows = await db.execute(
            select(UserGroupMember.user_id, UserGroupMember.group_id).where(
                UserGroupMember.user_id.in_(ids)
            )
        )
        for uid, gid in rows.all():
            member_map[uid].append(gid)
    out: list[AdminUserResponse] = []
    for u in users:
        resp = AdminUserResponse.model_validate(u)
        resp.group_ids = member_map.get(u.id, [])
        quota = await get_quota(db, u)
        resp.storage_used_bytes = quota.used_bytes
        resp.storage_limit_bytes = quota.cap_bytes
        out.append(resp)
    return out


async def _user_response(db: AsyncSession, user: User) -> AdminUserResponse:
    return (await _user_responses(db, [user]))[0]


async def _sync_user_groups(
    db: AsyncSession, user_id: uuid.UUID, group_ids: list[uuid.UUID]
) -> None:
    """Replace a user's group memberships with ``group_ids`` (valid ids only)."""
    from sqlalchemy import delete as sa_delete

    from app.groups.models import UserGroup, UserGroupMember

    valid = set(
        (
            await db.execute(
                select(UserGroup.id).where(UserGroup.id.in_(group_ids or []))
            )
        )
        .scalars()
        .all()
    )
    await db.execute(
        sa_delete(UserGroupMember).where(UserGroupMember.user_id == user_id)
    )
    for gid in valid:
        db.add(UserGroupMember(group_id=gid, user_id=user_id))


@router.get("/users", response_model=list[AdminUserResponse])
async def list_users(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_admin),
) -> list[AdminUserResponse]:
    result = await db.execute(select(User).order_by(User.created_at.asc()))
    return await _user_responses(db, list(result.scalars().all()))


async def _begin(db: AsyncSession, user: User, by: uuid.UUID) -> None:
    """Somebody new: their first days on Today (``today/beginning.py``)."""
    from app.invites import setup

    await setup.begin_quietly(db, user, "child" if user.study_level_lock == "child" else "adult", by)


@router.post(
    "/users",
    response_model=AdminUserResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_user(
    payload: AdminUserCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
    actor: User = Depends(require_admin),
) -> AdminUserResponse:
    user = User(
        email=payload.email.lower(),
        username=payload.username,
        password_hash=await ahash_password(payload.password),
        role=payload.role,
        allowed_models=_clean_allowed_models(payload.allowed_models),
        settings={"hidden_nav": list(NEW_MEMBER_HIDDEN_NAV)},
        must_change_password=payload.must_change_password,
        storage_cap_bytes=payload.storage_cap_bytes,
        daily_token_budget=payload.daily_token_budget,
        monthly_token_budget=payload.monthly_token_budget,
        monthly_cost_budget_micros=payload.monthly_cost_budget_micros,
    )
    if payload.can_generate_images is not None:
        user.can_generate_images = payload.can_generate_images
    if payload.can_reach_private_network is not None:
        user.can_reach_private_network = payload.can_reach_private_network
    if payload.can_use_automations is not None:
        user.can_use_automations = payload.can_use_automations
    if payload.model_locked is not None:
        user.model_locked = payload.model_locked
    if payload.study_level_lock is not None:
        user.study_level_lock = payload.study_level_lock
    db.add(user)
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email or username already exists",
        ) from e
    await db.refresh(user)
    await _audit(db, request, actor, EVENT_USER_CREATED, user, role=user.role)
    # Materialise the system folders (Chat Uploads / Generated Files / ...)
    # right away so the new account opens to a populated Files page instead
    # of an empty one. Runs in its own commit so a folder-creation glitch
    # never blocks the user being created.
    await seed_system_folders(db, user)
    await install_default_apps(db, user)
    await _begin(db, user, actor.id)
    await db.commit()
    if payload.group_ids:
        await _sync_user_groups(db, user.id, payload.group_ids)
        await db.commit()
    return await _user_response(db, user)


# --------------------------------------------------------------------
# Onboarding: email a new member how to sign in
# --------------------------------------------------------------------
class WelcomeEmailRequest(BaseModel):
    """What the "Send them this" card emails. ``address`` is the server
    address the admin sees in the card; ``password`` is the temporary one
    they just set (optional: left out when they'd rather say it in person).
    The password is only put in the email — never stored or logged."""

    address: str = Field(min_length=8, max_length=300, pattern=r"^https?://[^\s/]+/?$")
    password: str | None = Field(default=None, max_length=200)


def welcome_email_text(username: str, address: str, password: str | None, temporary: bool = True) -> str:
    """The same words as the card in Settings, This Promptly, People, as plain text."""
    lines = [
        f"Hi {username},",
        "",
        "You've got an account on our family's Promptly — a private space for "
        "messages, photos, calendar, notes and an AI helper.",
        "",
        f"Address: {address}",
        f"Username: {username}",
    ]
    if password:
        lines.append(f"{'Temporary password' if temporary else 'Password'}: {password}")
    lines += [
        "",
        "1. Open the address and sign in.",
        "2. Choose your own password." if temporary else "2. You're in.",
        "3. On an iPhone, open it in Safari, then tap Share → Add to Home Screen.",
        "   On Android, tap Install when your phone offers it.",
    ]
    return "\n".join(lines)


@router.post("/users/{user_id}/welcome-email", status_code=status.HTTP_204_NO_CONTENT)
async def send_welcome_email(
    user_id: uuid.UUID,
    payload: WelcomeEmailRequest,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_admin),
) -> Response:
    """Email a new member their sign-in details through the instance's SMTP."""
    from app.mfa.smtp import SmtpNotConfiguredError, SmtpSendError, send_message

    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    try:
        await send_message(
            db,
            to=user.email,
            subject="Your Promptly account",
            text_body=welcome_email_text(
                user.username, payload.address.rstrip("/"), payload.password, bool(user.must_change_password)
            ),
        )
    except SmtpNotConfiguredError as e:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email isn't set up on this Promptly yet. Copy or share the details instead.",
        ) from e
    except SmtpSendError as e:
        # Never echo the cause (server names, TLS errors) or the password.
        logger.warning("welcome email to user %s not sent", user.id)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Couldn't send the email. Copy or share the details instead.",
        ) from e
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --------------------------------------------------------------------
# Bulk export / import (CSV)
# --------------------------------------------------------------------
_EXPORT_COLUMNS = [
    "email",
    "username",
    "role",
    "disabled",
    "mfa_enrolled_method",
    "mfa_enrolled_at",
    "last_login_at",
    "created_at",
    "daily_token_budget",
    "monthly_token_budget",
    "storage_cap_bytes",
]


@router.get("/users/export")
async def export_users_csv(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_admin),
) -> Response:
    """Download every user as a CSV (no secrets — passwords/MFA secrets
    are never exported). Suitable for an offline audit or re-import."""
    users = (
        await db.execute(select(User).order_by(User.created_at.asc()))
    ).scalars().all()

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(_EXPORT_COLUMNS)
    for u in users:
        writer.writerow(
            [
                shown_email(u.email),
                u.username,
                u.role,
                "true" if u.disabled else "false",
                u.mfa_enrolled_method or "",
                u.mfa_enrolled_at.isoformat() if u.mfa_enrolled_at else "",
                u.last_login_at.isoformat() if u.last_login_at else "",
                u.created_at.isoformat() if u.created_at else "",
                u.daily_token_budget if u.daily_token_budget is not None else "",
                u.monthly_token_budget
                if u.monthly_token_budget is not None
                else "",
                u.storage_cap_bytes if u.storage_cap_bytes is not None else "",
            ]
        )
    return Response(
        content=buf.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=promptly-users.csv"},
    )


_IMPORT_MAX_ROWS = 1000


# Import results (with the one-time temp passwords, encrypted) are kept this
# long, so a closed tab or a slow import doesn't lose them.
_IMPORT_RESULT_TTL_S = 3600


def _import_key(job_id: str) -> str:
    return f"promptly:user-import:{job_id}"


async def _save_import(job_id: str, state: dict) -> None:
    from app.auth.utils import encrypt_secret
    from app.redis_client import redis

    await redis.set(_import_key(job_id), encrypt_secret(json.dumps(state)), ex=_IMPORT_RESULT_TTL_S)


@router.post("/users/import", status_code=status.HTTP_202_ACCEPTED)
async def import_users_csv(
    file: UploadFile,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(require_admin),
) -> dict:
    """Bulk-create users from a CSV with an ``email`` column (plus optional
    ``username`` / ``role``).

    Runs in the background and returns a job id to poll
    (``GET /users/import/{job_id}``): each account costs a password hash,
    so a real roster outlasted the browser's timeout and the temporary
    passwords were lost (R-137). The result — including each new account's
    one-time temporary password — is kept for an hour. Existing emails or
    usernames are skipped, never overwritten.
    """
    raw = await file.read()
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise HTTPException(status_code=400, detail="CSV must be UTF-8 encoded.")

    reader = csv.DictReader(io.StringIO(text))
    if reader.fieldnames is None or "email" not in [
        (f or "").strip().lower() for f in reader.fieldnames
    ]:
        raise HTTPException(
            status_code=400, detail="CSV needs at least an 'email' column."
        )
    rows = [
        {(k or "").strip().lower(): (v or "").strip() for k, v in row.items()}
        for row in reader
    ]
    if len(rows) > _IMPORT_MAX_ROWS:
        raise HTTPException(
            status_code=400,
            detail=f"Too many rows (max {_IMPORT_MAX_ROWS}).",
        )

    from app.background import spawn

    job_id = uuid.uuid4().hex
    await _save_import(job_id, {"status": "running", "done": 0, "total": len(rows)})
    spawn(_run_import(job_id, rows, admin.id), name=f"user-import-{job_id}")
    return {"job_id": job_id, "total": len(rows)}


@router.get("/users/import/{job_id}")
async def import_users_status(
    job_id: str,
    _: User = Depends(require_admin),
) -> dict:
    from app.auth.utils import decrypt_secret
    from app.redis_client import redis

    raw = await redis.get(_import_key(job_id))
    if raw is None:
        raise HTTPException(status_code=404, detail="That import has expired.")
    return json.loads(decrypt_secret(raw if isinstance(raw, str) else raw.decode()))


async def _run_import(job_id: str, rows: list[dict], admin_id: uuid.UUID) -> None:
    from pydantic import ValidationError

    from app.database import SessionLocal

    created: list[dict] = []
    skipped: list[dict] = []
    try:
        async with SessionLocal() as db:
            for i, row in enumerate(rows):
                line = i + 2
                raw_email = row.get("email", "")
                try:
                    email = normalise_email(raw_email)
                except ValueError:
                    skipped.append({"row": line, "email": raw_email, "reason": "invalid email"})
                    continue
                role = (row.get("role") or "user").lower()
                if role not in ("user", "admin"):
                    role = "user"
                # Always meets the password policy (it asks for a number and a
                # symbol, which a bare token doesn't guarantee).
                temp_password = f"{secrets.token_urlsafe(10)}-{secrets.randbelow(900) + 100}!"
                # The same rules as the add-user form, so the two can't drift.
                try:
                    checked = AdminUserCreate(
                        email=email,
                        username=row.get("username") or email.split("@")[0],
                        password=temp_password,
                        role=role,
                    )
                except ValidationError as e:
                    reason = e.errors()[0].get("msg", "invalid row") if e.errors() else "invalid row"
                    skipped.append({"row": line, "email": email, "reason": reason})
                    continue
                user = User(
                    email=checked.email,
                    username=checked.username,
                    password_hash=await ahash_password(temp_password),
                    role=checked.role,
                    settings={"hidden_nav": list(NEW_MEMBER_HIDDEN_NAV)},
                    must_change_password=True,
                )
                db.add(user)
                try:
                    await db.commit()
                except IntegrityError:
                    await db.rollback()
                    skipped.append({"row": line, "email": email, "reason": "email or username exists"})
                    continue
                await db.refresh(user)
                try:
                    await seed_system_folders(db, user)
                    await install_default_apps(db, user)
                    await _begin(db, user, admin_id)
                    await db.commit()
                except Exception:  # noqa: BLE001 — folder glitch must not fail the import
                    await db.rollback()
                created.append({"email": email, "temp_password": temp_password})
                if (i + 1) % 10 == 0:
                    await _save_import(job_id, {"status": "running", "done": i + 1, "total": len(rows)})
        logger.info(
            "Admin %s imported users: created=%d skipped=%d", admin_id, len(created), len(skipped)
        )
        async with SessionLocal() as adb:
            await record_event(
                adb, event_type=EVENT_USERS_IMPORTED, user_id=admin_id,
                detail=safe_dict({"created": len(created), "skipped": len(skipped)}),
            )
            await adb.commit()
        await _save_import(job_id, {
            "status": "done", "done": len(rows), "total": len(rows),
            "created_count": len(created), "skipped_count": len(skipped),
            "created": created, "skipped": skipped,
        })
    except Exception:  # noqa: BLE001 — report the failure, keep what was made
        logger.exception("user import %s failed", job_id)
        await _save_import(job_id, {
            "status": "failed", "done": len(created) + len(skipped), "total": len(rows),
            "created_count": len(created), "skipped_count": len(skipped),
            "created": created, "skipped": skipped,
            "error": "The import stopped partway — the accounts listed were created.",
        })


@router.patch("/users/{user_id}", response_model=AdminUserResponse)
async def update_user(
    user_id: uuid.UUID,
    payload: AdminUserUpdate,
    request: Request,
    db: AsyncSession = Depends(get_db),
    actor: User = Depends(require_admin),
) -> AdminUserResponse:
    target = await db.get(User, user_id)
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    before = {"role": target.role, "email": target.email}

    fields = payload.model_fields_set

    # Self-safety: admins cannot demote themselves and lose access to the
    # admin panel in one click. They can always demote a *different* admin.
    if "role" in fields and payload.role is not None:
        if target.id == actor.id and payload.role != "admin":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="You cannot demote yourself. Ask another admin to do it.",
            )
        target.role = payload.role
        # Admins have no model restriction — clear any stale allowlist.
        if payload.role == "admin":
            target.allowed_models = None

    if "email" in fields and payload.email is not None:
        target.email = payload.email.lower()
    if "username" in fields and payload.username is not None:
        target.username = payload.username
    if "password" in fields and payload.password is not None:
        # Admin-initiated password change: kill any active session for
        # the target user and force a password-change on next login.
        # Audit row tracked by the dedicated /reset-password endpoint;
        # PATCH callers get a generic admin-edit trail via auth_events.
        target.password_hash = await ahash_password(payload.password)
        target.must_change_password = True
        target.token_version = (target.token_version or 0) + 1

    if "allowed_models" in fields:
        # Admins ignore allowed_models entirely; don't let a PATCH from the UI
        # write a stale list to an admin row.
        if target.role == "admin":
            target.allowed_models = None
        else:
            target.allowed_models = _clean_allowed_models(payload.allowed_models)

    # Quota overrides — same tri-state convention as ``allowed_models``.
    # ``omitted`` (not in fields) leaves the existing value alone, so an
    # admin-set cap survives an unrelated email change. Explicit
    # ``null`` clears the override and reverts the user to whatever the
    # org-wide default in ``app_settings`` says.
    if "storage_cap_bytes" in fields:
        target.storage_cap_bytes = payload.storage_cap_bytes
    if "daily_token_budget" in fields:
        target.daily_token_budget = payload.daily_token_budget
    if "monthly_token_budget" in fields:
        target.monthly_token_budget = payload.monthly_token_budget
    if "monthly_cost_budget_micros" in fields:
        target.monthly_cost_budget_micros = payload.monthly_cost_budget_micros

    if "can_generate_images" in fields and payload.can_generate_images is not None:
        target.can_generate_images = payload.can_generate_images

    if "study_level_lock" in fields:
        target.study_level_lock = payload.study_level_lock

    if (
        "can_reach_private_network" in fields
        and payload.can_reach_private_network is not None
    ):
        target.can_reach_private_network = payload.can_reach_private_network
    if "can_use_automations" in fields and payload.can_use_automations is not None:
        target.can_use_automations = payload.can_use_automations
    if "lives_here" in fields and payload.lives_here is not None:
        target.lives_here = payload.lives_here
    if "model_locked" in fields and payload.model_locked is not None:
        target.model_locked = payload.model_locked

    if "group_ids" in fields and payload.group_ids is not None:
        await _sync_user_groups(db, target.id, payload.group_ids)

    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email or username already exists",
        ) from e
    await db.refresh(target)
    if target.role != before["role"]:
        await _audit(db, request, actor, EVENT_ROLE_CHANGED, target,
                     old=before["role"], new=target.role)
    if target.email != before["email"]:
        await _audit(db, request, actor, EVENT_EMAIL_CHANGED, target,
                     old=before["email"], new=target.email)
    if "password" in fields and payload.password is not None:
        await _audit(db, request, actor, EVENT_PASSWORD_RESET_BY_ADMIN, target, via="edit")
    # None of these may be silent (admin privacy AP5): the person is
    # emailed (an email change: at the old address too), notified, and
    # sees a banner next time they open Promptly.
    from app.auth import admin_notice

    if target.id != actor.id:
        if target.email != before["email"]:
            await admin_notice.tell(db, target, admin_notice.EMAIL_CHANGED, old_email=before["email"])
        if target.role != before["role"]:
            await admin_notice.tell(db, target, admin_notice.ROLE_CHANGED)
        if "password" in fields and payload.password is not None:
            await admin_notice.tell(db, target, admin_notice.PASSWORD_RESET)
        await db.refresh(target)
    return await _user_response(db, target)


async def _audit(db, request, actor: User, event_type: str, target, **detail) -> None:
    """One audit row for an admin action on ``target`` (a user), committed."""
    await record_event(
        db,
        request=request,
        event_type=event_type,
        user_id=target.id,
        identifier=target.username,
        detail=safe_dict({"by_admin": str(actor.id), **detail}),
    )
    await db.commit()


class _DeletionHeir(BaseModel):
    id: uuid.UUID
    username: str


class _DeletionWorkspace(BaseModel):
    """One shared workspace of the user being deleted.

    ``title`` is only filled in when the admin is a member of it: a
    workspace they weren't invited to is none of their business (admin
    privacy audit G7). ``heirs`` are the members who can edit it, best
    first; ``heirs[0]`` takes it over unless the admin picks another. With
    no heirs it's deleted with the account.
    """

    id: uuid.UUID
    title: str | None
    member_count: int
    heirs: list[_DeletionHeir]


class _DeletionPreviewResponse(BaseModel):
    username: str
    is_admin: bool
    file_count: int
    file_bytes: int
    conversation_count: int
    # Shared workspaces only; private ones are just counted.
    workspaces: list[_DeletionWorkspace]
    private_workspace_count: int
    # Promptly Home, as counts only: homes they own that pass to someone in
    # them, and ones (nobody else in them) that are wiped.
    homes_passed: int = 0
    homes_wiped: int = 0


class _DeleteUserRequest(BaseModel):
    # Type-to-confirm, checked server-side too.
    confirm_username: str = ""
    # Optional: shared workspace id -> the member who takes it over, when
    # the admin picks someone other than the suggested heir.
    transfers: dict[uuid.UUID, uuid.UUID] = Field(default_factory=dict)


@router.get("/users/{user_id}/deletion-preview", response_model=_DeletionPreviewResponse)
async def user_deletion_preview(
    user_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    actor: User = Depends(require_admin),
) -> _DeletionPreviewResponse:
    """What deleting this user would remove, in counts, and who takes over
    each workspace they share with others (R-004). Private workspaces are
    counted, never named."""
    target = await db.get(User, user_id)
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    from app.tasks.deletion import deletion_preview

    p = await deletion_preview(db, target)
    shared = [w for w in p.workspaces if w.shared]
    ids = {m for w in shared for m in w.heir_ids}
    names = {
        u.id: u.username
        for u in (await db.execute(select(User).where(User.id.in_(ids)))).scalars()
    } if ids else {}
    return _DeletionPreviewResponse(
        username=target.username,
        is_admin=target.role == "admin",
        file_count=p.file_count,
        file_bytes=p.file_bytes,
        conversation_count=p.conversation_count,
        workspaces=[
            _DeletionWorkspace(
                id=w.id,
                title=w.title if actor.id in w.member_ids else None,
                member_count=len(w.member_ids),
                heirs=[_DeletionHeir(id=m, username=names.get(m, "?")) for m in w.heir_ids],
            )
            for w in shared
        ],
        private_workspace_count=len(p.workspaces) - len(shared),
        homes_passed=p.homes_passed,
        homes_wiped=p.homes_wiped,
    )


@router.delete(
    "/users/{user_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
)
async def delete_user(
    user_id: uuid.UUID,
    request: Request,
    payload: _DeleteUserRequest = Body(default_factory=_DeleteUserRequest),
    db: AsyncSession = Depends(get_db),
    actor: User = Depends(require_admin),
) -> Response:
    if user_id == actor.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You cannot delete your own account.",
        )
    target = await db.get(User, user_id)
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    if payload.confirm_username.strip() != target.username:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Type the username to confirm the deletion.",
        )
    from app.tasks.deletion import DeletionRefused, purge_user

    try:
        purged = await purge_user(
            db, target, transfers=payload.transfers, actor=actor, request=request
        )
    except DeletionRefused as e:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e)) from e
    if not purged:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admins can't be deleted. Change their role to User first.",
        )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --------------------------------------------------------------------
# Model pool — what the admin can pick from when assigning access
# --------------------------------------------------------------------
@router.get("/model-pool", response_model=list[AdminModelOption])
async def model_pool(
    db: AsyncSession = Depends(get_db),
    actor: User = Depends(require_admin),
) -> list[AdminModelOption]:
    """The flat list of models available for per-user assignment.

    This is the *org-wide* pool — every model that is currently surfaced by
    any enabled provider, honoring each provider's ``enabled_models``
    curation. Admins own the providers, so we scope to providers visible to
    the acting admin (owned by them OR system-wide with ``user_id = NULL``).
    """
    result = await db.execute(
        select(ModelProvider)
        .where(
            ((ModelProvider.user_id == actor.id) | (ModelProvider.user_id.is_(None)))
            & (ModelProvider.enabled.is_(True))
            & shared_pool()
        )
        .order_by(ModelProvider.name)
    )
    rows: list[AdminModelOption] = []
    seen: set[str] = set()
    for provider in result.scalars().all():
        allow: set[str] | None = (
            set(provider.enabled_models) if provider.enabled_models is not None else None
        )
        for m in provider.models or []:
            model_id = m["id"]
            if allow is not None and model_id not in allow:
                continue
            # De-dupe by model_id across providers — if OpenRouter + OpenAI
            # both surface "gpt-4o-mini" we only need one entry to assign.
            if model_id in seen:
                continue
            seen.add(model_id)
            rows.append(
                AdminModelOption(
                    provider_id=provider.id,
                    provider_name=provider.name,
                    model_id=model_id,
                    display_name=m.get("display_name") or model_id,
                    context_window=m.get("context_window"),
                )
            )

    # Custom Models are assignable too — surface them as ``custom:<uuid>``
    # options so an admin can grant a specific custom model to a user/group
    # without also exposing its raw base model.
    from app.custom_models.models import CustomModel  # local import: avoid cycle

    from app.custom_models import builtin

    builtin_id = await builtin.builtin_id(db)
    provider_by_id = {p.id: p for p in await _pool_providers(actor, db)}
    custom_rows = (
        await db.execute(select(CustomModel).order_by(CustomModel.display_name))
    ).scalars().all()
    for cm in custom_rows:
        base = provider_by_id.get(cm.base_provider_id)
        if cm.id == builtin_id and base is None and cm.base_provider_id is None and provider_by_id:
            # The built-in Promptly model before its model is chosen: it can
            # be ticked for someone already, and works for them once it has
            # one. (Listed under the first AI service only as a placeholder.)
            holder = next(iter(provider_by_id.values()))
            rows.insert(0, AdminModelOption(
                provider_id=holder.id,
                provider_name=holder.name,
                model_id=f"custom:{cm.id}",
                display_name=cm.display_name,
                is_custom=True,
                is_builtin=True,
            ))
            continue
        if base is None:
            continue
        # Respect the base provider's enabled_models curation — if the
        # underlying model isn't picker-visible, neither is the custom
        # wrapper (matches the chat-side enforcement, so we never offer a
        # custom model that would be silently filtered out on use).
        if (
            base.enabled_models is not None
            and cm.base_model_id not in set(base.enabled_models)
        ):
            continue
        base_entry = next(
            (m for m in (base.models or []) if m.get("id") == cm.base_model_id),
            None,
        )
        row = AdminModelOption(
            provider_id=base.id,
            provider_name=base.name,
            model_id=f"custom:{cm.id}",
            display_name=cm.display_name,
            context_window=(base_entry or {}).get("context_window"),
            is_custom=True,
            base_display_name=(base_entry or {}).get("display_name")
            or cm.base_model_id,
            is_builtin=cm.id == builtin_id,
        )
        # The built-in model leads the list.
        if row.is_builtin:
            rows.insert(0, row)
        else:
            rows.append(row)
    return rows


async def _pool_providers(actor: User, db: AsyncSession):
    """Enabled providers visible to ``actor`` (owned or system-wide)."""
    result = await db.execute(
        select(ModelProvider).where(
            ((ModelProvider.user_id == actor.id) | (ModelProvider.user_id.is_(None)))
            & (ModelProvider.enabled.is_(True))
            & shared_pool()
        )
    )
    return result.scalars().all()


# --------------------------------------------------------------------
# Account security actions
# --------------------------------------------------------------------
async def _load_target(user_id: uuid.UUID, db: AsyncSession) -> User:
    target = await db.get(User, user_id)
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    return target


@router.get("/users/locked", response_model=list[AdminUserResponse])
async def list_locked_users(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_admin),
) -> list[AdminUserResponse]:
    """Convenience: only the accounts that are currently locked.

    The full ``GET /users`` response also exposes ``locked_at``, but
    surfacing this as its own endpoint lets the admin UI render a
    "Needs your attention" badge without filtering client-side.
    """
    rows = await db.execute(
        select(User)
        .where(User.locked_at.is_not(None))
        .order_by(User.locked_at.desc())
    )
    return [AdminUserResponse.model_validate(u) for u in rows.scalars().all()]


@router.post("/users/{user_id}/unlock", response_model=AdminUserResponse)
async def unlock_user(
    user_id: uuid.UUID,
    request: Request,
    db: AsyncSession = Depends(get_db),
    actor: User = Depends(require_admin),
) -> AdminUserResponse:
    """Clear the lockout state and reset the failed-attempt counter.

    Idempotent — calling this on a non-locked account is a no-op except
    for the audit row (admins may want to call it after manually
    investigating an account).
    """
    target = await _load_target(user_id, db)
    was_locked = target.locked_at is not None
    target.locked_at = None
    target.failed_login_attempts = 0
    from app.auth import lockout

    await lockout.clear(target.id)  # every per-address lock too
    await record_event(
        db,
        request=request,
        event_type=EVENT_UNLOCK,
        user_id=target.id,
        identifier=target.username,
        detail=safe_dict(
            {"by_admin": str(actor.id), "was_locked": was_locked}
        ),
    )
    await db.commit()
    await db.refresh(target)
    return AdminUserResponse.model_validate(target)


@router.post("/users/{user_id}/disable", response_model=AdminUserResponse)
async def disable_user(
    user_id: uuid.UUID,
    request: Request,
    db: AsyncSession = Depends(get_db),
    actor: User = Depends(require_admin),
) -> AdminUserResponse:
    """Hard-disable an account.

    Disabled accounts are refused at login *and* at every authenticated
    request (the dependency rejects the JWT before any handler runs).
    Token version is bumped so any in-flight session is killed
    immediately.
    """
    if user_id == actor.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You cannot disable your own account.",
        )
    target = await _load_target(user_id, db)
    target.disabled = True
    target.token_version = (target.token_version or 0) + 1
    await record_event(
        db,
        request=request,
        event_type=EVENT_DISABLE,
        user_id=target.id,
        identifier=target.username,
        detail=safe_dict({"by_admin": str(actor.id)}),
    )
    await db.commit()
    await db.refresh(target)
    return AdminUserResponse.model_validate(target)


@router.post("/users/{user_id}/enable", response_model=AdminUserResponse)
async def enable_user(
    user_id: uuid.UUID,
    request: Request,
    db: AsyncSession = Depends(get_db),
    actor: User = Depends(require_admin),
) -> AdminUserResponse:
    """Reverse a disable. Does *not* unlock — call /unlock for that."""
    target = await _load_target(user_id, db)
    target.disabled = False
    await record_event(
        db,
        request=request,
        event_type=EVENT_ENABLE,
        user_id=target.id,
        identifier=target.username,
        detail=safe_dict({"by_admin": str(actor.id)}),
    )
    await db.commit()
    await db.refresh(target)
    return AdminUserResponse.model_validate(target)


@router.post("/users/{user_id}/logout-everywhere", response_model=AdminUserResponse)
async def force_logout_everywhere(
    user_id: uuid.UUID,
    request: Request,
    db: AsyncSession = Depends(get_db),
    actor: User = Depends(require_admin),
) -> AdminUserResponse:
    """Bump ``token_version`` so every outstanding JWT for the user fails.

    Useful after an admin suspects credential compromise but doesn't
    want to fully disable the account. The user will need to log in
    again from scratch.
    """
    target = await _load_target(user_id, db)
    target.token_version = (target.token_version or 0) + 1
    await record_event(
        db,
        request=request,
        event_type=EVENT_FORCE_LOGOUT_ALL,
        user_id=target.id,
        identifier=target.username,
        detail=safe_dict({"by_admin": str(actor.id)}),
    )
    await db.commit()
    await db.refresh(target)
    return AdminUserResponse.model_validate(target)


@router.post("/users/{user_id}/reset-password", response_model=AdminUserResponse)
async def reset_password(
    user_id: uuid.UUID,
    payload: PasswordResetRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    actor: User = Depends(require_admin),
) -> AdminUserResponse:
    """Set a new password and force the user to change it on next login.

    Token version is bumped so any active session is invalidated. The
    plaintext is never written to the audit log — only the fact that a
    reset happened, by which admin.
    """
    target = await _load_target(user_id, db)
    target.password_hash = await ahash_password(payload.password)
    target.must_change_password = True
    target.token_version = (target.token_version or 0) + 1
    await record_event(
        db,
        request=request,
        event_type=EVENT_PASSWORD_RESET_BY_ADMIN,
        user_id=target.id,
        identifier=target.username,
        detail=safe_dict({"by_admin": str(actor.id)}),
    )
    await db.commit()
    await db.refresh(target)
    if target.id != actor.id:
        from app.auth import admin_notice

        await admin_notice.tell(db, target, admin_notice.PASSWORD_RESET)
        await db.refresh(target)
    return AdminUserResponse.model_validate(target)


@router.post("/users/{user_id}/send-reset-link", response_model=AdminUserResponse)
async def send_reset_link(
    user_id: uuid.UUID,
    request: Request,
    db: AsyncSession = Depends(get_db),
    actor: User = Depends(require_admin),
) -> AdminUserResponse:
    """Email the person a single-use link to choose a new password.

    The kinder reset (admin privacy AP5, U1): the admin never learns a
    working password, and nothing changes until the person uses the link.
    Needs email set up on the server; without it, set a temporary password.
    """
    from app.auth.audit import EVENT_PASSWORD_RESET_REQUESTED
    from app.auth.reset_link import NoPublicOriginError
    from app.auth.reset_link import send_reset_link as _send
    from app.mfa.smtp import SmtpNotConfiguredError

    target = await _load_target(user_id, db)
    if target.disabled:
        raise HTTPException(status_code=409, detail="This account is turned off. Turn it back on first.")
    try:
        await _send(db, request, target, by_admin=True)
    except NoPublicOriginError as e:
        raise HTTPException(
            status_code=409,
            detail="No public address is set for this server, so a safe link can't be made. "
            "Set it in Settings, This Promptly, Address and email (Public address), or set a temporary password instead.",
        ) from e
    except SmtpNotConfiguredError as e:
        raise HTTPException(
            status_code=409,
            detail="Email isn't set up on this server, so set a temporary password instead.",
        ) from e
    except Exception as e:  # noqa: BLE001 — SmtpSendError and the like
        raise HTTPException(
            status_code=502,
            detail="The email couldn't be sent. Check the email settings, or set a temporary password.",
        ) from e
    await record_event(
        db,
        request=request,
        event_type=EVENT_PASSWORD_RESET_REQUESTED,
        user_id=target.id,
        identifier=target.username,
        detail=safe_dict({"by_admin": str(actor.id)}),
    )
    await db.commit()
    await db.refresh(target)
    return AdminUserResponse.model_validate(target)


class BackInLinkIn(BaseModel):
    # Where the page is open: what the link starts with.
    origin: str = Field(min_length=8, max_length=300)


@router.post("/users/{user_id}/back-in-link", status_code=status.HTTP_201_CREATED)
async def make_back_in_link(
    user_id: uuid.UUID,
    payload: BackInLinkIn,
    request: Request,
    db: AsyncSession = Depends(get_db),
    actor: User = Depends(require_admin),
) -> dict:
    """A link to give somebody who can't get in: it lets whoever opens it
    choose a new password, once, within a day. Shown this one time.

    It allows what a temporary password allows and no more, and nothing
    changes until it's used. Making another stops this one. The person hears
    about it now and again when it's used (``back_in/links.py``)."""
    from app.auth import admin_notice
    from app.auth.events import EVENT_BACK_IN_LINK_MADE
    from app.back_in import links
    from app.invites.admin_router import _address
    from app.mfa.totp import qr_data_uri

    target = await _load_target(user_id, db)
    if target.id == actor.id:
        raise HTTPException(status_code=409, detail="Change your own password in Settings, Passwords and devices.")
    if target.disabled:
        raise HTTPException(status_code=409, detail="This account is turned off. Turn it back on first.")
    origin = await _address(db, payload.origin, request)
    token, expires_at = await links.make(db, target, actor)
    await record_event(
        db,
        request=request,
        event_type=EVENT_BACK_IN_LINK_MADE,
        user_id=target.id,
        identifier=target.username,
        detail=safe_dict({"by_admin": str(actor.id)}),
    )
    await db.commit()
    await db.refresh(target)
    await admin_notice.tell(db, target, admin_notice.BACK_IN_MADE, banner=False)
    url = f"{origin}/join#back.{token}"
    return {"url": url, "qr": qr_data_uri(url), "expires_at": expires_at, "hours": links.HOURS}


@router.post("/users/{user_id}/reset-mfa", response_model=AdminUserResponse)
async def reset_mfa(
    user_id: uuid.UUID,
    request: Request,
    db: AsyncSession = Depends(get_db),
    actor: User = Depends(require_admin),
) -> AdminUserResponse:
    """Turn off a user's two-step verification — they lost their phone and
    their backup codes. Signs them out everywhere; they can set it up again
    after signing in (and will have to, if "Require MFA" is on). There used
    to be no way to do this at all (R-138)."""
    from app.auth.audit import EVENT_MFA_RESET
    from app.mfa.service import disable_for_user

    target = await _load_target(user_id, db)
    await disable_for_user(db, user=target)
    await record_event(
        db,
        request=request,
        event_type=EVENT_MFA_RESET,
        user_id=target.id,
        identifier=target.username,
        detail=safe_dict({"by_admin": str(actor.id)}),
    )
    await db.commit()
    await db.refresh(target)
    if target.id != actor.id:
        from app.auth import admin_notice

        await admin_notice.tell(db, target, admin_notice.MFA_RESET)
        await db.refresh(target)
    return AdminUserResponse.model_validate(target)


# --------------------------------------------------------------------
# Per-user usage / quota snapshot
# --------------------------------------------------------------------
@router.get(
    "/users/{user_id}/usage",
    response_model=AdminUserUsageResponse,
)
async def user_usage(
    user_id: uuid.UUID,
    days: int = Query(default=30, ge=1, le=180),
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_admin),
) -> AdminUserUsageResponse:
    """Daily usage rollup + current quota snapshot for one user.

    Powers the admin "Usage" tab. ``days`` bounds the recent-history
    list so a year-old account doesn't ship 365 rows in a single
    response — 30 days is plenty for the bar chart we render and
    keeps payload size sane.
    """
    target = await _load_target(user_id, db)

    # ``check_budget`` already does the daily/monthly aggregation
    # using the same indexed queries the chat hot path uses, so we
    # piggy-back on it instead of reimplementing the math.
    snapshot = await check_budget(db, target)
    storage_quota = await get_quota(db, target)

    # History — newest first so the UI can lop off the tail without
    # reversing client-side. Imported lazily to keep the admin
    # router from pulling in ``UsageDaily`` at module load.
    from app.billing.models import UsageDaily  # noqa: PLC0415

    rows = (
        await db.execute(
            select(UsageDaily)
            .where(UsageDaily.user_id == target.id)
            .order_by(UsageDaily.day.desc())
            .limit(days)
        )
    ).scalars().all()
    history = [
        AdminUserUsageDay(
            day=datetime.combine(r.day, datetime.min.time()),
            prompt_tokens=r.prompt_tokens or 0,
            completion_tokens=r.completion_tokens or 0,
            messages_sent=r.messages_sent or 0,
        )
        for r in rows
    ]

    return AdminUserUsageResponse(
        daily_used=snapshot.daily_used,
        daily_cap=snapshot.daily_cap,
        monthly_used=snapshot.monthly_used,
        monthly_cap=snapshot.monthly_cap,
        storage_used_bytes=storage_quota.used_bytes,
        storage_cap_bytes=storage_quota.cap_bytes,
        monthly_cost_micros=snapshot.monthly_cost_micros,
        monthly_cost_cap_micros=snapshot.monthly_cost_cap_micros,
        history=history,
    )


# --------------------------------------------------------------------
# Audit log
# --------------------------------------------------------------------
@router.get("/auth-events", response_model=list[AuthEventResponse])
async def list_auth_events(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_admin),
    user_id: uuid.UUID | None = Query(default=None),
    event_type: str | None = Query(default=None, max_length=48),
    since: datetime | None = Query(default=None),
    until: datetime | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
) -> list[AuthEventResponse]:
    """Paginated audit log, newest first.

    Optional filters by user_id (drill down on one account) or
    event_type (e.g. only ``login_fail`` to investigate brute force).
    Hard-capped at 500 rows per page so the JSON payload stays
    manageable in the admin UI.
    """
    stmt = select(AuthEvent).order_by(AuthEvent.created_at.desc())
    if user_id is not None:
        stmt = stmt.where(AuthEvent.user_id == user_id)
    if event_type:
        stmt = stmt.where(AuthEvent.event_type == event_type)
    if since is not None:
        stmt = stmt.where(AuthEvent.created_at >= since)
    if until is not None:
        stmt = stmt.where(AuthEvent.created_at < until)
    stmt = stmt.offset(offset).limit(limit)
    rows = await db.execute(stmt)
    return [AuthEventResponse.model_validate(e) for e in rows.scalars().all()]


@router.get("/auth-events.csv")
async def export_auth_events(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_admin),
    event_type: str | None = Query(default=None, max_length=48),
    since: datetime | None = Query(default=None),
    until: datetime | None = Query(default=None),
) -> Response:
    """The audit log (filtered as the list is) as CSV, for keeping or
    handing to someone else (R-145). Capped at 50,000 rows."""
    stmt = select(AuthEvent).order_by(AuthEvent.created_at.desc())
    if event_type:
        stmt = stmt.where(AuthEvent.event_type == event_type)
    if since is not None:
        stmt = stmt.where(AuthEvent.created_at >= since)
    if until is not None:
        stmt = stmt.where(AuthEvent.created_at < until)
    rows = (await db.execute(stmt.limit(50_000))).scalars().all()
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["time", "event", "user_id", "identifier", "ip", "detail"])
    for e in rows:
        w.writerow([e.created_at.isoformat(), e.event_type, e.user_id or "", e.identifier, e.ip, e.detail or ""])
    return Response(
        content=buf.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="promptly-audit-log.csv"'},
    )


# --------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------
def _clean_allowed_models(value: list[str] | None) -> list[str] | None:
    """Deduplicate + preserve order. ``None`` passes through (full access)."""
    if value is None:
        return None
    seen: set[str] = set()
    out: list[str] = []
    for m in value:
        if m and m not in seen:
            seen.add(m)
            out.append(m)
    return out
