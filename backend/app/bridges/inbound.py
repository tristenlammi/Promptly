"""What a bridge tells us, written down as chats and messages in Rooms.

Three things hold for all of it:

* a chat belongs to the one person whose account it came with; whoever else is
  on this server never hears of it;
* the same thing twice is one thing: by the bridge's id for it, and, after the
  bridge itself forgot, by who said what when;
* it only writes down. Nothing here sends anything back over there."""
from __future__ import annotations

import asyncio
import logging
import re
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, exists, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.background import spawn
from app.rooms import core, receipts
from app.rooms import voice as voices
from app.rooms.models import Room, RoomAttachment, RoomMember, RoomMessage, RoomReaction

from . import ids, media, modes, outbound
from .kinds import KINDS
from .models import BridgeAccount, BridgeChat, BridgeEvent, BridgeMedia, BridgeMember, BridgePerson, BridgeReaction
from .out import PARTLY, person_out

logger = logging.getLogger("promptly.bridges.inbound")

#: A chat's first message has this number: older ones are counted down from it.
START = 1_000_000
MAX_TEXT = 20_000
#: The same words by the same person at the same moment, this much later: the
#: bridge started again and tells it again.
AGAIN = timedelta(seconds=5)
#: While an account is new, what comes in is history, not news.
SETTLING = timedelta(minutes=10)
#: Older than this it is history too.
NEWS = timedelta(hours=12)


class Refused(Exception):
    """Not something this bridge may do. It takes that as final, and tells the
    same again only when something more happens in the chat."""


def at(ts: Any) -> datetime:
    try:
        when = datetime.fromtimestamp(int(ts) / 1000, UTC)
    except (TypeError, ValueError, OSError, OverflowError):
        return datetime.now(UTC)
    now = datetime.now(UTC)
    return min(when, now) if when.year > 1971 else now


# ------------------------------------------------------------------ people


async def person(db: AsyncSession, app: str, handle: str) -> BridgePerson:
    """Somebody over there, made on first sight (two calls at once: one row)."""
    q = select(BridgePerson).where(BridgePerson.app == app, BridgePerson.handle == handle)
    p = (await db.execute(q)).scalar_one_or_none()
    if p is None:
        remote = handle.removeprefix(f"@{app}_").partition(":")[0]
        await db.execute(insert(BridgePerson).values(id=uuid.uuid4(), app=app, handle=handle, remote_id=remote[:200]).on_conflict_do_nothing())
        p = (await db.execute(q)).scalar_one()
    return p


async def profile(db: AsyncSession, app: str, handle: str, changes: dict[str, Any]) -> None:
    """A name, a picture, how else they're known."""
    p = await person(db, app, handle)
    before = (p.name, p.avatar)
    if "displayname" in changes:
        p.name = " ".join(str(changes["displayname"] or "").split())[:200]
    if "avatar_url" in changes and str(changes["avatar_url"] or "") != p.avatar_mxc:
        url = str(changes["avatar_url"] or "")
        p.avatar = await media.face(db, await media.find(db, app, url), p.avatar)
        p.avatar_mxc = url[:255]
    more = {k: v for k, v in changes.items() if k not in ("displayname", "avatar_url")}
    if more:
        p.extra = {**(p.extra or {}), **more}
        if isinstance(who := more.get("com.beeper.bridge.identifiers"), list):
            p.idents = [str(x)[:200] for x in who[:20]]
        if remote := more.get("com.beeper.bridge.remote_id"):
            p.remote_id = str(remote)[:200]
    await db.commit()
    if before != (p.name, p.avatar):
        owners = (await db.execute(select(BridgeChat.user_id).join(BridgeMember, BridgeMember.room_id == BridgeChat.room_id).where(BridgeMember.person_id == p.id).distinct())).scalars().all()
        await tell(db, owners, {"type": "outside_person", "person": person_out(p)})


async def tell(db: AsyncSession, users: Any, event: dict) -> None:
    """To the owners' open pages, unless the admin has it off."""
    if users and await core._outside_on(db):
        await core.publish(users, event)


# ------------------------------------------------------------------ chats


async def chat_of(db: AsyncSession, app: str, handle: str, *, lock: bool = False) -> tuple[BridgeChat, Room]:
    rid = ids.room_of(handle)
    if rid is None:
        raise Refused("No such room")
    q = select(Room).where(Room.id == rid, Room.kind == core.OUTSIDE)
    if lock:
        # One at a time per chat: that is what keeps the order and the numbers.
        q = q.with_for_update()
    room = (await db.execute(q.execution_options(populate_existing=True))).scalar_one_or_none()
    chat = await db.get(BridgeChat, rid) if room is not None else None
    if room is None or chat is None or chat.app != app:
        raise Refused("No such room")
    return chat, room


async def account_for(db: AsyncSession, user_id: uuid.UUID, app: str, *, remote_id: str = "") -> BridgeAccount:
    acc = await modes.account(db, user_id, app)
    if acc is None:
        await db.execute(insert(BridgeAccount).values(id=uuid.uuid4(), user_id=user_id, app=app, remote_id=remote_id[:200]).on_conflict_do_nothing())
        acc = await modes.account(db, user_id, app)
    assert acc is not None
    return acc


async def create_chat(db: AsyncSession, app: str, body: dict[str, Any]) -> str:
    invited = [str(u) for u in [*(body.get("com.beeper.initial_members") or []), *(body.get("invite") or [])]]
    owner_id = next((u for h in invited if (u := ids.user_of(h))), None)
    owner = await db.get(User, owner_id) if owner_id else None
    if (body.get("creation_content") or {}).get("type") == "m.space":
        raise Refused("Folders of chats aren't kept here")
    if owner is None or owner.disabled:
        raise Refused("A chat needs somebody of ours in it")
    state: dict[str, dict[str, Any]] = {}
    for e in body.get("initial_state") or []:
        state.setdefault(str(e.get("type")), {})[str(e.get("state_key") or "")] = e.get("content") or {}
    info = next(iter((state.get("m.bridge") or {}).values()), {})
    channel = info.get("channel") or {}
    key = str(body.get("com.beeper.local_room_id") or channel.get("id") or uuid.uuid4())[:255]
    chat = (await db.execute(select(BridgeChat).where(BridgeChat.user_id == owner.id, BridgeChat.app == app, BridgeChat.key == key))).scalar_one_or_none()
    if KINDS[app].kept_out(info):
        # A stranger's request, Marketplace: before anything of it is here. The
        # bridge asks again when more happens in it, so one they accept over
        # there becomes a chat like any other by itself.
        if chat is not None and (room := await db.get(Room, chat.room_id)) is not None:
            await _put_state(db, app, chat, room, "m.bridge", next(iter(state["m.bridge"])), info)
            await db.commit()
            await tell_chat(db, room)
        raise Refused("That one stays over there")
    acc = await account_for(db, owner.id, app, remote_id=str(channel.get("fi.mau.receiver") or ""))
    if chat is None:
        room = Room(space_id=None, kind=core.OUTSIDE, name="", created_by=owner.id, last_seq=START)
        db.add(room)
        await db.flush()
        chat = BridgeChat(room_id=room.id, user_id=owner.id, app=app, key=key, first_seq=START + 1, is_group=not body.get("is_direct"), can={}, state={})
        db.add(chat)
        db.add(RoomMember(room_id=room.id, user_id=owner.id, last_read_seq=START, delivered_seq=START))
        await db.flush()
    else:
        # The bridge started over: the same chat, with everything in it.
        room = await db.get(Room, chat.room_id)
        assert room is not None
        room.archived_at, chat.kept_out = None, ""
        chat.state = {**(chat.state or {}), "_again": {"on": True}}
        chat.is_group = not body.get("is_direct")
        chat.no_older = False
    for handle in dict.fromkeys(invited):
        if handle.startswith(f"@{app}_"):
            await _joins(db, chat, handle)
    if body.get("power_level_content_override"):
        state["m.room.power_levels"] = {"": body["power_level_content_override"]}
    if body.get("name"):
        state["m.room.name"] = {"": {"name": body["name"]}}
    for kind, by_key in state.items():
        for k, content in by_key.items():
            await _put_state(db, app, chat, room, kind, k, content)
    if not chat.is_group and chat.person_id and room.name and not (p := await db.get_one(BridgePerson, chat.person_id)).name:
        # Known from a request that was accepted later: their name was told
        # once, long before, and is gone from here since.
        p.name = room.name
    st = await core.my_state(db, room.id, owner.id)
    modes.put(st, chat, acc.mode)
    await db.commit()
    await tell_chat(db, room)
    return ids.room_handle(room.id)


async def _joins(db: AsyncSession, chat: BridgeChat, handle: str) -> None:
    p = await person(db, chat.app, handle)
    await db.execute(insert(BridgeMember).values(room_id=chat.room_id, person_id=p.id).on_conflict_do_nothing())
    if not chat.is_group and chat.person_id is None:
        chat.person_id = p.id


async def tell_chat(db: AsyncSession, room: Room) -> None:
    """The chat as its owner sees it, to their open pages."""
    chat = await db.get(BridgeChat, room.id)
    owner = await db.get(User, chat.user_id) if chat else None
    if owner is None:
        return
    await db.refresh(room)
    if room.archived_at is not None:
        await tell(db, [owner.id], {"type": "outside_gone", "room_ids": [str(room.id)]})
    else:
        await tell(db, [owner.id], {"type": "room", "room": await core.room_out(db, room, owner)})


async def put_state(db: AsyncSession, app: str, handle: str, kind: str, key: str, content: dict[str, Any]) -> None:
    chat, room = await chat_of(db, app, handle, lock=True)
    seen = await _put_state(db, app, chat, room, kind, key, content)
    await db.commit()
    if seen:
        await tell_chat(db, room)


async def _put_state(db: AsyncSession, app: str, chat: BridgeChat, room: Room, kind: str, key: str, content: dict[str, Any]) -> bool:
    """True when it changes what the person sees."""
    if kind == "m.room.member":
        if not key.startswith(f"@{app}_"):
            return False
        if content.get("membership") in ("join", "invite"):
            await _joins(db, chat, key)
        else:
            p = await person(db, app, key)
            await db.execute(delete(BridgeMember).where(BridgeMember.room_id == chat.room_id, BridgeMember.person_id == p.id))
        return True
    if (chat.state.get(kind) or {}).get(key) == content:
        return False
    chat.state = {**chat.state, kind: {**(chat.state.get(kind) or {}), key: content}}
    if kind == "m.room.name":
        room.name = " ".join(str(content.get("name") or "").split())[:80]
        return True
    if kind == "m.room.avatar":
        url = str(content.get("url") or "")
        if chat.is_group and url != chat.avatar_mxc:
            chat.avatar = await media.face(db, await media.find(db, app, url), chat.avatar)
        chat.avatar_mxc = url[:255]
        return True
    if kind == "com.beeper.room_features":
        chat.can = content
        return True
    if kind == "m.bridge":
        why = KINDS[app].kept_out(content)[:8]
        if why and not chat.kept_out:
            # Out of the list and everything else, here only. What was said in
            # it goes too, unless they wrote in it (``tidy``).
            room.archived_at = datetime.now(UTC)
        elif chat.kept_out and not why:
            room.archived_at = None
        chat.kept_out = why
        return True
    return False


async def close_chat(db: AsyncSession, app: str, handle: str) -> None:
    """It was deleted over there: out of the list. ``tidy`` wipes it later."""
    chat, room = await chat_of(db, app, handle, lock=True)
    acc = await modes.account(db, chat.user_id, app)
    if acc is None or acc.state == "off":
        return  # signing out: what is here is the person's to keep or not
    room.archived_at, chat.kept_out = datetime.now(UTC), ""
    await db.commit()
    await tell(db, [chat.user_id], {"type": "outside_gone", "room_ids": [str(room.id)]})


async def muted(db: AsyncSession, app: str, handle: str, who: str, on: bool) -> None:
    """They muted a chat over there: it stays where it is in the list, and
    says nothing, until they choose something else for it here."""
    chat, room = await chat_of(db, app, handle, lock=True)
    if not _who(app, chat, who) or chat.muted == on:
        return
    chat.muted = on
    await db.flush()
    await modes.apply(db, chat.user_id, app, chat.room_id)
    await db.commit()
    await tell_chat(db, room)


async def _stays_out(db: AsyncSession, chat: BridgeChat, contents: list[dict[str, Any]]) -> None:
    """Something said in a chat that isn't theirs: not taken in. Refused, so
    the bridge knows it didn't arrive and can bring it once it is one."""
    if not chat.kept_out:
        return
    for c in contents:
        await media.drop(db, chat.app, str(c.get("url") or ""))
    await db.commit()
    raise Refused("That one stays over there")


async def tidy(db: AsyncSession) -> int:
    """Chats that turned out not to be theirs: what was said in them, and its
    files, go from here. Not where they wrote themselves: that is only hidden."""
    from app.rooms.service import remove_room_files

    q = select(BridgeChat, Room).join(Room, Room.id == BridgeChat.room_id).where(
        BridgeChat.kept_out != "",
        exists().where(RoomMessage.room_id == BridgeChat.room_id),
        ~exists().where(RoomMessage.room_id == BridgeChat.room_id, RoomMessage.author_id.is_not(None)),
    ).limit(100)
    gone = []
    for chat, room in (await db.execute(q)).all():
        await db.execute(delete(BridgeEvent).where(BridgeEvent.room_id == chat.room_id))
        await db.execute(delete(RoomMessage).where(RoomMessage.room_id == chat.room_id))
        chat.first_seq, chat.no_older = START + 1, False
        room.last_seq, room.last_message_at = START, None
        st = await core.my_state(db, room.id, chat.user_id)
        st.last_read_seq = st.delivered_seq = START
        gone.append(room.id)
    if gone:
        await db.commit()
    for rid in gone:
        remove_room_files(rid)
    return len(gone)


# ------------------------------------------------------------------ messages


class Said:
    """What one event did, for telling the open pages after the commit."""

    def __init__(self) -> None:
        self.new: list[RoomMessage] = []
        self.changed: dict[uuid.UUID, RoomMessage] = {}
        self.reacted: dict[uuid.UUID, RoomMessage] = {}
        self.gone: list[RoomMessage] = []
        self.voices: list[RoomMessage] = []


def _who(app: str, chat: BridgeChat, sender: str) -> bool:
    """Is it the owner themselves (writing in the other app)?"""
    mine = ids.user_of(sender)
    if mine is not None:
        if mine != chat.user_id:
            raise Refused("Not their chat")
        return True
    if not sender.startswith(f"@{app}"):
        raise Refused("Nobody in this chat")
    return False


async def known(db: AsyncSession, event_id: str) -> BridgeEvent | None:
    return await db.get(BridgeEvent, event_id)


async def send(db: AsyncSession, app: str, handle: str, sender: str, kind: str, event_id: str, ts: Any, content: dict[str, Any]) -> str:
    """One event in a chat, as it happens. Returns the id it goes by here."""
    chat, room = await chat_of(db, app, handle, lock=True)
    await _stays_out(db, chat, [content])
    if (have := await known(db, event_id)) is not None:
        return have.event_id
    said = Said()
    same = await _take(db, chat, room, sender, kind, event_id, at(ts), content, said)
    await db.commit()
    await after(db, chat, room, said, news=True)
    return same or event_id


async def _take(db: AsyncSession, chat: BridgeChat, room: Room, sender: str, kind: str, event_id: str, when: datetime, content: dict[str, Any], said: Said, *, seq: int | None = None) -> str | None:
    """Write one event down. An id back: it was here already, under that one."""
    mine = _who(chat.app, chat, sender)
    rel = content.get("m.relates_to") or {}
    if kind == "m.reaction":
        await _react(db, chat, sender, mine, event_id, rel, said)
        return None
    if kind not in ("m.room.message", "m.sticker"):
        # Votes, notes for insiders: remembered, so they aren't asked again.
        db.add(BridgeEvent(event_id=event_id, room_id=chat.room_id, kind="other"))
        return None
    if rel.get("rel_type") == "m.replace":
        await _edit(db, chat, mine, sender, event_id, str(rel.get("event_id") or ""), when, content, said)
        return None
    return await _message(db, chat, room, sender, mine, kind, event_id, when, content, said, seq)


def _text(content: dict[str, Any]) -> str:
    body = str(content.get("body") or "")
    if content.get("msgtype") == "m.emote":
        body = f"*{body}*"
    return body.replace("\x00", "").strip()[:MAX_TEXT]


def _has_file(kind: str, content: dict[str, Any]) -> bool:
    return kind == "m.sticker" or content.get("msgtype") in ("m.image", "m.video", "m.audio", "m.file")


_GEO = re.compile(r"^geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)")


def _cant(app: str) -> str:
    """In the place of something that couldn't be brought over."""
    return f"Sent something Promptly can't show. Open it in {KINDS[app].name}."


async def _parts(db: AsyncSession, chat: BridgeChat, kind: str, content: dict[str, Any]) -> tuple[bool, str, str, BridgeMedia | None]:
    """Is there a file with it, the words, the file's name and the file."""
    if not _has_file(kind, content):
        return False, _text(content), "", None
    body, name = _text(content), str(content.get("filename") or "")
    # A file's "body" is its name, unless there's a name beside it.
    return True, (body if name and name != body else ""), name or str(content.get("body") or ""), await media.find(db, chat.app, str(content.get("url") or ""))


async def _fill(db: AsyncSession, chat: BridgeChat, kind: str, content: dict[str, Any], body: str, name: str, row: BridgeMedia | None) -> tuple[str, RoomAttachment | None, dict[str, Any]]:
    """What a message is made of here."""
    filed = _has_file(kind, content)
    att: RoomAttachment | None = None
    meta: dict[str, Any] = {"app": chat.app}
    if row is not None:
        info = content.get("info") or {}
        att = await media.attach(db, row, chat.room_id, filename=name, mime=str(info.get("mimetype") or ""))
        att.width = att.width or _int(info.get("w"))
        att.height = att.height or _int(info.get("h"))
        if kind == "m.sticker":
            meta["sticker"] = True
        elif "org.matrix.msc3245.voice" in content or (content.get("msgtype") == "m.audio" and "org.matrix.msc1767.audio" in content):
            sound = content.get("org.matrix.msc1767.audio") or {}
            wave = [min(1.0, max(0.0, float(x) / 1024)) for x in (sound.get("waveform") or []) if isinstance(x, (int, float))]
            ms = _int(info.get("duration")) or _int(sound.get("duration")) or 0
            meta["voice"] = {"att": str(att.id), "duration_ms": ms, "peaks": voices._shrink(wave), "play": False, "state": "off"}
            body = voices.body_for(ms)
    elif filed:
        body = "\n".join(x for x in (body, _cant(chat.app)) if x)
        meta["lost"] = True
    elif (words := KINDS[chat.app].instead(content)) is not None:
        body = words or _cant(chat.app)
        if not words:
            meta["lost"] = True
    elif content.get("msgtype") == "m.location" and (g := _GEO.match(str(content.get("geo_uri") or ""))):
        meta["place"] = {"name": body[:120] or "A place", "address": None, "lat": round(float(g[1]), 6), "lon": round(float(g[2]), 6), "has_note": False}
    if not body and att is None:
        body = _cant(chat.app)
        meta["lost"] = True
    return body, att, meta


async def _message(db: AsyncSession, chat: BridgeChat, room: Room, sender: str, mine: bool, kind: str, event_id: str, when: datetime, content: dict[str, Any], said: Said, seq: int | None) -> str | None:
    bot = not mine and not sender.startswith(f"@{chat.app}_")
    p = None if mine or bot else await person(db, chat.app, sender)
    filed, body, name, row = await _parts(db, chat, kind, content)
    info = content.get("info") or {}
    # Who said what when: the same again under another id.
    print_ = ids.digest(sender, int(when.timestamp() * 1000), kind, content.get("msgtype"), body, row.sha if row else "")
    twin = (await db.execute(select(BridgeEvent).where(BridgeEvent.room_id == chat.room_id, BridgeEvent.print == print_).limit(1))).scalar_one_or_none()
    if twin is not None and (not filed or datetime.now(UTC) - twin.created_at > AGAIN):
        return twin.event_id
    if mine and (sent := await outbound.came_back(db, chat, body, (str(info.get("mimetype") or "") or (row.mime if row else "") or "application/octet-stream") if filed else None, when)) is not None:
        # Ours, of which we never heard whether it arrived. It did.
        db.add(BridgeEvent(event_id=event_id, room_id=chat.room_id, kind="message", message_id=sent.id, print=print_))
        said.changed[sent.id] = sent
        return None
    if mine and "_again" in (chat.state or {}) and (sent := await _ours(db, chat, body, filed, when)) is not None:
        db.add(BridgeEvent(event_id=event_id, room_id=chat.room_id, kind="message", message_id=sent.id, print=print_))
        return None

    body, att, meta = await _fill(db, chat, kind, content, body, name, row)

    # Several photos sent as one arrive one by one, with the same time: they
    # are one message here.
    last = await _album(db, chat, room, mine, p, when) if att is not None and not body and "voice" not in meta and "sticker" not in meta and seq is None else None
    if last is not None:
        att.message_id = last.id
        db.add(BridgeEvent(event_id=event_id, room_id=chat.room_id, kind="message", message_id=last.id, attachment_id=att.id, print=print_))
        if last not in said.new:
            said.changed[last.id] = last
        return None

    reply = await known(db, str((rel := content.get("m.relates_to") or {}).get("m.in_reply_to", {}).get("event_id") or (rel.get("event_id") if rel.get("rel_type") == "m.thread" else "")))
    you = ids.user_handle(chat.user_id) in ((content.get("m.mentions") or {}).get("user_ids") or [])
    msg = RoomMessage(
        id=uuid.uuid4(),
        room_id=room.id,
        seq=seq if seq is not None else _next(room, when),
        author_id=chat.user_id if mine else None,
        outside_id=p.id if p else None,
        kind="system" if bot else "user",
        body=body,
        reply_to_id=reply.message_id if reply is not None and reply.room_id == chat.room_id else None,
        mentions=[str(chat.user_id)] if you and not mine else [],
        meta=meta,
        created_at=when,
    )
    db.add(msg)
    await db.flush()
    if att is not None:
        att.message_id = msg.id
    if p is not None:
        await db.execute(insert(BridgeMember).values(room_id=chat.room_id, person_id=p.id).on_conflict_do_nothing())
    db.add(BridgeEvent(event_id=event_id, room_id=chat.room_id, kind="message", message_id=msg.id, attachment_id=att.id if att is not None else None, print=print_))
    if mine and seq is None:
        # They wrote it over there: what came before it, they read.
        st = await core.my_state(db, room.id, chat.user_id)
        st.last_read_seq = max(st.last_read_seq, msg.seq)
    await db.flush()
    said.new.append(msg)
    if "voice" in meta:
        said.voices.append(msg)
    return None


def _int(v: Any) -> int | None:
    return int(v) if isinstance(v, (int, float)) and v > 0 else None


def _next(room: Room, when: datetime) -> int:
    room.last_seq += 1
    room.last_message_at = max(when, room.last_message_at) if room.last_message_at else when
    return room.last_seq


async def _album(db: AsyncSession, chat: BridgeChat, room: Room, mine: bool, p: BridgePerson | None, when: datetime) -> RoomMessage | None:
    last = (await db.execute(select(RoomMessage).where(RoomMessage.room_id == room.id, RoomMessage.seq == room.last_seq))).scalar_one_or_none()
    if last is None or last.deleted_at is not None or last.body or last.created_at != when or last.author_id != (chat.user_id if mine else None) or last.outside_id != (p.id if p else None):
        return None
    if {"voice", "sticker"} & set(last.meta or {}):
        return None
    return last if 0 < await db.scalar(select(func.count()).select_from(RoomAttachment).where(RoomAttachment.message_id == last.id)) < 10 else None


async def _ours(db: AsyncSession, chat: BridgeChat, body: str, filed: bool, when: datetime) -> RoomMessage | None:
    """The bridge starts a chat over (somebody signed in again) and tells its
    last messages anew, those written here among them under another id: the one
    written here with the same words at about the same time, once each."""
    told = select(func.count()).select_from(BridgeEvent).where(BridgeEvent.message_id == RoomMessage.id, BridgeEvent.kind == "message", BridgeEvent.print != "").scalar_subquery()
    files = select(func.count()).select_from(RoomAttachment).where(RoomAttachment.message_id == RoomMessage.id).scalar_subquery()
    q = (
        select(RoomMessage)
        .where(
            RoomMessage.room_id == chat.room_id, RoomMessage.author_id == chat.user_id, RoomMessage.meta.has_key("out"),  # noqa: W601
            RoomMessage.created_at.between(when - outbound.CLOSE, when + outbound.CLOSE),
            (files > told) if filed else ((RoomMessage.body == body) & (told <= files)),
        )
        .order_by(RoomMessage.seq)
        .limit(1)
    )
    return (await db.execute(q)).scalar_one_or_none()


async def _edit(db: AsyncSession, chat: BridgeChat, mine: bool, sender: str, event_id: str, target: str, when: datetime, content: dict[str, Any], said: Said) -> None:
    ev = await known(db, target)
    msg = await db.get(RoomMessage, ev.message_id) if ev is not None and ev.room_id == chat.room_id and ev.message_id else None
    db.add(BridgeEvent(event_id=event_id, room_id=chat.room_id, kind="edit", message_id=msg.id if msg else None))
    if msg is None or msg.deleted_at is not None or (msg.author_id is not None) != mine:
        return
    fresh = content.get("m.new_content") or content
    if "lost" in (msg.meta or {}):
        # The place of something that couldn't be read or fetched, and here it
        # is after all: it takes the place over, as if it had come in time.
        filed, body, name, row = await _parts(db, chat, "m.room.message", fresh)
        msg.body, att, msg.meta = await _fill(db, chat, "m.room.message", fresh, body, name, row)
        if att is not None:
            att.message_id = ev.message_id
            ev.attachment_id = att.id
        await db.flush()
        said.changed[msg.id] = msg
        if "voice" in msg.meta:
            said.voices.append(msg)
        return
    text = _text(fresh)
    if fresh.get("filename") and fresh.get("filename") == fresh.get("body"):
        text = ""
    if text != msg.body and (text or msg.body):
        msg.body = text or msg.body
        msg.edited_at = when
        said.changed[msg.id] = msg


async def _react(db: AsyncSession, chat: BridgeChat, sender: str, mine: bool, event_id: str, rel: dict[str, Any], said: Said) -> None:
    ev = await known(db, str(rel.get("event_id") or ""))
    msg = await db.get(RoomMessage, ev.message_id) if ev is not None and ev.room_id == chat.room_id and ev.message_id else None
    emoji = str(rel.get("key") or "").strip()[:32]
    p = None if mine else await person(db, chat.app, sender)
    db.add(BridgeEvent(event_id=event_id, room_id=chat.room_id, kind="reaction", message_id=msg.id if msg else None, person_id=p.id if p else None, emoji=emoji))
    if msg is None or msg.deleted_at is not None or not emoji:
        return
    one = int((chat.can or {}).get("reaction_count") or 0) == 1
    if mine:
        if one:
            await db.execute(delete(RoomReaction).where(RoomReaction.message_id == msg.id, RoomReaction.user_id == chat.user_id, RoomReaction.emoji != emoji))
        await db.execute(insert(RoomReaction).values(message_id=msg.id, user_id=chat.user_id, emoji=emoji).on_conflict_do_nothing())
    elif p is not None:
        if one:
            await db.execute(delete(BridgeReaction).where(BridgeReaction.message_id == msg.id, BridgeReaction.person_id == p.id, BridgeReaction.emoji != emoji))
        await db.execute(insert(BridgeReaction).values(message_id=msg.id, person_id=p.id, emoji=emoji).on_conflict_do_nothing())
    said.reacted[msg.id] = msg


async def redact(db: AsyncSession, app: str, handle: str, sender: str, target: str, event_id: str) -> None:
    """Something was taken back: a message, a photo of one, a reaction."""
    chat, room = await chat_of(db, app, handle, lock=True)
    if await known(db, event_id) is not None:
        return
    said = Said()
    ev = await known(db, target)
    db.add(BridgeEvent(event_id=event_id, room_id=chat.room_id, kind="unsend"))
    msg = await db.get(RoomMessage, ev.message_id) if ev is not None and ev.room_id == chat.room_id and ev.message_id else None
    if ev is not None and msg is not None:
        if ev.kind == "reaction":
            if ev.person_id is None:
                # Changing one takes the first back over there. If they chose
                # the same again since, that one stays.
                last = await db.scalar(select(BridgeEvent.event_id).where(BridgeEvent.message_id == msg.id, BridgeEvent.kind == "reaction", BridgeEvent.person_id.is_(None), BridgeEvent.emoji == ev.emoji).order_by(BridgeEvent.created_at.desc()).limit(1))
                if last == ev.event_id:
                    await db.execute(delete(RoomReaction).where(RoomReaction.message_id == msg.id, RoomReaction.user_id == chat.user_id, RoomReaction.emoji == ev.emoji))
            else:
                await db.execute(delete(BridgeReaction).where(BridgeReaction.message_id == msg.id, BridgeReaction.person_id == ev.person_id, BridgeReaction.emoji == ev.emoji))
            said.reacted[msg.id] = msg
        elif ev.kind == "message" and msg.deleted_at is None:
            await _taken_back(db, ev, msg, said)
    await db.commit()
    await after(db, chat, room, said, news=False)


async def _taken_back(db: AsyncSession, ev: BridgeEvent, msg: RoomMessage, said: Said) -> None:
    from app.rooms.service import remove_attachment_files

    others = await db.scalar(select(func.count()).select_from(BridgeEvent).where(BridgeEvent.message_id == msg.id, BridgeEvent.kind == "message", BridgeEvent.event_id != ev.event_id))
    if others and ev.attachment_id:
        att = await db.get(RoomAttachment, ev.attachment_id)
        await db.delete(ev)
        if att is not None:
            await db.flush()
            await db.delete(att)
            await db.commit()
            remove_attachment_files(att)
        said.changed[msg.id] = msg
        return
    msg.deleted_at = datetime.now(UTC)
    said.gone.append(msg)


# ------------------------------------------------------------------ several at once


async def batch(db: AsyncSession, app: str, handle: str, body: dict[str, Any]) -> list[str]:
    """Messages in one go: what was missed while the bridge was off, the first
    ones of a chat, or older ones somebody scrolled up for."""
    chat, room = await chat_of(db, app, handle, lock=True)
    events = [e for e in body.get("events") or [] if isinstance(e, dict)]
    await _stays_out(db, chat, [e.get("content") or {} for e in events])
    empty = not await db.scalar(select(RoomMessage.id).where(RoomMessage.room_id == room.id).limit(1))
    older = not (body.get("forward") or (body.get("forward_if_no_messages") and empty))
    said = Said()
    out = []
    fresh = []
    for i, e in enumerate(events):
        eid = str(e.get("event_id") or ids.event_of(chat.room_id.hex, "batch", str(e.get("sender")), str(e.get("origin_server_ts")), str(i)))
        out.append(eid)
        if await known(db, eid) is None:
            fresh.append((eid, e))
    if older:
        # Counted down from the oldest one we have, so everybody's place in
        # the chat stays what it was. Gaps in the numbers don't matter.
        n = sum(1 for _i, e in fresh if e.get("type") in ("m.room.message", "m.sticker"))
        seq = chat.first_seq - n
        first = seq
    for eid, e in fresh:
        is_message = e.get("type") in ("m.room.message", "m.sticker")
        num = None
        if older and is_message:
            num, seq = seq, seq + 1
        await _take(db, chat, room, str(e.get("sender") or ""), str(e.get("type") or ""), eid, at(e.get("origin_server_ts")), e.get("content") or {}, said, seq=num)
        await db.flush()
    if older and said.new:
        chat.first_seq = first
        if room.last_message_at is None:
            # The first there is of this chat: now it is one, in the list too.
            room.last_message_at = max(m.created_at for m in said.new)
    st = await core.my_state(db, room.id, chat.user_id)
    if not older:
        chat.state = {k: v for k, v in (chat.state or {}).items() if k != "_again"}
        if ids.user_of(str(body.get("mark_read_by") or "")) == chat.user_id:
            st.last_read_seq = room.last_seq
        elif empty and said.new:
            # How far they got we're told next, if at all. Until then: what
            # came after their own last words.
            own = [m.seq for m in said.new if m.author_id is not None]
            st.last_read_seq = max(st.last_read_seq, max(own, default=0))
    await db.commit()
    if older:
        for m in said.voices:
            spawn(voices.process(m.id), name=f"bridge-voice-{m.id}")
        if empty and said.new:
            await tell_chat(db, room)
        return out
    await after(db, chat, room, said, news=bool(body.get("send_notification")), many=True)
    return out


# ------------------------------------------------------------------ telling


async def after(db: AsyncSession, chat: BridgeChat, room: Room, said: Said, *, news: bool, many: bool = False) -> None:
    """Saved: the owner's open pages, their notification, their badge."""
    for m in said.voices:
        spawn(voices.process(m.id), name=f"bridge-voice-{m.id}")
    if not await core._outside_on(db):
        return
    me = [chat.user_id]
    if said.new:
        for m in await core.messages_out(db, said.new, chat.user_id):
            await core.publish(me, {"type": "message", "message": m})
        await tell_chat(db, room)
    for m in said.changed.values():
        await db.refresh(m)
        await core.publish(me, {"type": "message_edit", "message": await core.message_out(db, m, chat.user_id)})
    for m in said.reacted.values():
        await core.publish(me, {"type": "reaction", "room_id": str(room.id), "message_id": str(m.id), "reactions": await core.reactions_of(db, m.id)})
    for m in said.gone:
        await core.publish(me, {"type": "message_delete", "room_id": str(room.id), "id": str(m.id)})
    if any(m.author_id is not None for m in said.new):
        spawn(receipts.clear_elsewhere(chat.user_id, room.id, room.last_seq), name=f"rooms-clear-{room.id}-{chat.user_id}")
    if not news:
        return
    theirs = [m for m in said.new if m.outside_id is not None]
    # One notification for a chat, however much came in at once; and none for
    # what they answered since, or for old news.
    m = theirs[-1] if theirs and said.new[-1].author_id is None else None
    if m is None or datetime.now(UTC) - m.created_at > NEWS:
        return
    if many:
        acc = await modes.account(db, chat.user_id, chat.app)
        if acc is None or datetime.now(UTC) - acc.connected_at < SETTLING:
            return
    from app.rooms.push import fan_out

    spawn(fan_out(m.id), name=f"rooms-push-{m.id}")


# ------------------------------------------------------------------ read, typing


async def read(db: AsyncSession, app: str, handle: str, who: str, event_id: str) -> None:
    """How far somebody got: one of them ("Seen"), or the owner in the other
    app (then it's read here too, and nothing is sent back)."""
    chat, room = await chat_of(db, app, handle)
    ev = await known(db, event_id)
    msg = await db.get(RoomMessage, ev.message_id) if ev is not None and ev.room_id == chat.room_id and ev.message_id else None
    if msg is None:
        return
    if _who(app, chat, who):
        st = await core.my_state(db, room.id, chat.user_id)
        if msg.seq > st.last_read_seq:
            st.last_read_seq = msg.seq
            await db.commit()
            await tell(db, [chat.user_id], {"type": "read", "room_id": str(room.id), "seq": msg.seq})
            if msg.seq >= room.last_seq:
                spawn(receipts.clear_elsewhere(chat.user_id, room.id, msg.seq), name=f"rooms-clear-{room.id}-{chat.user_id}")
        return
    p = await person(db, app, who)
    m = await db.get(BridgeMember, (chat.room_id, p.id))
    if m is not None and msg.seq > m.read_seq:
        m.read_seq = msg.seq
        await db.commit()
        await tell(db, [chat.user_id], {"type": "receipt", "room_id": str(room.id), "user_id": str(p.id), "read": msg.seq, "delivered": msg.seq})


async def typing(db: AsyncSession, app: str, handle: str, who: str, on: bool) -> None:
    chat, room = await chat_of(db, app, handle)
    if on and not _who(app, chat, who):
        p = await person(db, app, who)
        await db.commit()
        await tell(db, [chat.user_id], {"type": "typing", "room_id": str(room.id), "user_id": str(p.id)})


# ------------------------------------------------------------------ how the account is

_STATES = {
    "CONNECTED": "on",
    "BACKFILLING": "on",
    "TRANSIENT_DISCONNECT": "waiting",
    "UNKNOWN_ERROR": "waiting",
    "BAD_CREDENTIALS": "asks",
    "LOGGED_OUT": "asks",
}


async def status(db: AsyncSession, app: str, body: dict[str, Any]) -> None:
    """The bridge says how somebody's account is doing. When it needs them, they
    are told once: a line in the list and one notification."""
    uid = ids.user_of(str(body.get("user_id") or ""))
    state = _STATES.get(str(body.get("state_event") or ""))
    if uid is None or state is None or await db.get(User, uid) is None:
        return
    acc = await modes.account(db, uid, app)
    if acc is None:
        if state != "on":
            return
        acc = await account_for(db, uid, app)
    if acc.state == "off" and state != "on":
        return  # they disconnected it themselves
    if acc.state == "off":
        acc.connected_at = datetime.now(UTC)
    acc.remote_id = str(body.get("remote_id") or acc.remote_id)[:200]
    profile_ = body.get("remote_profile") or {}
    acc.remote_name = str(profile_.get("name") or body.get("remote_name") or acc.remote_name)[:200]
    # Connected and an error with it: a part of it isn't (``Kind.partly``).
    partly = state == "on" and bool(body.get("error"))
    if not partly:
        acc.partly_at = None
    elif acc.partly_at is None:
        acc.partly_at = datetime.now(UTC)
        spawn(_still_partly(uid), name=f"bridge-partly-{app}-{uid}")
    changed = acc.state != state
    if changed:
        acc.state, acc.state_at = state, datetime.now(UTC)
    tell_them = state == "asks" and acc.told_at is None
    if state == "on":
        acc.told_at = None
    elif tell_them:
        acc.told_at = datetime.now(UTC)
    await db.commit()
    if changed:
        await tell(db, [uid], {"type": "apps"})
    if state == "on":
        outbound.kick()
    if tell_them and await core._outside_on(db):
        spawn(_needs_you(uid, app), name=f"bridge-asks-{app}-{uid}")


async def _still_partly(user_id: uuid.UUID) -> None:
    """Most of these mend themselves: the page asks again when it is time to
    say so."""
    from app.database import SessionLocal

    await asyncio.sleep(PARTLY.total_seconds() + 1)
    async with SessionLocal() as db:
        await tell(db, [user_id], {"type": "apps"})


async def _needs_you(user_id: uuid.UUID, app: str) -> None:
    from app.notifications.dispatch import notify_user

    from .kinds import KINDS

    name = KINDS[app].name
    await notify_user(
        user_id=user_id, category="room_message", title=f"{name} needs you", body=f"Sign in again to keep your {name} chats coming.",
        url="/rooms?apps=1", tag=f"bridge:{app}", inbox=False,
    )
