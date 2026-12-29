"""Where you are, shared with a chat: for a quarter of an hour, an hour, eight,
or until you arrive somewhere.

The sharing itself is P Maps' (``app.maps.timeline``): each person in the chat
is let see you (``map_shares``) until the same moment, your phone sends where
you are the way it does for P Maps, and the "People" panel there lists it too.
Rooms adds the message that shows it, and an end:

* the **Stop** on the message, one tap, or stopping it in P Maps;
* the time you chose, by itself;
* **arriving**: the first position within :data:`ARRIVED_M` of where you said.

Only the latest position is ever kept, and it goes when nobody may see it any
more. A message holds no position at all, only until when and (if you chose one)
the name of the place. Ending it takes back exactly what it gave: somebody you
were already sharing with goes on seeing you as long as you'd said."""
from __future__ import annotations

import math
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db

from . import core, names, service
from .models import Room, RoomLive, RoomMessage

router = APIRouter()

ARRIVED_M = 150.0
#: Never longer than this, also when you don't arrive.
LONGEST = timedelta(hours=8)
MINUTES = (15, 60, 480)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def metres(a_lat: float, a_lon: float, b_lat: float, b_lon: float) -> float:
    p = math.pi / 180
    h = 0.5 - math.cos((b_lat - a_lat) * p) / 2 + math.cos(a_lat * p) * math.cos(b_lat * p) * (1 - math.cos((b_lon - a_lon) * p)) / 2
    return 12_742_000 * math.asin(math.sqrt(h))


class PlaceTo(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)


class LiveIn(BaseModel):
    minutes: int | None = None
    to: PlaceTo | None = None
    # Where you are now, so there's something to see at once.
    lat: float | None = Field(default=None, ge=-90, le=90)
    lon: float | None = Field(default=None, ge=-180, le=180)
    client_id: str | None = Field(default=None, max_length=64)

    @model_validator(mode="after")
    def _one(self) -> LiveIn:
        if self.to is None and self.minutes not in MINUTES:
            raise ValueError("Choose how long, or where to")
        return self


@router.post("/rooms/{room_id}/live", status_code=201)
async def start(room_id: uuid.UUID, body: LiveIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """Share where you are with this chat, from now."""
    from app.maps.models import MapLiveLocation, MapShare
    from app.people import blocks

    from .router import _sent

    room, _sm = await core.load_room(db, room_id, user, lock=True)
    now = _now()
    until = now + (LONGEST if body.to is not None else timedelta(minutes=body.minutes or 0))
    # One at a time in a chat: a new one takes the place of the last.
    for old in (await db.execute(select(RoomLive).where(RoomLive.room_id == room.id, RoomLive.user_id == user.id, RoomLive.ended_at.is_(None)))).scalars().all():
        await _end(db, old, now)
    dest = {"name": " ".join(body.to.name.split()), "lat": body.to.lat, "lon": body.to.lon} if body.to else None
    msg = await service.post_message(db, room, user, "Sharing where I am", client_id=body.client_id)
    msg.meta = {**(msg.meta or {}), "live": {"until": until.isoformat(), "to": dest["name"] if dest else None}}
    hidden = await blocks.hidden_ids(db, user.id)
    others = [u for u in await core.readers(db, room, msg.seq) if u != user.id and u not in hidden]
    have = {s.viewer_id: s for s in (await db.execute(select(MapShare).where(MapShare.owner_id == user.id, MapShare.viewer_id.in_(others)))).scalars()} if others else {}
    viewers: dict[str, Any] = {}
    for uid in others:
        s = have.get(uid)
        if s is not None and not s.trip and (s.expires_at is None or s.expires_at >= until):
            continue  # they already see you for longer than this
        viewers[str(uid)] = s.expires_at.isoformat() if s is not None and s.expires_at and s.expires_at > now and not s.trip else None
        await db.execute(
            insert(MapShare)
            .values(id=uuid.uuid4(), owner_id=user.id, viewer_id=uid, expires_at=until, trip=False, created_at=now)
            .on_conflict_do_update(constraint="uq_map_share_pair", set_={"expires_at": until, "trip": False, "created_at": now})
        )
    if body.lat is not None and body.lon is not None:
        values = {"lat": body.lat, "lon": body.lon, "heading": None, "speed": None, "destination": None, "eta": None, "at": now}
        await db.execute(insert(MapLiveLocation).values(user_id=user.id, **values).on_conflict_do_update(index_elements=["user_id"], set_=values))
    db.add(RoomLive(message_id=msg.id, room_id=room.id, user_id=user.id, until=until, dest=dest, viewers=viewers))
    from app.maps.timeline import note_phone

    await note_phone(db, user.id, stalled_told=None)
    out = await _sent(db, room, user, msg)
    await _wake_my_phone(db, user, room, until, dest)
    return out


async def _wake_my_phone(db: AsyncSession, user: User, room: Room, until: datetime, dest: dict | None) -> None:
    """To your own devices only: it wakes the phone's app, which starts
    sending, and it's the plain record that you're sharing where you are."""
    from app.maps.timeline import _zone, clock
    from app.notifications import notify_user

    when = f"until you get to {dest['name']}" if dest else f"until {clock(until.astimezone(_zone(user)))}"
    await notify_user(
        user_id=user.id,
        category="maps",
        title=f"Sharing where you are with {(await names.label(db, user, room)).name}"[:120],
        body=f"Your phone sends where you are, {when}.",
        url=f"/rooms/r/{room.id}",
        tag="maps-sharing",
        inbox=False,
        ttl=3600,
    )


async def _end(db: AsyncSession, row: RoomLive, now: datetime) -> RoomMessage | None:
    """Over: what this message gave is taken back. The caller commits, then
    tells the chat (:func:`_told`)."""
    from app.maps.models import MapShare
    from app.maps.timeline import _forget_if_unshared

    if row.ended_at is not None:
        return None
    row.ended_at = now
    await db.flush()
    # The same people may be watching through another chat.
    others = (await db.execute(select(RoomLive).where(RoomLive.user_id == row.user_id, RoomLive.ended_at.is_(None), RoomLive.until > now))).scalars().all()
    for uid, before in (row.viewers or {}).items():
        still = [o.until for o in others if uid in (o.viewers or {})]
        if before and datetime.fromisoformat(before) > now:
            still.append(datetime.fromisoformat(before))
        mine = (MapShare.owner_id == row.user_id, MapShare.viewer_id == uuid.UUID(uid), MapShare.trip.is_(False))
        if still:
            await db.execute(update(MapShare).where(*mine).values(expires_at=max(still)))
        else:
            # Only the one this message made: a longer one chosen in P Maps
            # since then is theirs to stop there.
            await db.execute(delete(MapShare).where(*mine, MapShare.expires_at.is_not(None), MapShare.expires_at <= row.until))
    await _forget_if_unshared(db, row.user_id)
    msg = await db.get(RoomMessage, row.message_id)
    if msg is not None and isinstance((msg.meta or {}).get("live"), dict):
        msg.meta = {**msg.meta, "live": {**msg.meta["live"], "ended_at": now.isoformat()}}
    return msg


async def _told(db: AsyncSession, msgs: list[RoomMessage]) -> None:
    for msg in msgs:
        room = await db.get(Room, msg.room_id)
        if room is not None and msg.deleted_at is None:
            await core.tell(db, room, {"type": "message_edit", "message": await core.message_out(db, msg)}, msg.seq)


@router.get("/live")
async def mine(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> list[dict]:
    """Where you're sharing where you are now, so that no page can forget it."""
    q = select(RoomLive).where(RoomLive.user_id == user.id, RoomLive.ended_at.is_(None), RoomLive.until > _now()).order_by(RoomLive.until)
    return [{"message_id": str(r.message_id), "room_id": str(r.room_id), "until": r.until.isoformat(), "to": (r.dest or {}).get("name")} for r in (await db.execute(q)).scalars()]


@router.post("/messages/{message_id}/live/stop")
async def stop(message_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    msg, _room, _sm = await core.load_message(db, message_id, user)
    row = await db.get(RoomLive, msg.id)
    if row is None or row.user_id != user.id:
        raise core.not_found("Message")
    ended = await _end(db, row, _now())
    await db.commit()
    if ended is not None:
        await _told(db, [ended])
    return await core.message_out(db, msg, user.id)


@router.get("/messages/{message_id}/live")
async def where(message_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """Where they are now, for whoever may see it: you're in the chat, it
    isn't over, and P Maps lets you (so stopping it there stops it here)."""
    from app.maps.models import MapLiveLocation, MapShare
    from app.maps.timeline import freshness
    from app.people import blocks

    msg, _room, _sm = await core.load_message(db, message_id, user)
    row = await db.get(RoomLive, msg.id)
    if row is None or msg.deleted_at is not None:
        raise core.not_found("Message")
    now = _now()
    out: dict[str, Any] = {"live": row.ended_at is None and row.until > now, "until": row.until.isoformat(), "at": None}
    if not out["live"]:
        return out
    if row.user_id != user.id:
        s = (await db.execute(select(MapShare).where(MapShare.owner_id == row.user_id, MapShare.viewer_id == user.id))).scalar_one_or_none()
        if s is None or (s.expires_at is not None and s.expires_at <= now) or await blocks.either(db, row.user_id, user.id):
            return {**out, "live": False}
    pos = await db.get(MapLiveLocation, row.user_id)
    age, state = freshness(pos.at if pos else None, now)
    if pos is not None:
        out["at"] = {"lat": pos.lat, "lon": pos.lon, "age_s": age, "state": state}
        if row.dest:
            out["to_go_m"] = round(metres(pos.lat, pos.lon, row.dest["lat"], row.dest["lon"]))
    return out


# ================================================================== ends by itself


async def moved(db: AsyncSession, user_id: uuid.UUID, lat: float, lon: float) -> None:
    """P Maps has a new position of somebody (``maps/timeline.live``): there
    already? Then it's over. Commits when it ends one."""
    rows = (await db.execute(select(RoomLive).where(RoomLive.user_id == user_id, RoomLive.ended_at.is_(None), RoomLive.dest.is_not(None)))).scalars().all()
    now = _now()
    done = [m for r in rows if r.dest and metres(lat, lon, r.dest["lat"], r.dest["lon"]) <= ARRIVED_M and (m := await _end(db, r, now))]
    if done:
        for m in done:
            m.meta = {**m.meta, "live": {**m.meta["live"], "arrived": True}}
        await db.commit()
        await _told(db, done)


async def finish(db: AsyncSession) -> int:
    """Every other minute (arq): the ones whose time is up."""
    now = _now()
    rows = (await db.execute(select(RoomLive).where(RoomLive.ended_at.is_(None), RoomLive.until <= now).limit(200))).scalars().all()
    done = [m for r in rows if (m := await _end(db, r, now))]
    if rows:
        await db.commit()
        await _told(db, done)
    return len(rows)


async def stop_in(db: AsyncSession, room_ids: list[uuid.UUID], user_id: uuid.UUID | None = None) -> None:
    """The chat goes, or this person leaves it: they stop sharing with it.
    The caller commits."""
    q = select(RoomLive).where(RoomLive.room_id.in_(room_ids), RoomLive.ended_at.is_(None))
    if user_id is not None:
        q = q.where(RoomLive.user_id == user_id)
    now = _now()
    for row in (await db.execute(q)).scalars().all():
        await _end(db, row, now)


async def hide_from(db: AsyncSession, room_ids: list[uuid.UUID], user_id: uuid.UUID) -> None:
    """This person leaves the chat: they see nobody through it any more. The
    caller commits."""
    from app.maps.models import MapShare

    now = _now()
    gone = str(user_id)
    for row in (await db.execute(select(RoomLive).where(RoomLive.room_id.in_(room_ids), RoomLive.ended_at.is_(None), RoomLive.user_id != user_id))).scalars().all():
        if gone not in (row.viewers or {}):
            continue
        before = row.viewers[gone]
        row.viewers = {k: v for k, v in row.viewers.items() if k != gone}
        await db.flush()
        others = (await db.execute(select(RoomLive).where(RoomLive.user_id == row.user_id, RoomLive.ended_at.is_(None), RoomLive.until > now))).scalars().all()
        still = [o.until for o in others if gone in (o.viewers or {})]
        if before and datetime.fromisoformat(before) > now:
            still.append(datetime.fromisoformat(before))
        mine = (MapShare.owner_id == row.user_id, MapShare.viewer_id == user_id, MapShare.trip.is_(False))
        if still:
            await db.execute(update(MapShare).where(*mine).values(expires_at=max(still)))
        else:
            await db.execute(delete(MapShare).where(*mine, MapShare.expires_at.is_not(None), MapShare.expires_at <= row.until))


