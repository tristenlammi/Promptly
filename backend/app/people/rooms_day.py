"""The day of the last message between you and someone in Rooms.

Only the day, and only for you. Not who wrote, not how many, never a word of
it. **The assistant never gets this** (owner rule: Rooms are never read by AI):
nothing that reaches a model may import this file, and ``tests/test_contacts_touch.py``
reads the code to hold that.
"""
from __future__ import annotations

import uuid
from datetime import date

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.auth.models import User

from . import touch
from .touch import Touch, Who


async def days(db: AsyncSession, viewer: User, user_ids: list[uuid.UUID]) -> dict[uuid.UUID, date]:
    """Account → the day of the newest message in your one-to-one conversation."""
    from app.rooms.models import Room, RoomMember, RoomMessage

    from .blocks import hidden_ids

    ids = {u for u in user_ids if u != viewer.id} - await hidden_ids(db, viewer.id) if user_ids else set()
    if not ids:
        return {}
    me, them = aliased(RoomMember), aliased(RoomMember)
    rows = await db.execute(
        select(them.user_id, func.max(RoomMessage.created_at))
        .select_from(Room)
        .join(me, (me.room_id == Room.id) & (me.user_id == viewer.id))
        .join(them, (them.room_id == Room.id) & (them.user_id.in_(ids)))
        .join(RoomMessage, RoomMessage.room_id == Room.id)
        .where(Room.space_id.is_(None), Room.kind == "dm", RoomMessage.kind == "user", RoomMessage.deleted_at.is_(None))
        .group_by(them.user_id)
    )
    tz, _now, _today = touch.clock(viewer)
    return {uid: at.astimezone(tz).date() for uid, at in rows}


async def touched(db: AsyncSession, viewer: User, contacts: list[dict], *, who: list[Who] | None = None) -> dict[str, Touch]:
    """:func:`touch.last`, with Rooms counted. For the person's own page and
    notifications, never for a model."""
    who = who if who is not None else await touch.who_of(db, viewer, contacts)
    out = await touch.last(db, viewer, contacts, who=who)
    chats = await touch.safe(db, "rooms", lambda: days(db, viewer, [w.user_id for w in who if w.user_id]), {})
    for w in who:
        day = chats.get(w.user_id) if w.user_id else None
        if day and (w.key not in out or day.isoformat() > out[w.key].day):
            out[w.key] = Touch(day.isoformat(), "rooms")
    return out


__all__ = ["days", "touched"]
