"""Getting their phone ready: the steps, and which are done.

A step is ``todo``, ``done`` or ``skipped``. The page says so when someone
finishes one, and some are noticed on their own (a phone paired for photo
backup, a device that gets notifications, a password vault), so whichever
device they carry on with knows where they were. Only a step's name and
state are kept, and that is all an admin sees.
"""
from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

from . import core
from .models import MemberSetup


def mark(user: User, value: str | None) -> None:
    """``settings.joining``, so the app knows without asking, on every device,
    whether to open the setup pages ("first": not been through them yet),
    show the card on Today ("later") or neither. Only the server sets it."""
    kept = {k: v for k, v in (user.settings or {}).items() if k != "joining"}
    user.settings = {**kept, "joining": value} if value else kept


async def begin(db: AsyncSession, user: User, kind: str, invited_by: uuid.UUID | None) -> MemberSetup:
    keys = list(core.STEPS[kind])
    if "passwords" in keys and not await _vaults_on(db):
        keys.remove("passwords")
    row = MemberSetup(user_id=user.id, invited_by=invited_by, steps={k: "todo" for k in keys})
    db.add(row)
    mark(user, "first")
    await db.flush()
    return row


async def _vaults_on(db: AsyncSession) -> bool:
    from app.passwords.deps import policy

    return bool((await policy(db)).enabled)


async def _noticed(db: AsyncSession, user_id: uuid.UUID) -> set[str]:
    from app.auth.app_passwords import AppPassword
    from app.notifications.models import PushSubscription
    from app.passwords.models import PwAccount

    out: set[str] = set()
    phones = (
        await db.execute(
            select(AppPassword.scopes).where(AppPassword.user_id == user_id, AppPassword.revoked_at.is_(None))
        )
    ).scalars()
    # Only the app's own pairing asks for this one.
    if any("widgets" in (s or []) for s in phones):
        out |= {"app", "photos"}
    if await db.scalar(
        select(PushSubscription.id)
        .where(PushSubscription.user_id == user_id, PushSubscription.enabled.is_(True))
        .limit(1)
    ):
        out.add("notifications")
    if await db.scalar(select(PwAccount.id).where(PwAccount.user_id == user_id)):
        out.add("passwords")
    return out


async def load(db: AsyncSession, user: User) -> MemberSetup | None:
    """Their setup, with what's been noticed since written down."""
    row = await db.get(MemberSetup, user.id)
    if row is None or row.finished_at is not None and all(v == "done" for v in row.steps.values()):
        return row
    seen = await _noticed(db, user.id)
    fresh = {k: ("done" if k in seen else v) for k, v in row.steps.items()}
    if fresh != row.steps:
        row.steps = fresh
        settle(user, row)
        await db.commit()
        await db.refresh(row)
    return row


def settle(user: User, row: MemberSetup) -> None:
    """Bring that mark in line with the row."""
    if row.dismissed_at is not None or all(v == "done" for v in row.steps.values()):
        # Been through it, or nothing left: but the last page is still shown.
        mark(user, None if row.finished_at or row.dismissed_at else "first")
    else:
        mark(user, "later" if row.finished_at else "first")


def steps_out(row: MemberSetup) -> list[dict[str, str]]:
    return [{"key": k, "state": row.steps[k]} for k in core.ORDER if k in row.steps]


async def out(db: AsyncSession, user: User, row: MemberSetup) -> dict[str, Any]:
    from app.rooms.core import user_out

    host = await db.get(User, row.invited_by) if row.invited_by else None
    return {
        "steps": steps_out(row),
        "invited_by": user_out(host) if host is not None and not host.disabled else None,
        "finished": row.finished_at is not None,
        "dismissed": row.dismissed_at is not None,
        "joining": (user.settings or {}).get("joining"),
        # Something is left, they haven't put the card away.
        "card": row.dismissed_at is None and any(v != "done" for v in row.steps.values()),
    }
