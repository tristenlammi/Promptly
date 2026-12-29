"""Calls in the rest of Promptly (Calls WP-V4): the Today line ("Sam and Jo
are in a call in Family") and your sessions in "Export my library". Both read only who was where and for how long; nothing said is
stored anywhere.
"""
from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User


async def today_section(db: AsyncSession, user: User, limit: int = 4) -> dict[str, Any] | None:
    """The calls that are on in your groups right now with somebody else in
    them. None when there are none, or calls are off for you. (The page still
    calls them ``channels``: that's what they used to be.)"""
    from app.calls import access, dm
    from app.rooms import names
    from app.rooms.models import Room

    if not await access.voice_allowed(db, user):
        return None
    me = str(user.id)
    out: list[dict[str, Any]] = []
    for call in await dm.live_for(db, user):
        if not call["group"] or not [u for u in call["in_call"] if u != me]:
            continue
        room = await db.get(Room, uuid.UUID(call["room_id"]))
        if room is None:
            continue
        name = (await names.label(db, user, room)).name
        out.append({"room_id": call["room_id"], "call_id": call["id"], "name": name, "space": name, "user_ids": call["in_call"], "here": me in call["in_call"], "url": f"/rooms/r/{room.id}?call={call['id']}"})
    if not out:
        return None
    out.sort(key=lambda c: (not c["here"], -len(c["user_ids"])))
    out = out[:limit]
    who = await names.of(db, user, [uuid.UUID(x) for c in out for x in c["user_ids"]])
    for c in out:
        c["people"] = [who[uuid.UUID(u)].short if uuid.UUID(u) in who else "Someone" for u in c["user_ids"] if u != me]
    return {"channels": out, "in_voice": next((c["room_id"] for c in out if c["here"]), None)}


async def export_sessions(db: AsyncSession, user_id: uuid.UUID) -> list[dict[str, Any]]:
    """Your own voice sessions for "Export my library": which channel, in
    which space, when you joined, when you left and how long you were in.
    Oldest first."""
    from app.calls.models import Call, CallParticipant
    from app.rooms.models import Room, RoomSpace

    rows = (
        await db.execute(
            select(CallParticipant, Call, Room.name, RoomSpace.name)
            .join(Call, Call.id == CallParticipant.call_id)
            .outerjoin(Room, Room.id == Call.room_id)
            .outerjoin(RoomSpace, RoomSpace.id == Room.space_id)
            # Calls you were in (a DM call that only rang you isn't a session).
            .where(CallParticipant.user_id == user_id, CallParticipant.first_joined_at.is_not(None))
            .order_by(CallParticipant.first_joined_at)
        )
    ).all()
    out = []
    for p, call, room_name, space_name in rows:
        out.append(
            {
                "kind": call.kind,
                **({"media": call.media or "audio"} if call.kind == "dm" else {}),
                "channel": room_name,
                "space": space_name,
                "joined_at": p.first_joined_at.isoformat() if p.first_joined_at else None,
                "left_at": p.last_left_at.isoformat() if p.last_left_at else None,
                "minutes": round((p.seconds or 0) / 60, 1),
            }
        )
    return out
