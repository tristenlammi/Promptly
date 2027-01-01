"""A new person's first days on Today: who's here, a photo, a first question.

One tile, with only what's still worth doing. Each part goes when it's done,
wherever they did it (a message written in Rooms counts as saying hi), and the
tile goes when nothing is left, when they close it, or a week after they first
saw it. Somebody who was here before this was has no ``MemberSetup.first``, so
they never see it.

What it shows of the others is a name and a picture, what anybody here already
sees in the list for a new chat in Rooms; nobody who blocked them, or whom they
blocked. Nothing here is read by an AI.

After that, what's offered later (``invites/setup.py``), one at a time.
"""
from __future__ import annotations

import uuid
from datetime import timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.invites import setup
from app.invites.core import now
from app.invites.models import MemberSetup

LASTS = timedelta(days=7)
# Faces on the tile, and how many of them is "you know people now".
SHOWN = 8
ENOUGH = 3


async def for_today(db: AsyncSession, user: User) -> tuple[dict[str, Any] | None, list[str]]:
    """The tile, and what may be offered (never both)."""
    row = await setup.load(db, user)
    if row is None:
        return None, []
    if row.first is None:
        return None, setup.offers_now(row, row.created_at)
    if row.first_until is None:
        row.first_until = now() + LASTS
        await db.commit()
        await db.refresh(row)
    if not row.first.get("closed") and now() < row.first_until:
        tile = await _tile(db, user, row)
        if tile is not None:
            return tile, []
        row.first = {"closed": now().isoformat()}  # all done
        await db.commit()
        await db.refresh(row)
    return None, setup.offers_now(row, row.first_until - LASTS)


async def close(db: AsyncSession, user: User) -> None:
    row = await db.get(MemberSetup, user.id)
    if row is not None and row.first is not None and not row.first.get("closed"):
        row.first = {"closed": now().isoformat()}
        await db.commit()


async def _tile(db: AsyncSession, user: User, row: MemberSetup) -> dict[str, Any] | None:
    people, more, greeted = await _people(db, user, row.invited_by)
    hi = bool(people) and greeted < min(ENOUGH, len(people))
    photo = not await _has_photo(db, user.id)
    asks = not await _has_asked(db, user.id) and await _has_model(db, user)
    if not (hi or photo or asks):
        return None
    return {"people": people if hi else [], "more": more if hi else 0, "photo": photo, "ask": asks}


async def _people(db: AsyncSession, user: User, host: uuid.UUID | None) -> tuple[list[dict[str, Any]], int, int]:
    """Who else is here (who invited them first), how many more there are, and
    how many they've written to already."""
    from app.people.blocks import hidden_ids
    from app.rooms import names
    from app.rooms.core import user_out

    off = await hidden_ids(db, user.id)
    where = [User.disabled.is_(False), User.id != user.id, User.id.not_in(off or {uuid.UUID(int=0)})]
    total = int(await db.scalar(select(func.count(User.id)).where(*where)) or 0)
    rows = (
        await db.execute(
            select(User)
            .where(*where)
            .order_by((User.id == host).desc() if host else User.created_at, func.lower(User.username))
            .limit(SHOWN)
        )
    ).scalars().all()
    written = await _written_to(db, user.id, [u.id for u in rows])
    called = await names.known(db, user)
    people = [
        {**user_out(u), "name": called[u.id].short or called[u.id].full if u.id in called else u.username, "hi": u.id in written}
        for u in rows
    ]
    return people, total - len(rows), len(written)


async def _written_to(db: AsyncSession, user_id: uuid.UUID, ids: list[uuid.UUID]) -> set[uuid.UUID]:
    """Those of ``ids`` they've sent something in a chat of just the two."""
    from app.rooms.models import Room, RoomMember, RoomMessage

    if not ids:
        return set()
    mine = (
        select(RoomMessage.room_id)
        .join(Room, Room.id == RoomMessage.room_id)
        .where(RoomMessage.author_id == user_id, RoomMessage.deleted_at.is_(None), Room.kind == "dm", Room.space_id.is_(None))
        .distinct()
    )
    return set(
        (
            await db.execute(select(RoomMember.user_id).where(RoomMember.room_id.in_(mine), RoomMember.user_id.in_(ids)))
        ).scalars()
    )


async def _has_photo(db: AsyncSession, user_id: uuid.UUID) -> bool:
    from app.files.models import UserFile
    from app.photos.library import photos_folders

    tree = photos_folders(user_id)
    return (
        await db.scalar(
            select(UserFile.id).where(UserFile.folder_id.in_(select(tree.c.id)), UserFile.trashed_at.is_(None)).limit(1)
        )
    ) is not None


async def _has_asked(db: AsyncSession, user_id: uuid.UUID) -> bool:
    from app.chat.models import Conversation

    return await db.scalar(select(Conversation.id).where(Conversation.user_id == user_id).limit(1)) is not None


async def _has_model(db: AsyncSession, user: User) -> bool:
    from app.models_config.router import list_available_models_for

    return bool(await list_available_models_for(user, db))


__all__ = ["close", "for_today"]
