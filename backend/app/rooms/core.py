"""Rooms' shared pieces: who can see what, turning rows into JSON, and
the live feed (one Redis channel per person, read over SSE).

Access: a group's chat and its topics are visible to the group's members (a
group is a ``RoomSpace``); a conversation of two to the people in its
``room_members``. Somebody added later sees what's said from then on
(``from_seq``): reading, searching, quoting and the live feed all go through
:func:`readable`, :func:`load_message` and :func:`tell`. Anything you can't
see is a 404, never a 403: that it exists isn't leaked."""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import re
import time
import uuid
from collections.abc import Iterable
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.config import get_settings

from .models import Room, RoomAttachment, RoomMember, RoomMessage, RoomReaction, RoomSpace, RoomSpaceMember

logger = logging.getLogger("promptly.rooms")

MAX_BODY = 8000
ATTACHMENT_TTL = 12 * 3600
ROLES = ("owner", "admin", "member")
NOTIFY = ("all", "mentions", "none")
# A chat from another app (``app/bridges``).
OUTSIDE = "bridge"
# A place in a group to talk, not to write (``app/calls/voice.py``).
VOICE = "voice"


async def _outside_on(db: AsyncSession) -> bool:
    from app.bridges.setup import on

    return await on(db)


async def _own_mode(db: AsyncSession, user_id: uuid.UUID) -> str:
    """Rooms' own chats among other apps: show, quiet or hide. Only means
    anything while the person has another app connected."""
    from app.bridges.modes import rooms_mode

    return await rooms_mode(db, user_id)


def not_found(what: str = "Room") -> HTTPException:
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"{what} not found")


def forbidden(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=detail)


# ------------------------------------------------------------------ access


async def space_member(db: AsyncSession, space_id: uuid.UUID, user_id: uuid.UUID) -> RoomSpaceMember | None:
    return await db.get(RoomSpaceMember, (space_id, user_id))


async def load_space(db: AsyncSession, space_id: uuid.UUID, user: User) -> tuple[RoomSpace, RoomSpaceMember]:
    space = await db.get(RoomSpace, space_id)
    me = await space_member(db, space_id, user.id) if space else None
    if space is None or me is None:
        raise not_found("Group")
    return space, me


def is_admin(m: RoomSpaceMember | None) -> bool:
    return m is not None and m.role in ("owner", "admin")


async def load_room(db: AsyncSession, room_id: uuid.UUID, user: User, *, lock: bool = False, outside: bool = False, voice: bool = False) -> tuple[Room, RoomSpaceMember | None]:
    """The room and, for a space room, your membership of its space.

    A chat from another app isn't there unless the caller says ``outside``:
    only Rooms' own pages do. Everything else that uses rooms (Calendar,
    calls, the AI's tools) can't reach one, without having to know of them.
    The same goes for a voice room (``voice``): people talk in it, nobody
    writes, so nothing that reads or sends messages finds one."""
    q = select(Room).where(Room.id == room_id)
    if lock:
        q = q.with_for_update()
    room = (await db.execute(q)).scalar_one_or_none()
    if room is None or room.archived_at is not None:
        raise not_found()
    if room.kind == OUTSIDE and not (outside and await _outside_on(db)):
        raise not_found()
    if room.kind == VOICE and not voice:
        raise not_found()
    if room.space_id is not None:
        sm = await space_member(db, room.space_id, user.id)
        if sm is None:
            raise not_found()
        return room, sm
    if await db.get(RoomMember, (room.id, user.id)) is None:
        raise not_found()
    return room, None


async def member_ids(db: AsyncSession, room: Room) -> list[uuid.UUID]:
    """Everyone who can see ``room``."""
    if room.space_id is not None:
        q = select(RoomSpaceMember.user_id).where(RoomSpaceMember.space_id == room.space_id)
    else:
        q = select(RoomMember.user_id).where(RoomMember.room_id == room.id)
    return list((await db.execute(q)).scalars().all())


def readable(user_id: uuid.UUID):  # noqa: ANN201
    """The SQL for "this message was said while they were in the chat"."""
    start = (
        select(RoomMember.from_seq)
        .where(RoomMember.room_id == RoomMessage.room_id, RoomMember.user_id == user_id)
        .correlate(RoomMessage)
        .scalar_subquery()
    )
    return RoomMessage.seq > func.coalesce(start, 0)


async def from_seq(db: AsyncSession, room_id: uuid.UUID, user_id: uuid.UUID) -> int:
    """Their first day in this chat: they see the messages after this one."""
    q = select(RoomMember.from_seq).where(RoomMember.room_id == room_id, RoomMember.user_id == user_id)
    return int(await db.scalar(q) or 0)


async def load_message(db: AsyncSession, message_id: uuid.UUID, user: User, *, outside: bool = False) -> tuple[RoomMessage, Room, RoomSpaceMember | None]:
    """A message this person can see, its chat, and their place in the group."""
    msg = await db.get(RoomMessage, message_id)
    if msg is None:
        raise not_found("Message")
    room, sm = await load_room(db, msg.room_id, user, outside=outside)
    if msg.seq <= await from_seq(db, room.id, user.id):
        raise not_found("Message")
    return msg, room, sm


async def readers(db: AsyncSession, room: Room, seq: int) -> list[uuid.UUID]:
    """Everyone who can see message ``seq`` of ``room``."""
    late = await _latecomers(db, room.id)
    return [u for u in await member_ids(db, room) if late.get(u, 0) < seq]


async def _latecomers(db: AsyncSession, room_id: uuid.UUID) -> dict[uuid.UUID, int]:
    q = select(RoomMember.user_id, RoomMember.from_seq).where(RoomMember.room_id == room_id, RoomMember.from_seq > 0)
    return {uid: start for uid, start in (await db.execute(q)).all()}


async def who_sees(db: AsyncSession, room: Room, seq: int) -> list[uuid.UUID]:
    """The people in a chat who can see its message ``seq``."""
    late = await _latecomers(db, room.id)
    return [u for u in await member_ids(db, room) if late.get(u, 0) < seq]


async def tell(db: AsyncSession, room: Room, event: dict, seq: int, *, only: Iterable[uuid.UUID] | None = None) -> None:
    """Send an event about message ``seq`` to the people who can see it. Who
    came after the message it quotes gets it without the quote."""
    late = await _latecomers(db, room.id)
    ids = list(only) if only is not None else await member_ids(db, room)
    quote = (event.get("message") or {}).get("reply_to")
    whole, cut = [], []
    for u in ids:
        start = late.get(u, 0)
        if start < seq:
            (cut if quote and start >= quote["seq"] else whole).append(u)
    await publish(whole, event)
    if cut:
        await publish(cut, {**event, "message": {**event["message"], "reply_to": None}})


async def group_room_ids(db: AsyncSession, room: Room) -> list[uuid.UUID]:
    """A chat and its topics (a topic or a conversation of two: itself). Voice
    rooms have no messages."""
    space = await db.get(RoomSpace, room.space_id) if room.space_id else None
    if space is None or space.main_room_id != room.id:
        return [room.id]
    return list((await db.execute(select(Room.id).where(Room.space_id == space.id, Room.archived_at.is_(None), Room.kind != VOICE))).scalars())


async def main_room_ids(db: AsyncSession, space_ids: Iterable[uuid.UUID]) -> set[uuid.UUID]:
    q = select(RoomSpace.main_room_id).where(RoomSpace.id.in_(list(space_ids)), RoomSpace.main_room_id.is_not(None))
    return set((await db.execute(q)).scalars())


async def space_member_ids(db: AsyncSession, space_id: uuid.UUID) -> list[uuid.UUID]:
    return list((await db.execute(select(RoomSpaceMember.user_id).where(RoomSpaceMember.space_id == space_id))).scalars().all())


async def my_state(db: AsyncSession, room_id: uuid.UUID, user_id: uuid.UUID) -> RoomMember:
    """Your read state / settings row in a room (made on first need)."""
    row = await db.get(RoomMember, (room_id, user_id))
    if row is None:
        row = RoomMember(room_id=room_id, user_id=user_id, last_read_seq=0)
        db.add(row)
        await db.flush()
    return row


async def visible_room_ids(db: AsyncSession, user_id: uuid.UUID, *, outside: bool = False) -> list[uuid.UUID]:
    """Your chats (a voice room isn't one). Those from other apps only for a
    caller that says so."""
    spaces = select(RoomSpaceMember.space_id).where(RoomSpaceMember.user_id == user_id)
    a = select(Room.id).where(Room.space_id.in_(spaces), Room.archived_at.is_(None), Room.kind != VOICE)
    b = select(Room.id).join(RoomMember, RoomMember.room_id == Room.id).where(Room.space_id.is_(None), Room.archived_at.is_(None), RoomMember.user_id == user_id)
    if not (outside and await _outside_on(db)):
        b = b.where(Room.kind != OUTSIDE)
    return list((await db.execute(a.union(b))).scalars().all())


# ------------------------------------------------------------------ people


def user_out(u: User) -> dict:
    from app.auth.avatars import effective_color

    return {"id": str(u.id), "username": u.username, "avatar_url": u.avatar_url, "color": effective_color(u)}


async def users_map(db: AsyncSession, ids: Iterable[uuid.UUID], viewer: User | None = None) -> dict[str, dict]:
    """People as JSON. With ``viewer``, each with what *they* call them
    (``name``, and a ``short`` one): then it's for that one person only."""
    ids = {i for i in ids if i is not None}
    if not ids:
        return {}
    rows = (await db.execute(select(User).where(User.id.in_(ids)))).scalars().all()
    out = {str(u.id): user_out(u) for u in rows}
    if viewer is not None:
        from . import names

        mine = await names.known(db, viewer)
        for u in rows:
            if u.id in mine:
                out[str(u.id)].update(name=mine[u.id].full, short=mine[u.id].short)
    return out


_MENTION = re.compile(r"(?<![\w@])@([A-Za-z0-9_][A-Za-z0-9_.\-]{0,63})")


def unmentioned(body: str) -> str:
    """The same words, calling nobody (a message sent on to another chat)."""
    return _MENTION.sub(lambda m: "@\u200b" + m.group(1), body or "")


async def parse_mentions(db: AsyncSession, body: str, members: list[uuid.UUID]) -> list[str]:
    """``@username`` of people who can see the room → their ids; plus
    ``everyone`` and ``promptly``."""
    names = {m.group(1).rstrip(".-").lower() for m in _MENTION.finditer(body or "")}
    if not names:
        return []
    out: list[str] = []
    if "everyone" in names or "here" in names:
        out.append("everyone")
    if "promptly" in names:
        out.append("promptly")
    if members:
        rows = (await db.execute(select(User.id, User.username).where(User.id.in_(members)))).all()
        out += [str(uid) for uid, uname in rows if uname.lower() in names]
    return out


# ------------------------------------------------------------------ attachments


def _sig(att_id: uuid.UUID | str, exp: int) -> str:
    msg = f"roomatt:{att_id}:{exp}".encode()
    return hmac.new(get_settings().SECRET_KEY.encode(), msg, hashlib.sha256).hexdigest()


def verify_attachment_sig(att_id: uuid.UUID, exp: int, sig: str) -> bool:
    return exp >= int(time.time()) and hmac.compare_digest(_sig(att_id, exp), sig or "")


def signed_exp() -> int:
    """Rounded expiry: the same URL for a while, so the browser can cache it."""
    return (int(time.time()) // 3600 + 1) * 3600 + ATTACHMENT_TTL


def sign(kind: str, obj_id: uuid.UUID | str, exp: int) -> str:
    """The signature on a Rooms media link (saved GIFs, emoji, link-preview
    pictures): ``<img src>`` can't send a bearer, so the link is the pass."""
    msg = f"{kind}:{obj_id}:{exp}".encode()
    return hmac.new(get_settings().SECRET_KEY.encode(), msg, hashlib.sha256).hexdigest()


def verify(kind: str, obj_id: uuid.UUID | str, exp: int, sig: str) -> bool:
    return exp >= int(time.time()) and hmac.compare_digest(sign(kind, obj_id, exp), sig or "")


def signed_url(kind: str, obj_id: uuid.UUID | str, path: str) -> str:
    exp = signed_exp()
    return f"{path}?exp={exp}&sig={sign(kind, obj_id, exp)}"


def attachment_out(a: RoomAttachment) -> dict:
    exp = signed_exp()
    base = f"/api/rooms/attachments/{a.id}?exp={exp}&sig={_sig(a.id, exp)}"
    return {
        "id": str(a.id),
        "filename": a.filename,
        "mime": a.mime,
        "size": a.size,
        "width": a.width,
        "height": a.height,
        "url": base,
        "thumb_url": f"{base}&thumb=1" if a.has_thumb else None,
        # A GIF or animated WebP: the chat plays ``url`` in place.
        "animated": bool(a.animated),
    }


# ------------------------------------------------------------------ messages


def _meta_out(m: RoomMessage, viewer_id: uuid.UUID | None = None) -> dict:
    """A message's ``meta`` as sent to pages: a link preview's picture gets
    its signed address (the file is served by this server, never the site).
    That @promptly couldn't answer is only for the person who asked it."""
    meta = m.meta or {}
    if "unanswered" in meta and (viewer_id is None or viewer_id != m.author_id):
        meta = {k: v for k, v in meta.items() if k != "unanswered"}
    p = meta.get("preview")
    if isinstance(p, dict) and p.get("image"):
        url = signed_url("roomprev", m.id, f"/api/rooms/previews/{m.id}/image")
        meta = {**meta, "preview": {**p, "image_url": f"{url}&v={p.get('v', 0)}"}}
    return meta


def author_of(m: RoomMessage) -> str | None:
    """Who said it, as pages know them: one of us, or somebody at another app."""
    who = m.author_id or m.outside_id
    return str(who) if who else None


def _snippet(m: RoomMessage) -> str:
    return "" if m.deleted_at else (m.body or "")[:200]


def what_is(m: RoomMessage, mimes: list[str]) -> dict | None:
    """What a message is besides its words, for a list, a quote and a
    notification: ``{"type": "photo", "count": 3}``. None: just words."""
    meta = m.meta or {}
    for key, kind in (("poll", "poll"), ("voice", "voice"), ("place", "place"), ("live", "live"), ("gif", "gif"), ("event_id", "plan"), ("share", "share"), ("call", "call")):
        if meta.get(key):
            return {"type": kind, "count": 1}
    if not mimes:
        return None
    photos = sum(1 for x in mimes if x.startswith("image/"))
    videos = sum(1 for x in mimes if x.startswith("video/"))
    kind = "photo" if photos == len(mimes) else "video" if videos == len(mimes) else "media" if photos + videos == len(mimes) else "file"
    return {"type": kind, "count": len(mimes)}


async def _what(db: AsyncSession, msgs: Iterable[RoomMessage]) -> dict[uuid.UUID, dict]:
    """:func:`what_is` for several, with a small picture when there is one."""
    msgs = [m for m in msgs if m.deleted_at is None]
    if not msgs:
        return {}
    files: dict[uuid.UUID, list[RoomAttachment]] = {}
    q = select(RoomAttachment).where(RoomAttachment.message_id.in_([m.id for m in msgs]), RoomAttachment.removed_at.is_(None)).order_by(RoomAttachment.created_at)
    for a in (await db.execute(q)).scalars():
        files.setdefault(a.message_id, []).append(a)  # type: ignore[arg-type]
    out = {}
    for m in msgs:
        atts = files.get(m.id, [])
        w = what_is(m, [a.mime for a in atts])
        if w is not None:
            first = next((a for a in atts if a.has_thumb), None)
            out[m.id] = {**w, "thumb_url": attachment_out(first)["thumb_url"] if first and w["type"] in ("photo", "video", "media") else None}
    return out


async def messages_out(db: AsyncSession, msgs: list[RoomMessage], viewer_id: uuid.UUID | None = None) -> list[dict]:
    """Messages with their reactions, attachments and quoted replies, and a
    poll's live count (with ``viewer_id``'s own vote, when one is given: a
    message sent out to a whole room is given none)."""
    if not msgs:
        return []
    ids = [m.id for m in msgs]
    from . import polls

    poll_states = await polls.states(db, msgs, viewer_id)
    reacts: dict[uuid.UUID, dict[str, list[str]]] = {}
    if any(m.outside_id or "app" in (m.meta or {}) for m in msgs):
        from app.bridges.models import BridgeReaction

        for b in (await db.execute(select(BridgeReaction).where(BridgeReaction.message_id.in_(ids)).order_by(BridgeReaction.created_at))).scalars():
            reacts.setdefault(b.message_id, {}).setdefault(b.emoji, []).append(str(b.person_id))
    for r in (await db.execute(select(RoomReaction).where(RoomReaction.message_id.in_(ids)).order_by(RoomReaction.created_at))).scalars():
        reacts.setdefault(r.message_id, {}).setdefault(r.emoji, []).append(str(r.user_id))
    atts: dict[uuid.UUID, list[dict]] = {}
    # Files their sender has since removed (Files → Rooms uploads): a name
    # to show as "File removed", nothing to open.
    gone: dict[uuid.UUID, list[dict]] = {}
    for a in (await db.execute(select(RoomAttachment).where(RoomAttachment.message_id.in_(ids)).order_by(RoomAttachment.created_at))).scalars():
        if a.removed_at is not None:
            gone.setdefault(a.message_id, []).append({"id": str(a.id), "filename": a.filename, "mime": a.mime})  # type: ignore[arg-type]
            continue
        atts.setdefault(a.message_id, []).append(attachment_out(a))  # type: ignore[arg-type]
    reply_ids = {m.reply_to_id for m in msgs if m.reply_to_id}
    replies = {}
    if reply_ids:
        replies = {r.id: r for r in (await db.execute(select(RoomMessage).where(RoomMessage.id.in_(reply_ids)))).scalars()}
    quoted_what = await _what(db, replies.values())
    # Quoting something from before the reader's first day here: left out.
    start: dict[uuid.UUID, int] = {}
    if replies and viewer_id is not None:
        q = select(RoomMember.room_id, RoomMember.from_seq).where(RoomMember.user_id == viewer_id, RoomMember.room_id.in_({m.room_id for m in msgs}))
        start = dict((await db.execute(q)).all())
    out = []
    for m in msgs:
        rt = replies.get(m.reply_to_id) if m.reply_to_id else None
        if rt is not None and rt.seq <= start.get(m.room_id, 0):
            rt = None
        deleted = m.deleted_at is not None
        out.append(
            {
                "id": str(m.id),
                "room_id": str(m.room_id),
                "seq": m.seq,
                "author_id": author_of(m),
                "kind": m.kind,
                "body": "" if deleted else m.body,
                "reply_to": (
                    {"id": str(rt.id), "seq": rt.seq, "author_id": author_of(rt), "kind": rt.kind, "body": _snippet(rt), "deleted": rt.deleted_at is not None, "what": quoted_what.get(rt.id)}
                    if rt
                    else None
                ),
                "mentions": m.mentions or [],
                "reactions": [] if deleted else [{"emoji": e, "user_ids": u} for e, u in reacts.get(m.id, {}).items()],
                "attachments": [] if deleted else atts.get(m.id, []),
                "removed_attachments": [] if deleted else gone.get(m.id, []),
                "pinned": m.pinned_at is not None and not deleted,
                "edited_at": m.edited_at.isoformat() if m.edited_at else None,
                "deleted": deleted,
                "created_at": m.created_at.isoformat() if m.created_at else None,
                "meta": {} if deleted else _meta_out(m, viewer_id),
            }
        )
        if m.id in poll_states:
            out[-1]["poll"] = poll_states[m.id]
    return out


async def message_out(db: AsyncSession, m: RoomMessage, viewer_id: uuid.UUID | None = None) -> dict:
    return (await messages_out(db, [m], viewer_id))[0]


async def reactions_of(db: AsyncSession, message_id: uuid.UUID) -> list[dict]:
    from app.bridges.models import BridgeReaction

    out: dict[str, list[str]] = {}
    for b in (await db.execute(select(BridgeReaction).where(BridgeReaction.message_id == message_id).order_by(BridgeReaction.created_at))).scalars():
        out.setdefault(b.emoji, []).append(str(b.person_id))
    for r in (await db.execute(select(RoomReaction).where(RoomReaction.message_id == message_id).order_by(RoomReaction.created_at))).scalars():
        out.setdefault(r.emoji, []).append(str(r.user_id))
    return [{"emoji": e, "user_ids": u} for e, u in out.items()]


# ------------------------------------------------------------------ rooms


async def rooms_out(db: AsyncSession, rooms: list[Room], user: User) -> list[dict]:
    """Chats as one person sees them: unread, mentions, their settings, the
    last message in a line, who has seen what, and (two people) who."""
    if not rooms:
        return []
    ids = [r.id for r in rooms]
    mine = {m.room_id: m for m in (await db.execute(select(RoomMember).where(RoomMember.room_id.in_(ids), RoomMember.user_id == user.id))).scalars()}
    # Mentions of you after your read point (not your own messages).
    mention_q = (
        select(RoomMessage.room_id, func.count())
        .outerjoin(RoomMember, (RoomMember.room_id == RoomMessage.room_id) & (RoomMember.user_id == user.id))
        .where(
            RoomMessage.room_id.in_(ids),
            RoomMessage.seq > func.coalesce(RoomMember.last_read_seq, 0),
            RoomMessage.deleted_at.is_(None),
            (RoomMessage.author_id.is_(None)) | (RoomMessage.author_id != user.id),
            RoomMessage.mentions.op("?|")(_mention_keys(user.id)),
        )
        .group_by(RoomMessage.room_id)
    )
    mentions = dict((await db.execute(mention_q)).all())
    dm_ids = [r.id for r in rooms if r.space_id is None]
    from . import receipts

    # Everybody's place in each chat: who's in a conversation of two, and how
    # far everyone has got (Delivered / Seen), for as long as it's a group you
    # could know the faces of.
    show_receipts = (await receipts.server(db))[0]
    space_ids = {r.space_id for r in rooms if r.space_id}
    in_group: dict[uuid.UUID, set[uuid.UUID]] = {}
    if space_ids:
        for sid, uid in (await db.execute(select(RoomSpaceMember.space_id, RoomSpaceMember.user_id).where(RoomSpaceMember.space_id.in_(space_ids)))).all():
            in_group.setdefault(sid, set()).add(uid)
    small = {r.id for r in rooms if r.space_id is None or len(in_group.get(r.space_id, ())) <= receipts.MOST_PEOPLE}
    members_of: dict[uuid.UUID, list[RoomMember]] = {}
    for m in (await db.execute(select(RoomMember).where(RoomMember.room_id.in_(small if show_receipts else dm_ids)).order_by(RoomMember.joined_at, RoomMember.user_id))).scalars():
        members_of.setdefault(m.room_id, []).append(m)
    last = (
        select(RoomMessage)
        .join(Room, (Room.id == RoomMessage.room_id) & (Room.last_seq == RoomMessage.seq))
        .where(RoomMessage.room_id.in_(ids), readable(user.id))
    )
    previews: dict[uuid.UUID, RoomMessage] = {m.room_id: m for m in (await db.execute(last)).scalars()}
    kinds = await _what(db, previews.values())
    # 1:1 conversations closed by a block (D7): who I blocked, and who
    # blocked me (that one only ever shows as "can't send").
    i_blocked: set[uuid.UUID] = set()
    blocked_me: set[uuid.UUID] = set()
    if any(r.kind == "dm" for r in rooms if r.space_id is None):
        from app.people.blocks import UserBlock

        for b in (await db.execute(select(UserBlock).where((UserBlock.blocker_id == user.id) | (UserBlock.blocked_id == user.id)))).scalars():
            if b.blocker_id == user.id:
                i_blocked.add(b.blocked_id)
            else:
                blocked_me.add(b.blocker_id)
    # Voice rooms (Calls): their settings ride along with the room.
    voice_ids = [r.id for r in rooms if r.kind == "voice"]
    voice_settings: dict = {}
    if voice_ids:
        from app.calls.voice import settings_map

        voice_settings = await settings_map(db, voice_ids)
    other_apps: dict[uuid.UUID, dict] = {}
    if any(r.kind == OUTSIDE for r in rooms):
        from app.bridges.out import chats_out

        other_apps = await chats_out(db, [r.id for r in rooms if r.kind == OUTSIDE], user)
    out = []
    for r in rooms:
        st = mine.get(r.id)
        read = st.last_read_seq if st else 0
        d: dict[str, Any] = {
            "id": str(r.id),
            "space_id": str(r.space_id) if r.space_id else None,
            "kind": r.kind,
            "name": r.name,
            "topic": r.topic,
            "position": r.position,
            "last_seq": r.last_seq,
            "last_message_at": r.last_message_at.isoformat() if r.last_message_at else None,
            "last_read_seq": read,
            "unread": max(0, r.last_seq - read),
            "mentions": int(mentions.get(r.id, 0)),
            "notify": st.notify if st else None,
            # Quiet until then (None: not muted for a while).
            "muted_until": receipts.iso(st.muted_until) if st else None,
            "hidden": st.hidden if st else False,
            "pinned_at": st.pinned_at.isoformat() if st and st.pinned_at else None,
            # Messages up to here were said before you came.
            "from_seq": st.from_seq if st else 0,
        }
        if r.kind == "voice":
            d["voice"] = voice_settings.get(r.id)
        members = members_of.get(r.id, [])
        if r.space_id is not None:
            # Rows of people who've left stay out of it.
            members = [m for m in members if m.user_id in in_group.get(r.space_id, ())]
        if show_receipts and r.id in small and r.kind != "voice":
            # How far the others have got: Delivered / Seen under your messages.
            d["receipts"] = receipts.receipts_out(members, user.id, in_group.get(r.space_id, ()) if r.space_id else ())
        if r.space_id is None:
            d["members"] = [str(m.user_id) for m in members]
            others = {m.user_id for m in members} - {user.id}
            d["blocked"] = bool(others & i_blocked)
            d["can_send"] = not (others & (i_blocked | blocked_me))
        if r.id in other_apps:
            # Its app, the people over there, what can go across.
            d.update(other_apps[r.id])
        p = previews.get(r.id)
        if p is not None:
            d["preview"] = {
                "seq": p.seq,
                "author_id": author_of(p),
                "kind": p.kind,
                "body": "" if p.deleted_at else (p.body or "")[:140],
                "deleted": p.deleted_at is not None,
                "what": kinds.get(p.id),
                "meta": {k: v for k, v in (p.meta or {}).items() if k in ("who", "call")} if not p.deleted_at else {},
                "created_at": p.created_at.isoformat() if p.created_at else None,
            }
        out.append(d)
    return out


def _mention_keys(user_id: uuid.UUID):  # noqa: ANN202
    """``ARRAY['<you>', 'everyone']`` for the jsonb ``?|`` operator."""
    from sqlalchemy import String, literal
    from sqlalchemy.dialects.postgresql import ARRAY

    return literal([str(user_id), "everyone"], ARRAY(String))


async def room_out(db: AsyncSession, room: Room, user: User) -> dict:
    return (await rooms_out(db, [room], user))[0]




# ------------------------------------------------------------------ live


def channel(user_id: uuid.UUID | str) -> str:
    return f"rooms:u:{user_id}"


async def publish(user_ids: Iterable[uuid.UUID | str], event: dict) -> None:
    """Best-effort: a dead Redis never fails a write."""
    from app.redis_client import redis

    data = json.dumps(event, default=str)
    for uid in set(str(u) for u in user_ids):
        try:
            await redis.publish(channel(uid), data)
        except Exception:  # noqa: BLE001
            logger.debug("rooms publish failed", exc_info=True)


# "Looking at a room" is per device (a browser tab, the phone app) and short:
# the page says so every 10 seconds while it's on screen, focused and being
# used, and each word lasts PRESENCE_S. So a phone that locks without getting
# to say "gone", or a tab left open on a desk, stops holding back that
# person's notifications within seconds, not a minute (or for ever).
PRESENCE_S = 25
# A page from before devices were named says it every 30 seconds.
PRESENCE_OLD_S = 60


def _presence_key(user_id: uuid.UUID | str) -> str:
    return f"rooms:looking:{user_id}"


async def set_presence(user_id: uuid.UUID, room_id: uuid.UUID | None, device: str | None = None) -> None:
    """This device is looking at ``room_id`` (None: at no room)."""
    from app.redis_client import redis

    field = re.sub(r"[^A-Za-z0-9_-]", "", device or "")[:40] or "-"
    try:
        key = _presence_key(user_id)
        if room_id is None:
            await redis.hdel(key, field)
        else:
            lasts = PRESENCE_S if field != "-" else PRESENCE_OLD_S
            await redis.hset(key, field, f"{room_id}|{int(time.time()) + lasts}")
            await redis.expire(key, PRESENCE_OLD_S)
    except Exception:  # noqa: BLE001
        logger.debug("rooms presence failed", exc_info=True)


async def viewing(user_ids: list[uuid.UUID]) -> dict[str, set[str]]:
    """The rooms each person is looking at right now, on any of their devices."""
    from app.redis_client import redis

    if not user_ids:
        return {}
    try:
        pipe = redis.pipeline()
        for u in user_ids:
            pipe.hgetall(_presence_key(u))
        found = await pipe.execute()
    except Exception:  # noqa: BLE001
        return {}
    now = time.time()
    out: dict[str, set[str]] = {}
    for u, devices in zip(user_ids, found):
        rooms = set()
        for value in (devices or {}).values():
            room, _, until = str(value).partition("|")
            if room and until.isdigit() and int(until) > now:
                rooms.add(room)
        if rooms:
            out[str(u)] = rooms
    return out


async def unread_rooms(db: AsyncSession, user_id: uuid.UUID, *, outside: bool = False) -> list[tuple[Room, str, int]]:
    """The chats with something new that this person wants to hear about:
    ``(room, their level for it, how many)``. Muted, hidden and put-away ones
    are left out. The one rule behind the badge and Today. Chats from other
    apps only for who asks for them (``outside``): what an AI may be told
    about never does."""
    from . import receipts

    levels = {
        sm.space_id: sm
        for sm in (await db.execute(select(RoomSpaceMember).where(RoomSpaceMember.user_id == user_id))).scalars()
    }
    states = {m.room_id: m for m in (await db.execute(select(RoomMember).where(RoomMember.user_id == user_id))).scalars()}
    q = select(Room).where(Room.space_id.in_(list(levels)) | (Room.space_id.is_(None) & Room.id.in_(list(states))), Room.archived_at.is_(None), Room.kind != VOICE)
    if not (outside and await _outside_on(db)):
        q = q.where(Room.kind != OUTSIDE)
    elif await _own_mode(db, user_id) != "show":
        # Rooms' own chats, put to Quiet or away among the other apps.
        q = q.where(Room.kind == OUTSIDE)
    out = []
    for r in (await db.execute(q)).scalars():
        st = states.get(r.id)
        level = receipts.level(st, levels.get(r.space_id) if r.space_id else None)
        unread = max(0, r.last_seq - (st.last_read_seq if st else 0))
        if unread and level != "none" and not (st and st.hidden):
            out.append((r, level, unread))
    return out


async def unread_total(db: AsyncSession, user_id: uuid.UUID) -> int:
    """The Rooms number: the app icon's badge (push ``app_badge``), the
    sidebar's Rooms badge and the Rooms tab title all show this one count.

    It is exactly ``totals(b).total`` in ``frontend/src/rooms/cache.ts``:
    a chat or topic you hear everything from counts its unread messages, one
    set to mentions counts only its unread mentions of you, muted and hidden
    ones count nothing. Keep the two in step."""
    total = 0
    mentions_only: list[uuid.UUID] = []
    for r, level, unread in await unread_rooms(db, user_id, outside=True):
        if r.space_id is not None and level == "mentions":
            mentions_only.append(r.id)
            continue
        total += unread
    if mentions_only:
        # Unread mentions of you (not your own messages), as rooms_out counts them.
        mq = (
            select(func.count())
            .select_from(RoomMessage)
            .outerjoin(RoomMember, (RoomMember.room_id == RoomMessage.room_id) & (RoomMember.user_id == user_id))
            .where(
                RoomMessage.room_id.in_(mentions_only),
                RoomMessage.seq > func.coalesce(RoomMember.last_read_seq, 0),
                RoomMessage.deleted_at.is_(None),
                (RoomMessage.author_id.is_(None)) | (RoomMessage.author_id != user_id),
                RoomMessage.mentions.op("?|")(_mention_keys(user_id)),
            )
        )
        total += int(await db.scalar(mq) or 0)
    return total
