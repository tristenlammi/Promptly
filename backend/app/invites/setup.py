"""Getting started: the few steps after joining, and what's offered later.

A step is ``todo``, ``done`` or ``skipped``. The page says so when someone
finishes one, and some are noticed on their own (a phone paired for photo
backup, a device that gets notifications, a password vault), so whichever
device they carry on with knows where they were. Only a step's name and
state are kept, and that is all an admin sees.

What takes longer (photo backup, the password vault, notifications when they
were skipped) is an **offer**: one quiet card on Today once the first days are
over, never two at a time, days apart, and gone for good when they say no.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

from . import core
from .models import MemberSetup

# The first offer comes this long after they started, and each next one this
# long after they answered the last.
APART = timedelta(days=3)


def mark(user: User, value: str | None) -> None:
    """``settings.joining``, so the app knows without asking, on every device,
    whether to open the setup pages ("first": not been through them yet).
    Only the server sets it."""
    kept = {k: v for k, v in (user.settings or {}).items() if k != "joining"}
    user.settings = {**kept, "joining": value} if value else kept


async def begin(db: AsyncSession, user: User, kind: str, invited_by: uuid.UUID | None) -> MemberSetup:
    """For someone who used an invite."""
    row = await begin_quietly(db, user, kind, invited_by)
    row.steps = {k: "todo" for k in core.STEPS[kind]}
    mark(user, "first")
    await db.flush()
    return row


async def begin_quietly(db: AsyncSession, user: User, kind: str, invited_by: uuid.UUID | None) -> MemberSetup:
    """For an account an admin made: no setup pages, but the same first days
    on Today and the same offers."""
    keys = [k for k in core.OFFERS[kind] if k != "passwords" or await _vaults_on(db)]
    row = MemberSetup(
        user_id=user.id, invited_by=invited_by, steps={}, offers={k: {"state": "waiting"} for k in keys}, first={}
    )
    db.add(row)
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


def _open_offers(row: MemberSetup) -> list[str]:
    return [k for k in core.OFFER_ORDER if (row.offers or {}).get(k, {}).get("state") == "waiting"]


async def load(db: AsyncSession, user: User) -> MemberSetup | None:
    """Theirs, with what's been noticed since written down."""
    row = await db.get(MemberSetup, user.id)
    if row is None:
        return None
    settled = row.finished_at is not None and all(v == "done" for v in row.steps.values())
    if (settled or not row.steps) and not _open_offers(row):
        return row
    seen = await _noticed(db, user.id)
    steps = {k: ("done" if k in seen else v) for k, v in row.steps.items()}
    offers = {k: ({**v, "state": "done"} if k in seen and v.get("state") == "waiting" else v) for k, v in row.offers.items()}
    if steps != row.steps or offers != row.offers:
        row.steps, row.offers = steps, offers
        settle(user, row)
        await db.commit()
        await db.refresh(row)
    return row


def settle(user: User, row: MemberSetup) -> None:
    """Bring that mark in line with the row: they've been through the pages,
    or there were none."""
    mark(user, "first" if row.steps and row.finished_at is None else None)


def finish(user: User, row: MemberSetup) -> None:
    """They've been through it. The app, when this device didn't need it, is
    no loose end, and notifications they put off are asked about once more."""
    row.finished_at = row.finished_at or core.now()
    row.steps = {k: v for k, v in row.steps.items() if k != "app" or v == "done"}
    if row.steps.get("notifications") in ("skipped", "todo") and "notifications" not in row.offers:
        row.offers = {**row.offers, "notifications": {"state": "waiting"}}
    settle(user, row)


def answer(row: MemberSetup, key: str, said: str) -> bool:
    """``done``, ``no`` (never again) or ``later`` (after the others)."""
    now = row.offers.get(key)
    if now is None:
        return False
    if now.get("state") != "done":
        state = "waiting" if said == "later" else said
        row.offers = {**row.offers, key: {"state": state, "at": core.now().isoformat()}}
    return True


def offers_now(row: MemberSetup, started: datetime) -> list[str]:
    """What may be offered today, the best first. The page shows one: the
    first that can be done on the device it's on."""
    at = {k: v["at"] for k, v in row.offers.items() if v.get("at")}
    last = max([started, *(datetime.fromisoformat(a) for a in at.values())])
    if core.now() < last + APART:
        return []
    return sorted(_open_offers(row), key=lambda k: at.get(k, ""))


def steps_out(row: MemberSetup) -> list[dict[str, str]]:
    return [{"key": k, "state": row.steps[k]} for k in core.ORDER if k in row.steps]


async def out(db: AsyncSession, user: User, row: MemberSetup) -> dict[str, Any]:
    from app.rooms.core import user_out

    host = await db.get(User, row.invited_by) if row.invited_by else None
    return {
        "steps": steps_out(row),
        "offers": {k: v.get("state") for k, v in row.offers.items()},
        "invited_by": user_out(host) if host is not None and not host.disabled else None,
        "finished": row.finished_at is not None,
        "joining": (user.settings or {}).get("joining"),
    }
