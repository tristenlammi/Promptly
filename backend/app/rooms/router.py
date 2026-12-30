"""Rooms API, mounted at ``/api/rooms``. See ``docs/rooms-plan.md``."""
from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncGenerator
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import FileResponse, StreamingResponse
from typing import Literal

from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.background import spawn
from app.database import get_db
from app.files.storage import absolute_path

from . import bridges, camera, core, features, groups, library, live, media, names, polls, receipts, service, uploads
from . import settings as rooms_settings
from . import voice as voices
from .media_router import GifIn, gif_for_message
from .media_router import router as media_router
from .models import Room, RoomAttachment, RoomMember, RoomMessage, RoomReaction, RoomSpace, RoomSpaceMember
from .push import fan_out

router = APIRouter()

MAX_PINNED = 3


def _now() -> datetime:
    return datetime.now(timezone.utc)


# ================================================================== bootstrap


@router.get("/bootstrap")
async def bootstrap(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    mine = (await db.execute(select(RoomSpaceMember).where(RoomSpaceMember.user_id == user.id))).scalars().all()
    space_ids = [m.space_id for m in mine]
    spaces = {s.id: s for s in (await db.execute(select(RoomSpace).where(RoomSpace.id.in_(space_ids)))).scalars()} if space_ids else {}
    rooms = list((await db.execute(select(Room).where(Room.space_id.in_(space_ids), Room.archived_at.is_(None)).order_by(Room.position, Room.created_at))).scalars()) if space_ids else []
    members_by_space: dict[uuid.UUID, list[str]] = {}
    roles_by_space: dict[uuid.UUID, dict[str, str]] = {}
    people: set[uuid.UUID] = {user.id}
    if space_ids:
        rows = await db.execute(
            select(RoomSpaceMember.space_id, RoomSpaceMember.user_id, RoomSpaceMember.role, User.disabled)
            .join(User, User.id == RoomSpaceMember.user_id)
            .where(RoomSpaceMember.space_id.in_(space_ids))
            .order_by(RoomSpaceMember.joined_at, RoomSpaceMember.user_id)
        )
        led: set[uuid.UUID] = set()
        for sid, uid, role, off in rows.all():
            members_by_space.setdefault(sid, []).append(str(uid))
            roles_by_space.setdefault(sid, {})[str(uid)] = role
            people.add(uid)
            if role == "owner" and not off:
                led.add(sid)
        # Somebody who can sign in looks after every group, also when its
        # owner's account was switched off or removed.
        for sid in space_ids:
            if sid not in led and (heir := await groups.heal(db, sid)):
                await db.commit()
                roles_by_space[sid] = {u: "admin" if r == "owner" else r for u, r in roles_by_space[sid].items()} | {str(heir): "owner"}
    # Chats from other apps, when there are any: the hidden ones too, because
    # an app you've hidden is brought back with one tap.
    from app.bridges.router import overview

    other_apps = await overview(db, user)
    seen = RoomMember.hidden.is_(False) & (Room.kind != core.OUTSIDE)
    if other_apps is not None:
        # Somebody's Rooms chat put away with their others comes back with them.
        seen = seen | (Room.kind == core.OUTSIDE) | Room.id.in_([uuid.UUID(i) for i in other_apps["joins"]])
    dms = list(
        (
            await db.execute(
                select(Room)
                .join(RoomMember, RoomMember.room_id == Room.id)
                .where(Room.space_id.is_(None), Room.archived_at.is_(None), RoomMember.user_id == user.id, seen)
                .order_by(Room.last_message_at.desc().nulls_last(), Room.created_at.desc())
            )
        ).scalars()
    )
    room_json = await core.rooms_out(db, rooms + dms, user)
    by_id = {r["id"]: r for r in room_json}
    outside: dict[str, dict] = {}
    for r in room_json:
        outside.update(r.get("people") or {})
        for uid in r.get("members", []):
            if uid not in outside:
                people.add(uuid.UUID(uid))
    emojis = await media.emojis_for(db, space_ids)
    out_spaces = []
    for m in sorted(mine, key=lambda x: x.joined_at):
        s = spaces.get(m.space_id)
        if s is None:
            continue
        out_spaces.append(
            {
                "id": str(s.id),
                "name": s.name,
                "emoji": s.emoji,
                "color": s.color,
                "picture_url": groups.picture_url(s),
                # The chat itself; the other rooms are its topics.
                "main_room_id": str(s.main_room_id) if s.main_room_id else None,
                "role": roles_by_space.get(s.id, {}).get(str(user.id), m.role),
                "notify": m.notify,
                "muted_until": receipts.iso(m.muted_until),
                "member_ids": members_by_space.get(s.id, []),
                "member_roles": roles_by_space.get(s.id, {}),
                "rooms": [by_id[str(r.id)] for r in rooms if r.space_id == s.id],
                # The space's own emoji (``:name:`` in messages and reactions).
                "emojis": emojis.get(s.id, []),
            }
        )
    # Voice channels (Calls): who's in each right now, and where you are.
    # Voice off for the server or for you: channels show without people.
    from app.calls import access as calls_access
    from app.calls import voice as calls_voice

    calls_settings = await calls_access.load_settings(db)
    voice_on = await calls_access.voice_allowed(db, user, calls_settings)
    voice_ids = [r.id for r in rooms if r.kind == "voice"]
    voice_me = await calls_voice.where(user.id) if voice_on else None
    # DM calls (Calls phase 2): live calls in your conversations.
    from app.calls import dm as calls_dm

    calls_live = await calls_dm.live_for(db, user) if voice_on else []
    # This list carries every conversation's latest message, so they have all
    # reached this device: "Delivered" for the people who sent them.
    me_out = core.user_out(user)
    users_out = {**await core.users_map(db, people, user), **outside}
    missed = await calls_dm.missed_count(db, user.id) if voice_on else 0
    await receipts.delivered_all(db, user.id)
    return {
        "me": me_out,
        "spaces": out_spaces,
        "dms": [by_id[str(r.id)] for r in dms],
        "users": users_out,
        "voice_available": voice_on,
        "voice": await calls_voice.members_map(voice_ids) if voice_on else {},
        "voice_me": (
            {k: voice_me.get(k) for k in ("room_id", "space_id", "device", "joined_at")} | {"session_id": voice_me.get("session")}
            if voice_me
            else None
        ),
        # The server's caps, for channel settings (user limit) and Go Live.
        "voice_limits": (
            {"max_participants": calls_settings.max_participants, "max_stream": calls_settings.max_stream} if voice_on else None
        ),
        # Live DM calls in your conversations (ringing you, or on with a Join).
        "calls": calls_live,
        # The Calls tab's badge: missed calls you haven't seen (Calls WP-D4).
        "calls_missed": missed,
        # GIF search (None: off, the picker shows saved GIFs only) and
        # whether links get previews. See ``settings.gif_search`` for why
        # the page is given the library's key.
        "media": {
            "gif_search": await rooms_settings.gif_search(db),
            "link_previews": (await rooms_settings.load(db))["link_previews"],
        },
        # What the admin has on for everyone: voice messages (and how long
        # one may be) and polls.
        "features": (await features.load(db)).out(),
        # Other chat apps in this list. None: the admin has it off, and the
        # page is exactly as it was without them.
        "apps": other_apps,
    }


@router.get("/people")
async def people(q: str = "", db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> list[dict]:
    """The new-chat / add-someone picker. With 2+ letters: anyone on this
    Promptly, by what you call them, their sign-in name or address; with none:
    people you share a chat with or have in your Contacts, then, up to
    ``EVERYONE_LIMIT``, who else is here (somebody new knows nobody yet: the
    rule of the people picker, ``people/router.py``). Each with the name you
    know them by."""
    from app.people.router import EVERYONE_LIMIT

    term = q.strip()
    mine = await names.known(db, user)
    ids: set[uuid.UUID] = set()  # who you know comes first
    if len(term) >= 2:
        esc = term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        called = [uid for uid, n in mine.items() if term.lower() in f"{n.full} {n.short}".lower()]
        cond = or_(User.username.ilike(f"%{esc}%", escape="\\"), User.email.ilike(f"%{esc}%", escape="\\"), User.id.in_(called))
        rows = (await db.execute(select(User).where(User.disabled.is_(False), User.id != user.id, cond).order_by(User.username).limit(30))).scalars().all()
    else:
        spaces = select(RoomSpaceMember.space_id).where(RoomSpaceMember.user_id == user.id)
        dms = select(RoomMember.room_id).join(Room, Room.id == RoomMember.room_id).where(Room.space_id.is_(None), RoomMember.user_id == user.id)
        a = select(RoomSpaceMember.user_id).where(RoomSpaceMember.space_id.in_(spaces))
        b = select(RoomMember.user_id).where(RoomMember.room_id.in_(dms))
        ids = (set((await db.execute(a.union(b))).scalars().all()) | set(mine)) - {user.id}
        rows = list((await db.execute(select(User).where(User.id.in_(ids), User.disabled.is_(False)))).scalars()) if ids else []
        if len(rows) < EVERYONE_LIMIT:
            rest = select(User).where(User.id.not_in(ids | {user.id}), User.disabled.is_(False)).order_by(func.lower(User.username))
            rows += (await db.execute(rest.limit(EVERYONE_LIMIT - len(rows)))).scalars().all()
    out = [{**core.user_out(u), **({"name": mine[u.id].full, "short": mine[u.id].short} if u.id in mine else {})} for u in rows]
    return sorted(out, key=lambda p: (uuid.UUID(str(p["id"])) not in ids, str(p.get("name") or p["username"]).lower()))


@router.get("/rooms/{room_id}/where")
async def where_is(room_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """Where an address leads now: a room that was put away (an old voice
    room) opens its group's chat. Yours only; else a 404."""
    room = await db.get(Room, room_id)
    if room is not None and room.archived_at is not None and room.space_id is not None:
        space, _me = await core.load_space(db, room.space_id, user)
        room_id = (await groups.main_room(db, space)).id
        await db.commit()
    await core.load_room(db, room_id, user, outside=True)
    return {"room_id": str(room_id)}


# ================================================================== DMs


class DmIn(BaseModel):
    # One: the conversation of the two of you. Several: the group you already
    # have with exactly these people, or a new one.
    user_ids: list[uuid.UUID] = Field(min_length=1, max_length=20)


@router.post("/dms")
async def open_dm(body: DmIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    # The same 1:1 conversation every time; a block either way refuses a new
    # one (decision D7). The others see it once there's a message in it.
    room = await service.open_dm(db, user, body.user_ids)
    return await core.room_out(db, room, user)


class MeIn(BaseModel):
    notify: str | None = None
    # Quiet until then (a week at most); null ends a mute.
    muted_until: datetime | None = None
    hidden: bool | None = None
    # Kept at the top of your list.
    pinned: bool | None = None

    @field_validator("notify")
    @classmethod
    def _n(cls, v: str | None) -> str | None:
        if v is not None and v not in core.NOTIFY and v != "default":
            raise ValueError("notify is all, mentions, none or default")
        return v


@router.patch("/rooms/{room_id}/me")
async def room_me(room_id: uuid.UUID, body: MeIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    room, _sm = await core.load_room(db, room_id, user, outside=True)
    space = await db.get(RoomSpace, room.space_id) if room.space_id else None
    a_chat = space is None or space.main_room_id == room.id  # not a topic
    st = await core.my_state(db, room.id, user.id)
    data = body.model_dump(exclude_unset=True)
    if room.kind == core.OUTSIDE and data.keys() & {"notify", "hidden"}:
        # Another app's chat has one setting for this: show, quiet or hide.
        await bridges.mode_from(db, user.id, room.id, data.pop("notify", None), data.pop("hidden", None))
    if space is not None and a_chat:
        # The group's chat has one bell: the group's.
        bell = {k: data.pop(k) for k in ("notify", "muted_until") if k in data}
        if bell.get("notify") == "default":
            bell["notify"] = "all"
        if bell:
            await groups.set_bell(db, space.id, user.id, bell)
    if "notify" in data:
        st.notify = None if data["notify"] in (None, "default") else data["notify"]
        # Choosing a level ends a "mute for a while".
        st.muted_until = None
    if "muted_until" in data:
        st.muted_until = receipts.mute_until(data["muted_until"])
    if (data.get("hidden") is not None or data.get("pinned") is not None) and not a_chat:
        raise core.forbidden("A topic stays with its group")
    if data.get("hidden") is not None:
        st.hidden = data["hidden"]
        if st.hidden:
            st.pinned_at = None
    if data.get("pinned") is not None:
        if data["pinned"] and st.pinned_at is None:
            have = await db.scalar(
                select(func.count()).select_from(RoomMember).where(RoomMember.user_id == user.id, RoomMember.pinned_at.is_not(None), RoomMember.room_id.in_(await core.visible_room_ids(db, user.id, outside=True)))
            )
            if (have or 0) >= MAX_PINNED:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"You can keep {MAX_PINNED} chats at the top. Take one down first.")
        st.pinned_at = (st.pinned_at or _now()) if data["pinned"] else None
    await db.commit()
    if space is not None and a_chat:
        await core.publish([user.id], {"type": "space", "space_id": str(space.id)})
    await db.refresh(room)
    out = await core.room_out(db, room, user)
    await core.publish([user.id], {"type": "room", "room": out})
    return out


# ================================================================== messages


@router.get("/rooms/{room_id}/messages")
async def list_messages(
    room_id: uuid.UUID,
    before: int | None = None,
    after: int | None = None,
    around: int | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
    near: datetime | None = None,
) -> dict:
    room, _sm = await core.load_room(db, room_id, user, outside=True)
    base = select(RoomMessage).where(RoomMessage.room_id == room.id, core.readable(user.id))
    if near is not None:
        # Around a moment: one person's chats of two apps are read side by side.
        around = await db.scalar(select(func.min(RoomMessage.seq)).where(RoomMessage.room_id == room.id, core.readable(user.id), RoomMessage.created_at >= near)) or room.last_seq + 1
    if around is not None:
        half = max(1, limit // 2)
        older = list((await db.execute(base.where(RoomMessage.seq < around).order_by(RoomMessage.seq.desc()).limit(half))).scalars())
        newer = list((await db.execute(base.where(RoomMessage.seq >= around).order_by(RoomMessage.seq).limit(limit - half))).scalars())
        rows = older[::-1] + newer
    elif after is not None:
        rows = list((await db.execute(base.where(RoomMessage.seq > after).order_by(RoomMessage.seq).limit(limit))).scalars())
    else:
        q = base.where(RoomMessage.seq < before) if before is not None else base
        rows = list((await db.execute(q.order_by(RoomMessage.seq.desc()).limit(limit))).scalars())[::-1]
    first = rows[0].seq if rows else None
    last = rows[-1].seq if rows else None
    more_before = first is not None and (await db.execute(select(func.count()).select_from(base.where(RoomMessage.seq < first).subquery()))).scalar() > 0
    more_after = last is not None and last < room.last_seq
    if not rows and after is not None:
        more_after = False
    return {"messages": await core.messages_out(db, rows, user.id), "has_more_before": bool(more_before), "has_more_after": bool(more_after)}


class PlaceIn(BaseModel):
    """A place sent from P Maps: drawn as a card with a small map. It's only
    what the sender chose to send (a name, an address, a point); it gives
    nobody access to anything."""

    name: str = Field(min_length=1, max_length=120)
    address: str | None = Field(default=None, max_length=240)
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)


class VoiceIn(BaseModel):
    """A voice message: the recording (already uploaded as an attachment),
    how long the phone says it is, and the levels it measured (the waveform,
    until the server has read the audio itself)."""

    attachment_id: uuid.UUID
    duration_ms: int = Field(ge=0, le=4 * 3600 * 1000)
    peaks: list[float] = Field(default_factory=list, max_length=400)


class PollIn(BaseModel):
    question: str = Field(min_length=1, max_length=polls.MAX_QUESTION)
    options: list[str] = Field(min_length=polls.MIN_OPTIONS, max_length=polls.MAX_OPTIONS * 2)
    multiple: bool = False
    anonymous: bool = False
    closes_at: datetime | None = None


class MessageIn(BaseModel):
    body: str = Field(default="", max_length=core.MAX_BODY)
    reply_to_id: uuid.UUID | None = None
    attachment_ids: list[uuid.UUID] = Field(default_factory=list, max_length=service.MAX_ATTACHMENTS)
    client_id: str | None = Field(default=None, max_length=64)
    place: PlaceIn | None = None
    # A GIF from the GIF library (a reference; see ``media.clean_gif``).
    gif: GifIn | None = None
    voice: VoiceIn | None = None
    poll: PollIn | None = None


@router.post("/rooms/{room_id}/messages", status_code=201)
async def send(room_id: uuid.UUID, body: MessageIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    room, _sm = await core.load_room(db, room_id, user, lock=True, outside=True)
    # The same send again (its answer was lost on a bad connection and the
    # page retried): it's already here, so hand it back rather than post twice.
    if body.client_id:
        already = (
            await db.execute(
                select(RoomMessage)
                .where(
                    RoomMessage.room_id == room.id,
                    RoomMessage.author_id == user.id,
                    RoomMessage.created_at >= datetime.now(timezone.utc) - timedelta(days=2),
                    RoomMessage.meta["client_id"].astext == body.client_id[:64],
                )
                .order_by(RoomMessage.seq.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        if already is not None:
            return await core.message_out(db, already, user.id)
    poll = voice = gif = None
    if room.kind == core.OUTSIDE:
        await bridges.before_send(db, room, poll=body.poll is not None, gif=body.gif is not None, place=body.place is not None)
    if body.poll is not None:
        if not (await features.load(db)).polls:
            raise core.forbidden("Polls are turned off on this server")
        if room.kind == "voice":
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Polls go in a text room")
        poll = polls.make(body.poll.question, body.poll.options, multiple=body.poll.multiple, anonymous=body.poll.anonymous, closes_at=body.poll.closes_at)
    elif body.voice is not None:
        voice = await voices.prepare(db, room, user.id, body.voice.attachment_id, body.voice.duration_ms, body.voice.peaks)
    else:
        gif = await gif_for_message(db, body.gif)
    msg = await service.post_message(
        db,
        room,
        user,
        body.body,
        reply_to_id=body.reply_to_id,
        attachment_ids=body.attachment_ids,
        client_id=body.client_id,
        place=body.place.model_dump() if body.place else None,
        gif=gif,
        voice=voice,
        poll=poll,
    )
    return await _sent(db, room, user, msg)


async def _sent(db: AsyncSession, room: Room, user: User, msg: RoomMessage) -> dict:
    """A message just added: save it, tell everyone's open pages, send the
    pushes, and wake @promptly if it was asked."""
    me = user.id
    await db.commit()
    await db.refresh(msg)
    await db.refresh(room)
    out = await core.message_out(db, msg)
    await core.tell(db, room, {"type": "message", "message": out}, msg.seq)
    if room.space_id is None:
        # A new or re-opened conversation shows up in the others' lists.
        await groups.tell_room(db, room, [u for u in await core.member_ids(db, room) if u != me])
    elif reopened := getattr(msg, "reopened", None):
        # A group they had put away comes back (the page fetches its list).
        await core.publish(reopened, {"type": "space", "space_id": str(room.space_id)})
    if room.kind == core.OUTSIDE:
        # On its way to the other app. Nobody here is told, nothing looks at
        # its links, and @promptly is a word like any other.
        bridges.kick()
        await receipts.after_read(db, room, me, msg.seq)
        return out
    if voices.of(msg) is not None:
        # Its playback copy and its words; the push waits a moment for them.
        spawn(voices.after_send(msg.id), name=f"rooms-voice-{msg.id}")
    else:
        spawn(fan_out(msg.id), name=f"rooms-push-{msg.id}")
    # Writing in it is reading it: the others see you've seen theirs, and its
    # notification comes off your phone.
    await receipts.after_read(db, room, me, msg.seq)
    if media.wants_preview(msg):
        spawn(media.build_preview(msg.id), name=f"rooms-preview-{msg.id}")
    if "promptly" in (msg.mentions or []):
        from .promptly import answer

        spawn(answer(msg.id), name=f"rooms-promptly-{msg.id}")
    return out


async def reply_from_notification(db: AsyncSession, user: User, room_id: uuid.UUID, text: str) -> str:
    """"Reply" typed into a message's notification: sent as a normal message
    (which also marks the room read). Returns the room's name for the worker."""
    room, _sm = await core.load_room(db, room_id, user, lock=True, outside=True)
    name = (await names.label(db, user, room)).name
    msg = await service.post_message(db, room, user, text)
    await _sent(db, room, user, msg)
    return name


async def read_from_notification(db: AsyncSession, user: User, room_id: uuid.UUID, seq: int) -> None:
    """"Mark as read" on a message's notification: read up to that message,
    on every device (their open pages hear it)."""
    me = user.id
    room, _sm = await core.load_room(db, room_id, user, outside=True)
    rid = room.id
    st = await core.my_state(db, rid, me)
    upto = min(max(seq, 0), room.last_seq)
    if upto > st.last_read_seq:
        st.last_read_seq = upto
        await db.commit()
        await core.publish([me], {"type": "read", "room_id": str(rid), "seq": upto})
        await receipts.after_read(db, room, me, upto)


class MessagePatch(BaseModel):
    body: str | None = Field(default=None, min_length=1, max_length=core.MAX_BODY)
    pinned: bool | None = None


@router.patch("/messages/{message_id}")
async def edit_message(message_id: uuid.UUID, body: MessagePatch, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    msg, room, _sm = await core.load_message(db, message_id, user, outside=True)
    if msg.deleted_at is not None:
        raise core.not_found("Message")
    data = body.model_dump(exclude_unset=True)
    relink = False
    if data.get("body") is not None:
        if msg.author_id != user.id or msg.kind != "user":
            raise core.forbidden("You can only edit your own messages")
        if voices.of(msg) is not None or polls.of(msg) is not None:
            raise core.forbidden("A voice message or a poll can't be edited")
        text = data["body"].strip()
        if room.kind == core.OUTSIDE:
            if text and text != msg.body:
                await bridges.edit(db, room, msg, text)
        elif text != msg.body:
            msg.body = text
            if isinstance((msg.meta or {}).get("place"), dict):
                # A place card whose words you've now written yourself.
                msg.meta = {**msg.meta, "place": {**msg.meta["place"], "has_note": True}}
            if isinstance((msg.meta or {}).get("gif"), dict):
                msg.meta = {**msg.meta, "gif": {**msg.meta["gif"], "has_note": True}}
            relink = True
            msg.mentions = await core.parse_mentions(db, text, await core.member_ids(db, room))
            msg.edited_at = _now()
            from app.links.service import sync_text

            await sync_text(db, "room_msg", msg.id, text, user_id=user.id)
    if data.get("pinned") is not None:
        if msg.kind == "system":
            raise core.forbidden("That can't be pinned")
        msg.pinned_at = _now() if data["pinned"] else None
        msg.pinned_by = user.id if data["pinned"] else None
    await db.commit()
    out = await core.message_out(db, msg)
    await core.tell(db, room, {"type": "message_edit", "message": out}, msg.seq)
    if room.kind == core.OUTSIDE:
        bridges.kick()
    if relink:
        # The link may have changed: the preview follows it (or goes).
        spawn(media.build_preview(msg.id), name=f"rooms-preview-{msg.id}")
    return await core.message_out(db, msg, user.id) if "poll" in out else out


@router.delete("/messages/{message_id}", status_code=204)
async def delete_message(message_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    msg, room, sm = await core.load_message(db, message_id, user, outside=True)
    if msg.deleted_at is not None:
        return
    mine = msg.author_id == user.id
    # Whoever manages the group can remove anything in it, and anyone can remove a
    # Promptly answer to their own question.
    asked = msg.kind == "promptly" and (msg.meta or {}).get("asked_by") == str(user.id)
    if not (mine or asked or core.is_admin(sm)):
        raise core.forbidden("You can only delete your own messages")
    if room.kind == core.OUTSIDE:
        # Taken back over there as well, at once: there is no Undo for that.
        await bridges.unsend(db, room, msg)
        await db.commit()
        bridges.kick()
        await core.tell(db, room, {"type": "message_delete", "room_id": str(room.id), "id": str(msg.id)}, msg.seq)
        return
    # Gone for everyone now. What it said, its files and its reactions are
    # wiped a little later (``service.purge_deleted``), so Undo can put it
    # back exactly; nothing serves them in the meantime.
    msg.deleted_at = _now()
    await db.commit()
    await core.tell(db, room, {"type": "message_delete", "room_id": str(room.id), "id": str(msg.id)}, msg.seq)


@router.post("/messages/{message_id}/restore")
async def restore_message(message_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """Undo a delete: the message comes back as it was, for everyone. Only
    for a moment after deleting it, and only by someone who could delete it."""
    msg, room, sm = await core.load_message(db, message_id, user, outside=True)
    if msg.deleted_at is not None and room.kind == core.OUTSIDE:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="It has been taken back over there too, so it can't come back")
    if msg.deleted_at is not None:
        mine = msg.author_id == user.id
        asked = msg.kind == "promptly" and (msg.meta or {}).get("asked_by") == str(user.id)
        if not (mine or asked or core.is_admin(sm)):
            raise core.forbidden("You can only bring back your own messages")
        if _now() - msg.deleted_at > service.RESTORE_WINDOW:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="It's too late to bring that message back")
        msg.deleted_at = None
        await db.commit()
    out = await core.message_out(db, msg)
    await core.tell(db, room, {"type": "message_edit", "message": out}, msg.seq)
    return await core.message_out(db, msg, user.id) if "poll" in out else out


class ReactionIn(BaseModel):
    emoji: str = Field(min_length=1, max_length=32)


class RemindIn(BaseModel):
    # "hour": in an hour · "evening": 6 pm today · "tomorrow": 9 am tomorrow ·
    # "none": just add it to Tasks, no time.
    when: Literal["hour", "evening", "tomorrow", "none"] = "hour"


@router.post("/messages/{message_id}/remind", status_code=201)
async def remind_me(message_id: uuid.UUID, body: RemindIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """"Remind me" on a message: a task in your own Tasks that links back to
    the message. Only you see it; nobody in the room is told."""
    msg, room, _sm = await core.load_message(db, message_id, user, outside=True)
    if msg.deleted_at is not None:
        raise core.not_found("Message")
    author = (await names.one(db, user, msg.author_id)).full if msg.author_id else await bridges.name_of(db, msg)
    return await service.remind_me(db, user, room, msg, author, body.when)


@router.post("/messages/{message_id}/ask-again", status_code=202)
async def ask_again(message_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """@promptly couldn't answer your message: try once more."""
    msg, _room, _sm = await core.load_message(db, message_id, user)
    if msg.deleted_at is not None or msg.author_id != user.id or not (msg.meta or {}).get("unanswered"):
        raise core.not_found("Message")
    msg.meta = {k: v for k, v in msg.meta.items() if k != "unanswered"}
    await db.commit()
    from .promptly import answer

    spawn(answer(msg.id), name=f"rooms-promptly-{msg.id}")
    return await core.message_out(db, msg, user.id)


@router.put("/messages/{message_id}/reactions")
async def react(message_id: uuid.UUID, body: ReactionIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    msg, room, _sm = await core.load_message(db, message_id, user, outside=True)
    if msg.deleted_at is not None:
        raise core.not_found("Message")
    emoji = body.emoji.strip()
    await media.check_reaction(db, room, emoji)
    if await db.get(RoomReaction, (msg.id, user.id, emoji)) is None:
        kinds = (await db.execute(select(func.count(func.distinct(RoomReaction.emoji))).where(RoomReaction.message_id == msg.id))).scalar() or 0
        known = (await db.execute(select(RoomReaction).where(RoomReaction.message_id == msg.id, RoomReaction.emoji == emoji).limit(1))).first()
        if kinds >= 20 and known is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="That's enough different reactions")
        if room.kind == core.OUTSIDE:
            await bridges.react(db, room, msg, emoji)
        db.add(RoomReaction(message_id=msg.id, user_id=user.id, emoji=emoji))
        await db.commit()
        if room.kind == core.OUTSIDE:
            bridges.kick()
    return await _reaction_event(db, msg, room)


@router.delete("/messages/{message_id}/reactions")
async def unreact(message_id: uuid.UUID, emoji: str = Query(..., max_length=32), db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    msg, room, _sm = await core.load_message(db, message_id, user, outside=True)
    if room.kind == core.OUTSIDE and await db.get(RoomReaction, (msg.id, user.id, emoji.strip())) is not None:
        await bridges.unreact(db, room, msg, emoji.strip())
    await db.execute(delete(RoomReaction).where(RoomReaction.message_id == msg.id, RoomReaction.user_id == user.id, RoomReaction.emoji == emoji.strip()))
    await db.commit()
    if room.kind == core.OUTSIDE:
        bridges.kick()
    return await _reaction_event(db, msg, room)


async def _reaction_event(db: AsyncSession, msg: RoomMessage, room: Room) -> dict:
    reactions = await core.reactions_of(db, msg.id)
    await core.tell(db, room, {"type": "reaction", "room_id": str(room.id), "message_id": str(msg.id), "reactions": reactions}, msg.seq)
    return {"reactions": reactions}


@router.get("/rooms/{room_id}/pins")
async def pins(room_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> list[dict]:
    """What's kept for everyone in a chat, its topics' among them."""
    room, _sm = await core.load_room(db, room_id, user, outside=True)
    rows = (
        await db.execute(
            select(RoomMessage)
            .where(RoomMessage.room_id.in_(await core.group_room_ids(db, room)), RoomMessage.pinned_at.is_not(None), RoomMessage.deleted_at.is_(None), core.readable(user.id))
            .order_by(RoomMessage.pinned_at.desc())
            .limit(100)
        )
    ).scalars().all()
    return await core.messages_out(db, list(rows), user.id)


# ================================================================== polls


class VoteIn(BaseModel):
    # The answers you're ticking; none takes your vote back.
    options: list[str] = Field(default_factory=list, max_length=polls.MAX_OPTIONS)


async def _poll_event(db: AsyncSession, msg: RoomMessage, room: Room, user: User) -> dict:
    """Tell the room the new count (never whose vote it was, in an anonymous
    poll), and hand the caller the same with their own vote."""
    await core.tell(db, room, {"type": "poll", "room_id": str(room.id), "message_id": str(msg.id), "poll": await polls.state(db, msg)}, msg.seq)
    return {"poll": await polls.state(db, msg, user.id)}


@router.put("/messages/{message_id}/poll/vote")
async def poll_vote(message_id: uuid.UUID, body: VoteIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """Vote, change your vote, or take it back. One vote each, kept on the
    server; anyone in the room can."""
    msg, room, _sm = await core.load_message(db, message_id, user)
    # One vote at a time per poll, so two quick taps can't both count.
    msg = (await db.execute(select(RoomMessage).where(RoomMessage.id == msg.id).with_for_update().execution_options(populate_existing=True))).scalar_one()
    await polls.vote(db, msg, user.id, body.options)
    await db.commit()
    return await _poll_event(db, msg, room, user)


@router.post("/messages/{message_id}/poll/close")
async def poll_close(message_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """Close a poll now: whoever asked it, or whoever manages the group."""
    msg, room, sm = await core.load_message(db, message_id, user)
    if polls.of(msg) is None or msg.deleted_at is not None:
        raise core.not_found("Poll")
    if msg.author_id != user.id and not core.is_admin(sm):
        raise core.forbidden("Only the person who asked can close this poll")
    msg = (await db.execute(select(RoomMessage).where(RoomMessage.id == msg.id).with_for_update().execution_options(populate_existing=True))).scalar_one()
    if polls.close(msg):
        await db.commit()
        await core.tell(db, room, {"type": "message_edit", "message": await core.message_out(db, msg)}, msg.seq)
    return await core.message_out(db, msg, user.id)


class PlannedIn(BaseModel):
    event_id: uuid.UUID


@router.put("/messages/{message_id}/poll/planned")
async def poll_planned(message_id: uuid.UUID, body: PlannedIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """The poll became a plan ("Planned for Saturday"): an event you made and
    shared with this chat. That ends the voting."""
    from app.calendars.models import CalEvent, CalEventRoom

    msg, room, _sm = await core.load_message(db, message_id, user)
    ev = await db.get(CalEvent, body.event_id)
    shared = ev is not None and await db.scalar(select(CalEventRoom.event_id).where(CalEventRoom.event_id == ev.id, CalEventRoom.room_id == room.id))
    if polls.of(msg) is None or msg.deleted_at is not None or ev is None or not shared or ev.created_by != user.id:
        raise core.not_found("Poll")
    msg = (await db.execute(select(RoomMessage).where(RoomMessage.id == msg.id).with_for_update().execution_options(populate_existing=True))).scalar_one()
    if not (polls.of(msg) or {}).get("planned"):
        polls.close(msg)
        msg.meta = {**msg.meta, "poll": {**msg.meta["poll"], "planned": {"event_id": str(ev.id), "start": ev.start_at.date().isoformat() if ev.all_day else ev.start_at.isoformat(), "all_day": ev.all_day}}}
        await db.commit()
        await core.tell(db, room, {"type": "message_edit", "message": await core.message_out(db, msg)}, msg.seq)
    return await core.message_out(db, msg, user.id)


class ReadIn(BaseModel):
    seq: int = Field(ge=0)
    # The chat is open in front of the person. Only then does another app hear
    # that they've read it; "Mark as read" stays between them and us.
    opened: bool = False


@router.post("/rooms/{room_id}/read")
async def mark_read(room_id: uuid.UUID, body: ReadIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    room, _sm = await core.load_room(db, room_id, user, outside=True)
    st = await core.my_state(db, room.id, user.id)
    seq = min(body.seq, room.last_seq)
    if seq > st.last_read_seq:
        st.last_read_seq = seq
        await db.commit()
        await core.publish([user.id], {"type": "read", "room_id": str(room.id), "seq": seq})
        await receipts.after_read(db, room, user.id, seq)
    if body.opened and room.kind == core.OUTSIDE:
        spawn(bridges.opened(room.id, seq), name=f"bridge-read-{room.id}")
    return {"last_read_seq": st.last_read_seq}


@router.post("/rooms/{room_id}/delivered", status_code=204)
async def mark_delivered(room_id: uuid.UUID, body: ReadIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    """One of your open pages has the conversation's messages up to ``seq``
    (they arrived on its live feed): "Delivered" for whoever sent them."""
    room, _sm = await core.load_room(db, room_id, user, outside=True)
    await receipts.delivered(db, room, user.id, body.seq)


@router.post("/rooms/{room_id}/typing", status_code=204)
async def typing(room_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    room, _sm = await core.load_room(db, room_id, user, outside=True)
    if room.kind == core.OUTSIDE:
        await bridges.writing(db, room)
        return
    others = [u for u in await core.member_ids(db, room) if u != user.id]
    await core.publish(others, {"type": "typing", "room_id": str(room.id), "user_id": str(user.id)})


class PresenceIn(BaseModel):
    room_id: uuid.UUID | None = None
    # Which of your devices is saying so (a tab, the phone app): one going
    # away doesn't speak for the others.
    device: str | None = Field(default=None, max_length=64)


@router.post("/presence", status_code=204)
async def presence(body: PresenceIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    if body.room_id is not None:
        await core.load_room(db, body.room_id, user, outside=True)
    await core.set_presence(user.id, body.room_id, body.device)


# ================================================================== attachments


@router.post("/rooms/{room_id}/attachments", status_code=201)
async def upload(room_id: uuid.UUID, file: UploadFile = File(...), db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    room, _sm = await core.load_room(db, room_id, user, outside=True)
    att = await service.store_attachment(db, room, user, file)
    await db.commit()
    return core.attachment_out(att)


# ---- the Android app's camera (``camera.py``) ----


class CameraTicketIn(BaseModel):
    reply_to_id: uuid.UUID | None = None


@router.post("/rooms/{room_id}/camera-ticket", status_code=201)
async def camera_ticket(room_id: uuid.UUID, body: CameraTicketIn | None = None, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """A ticket the phone's Promptly app can send photos and videos to this
    conversation with, and nothing else."""
    room, _sm = await core.load_room(db, room_id, user, outside=True)
    if room.kind == "voice":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Photos go in a text room")
    reply = body.reply_to_id if body else None
    if reply is not None:
        there = await db.scalar(select(RoomMessage.id).where(RoomMessage.id == reply, RoomMessage.room_id == room.id, core.readable(user.id)))
        if there is None:
            reply = None
    ticket, exp = camera.mint(user.id, room.id, reply)
    policy = uploads.policy()
    return {
        "ticket": ticket,
        "expires_at": exp,
        "max_bytes": uploads.DIRECT_MAX_BYTES,
        # With resumable uploads on, the camera may send more than one request
        # carries (in pieces, to ``tus_endpoint``): room for a proper video.
        "big_max_bytes": camera.BIG_MAX_BYTES if policy["tus_endpoint"] else 0,
        "tus_endpoint": policy["tus_endpoint"],
        "title": await _camera_title(db, room, user),
    }


async def _camera_title(db: AsyncSession, room: Room, user: User) -> str:
    """Who it's going to, as this person sees the conversation."""
    try:
        return (await names.label(db, user, room)).name[:80]
    except Exception:  # noqa: BLE001 - a name for a button; never a reason to refuse
        return (room.name or "this conversation")[:80]


@router.post("/camera/send", status_code=201)
async def camera_send(
    file: UploadFile | None = File(default=None),
    attachment_id: uuid.UUID | None = Form(default=None),
    body: str = Form(default="", max_length=core.MAX_BODY),
    client_id: str = Form(min_length=8, max_length=64),
    ticket: str | None = Header(default=None, alias="X-Promptly-Camera-Ticket"),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """One photo or video from the app's camera, with its words, sent as a
    message. Signed in by the ticket alone; the same ``client_id`` again
    gets the message it already made. A video too big for one request was
    sent in pieces first (``tus_hooks``, with the same ticket) and is named
    here by ``attachment_id``."""
    claims = camera.read(ticket)
    if claims is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Open the camera from the conversation again.")
    user = await db.get(User, uuid.UUID(claims["sub"]))
    if user is None or user.disabled:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Open the camera from the conversation again.")
    room, _sm = await core.load_room(db, uuid.UUID(claims["room"]), user, lock=True, outside=True)
    already = (
        await db.execute(
            select(RoomMessage)
            .where(
                RoomMessage.room_id == room.id,
                RoomMessage.author_id == user.id,
                RoomMessage.created_at >= _now() - timedelta(days=2),
                RoomMessage.meta["client_id"].astext == client_id,
            )
            .order_by(RoomMessage.seq.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if already is not None:
        return await core.message_out(db, already, user.id)
    waiting: RoomAttachment | None = None
    if attachment_id is not None:
        waiting = (
            await db.execute(
                select(RoomAttachment).where(
                    RoomAttachment.id == attachment_id,
                    RoomAttachment.uploader_id == user.id,
                    RoomAttachment.room_id == room.id,
                    RoomAttachment.message_id.is_(None),
                )
            )
        ).scalar_one_or_none()
        if waiting is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="That upload isn't here any more. Send it again.")
    elif file is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Nothing to send")
    if not camera.is_media(waiting.mime if waiting is not None else file.content_type):
        raise HTTPException(status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, detail="The camera sends photos and videos only.")
    if not await camera.count_send(claims):
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail="That's a lot from one camera session. Open the camera from the conversation again.")
    try:
        att = waiting if waiting is not None else await service.store_attachment(db, room, user, file)
        reply = uuid.UUID(claims["reply"]) if claims.get("reply") else None
        if reply is not None and await db.scalar(select(RoomMessage.id).where(RoomMessage.id == reply, RoomMessage.room_id == room.id)) is None:
            reply = None  # the message it answered has gone: it's still worth sending
        msg = await service.post_message(db, room, user, body, reply_to_id=reply, attachment_ids=[att.id], client_id=client_id)
    except BaseException:
        await camera.uncount_send(claims)
        raise
    return await _sent(db, room, user, msg)


# ---- your own Rooms uploads (Files → Rooms uploads; ``uploads.py``) ----


@router.get("/uploads/policy")
async def uploads_policy(user: User = Depends(get_current_user)) -> dict:
    """How big a file can be here, and where the big ones go."""
    return uploads.policy()


@router.get("/uploads")
async def my_uploads(
    before: datetime | None = None,
    limit: int = Query(default=60, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    """The files you've sent in Rooms, newest first, and what they add up
    to. Only ever your own."""
    return await uploads.list_mine(db, user, before=before, limit=limit)


@router.get("/uploads/{att_id}")
async def my_upload(att_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """One of your own uploads (a big one that just finished arriving)."""
    return core.attachment_out(await uploads.mine(db, user, att_id))


@router.delete("/uploads/{att_id}", status_code=204)
async def remove_upload(att_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    """Remove one of your own files from Rooms: the bytes go and its
    message says "File removed"."""
    msg = await uploads.remove(db, user, att_id)
    if msg is not None:
        room = await db.get(Room, msg.room_id)
        if room is not None:
            await core.tell(db, room, {"type": "message_edit", "message": await core.message_out(db, msg)}, msg.seq)


_INLINE = ("image/", "video/", "audio/")


@router.get("/attachments/{att_id}")
async def get_attachment(att_id: uuid.UUID, exp: int, sig: str, thumb: int = 0, play: int = 0, db: AsyncSession = Depends(get_db)) -> FileResponse:
    """Signed (for ``<img src>``), no bearer: the signature is the credential.
    ``play=1``: a voice message's playback copy, when there is one."""
    if not core.verify_attachment_sig(att_id, exp, sig):
        raise core.not_found("File")
    att = await db.get(RoomAttachment, att_id)
    if att is None or att.removed_at is not None:
        raise core.not_found("File")
    if att.message_id is not None:
        # A deleted message's files are gone, even before they're wiped.
        owner = await db.get(RoomMessage, att.message_id)
        if owner is not None and owner.deleted_at is not None:
            raise core.not_found("File")
    want_thumb = bool(thumb) and att.has_thumb
    path = absolute_path(service.att_path(att, want_thumb))
    if not path.exists():
        raise core.not_found("File")
    mime = "image/webp" if want_thumb else att.mime
    if play and not want_thumb:
        copy = absolute_path(voices.play_path(att))
        if copy.exists():
            path, mime = copy, "audio/mp4"
    inline = (mime.startswith(_INLINE) and mime != "image/svg+xml") or mime == "application/pdf"
    headers = {
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self'; media-src 'self'",
        "Cache-Control": "private, max-age=3600",
    }
    return FileResponse(
        path,
        media_type=mime if inline else "application/octet-stream",
        filename=att.filename,
        content_disposition_type="inline" if inline else "attachment",
        headers=headers,
    )


# ================================================================== search


@router.get("/search")
async def search(q: str = Query(..., min_length=1, max_length=200), room_id: uuid.UUID | None = None, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> list[dict]:
    """Messages only (``/find`` in ``library.py`` finds the rest too)."""
    return (await library.find(q, room_id, db, user))["messages"]


# ================================================================== live


@router.get("/events")
async def events(request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> StreamingResponse:
    # The stream lives for minutes (hours, for a backgrounded phone), and the
    # request's session would hold a pooled DB connection the whole time —
    # enough open clients drained the pool and took the server down.
    await db.close()
    return StreamingResponse(
        _stream(user.id, request),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


async def _stream(user_id: uuid.UUID, request: Request) -> AsyncGenerator[str, None]:
    from app.redis_client import redis

    pubsub = redis.pubsub()
    ch = core.channel(user_id)
    try:
        await pubsub.subscribe(ch)
        yield ": connected\n\n"
        while True:
            if await request.is_disconnected():
                return
            message = await pubsub.get_message(ignore_subscribe_messages=True, timeout=20.0)
            if message is None:
                yield ": ping\n\n"
                continue
            data = message.get("data")
            if isinstance(data, bytes):
                data = data.decode("utf-8", errors="replace")
            if data:
                yield f"data: {data}\n\n"
    except asyncio.CancelledError:
        return
    finally:
        try:
            await pubsub.unsubscribe(ch)
            closer = getattr(pubsub, "aclose", None) or pubsub.close
            await closer()
        except Exception:  # noqa: BLE001
            pass


# Saved GIFs, custom emoji and link-preview pictures (``media_router.py``).
router.include_router(media_router)
# Groups, their people and topics; a chat's photos, files, search and sending
# on; where you are, shared with a chat.
router.include_router(groups.router)
router.include_router(library.router)
router.include_router(live.router)
# Other chat apps in this list (``app/bridges``).
from app.bridges.router import router as bridges_router  # noqa: E402

router.include_router(bridges_router)
