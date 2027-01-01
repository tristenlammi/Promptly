"""Settings, This Promptly, People: inviting someone.

    GET    /api/admin/invites              who's been asked, who joined and how
                                           far they are (steps, never contents)
    GET    /api/admin/invites/new          what the form starts with
    POST   /api/admin/invites              make one: the only time its link is shown
    POST   /api/admin/invites/{id}/renew   a new link (the old one stops working)
    DELETE /api/admin/invites/{id}         take it back
"""
from __future__ import annotations

import uuid
from datetime import timedelta
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings
from app.auth.audit import record_event, safe_dict
from app.auth.deps import require_admin
from app.auth.events import EVENT_INVITE_MADE, EVENT_INVITE_TAKEN_BACK
from app.auth.models import User
from app.config import get_settings
from app.database import get_db

from . import core, setup
from .models import Invite, MemberSetup

router = APIRouter()

MAX_WAITING = 50
# How long someone who has joined, or a link nobody used, stays in the list.
SHOWN_DAYS = 30


def _multi_user() -> None:
    if get_settings().SINGLE_USER_MODE:
        raise HTTPException(status.HTTP_409_CONFLICT, "This Promptly is set up for one person.")


class GroupIn(BaseModel):
    id: uuid.UUID
    # May they read what was said before they came?
    history: bool = False


class InviteIn(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    kind: Literal["adult", "child", "guest"] = "adult"
    family: str | None = Field(default=None, max_length=80)
    calendar_ids: list[uuid.UUID] = Field(default_factory=list, max_length=50)
    # Groups in Rooms they join: only ones you look after count.
    groups: list[GroupIn] = Field(default_factory=list, max_length=50)
    # Where the page is open: what the link starts with.
    origin: str = Field(min_length=8, max_length=300)
    # Both, or it's refused: an invite makes an admin only when that was
    # chosen and then confirmed.
    admin: bool = False
    confirm_admin: bool = False

    @field_validator("name", "family")
    @classmethod
    def _plain(cls, v: str | None) -> str | None:
        return core.clean_words(v) if v is not None else None


class RenewIn(BaseModel):
    origin: str = Field(min_length=8, max_length=300)


async def _address(db: AsyncSession, raw: str, request: Request) -> str:
    """What the link starts with: the page's own address, or, when that isn't
    one the admin gave Promptly, the first they did (someone on
    ``http://localhost`` would otherwise send a link only they can open)."""
    from app.auth.pairing_router import _clean_origin
    from app.public_origin import _LOCAL_ORIGINS, configured_origins

    here = _clean_origin(raw, request)
    known = [o for o in await configured_origins(db) if o not in _LOCAL_ORIGINS]
    return here if not known or here.lower() in known else known[0]


def _link(origin: str, token: str) -> dict[str, str]:
    from app.mfa.totp import qr_data_uri

    url = f"{origin}/join#{token}"
    return {"url": url, "qr": qr_data_uri(url)}


def _out(inv: Invite, joined: User | None = None, progress: MemberSetup | None = None) -> dict[str, Any]:
    from app.rooms.core import user_out

    return {
        "id": str(inv.id),
        "name": inv.name,
        "kind": inv.kind,
        "admin": inv.role == "admin",
        "state": core.state(inv),
        "created_at": inv.created_at,
        "expires_at": inv.expires_at,
        "joined_at": inv.used_at,
        "user": user_out(joined) if joined else None,
        "steps": setup.steps_out(progress) if progress else [],
        "finished": bool(progress and progress.finished_at),
    }


@router.get("")
async def list_invites(db: AsyncSession = Depends(get_db), _: User = Depends(require_admin)) -> list[dict[str, Any]]:
    since = core.now() - timedelta(days=SHOWN_DAYS)
    rows = (
        await db.execute(
            select(Invite, User, MemberSetup)
            .outerjoin(User, User.id == Invite.user_id)
            .outerjoin(MemberSetup, MemberSetup.user_id == Invite.user_id)
            .where(Invite.revoked_at.is_(None), or_(Invite.used_at > since, Invite.used_at.is_(None)))
            .where(Invite.expires_at > since)
            .order_by(Invite.created_at.desc())
            .limit(200)
        )
    ).all()
    return [_out(*r) for r in rows]


@router.get("/new")
async def new_invite(db: AsyncSession = Depends(get_db), actor: User = Depends(require_admin)) -> dict[str, Any]:
    calendars = await core.own_shared_calendars(db, actor.id)
    family = await core.family_name(db, actor)
    # The family's calendar, when it's plain which one that is.
    likely = [c for c in calendars if "family" in c.name.lower() or c.name.lower() == family.lower()]
    pick = likely or (calendars if len(calendars) == 1 else [])
    cfg = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
    return {
        "family": family,
        "days": core.DAYS,
        # Without a default model a child or guest gets the same models as anyone (``core.allowances``).
        "one_model": bool(cfg and cfg.default_chat_model_id),
        "calendars": [
            {"id": str(c.id), "name": c.name, "color": c.color, "suggested": c in pick} for c in calendars
        ],
        "groups": await _groups(db, actor, family),
    }


@router.post("", status_code=status.HTTP_201_CREATED)
async def make_invite(
    body: InviteIn, request: Request, db: AsyncSession = Depends(get_db), actor: User = Depends(require_admin)
) -> dict[str, Any]:
    _multi_user()
    if not body.name:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Who is it for?")
    if body.admin and body.kind != "adult":
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Only an adult can help run Promptly.")
    if body.admin and not body.confirm_admin:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Confirm that they may run Promptly with you.")
    origin = await _address(db, body.origin, request)
    waiting = (
        await db.execute(
            select(Invite.id)
            .where(Invite.used_at.is_(None), Invite.revoked_at.is_(None), Invite.expires_at > core.now())
            .limit(MAX_WAITING)
        )
    ).all()
    if len(waiting) >= MAX_WAITING:
        raise HTTPException(status.HTTP_409_CONFLICT, "There are a lot of unused invites. Take some back first.")
    mine = {str(c.id) for c in await core.own_shared_calendars(db, actor.id)}
    led = {str(space.id) for space, _ in await core.own_groups(db, actor.id)}
    token = core.new_token()
    inv = Invite(
        name=body.name,
        family=body.family or await core.family_name(db, actor),
        kind=body.kind,
        role="admin" if body.admin else "user",
        calendar_ids=[str(i) for i in body.calendar_ids if str(i) in mine],
        groups=[{"id": str(g.id), "history": g.history} for g in body.groups if str(g.id) in led],
        token_hash=core.token_hash(token),
        created_by=actor.id,
        expires_at=core.now() + core.EXPIRES,
    )
    db.add(inv)
    await db.flush()
    await _note(db, request, actor, EVENT_INVITE_MADE, inv)
    await db.commit()
    await db.refresh(inv)
    return {**_out(inv), **_link(origin, token)}


@router.post("/{invite_id}/renew")
async def renew_invite(
    invite_id: uuid.UUID,
    body: RenewIn,
    request: Request,
    db: AsyncSession = Depends(get_db),
    actor: User = Depends(require_admin),
) -> dict[str, Any]:
    """A link can't be shown twice (only its hash is kept), so "I lost it"
    gets a new one, good for seven more days."""
    _multi_user()
    inv = await _waiting(db, invite_id)
    if inv.role == "admin" and inv.created_by != actor.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the admin who made this invite can renew it.")
    origin = await _address(db, body.origin, request)
    token = core.new_token()
    inv.token_hash = core.token_hash(token)
    inv.expires_at = core.now() + core.EXPIRES
    # The person who made it left or isn't an admin any more: it's yours now
    # (a link only works while the one who sent it may send it).
    maker = await db.get(User, inv.created_by) if inv.created_by else None
    if maker is None or maker.disabled or maker.role != "admin":
        inv.created_by = actor.id
    await _note(db, request, actor, EVENT_INVITE_MADE, inv, again=True)
    await db.commit()
    await db.refresh(inv)
    return {**_out(inv), **_link(origin, token)}


@router.delete("/{invite_id}", status_code=status.HTTP_204_NO_CONTENT)
async def take_back(
    invite_id: uuid.UUID, request: Request, db: AsyncSession = Depends(get_db), actor: User = Depends(require_admin)
) -> None:
    inv = await _waiting(db, invite_id)
    inv.revoked_at = core.now()
    await _note(db, request, actor, EVENT_INVITE_TAKEN_BACK, inv)
    await db.commit()


async def _groups(db: AsyncSession, actor: User, family: str) -> list[dict[str, Any]]:
    """The groups in Rooms the admin looks after: theirs, never anybody
    else's. "suggested": the family's own, when it's plain which that is."""
    from app.rooms import groups, names

    found = [(space, n) for space, n in await core.own_groups(db, actor.id) if n < groups.MAX_PEOPLE]
    out = []
    for space, n in found:
        room = await groups.main_room(db, space)
        called = await names.label(db, actor.id, room)
        name = called.name
        likely = "family" in name.lower() or name.lower() == family.lower()
        out.append(
            {
                "id": str(space.id),
                "name": name,
                "emoji": space.emoji,
                "color": space.color,
                "people": n,
                "suggested": likely or len(found) == 1,
            }
        )
    return out


async def _waiting(db: AsyncSession, invite_id: uuid.UUID) -> Invite:
    """Not used and not taken back (too old is fine). Locked, so taking one
    back and someone using it can't both happen."""
    inv = (
        await db.execute(select(Invite).where(Invite.id == invite_id).with_for_update())
    ).scalar_one_or_none()
    if inv is None or inv.revoked_at is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That invite isn't there any more.")
    if inv.used_at is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "It has been used: they've joined.")
    return inv


async def _note(db: AsyncSession, request: Request, actor: User, event: str, inv: Invite, **more: Any) -> None:
    await record_event(
        db,
        request=request,
        event_type=event,
        user_id=actor.id,
        identifier=actor.username,
        detail=safe_dict({"invite": str(inv.id), "kind": inv.kind, "role": inv.role, **more}),
    )


__all__ = ["router"]
