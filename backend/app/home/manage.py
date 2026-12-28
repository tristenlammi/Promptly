"""Who runs a home, and what happens to it when its owner goes.

**Roles.** A home has one ``owner``, any number of ``coowner``s the owner
picked, and ``member``s. Members *use* the home: its devices, its speakers,
the assistant. Owners and co-owners *look after it*: its Home Assistant, the
order of the rooms, what each card shows, the PIN, automations, who's in it.
Three things are the owner's alone: choosing co-owners, passing the home on,
and deleting it (so a co-owner can never remove the owner or take the home).

**A home is never left without an owner.** An owner who wants out either
passes the home to someone in it (:func:`pass_on`) or deletes it
(:func:`delete_home`). When an admin deletes an owner's account
(:func:`before_user_deleted`) nobody is there to choose, and an admin never
sees inside a home, so it's decided here: the longest-standing co-owner
takes it, else the longest-standing member, else (nobody else in it) the
home is deleted.

**Deleting** a home disconnects its Home Assistant (the token and what was
known about the devices go) and tells it nothing: everything in it stays.
"""
from __future__ import annotations

import logging
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

from . import connection, relay
from .access import COOWNER, MEMBER, OWNER, RUNS_IT, manages  # noqa: F401
from .models import Home, HomeBox, HomeMember

logger = logging.getLogger("promptly.home.manage")

# One list of who runs a home, shared with automations (``access.py``).
can_manage = manages


# ------------------------------------------------------------------ who's next


async def heirs(db: AsyncSession, home_id: uuid.UUID, *, leaving: uuid.UUID) -> list[tuple[User, str]]:
    """Everyone else in the home, best new owner first: co-owners, then
    members; the longest-standing first; switched-off accounts last."""
    rows = (
        await db.execute(
            select(User, HomeMember.role)
            .join(HomeMember, HomeMember.user_id == User.id)
            .where(HomeMember.home_id == home_id, HomeMember.user_id != leaving)
            .order_by(User.disabled.asc(), (HomeMember.role != COOWNER).asc(), HomeMember.created_at.asc(), User.created_at.asc())
        )
    ).all()
    return [(u, r) for u, r in rows]


async def pass_on(db: AsyncSession, home: Home, to: uuid.UUID, *, stay: bool) -> None:
    """The home is ``to``'s now. The old owner stays on as a co-owner, or
    leaves. Commits nothing; raises ``LookupError`` if ``to`` isn't in it."""
    new = await db.get(HomeMember, (home.id, to))
    if new is None or to == home.owner_id:
        raise LookupError("not in this home")
    old = await db.get(HomeMember, (home.id, home.owner_id))
    new.role = OWNER
    home.owner_id = to
    if old is not None:
        if stay:
            old.role = COOWNER
        else:
            await db.delete(old)
    await db.flush()
    # Its automations run as the home's owner, and would go with the old
    # owner's account: they are the new owner's now.
    from . import automations

    await automations.rehome(db, home.id, to)


# ------------------------------------------------------------------ deleting


async def delete_home(db: AsyncSession, home: Home) -> uuid.UUID | None:
    """The home and who was in it go, and its connection with it. Commits
    nothing. Returns what to hand to :func:`after_delete` after the commit."""
    box = (await db.execute(select(HomeBox).where(HomeBox.home_id == home.id).with_for_update())).scalar_one_or_none()
    box_id = box.id if box is not None else None
    # Its automations and everyone's layout of its page go with it (the
    # database drops the rows); stop watching its devices for them.
    from . import automations

    automations.forget(home.id)
    await db.delete(home)
    await db.flush()
    return box_id


async def after_delete(home_id: uuid.UUID, box_id: uuid.UUID | None) -> None:
    if box_id is not None:
        await connection.stop(box_id)
    relay.bump(home_id)


# ------------------------------------------------------------------ an account going


async def owned_count(db: AsyncSession, user_id: uuid.UUID) -> int:
    return len((await db.execute(select(Home.id).where(Home.owner_id == user_id))).all())


async def before_user_deleted(db: AsyncSession, user: User) -> dict[str, Any]:
    """Settle every home ``user`` owns before their account goes (nobody is
    there to choose, and an admin doesn't see inside a home): it passes to
    its longest-standing co-owner, else its longest-standing member; a home
    with nobody else in it is deleted. Commits nothing. Returns counts for
    the audit line and ``gone``: what to pass to :func:`after_user_deleted`."""
    passed = deleted = 0
    gone: list[tuple[uuid.UUID, uuid.UUID | None]] = []
    homes = (await db.execute(select(Home).where(Home.owner_id == user.id).with_for_update())).scalars().all()
    for home in homes:
        next_up = await heirs(db, home.id, leaving=user.id)
        if next_up:
            await pass_on(db, home, next_up[0][0].id, stay=False)
            relay.bump(home.id)
            passed += 1
        else:
            home_id = home.id
            gone.append((home_id, await delete_home(db, home)))
            deleted += 1
    return {"passed": passed, "wiped": deleted, "gone": gone}


async def after_user_deleted(settled: dict[str, Any]) -> None:
    """After the commit."""
    for home_id, box_id in settled.get("gone") or []:
        await after_delete(home_id, box_id)
