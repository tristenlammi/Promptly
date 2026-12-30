"""Pushes for new room messages. Push only — no inbox row (the app is its
own inbox). Per person: nothing for your own message or for the room
you're looking at; then what you want to hear from it (a topic's own bell,
else your setting for the chat, else "all"), where "mentions" means an @you, an
@everyone, or a reply to you. Each one is worded for the person who gets it,
with the names they know people by."""
from __future__ import annotations

import logging
import re
import uuid

from sqlalchemy import select

from app.database import SessionLocal

from . import bridges, core, names, polls, receipts
from . import voice as voices
from .models import Room, RoomAttachment, RoomMember, RoomMessage, RoomSpaceMember

logger = logging.getLogger("promptly.rooms.push")


def _plain(body: str) -> str:
    s = re.sub(r"```.*?```", "[code]", body or "", flags=re.S)
    s = re.sub(r"[*_`>#~]+", "", s)
    s = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s[:160] + ("…" if len(s) > 160 else "")


_SENT = {"photo": ("a photo", "photos"), "video": ("a video", "videos"), "media": ("a photo or video", "photos and videos"), "file": ("a file", "files")}


def said(msg: RoomMessage, mimes: list[str]) -> tuple[str, bool]:
    """A message in one line, and whether the words are ours ("sent a photo",
    which reads after a name) rather than the sender's own."""
    meta = msg.meta or {}
    what = core.what_is(msg, mimes)
    kind = what["type"] if what else None
    if kind == "poll" and (poll := polls.of(msg)):
        return f"asks: {_plain(str(poll['question']))}", True
    if kind == "voice" and (v := voices.of(msg)):
        words = _plain(str(v.get("transcript") or ""))
        return (f"said: {words}", True) if words else (f"sent a voice message, {voices.clock(int(v.get('duration_ms') or 0))}", True)
    if kind == "place" and not meta["place"].get("has_note"):
        return f"sent a place: {_plain(str(meta['place'].get('name') or ''))}", True
    if kind == "live":
        return "is sharing where they are", True
    if kind == "gif" and not meta["gif"].get("has_note"):
        return "sent a GIF", True
    if text := _plain(msg.body):
        return text, False
    if kind in _SENT and what:
        one, many = _SENT[kind]
        return f"sent {one if what['count'] == 1 else str(what['count']) + ' ' + many}", True
    return "", False


def wants(level: str, uid: str, msg: RoomMessage, reply_author: str | None) -> bool:
    if level == "none":
        return False
    if level == "mentions":
        ms = msg.mentions or []
        return uid in ms or "everyone" in ms or reply_author == uid
    return True


def _delivered(room_id: uuid.UUID, user_id: uuid.UUID, seq: int):  # noqa: ANN202
    async def done(outcome: dict[str, int]) -> None:
        if outcome.get("delivered", 0) > 0:
            await receipts.delivered_by_push(room_id, user_id, seq)

    return done


async def fan_out(message_id: uuid.UUID) -> int:
    """Send the pushes for one new message; returns how many people got one."""
    from app.auth.models import User
    from app.notifications.actions import LABELS, sign
    from app.notifications.dispatch import notify_user

    async with SessionLocal() as db:
        msg = await db.get(RoomMessage, message_id)
        if msg is None or msg.deleted_at is not None:
            return 0
        room = await db.get(Room, msg.room_id)
        if room is None:
            return 0
        outside = await bridges.sender(db, room, msg) if room.kind == core.OUTSIDE else None
        if room.kind == core.OUTSIDE and outside is None:
            return 0
        members = await core.readers(db, room, msg.seq)
        recipients = [u for u in members if u != msg.author_id]
        if not recipients:
            return 0
        looking = await core.viewing(recipients)
        overrides = {
            m.user_id: m
            for m in (await db.execute(select(RoomMember).where(RoomMember.room_id == room.id, RoomMember.user_id.in_(recipients)))).scalars()
        }
        space_levels: dict[uuid.UUID, RoomSpaceMember] = {}
        if room.space_id is not None:
            space_levels = {
                m.user_id: m
                for m in (await db.execute(select(RoomSpaceMember).where(RoomSpaceMember.space_id == room.space_id))).scalars()
            }
        reply_author = None
        if msg.reply_to_id:
            parent = await db.get(RoomMessage, msg.reply_to_id)
            reply_author = str(parent.author_id) if parent and parent.author_id else None
        author = await db.get(User, msg.author_id) if msg.author_id else None
        mimes = (await db.execute(select(RoomAttachment.mime).where(RoomAttachment.message_id == msg.id, RoomAttachment.removed_at.is_(None)))).scalars().all()
        text, ours = said(msg, list(mimes))
        # The service worker stacks a room's messages in one notification
        # (``line`` each), shows the sender's picture, and sets the app
        # icon's badge to ``app_badge``.
        icon = (author.avatar_url if author is not None else None) or "/item-icons/rooms-192.png"
        if outside is not None:
            icon = outside.picture or icon
        people = {u.id: u for u in (await db.execute(select(User).where(User.id.in_(recipients)))).scalars()}
        dm = receipts.shows_receipts(room)
        sent = 0
        for uid in recipients:
            if str(room.id) in looking.get(str(uid), ()):
                continue
            # Your level for the room, or "none" while it (or its space) is
            # muted for a while (``receipts.level``).
            level = receipts.level(overrides.get(uid), space_levels.get(uid))
            if not wants(level, str(uid), msg, reply_author):
                continue
            if outside is None and await core._own_mode(db, uid) != "show":
                continue  # Rooms' own chats, put to Quiet among other apps
            # The chat and the sender by the names this person knows them by.
            called = await names.label(db, uid, room)
            who = outside.name if outside is not None else "Promptly" if msg.kind == "promptly" else (await names.one(db, uid, msg.author_id)).full
            if room.space_id is None and not (outside is not None and outside.group):
                title, body = called.name, text[:1].upper() + text[1:] if ours else text
            else:
                title, body = called.name, f"{who} {text}" if ours else f"{who}: {text}"
            # Answer, or mark it read, without opening the app.
            to = people.get(uid)
            buttons = [] if to is None or to.disabled else [
                {"action": "room_reply", "title": LABELS["room_reply"], "token": sign(to, "room_reply", str(room.id)), "type": "text", "placeholder": "Message"},
                {"action": "room_read", "title": LABELS["room_read"], "token": sign(to, "room_read", f"{room.id}|{msg.seq}")},
            ]
            await notify_user(
                user_id=uid,
                category="room_message",
                title=title[:120],
                body=body[:300],
                url=f"/rooms/r/{room.id}",
                tag=f"room:{room.id}",
                actor_user_id=msg.author_id,
                inbox=False,
                extra={
                    "icon": icon,
                    "line": body[:200],
                    "stack": True,
                    "app_badge": await core.unread_total(db, uid),
                    "actions": buttons,
                    # Which message this is: a phone that was told the room
                    # is read up to here doesn't show it late.
                    "seq": msg.seq,
                },
                # A push service took it for one of their devices: "Delivered".
                done=_delivered(room.id, uid, msg.seq) if dm and outside is None else None,
            )
            sent += 1
        return sent
