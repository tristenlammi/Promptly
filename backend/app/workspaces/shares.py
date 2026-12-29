"""Workspace-level share / invite lifecycle (migration 0031).

Mirrors ``app.chat.shares`` for **workspaces**: create a pending
``WorkspaceShare`` row, the invitee accepts or declines, the owner
can revoke, and once accepted the invitee gets complete access to
every conversation under the workspace (past and future) plus the
workspace's pinned files and settings.

Splitting this out from ``shares.py`` keeps the chat-share module
focused and gives workspace sharing its own router prefix. The
low-level access helpers (``_has_workspace_access``,
``list_accessible_workspace_ids``) still live in ``shares.py`` so
``get_accessible_conversation`` can import them without a circular
dep.
"""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone
from typing import Literal

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    HTTPException,
    Request,
    Response,
    status,
)
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.chat.models import Workspace, WorkspaceFile, WorkspaceShare
from app.chat.shares import ShareUserBrief, _brief, _resolve_invitee
from app.database import get_db
from app.files.models import UserFile
from app.workspaces.knowledge import delete_workspace_file_chunks

logger = logging.getLogger("promptly.workspaces.shares")
router = APIRouter()

WorkspaceShareStatus = Literal["pending", "accepted", "declined"]


# ====================================================================
# Access helpers
# ====================================================================
async def is_owner_of_workspace(
    workspace_id: uuid.UUID,
    user: User,
    db: AsyncSession,
    *,
    allow_trashed: bool = False,
) -> Workspace:
    """Return the workspace iff ``user`` owns it, else 404.

    Matches :func:`is_owner_of_conversation` in semantics — used
    by share-management and destructive endpoints (delete workspace,
    archive) that should never be exposed to a collaborator, even
    one with an accepted workspace share.
    """
    ws = await db.get(Workspace, workspace_id)
    if (
        ws is None
        or ws.user_id != user.id
        or (ws.trashed_at is not None and not allow_trashed)
    ):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Workspace not found",
        )
    return ws


WorkspaceAccessRole = Literal["owner", "admin", "editor", "viewer"]

# The collaborator roles a share row can carry (owner is implicit — it's
# the workspace's ``user_id``, never a share). ``editor`` is the stored
# default for legacy rows.
ShareRole = Literal["admin", "editor", "viewer"]


def normalize_share_role(raw: str | None) -> ShareRole:
    """Map a stored ``WorkspaceShare.role`` string to a known tier.

    Anything unrecognised (or a pre-role NULL) falls back to ``editor``,
    matching the historical default so old rows keep working."""
    if raw == "viewer":
        return "viewer"
    if raw == "admin":
        return "admin"
    return "editor"


async def workspace_role(
    db: AsyncSession, workspace_id: uuid.UUID, user: User
) -> WorkspaceAccessRole | None:
    """The caller's current role in a workspace, or ``None``.

    Non-raising twin of :func:`get_accessible_workspace`, for code paths
    that must *degrade* rather than 404 — e.g. a chat turn in a workspace
    the caller has since been removed from, which should simply lose its
    workspace tools and context.
    """
    ws = await db.get(Workspace, workspace_id)
    if ws is None or ws.trashed_at is not None:
        return None
    if ws.user_id == user.id:
        return "owner"
    share = (
        await db.execute(
            select(WorkspaceShare).where(
                WorkspaceShare.workspace_id == workspace_id,
                WorkspaceShare.invitee_user_id == user.id,
                WorkspaceShare.status == "accepted",
            )
        )
    ).scalars().first()
    return normalize_share_role(share.role) if share is not None else None


async def get_accessible_workspace(
    workspace_id: uuid.UUID,
    user: User,
    db: AsyncSession,
) -> tuple[Workspace, WorkspaceAccessRole]:
    """Owner *or* accepted collaborator, else 404.

    Returns the caller's effective role: ``owner`` for the creator, or
    the accepted share's ``role`` (``editor`` / ``viewer``) for a
    collaborator. Read endpoints can ignore the role; write endpoints
    pass it through :func:`require_workspace_write`. Destructive endpoints
    keep calling :func:`is_owner_of_workspace` directly.
    """
    ws = await db.get(Workspace, workspace_id)
    if ws is None or ws.trashed_at is not None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Workspace not found",
        )
    if ws.user_id == user.id:
        return ws, "owner"
    share = (
        await db.execute(
            select(WorkspaceShare).where(
                WorkspaceShare.workspace_id == workspace_id,
                WorkspaceShare.invitee_user_id == user.id,
                WorkspaceShare.status == "accepted",
            )
        )
    ).scalars().first()
    if share is not None:
        return ws, normalize_share_role(share.role)
    raise HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail="Workspace not found",
    )


def require_workspace_write(role: WorkspaceAccessRole) -> None:
    """403 when the caller is a read-only viewer. Owner/admin/editor pass.

    This gates *content* mutations (chats, notes, canvas, boards, files).
    Settings + membership use :func:`require_workspace_admin` instead."""
    if role == "viewer":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You have view-only access to this workspace.",
        )


def require_workspace_admin(role: WorkspaceAccessRole) -> None:
    """403 unless the caller can administer the workspace.

    Only ``owner`` and ``admin`` pass — this gates workspace *settings*
    (title / description / system prompt / default + memory model) and
    *membership* (invite / re-role / remove). Editors and viewers can't
    reach it even though editors can freely edit content."""
    if role not in ("owner", "admin"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the workspace owner or an admin can do that.",
        )


async def require_admin_workspace(
    workspace_id: uuid.UUID,
    user: User,
    db: AsyncSession,
) -> Workspace:
    """Resolve a workspace and assert the caller is owner/admin, else 403/404.

    Convenience wrapper for the member-management + settings endpoints so
    they get the same owner-or-admin gate in one call."""
    ws, role = await get_accessible_workspace(workspace_id, user, db)
    require_workspace_admin(role)
    return ws


# ====================================================================
# DTOs
# ====================================================================
class WorkspaceShareRow(BaseModel):
    """One row in the owner's "people on this workspace" list."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    workspace_id: uuid.UUID
    invitee: ShareUserBrief
    status: WorkspaceShareStatus
    role: ShareRole
    created_at: datetime
    accepted_at: datetime | None


class WorkspaceInviteRow(BaseModel):
    """A pending workspace-share invitation as seen by the invitee."""

    id: uuid.UUID
    workspace_id: uuid.UUID
    workspace_title: str
    inviter: ShareUserBrief
    created_at: datetime


class CreateWorkspaceShareRequest(BaseModel):
    """Owner asks to share a workspace with ``username`` or ``email``.

    Mirrors ``CreateShareRequest`` for conversations — one of the
    two fields must be present. The user-picker in the frontend
    populates ``username`` directly after the caller picks from the
    directory autocomplete.
    """

    username: str | None = Field(default=None, max_length=64)
    email: str | None = Field(default=None, max_length=320)
    # Permission level for the invite: ``admin`` (settings + members),
    # ``editor`` (content only), or ``viewer`` (read-only). Defaults to
    # editor (back-compat with the pre-role share UI).
    role: ShareRole = "editor"


class WorkspaceParticipants(BaseModel):
    """Owner + accepted collaborators surfaced in workspace detail."""

    owner: ShareUserBrief
    collaborators: list[ShareUserBrief] = Field(default_factory=list)
    # user id -> share role / share id, for the accepted collaborators.
    roles: dict[uuid.UUID, str] = Field(default_factory=dict)
    share_ids: dict[uuid.UUID, uuid.UUID] = Field(default_factory=dict)


async def load_workspace_participants(
    ws: Workspace, db: AsyncSession
) -> WorkspaceParticipants:
    """Fetch the workspace's owner and every accepted collaborator.

    One round-trip for the owner, one for the collaborators. Called
    from :mod:`app.workspaces.router` on the detail endpoint so
    the frontend can render a "shared with Jane, Alex" chip in the
    workspace header.
    """
    owner = await db.get(User, ws.user_id)
    if owner is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Workspace owner missing",
        )
    rows = (
        await db.execute(
            select(User, WorkspaceShare.role, WorkspaceShare.id)
            .join(WorkspaceShare, WorkspaceShare.invitee_user_id == User.id)
            .where(
                WorkspaceShare.workspace_id == ws.id,
                WorkspaceShare.status == "accepted",
            )
            .order_by(User.username.asc())
        )
    ).all()
    return WorkspaceParticipants(
        owner=_brief(owner),
        collaborators=[_brief(u) for u, _, _ in rows],
        roles={u.id: normalize_share_role(r) for u, r, _ in rows},
        share_ids={u.id: sid for u, _, sid in rows},
    )


# ====================================================================
# Endpoints — owner perspective
# ====================================================================
@router.get(
    "/{workspace_id}/shares",
    response_model=list[WorkspaceShareRow],
)
async def list_workspace_shares(
    workspace_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[WorkspaceShareRow]:
    """List every share row on a workspace. Owner + admin."""
    ws = await require_admin_workspace(workspace_id, user, db)
    rows = (
        await db.execute(
            select(WorkspaceShare, User)
            .join(User, User.id == WorkspaceShare.invitee_user_id)
            .where(WorkspaceShare.workspace_id == ws.id)
            .order_by(WorkspaceShare.created_at.desc())
        )
    ).all()
    return [
        WorkspaceShareRow(
            id=share.id,
            workspace_id=share.workspace_id,
            invitee=_brief(invitee),
            status=share.status,  # type: ignore[arg-type]
            role=normalize_share_role(share.role),
            created_at=share.created_at,
            accepted_at=share.accepted_at,
        )
        for share, invitee in rows
    ]


@router.post(
    "/{workspace_id}/shares",
    response_model=WorkspaceShareRow,
    status_code=status.HTTP_201_CREATED,
)
async def create_workspace_share(
    workspace_id: uuid.UUID,
    payload: CreateWorkspaceShareRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> WorkspaceShareRow:
    """Invite someone to collaborate on a workspace. Owner + admin.

    Same idempotent behaviour as conversation shares: re-inviting a
    pending user returns the existing row; re-inviting after they
    declined flips the row back to ``pending``; self-invites 400.
    """
    ws = await require_admin_workspace(workspace_id, user, db)
    # Reuse the conversation-share resolver so "find user by
    # username or email" stays a single code path for both share
    # surfaces.
    from app.chat.shares import CreateShareRequest

    invitee = await _resolve_invitee(
        CreateShareRequest(
            username=payload.username, email=payload.email
        ),
        db,
    )
    if invitee.id == user.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You already own this workspace.",
        )

    existing = (
        await db.execute(
            select(WorkspaceShare).where(
                WorkspaceShare.workspace_id == ws.id,
                WorkspaceShare.invitee_user_id == invitee.id,
            )
        )
    ).scalars().first()

    from app.auth.audit import record_event
    from app.auth.events import EVENT_WORKSPACE_SHARE_CREATED

    now = datetime.now(timezone.utc)
    if existing is not None:
        # Re-inviting updates the role (lets an owner promote/demote a
        # collaborator by re-sending). A declined row flips back to
        # pending; an accepted row keeps its status but adopts the new
        # role immediately.
        existing.role = payload.role
        if existing.status == "declined":
            existing.status = "pending"
        existing.updated_at = now
        await record_event(
            db,
            event_type=EVENT_WORKSPACE_SHARE_CREATED,
            request=request,
            user_id=user.id,
            detail=f"ws={ws.id} → {invitee.username} as {payload.role} (re-invite)",
        )
        await db.commit()
        await db.refresh(existing)
        share = existing
    else:
        share = WorkspaceShare(
            workspace_id=ws.id,
            inviter_user_id=user.id,
            invitee_user_id=invitee.id,
            status="pending",
            role=payload.role,
        )
        db.add(share)
        await record_event(
            db,
            event_type=EVENT_WORKSPACE_SHARE_CREATED,
            request=request,
            user_id=user.id,
            detail=f"ws={ws.id} → {invitee.username} as {payload.role}",
        )
        await db.commit()
        await db.refresh(share)

    # Tell the invitee — until now invites sat silently in the sidebar
    # waiting to be noticed. Best-effort (inbox row + push).
    if share.status == "pending":
        try:
            from app.notifications import notify_user
            from app.notifications.actions import buttons

            await notify_user(
                user_id=invitee.id,
                category="invite",
                title=f"{user.username} invited you to a workspace",
                body=ws.title,
                url="/workspaces",
                extra=buttons(invitee, ("ws_join", str(ws.id)), ("ws_decline", str(ws.id))),
                tag=f"promptly-invite-{ws.id}",
                actor_user_id=user.id,
                workspace_id=ws.id,
            )
        except Exception:  # pragma: no cover — never fail the invite
            logger.warning("invite notification failed", exc_info=True)

    return WorkspaceShareRow(
        id=share.id,
        workspace_id=share.workspace_id,
        invitee=_brief(invitee),
        status=share.status,  # type: ignore[arg-type]
        role=normalize_share_role(share.role),
        created_at=share.created_at,
        accepted_at=share.accepted_at,
    )


class UpdateWorkspaceShareRequest(BaseModel):
    role: ShareRole


@router.patch(
    "/{workspace_id}/shares/{share_id}",
    response_model=WorkspaceShareRow,
)
async def update_workspace_share(
    workspace_id: uuid.UUID,
    share_id: uuid.UUID,
    payload: UpdateWorkspaceShareRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> WorkspaceShareRow:
    """Change a member's role in place. The only way used to be remove and
    re-invite, which unpinned their files, purged their chunks and reset
    them to pending (R-180). Owner + admin."""
    ws = await require_admin_workspace(workspace_id, user, db)
    share = await db.get(WorkspaceShare, share_id)
    if share is None or share.workspace_id != ws.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Share not found"
        )
    invitee = await db.get(User, share.invitee_user_id)
    if invitee is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Share not found"
        )
    if normalize_share_role(share.role) != payload.role:
        from app.auth.audit import record_event
        from app.auth.events import EVENT_WORKSPACE_SHARE_CREATED

        before = normalize_share_role(share.role)
        share.role = payload.role
        share.updated_at = datetime.now(timezone.utc)
        await record_event(
            db,
            event_type=EVENT_WORKSPACE_SHARE_CREATED,
            request=request,
            user_id=user.id,
            detail=f"ws={ws.id} → {invitee.username} {before} → {payload.role}",
        )
        await db.commit()
        await db.refresh(share)
        # Their open sockets reconnect under the new role (WP-3.2).
        from app.collab_internal import drop_user_soon

        drop_user_soon(invitee.id)
    return WorkspaceShareRow(
        id=share.id,
        workspace_id=share.workspace_id,
        invitee=_brief(invitee),
        status=share.status,  # type: ignore[arg-type]
        role=normalize_share_role(share.role),
        created_at=share.created_at,
        accepted_at=share.accepted_at,
    )


@router.delete(
    "/{workspace_id}/shares/{share_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
)
async def revoke_workspace_share(
    workspace_id: uuid.UUID,
    share_id: uuid.UUID,
    background: BackgroundTasks,
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Owner/admin revokes, or invitee leaves, a workspace share.

    Hard-deletes the row. The unique ``(workspace_id, invitee_user_id)``
    constraint means a follow-up invite starts cleanly as
    ``pending`` rather than surfacing a stale ``accepted`` row.

    Files the departing member owns are unpinned and their workspace
    chunks purged — otherwise their content would stay retrievable (and
    visible in the pinned list) for the remaining members after they left.
    """
    share = await db.get(WorkspaceShare, share_id)
    if share is None or share.workspace_id != workspace_id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Share not found"
        )
    ws = await db.get(Workspace, workspace_id)
    if ws is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found"
        )
    is_owner = ws.user_id == user.id
    is_invitee = share.invitee_user_id == user.id
    is_admin = False
    if not (is_owner or is_invitee):
        # Neither the owner nor the person leaving — only a workspace admin
        # may remove *other* members. ``get_accessible_workspace`` 404s a
        # non-member, which is exactly the response we'd give anyway.
        _, caller_role = await get_accessible_workspace(workspace_id, user, db)
        is_admin = caller_role == "admin"
    if not (is_owner or is_invitee or is_admin):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Share not found"
        )

    # Unpin every workspace file whose backing Drive file belongs to the
    # departing member (covers their uploads and their auto-managed
    # chat-context files). Chunk deletion runs post-commit — it owns its
    # own session.
    member_pins = (
        (
            await db.execute(
                select(WorkspaceFile)
                .join(UserFile, UserFile.id == WorkspaceFile.file_id)
                .where(
                    WorkspaceFile.workspace_id == workspace_id,
                    UserFile.user_id == share.invitee_user_id,
                )
            )
        )
        .scalars()
        .all()
    )
    purged_file_ids = [p.file_id for p in member_pins]
    for pin in member_pins:
        await db.delete(pin)

    departing_id = share.invitee_user_id
    await db.delete(share)

    # Their automations homed here stop: they'd otherwise keep writing into
    # (and reading events from) a workspace they've left (R-007).
    from sqlalchemy import update as _update

    from app.tasks.models import Task

    paused = (
        await db.execute(
            _update(Task)
            .where(
                Task.user_id == departing_id,
                Task.workspace_id == workspace_id,
                Task.enabled.is_(True),
            )
            .values(enabled=False, next_run_at=None)
            .returning(Task.id)
        )
    ).scalars().all()
    from app.auth.audit import record_event
    from app.auth.events import EVENT_WORKSPACE_SHARE_REVOKED

    await record_event(
        db,
        event_type=EVENT_WORKSPACE_SHARE_REVOKED,
        request=request,
        user_id=user.id,
        detail=f"ws={workspace_id} — member {departing_id} "
        + ("left" if is_invitee and not is_owner else "removed by owner"),
    )
    await db.commit()
    # Cut their live editing sockets now (WP-3.2) — they used to last until
    # the next token refresh.
    from app.collab_internal import drop_user_soon

    drop_user_soon(departing_id)

    if purged_file_ids:
        logger.info(
            "workspace %s: purging %d pinned file(s) owned by departing member %s",
            workspace_id,
            len(purged_file_ids),
            share.invitee_user_id,
        )
    for fid in purged_file_ids:
        background.add_task(delete_workspace_file_chunks, workspace_id, fid)
    if paused:
        from app.notifications.dispatch import notify_user

        background.add_task(
            notify_user,
            user_id=departing_id,
            category="task_complete",
            title="Automations paused",
            body=(
                f"{len(paused)} automation(s) in “{ws.title}” were paused because "
                "you're no longer a member there."
            ),
            url="/tasks",
            tag=f"promptly-ws-left-{workspace_id}",
        )


# ====================================================================
# Endpoints — invitee perspective
# ====================================================================
# Mounted at ``/api`` (sibling-namespace of conversations) so
# the "my workspace invites" inbox sits alongside the existing
# ``/api/chat/share-invites`` for chats. We use a *second* router
# with its own prefix-less endpoints below because it's the cleanest
# way to attach the same ``/api/workspace-share-invites`` URL
# space without overloading the workspaces router.
invite_router = APIRouter()


async def _bell(user: User) -> None:
    """Answered: the invitation leaves the bell on every device."""
    from app.bell import changed

    await changed([user.id])


@invite_router.get("/workspace-share-invites", response_model=list[WorkspaceInviteRow])
async def list_workspace_share_invites(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[WorkspaceInviteRow]:
    """Pending workspace-share invites for the caller."""
    rows = (
        await db.execute(
            select(WorkspaceShare, Workspace, User)
            .join(Workspace, Workspace.id == WorkspaceShare.workspace_id)
            .join(User, User.id == WorkspaceShare.inviter_user_id)
            .where(
                WorkspaceShare.invitee_user_id == user.id,
                WorkspaceShare.status == "pending",
            )
            .order_by(WorkspaceShare.created_at.desc())
        )
    ).all()
    return [
        WorkspaceInviteRow(
            id=share.id,
            workspace_id=ws.id,
            workspace_title=ws.title,
            inviter=_brief(inviter),
            created_at=share.created_at,
        )
        for share, ws, inviter in rows
    ]


@invite_router.post(
    "/workspace-share-invites/{share_id}/accept",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
)
async def accept_workspace_share_invite(
    share_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    share = await db.get(WorkspaceShare, share_id)
    if share is None or share.invitee_user_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Invite not found"
        )
    if share.status == "accepted":
        return
    share.status = "accepted"
    share.accepted_at = datetime.now(timezone.utc)
    share.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await _bell(user)


@invite_router.post(
    "/workspace-share-invites/{share_id}/decline",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
)
async def decline_workspace_share_invite(
    share_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    share = await db.get(WorkspaceShare, share_id)
    if share is None or share.invitee_user_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Invite not found"
        )
    if share.status == "declined":
        return
    share.status = "declined"
    share.accepted_at = None
    share.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await _bell(user)


__all__ = [
    "WorkspaceInviteRow",
    "WorkspaceParticipants",
    "WorkspaceShareRow",
    "get_accessible_workspace",
    "invite_router",
    "is_owner_of_workspace",
    "load_workspace_participants",
    "normalize_share_role",
    "require_admin_workspace",
    "require_workspace_admin",
    "require_workspace_write",
    "router",
]
