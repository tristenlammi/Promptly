"""Where Rooms meets chats from other apps (``app/bridges``).

Rooms asks these at the few places where such a chat differs from its own;
everything else about it is the same code. Imports are inside, since
``app.bridges`` is built on this package."""
from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Any

from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from .models import Room, RoomAttachment, RoomMessage


async def _chat(db: AsyncSession, room_id: uuid.UUID):  # noqa: ANN202
    from app.bridges.models import BridgeChat

    chat = await db.get(BridgeChat, room_id)
    assert chat is not None  # made with its room
    return chat


# ------------------------------------------------------------------ writing


async def before_send(db: AsyncSession, room: Room, *, poll: bool, gif: bool, place: bool) -> None:
    from app.bridges import outbound

    chat = await _chat(db, room.id)
    outbound.check(chat, "", [], other="A poll" if poll else "A GIF from here" if gif else "A place" if place else None)
    await outbound.ready(db, chat)


async def check(db: AsyncSession, room: Room, body: str, atts: list[RoomAttachment], meta: dict[str, Any], *, reply: bool) -> None:
    from app.bridges import outbound

    chat = await _chat(db, room.id)
    await outbound.ready(db, chat)
    outbound.check(chat, body, atts, voice="voice" in meta, other=_only_here(meta), reply=reply)


def _only_here(meta: dict[str, Any]) -> str | None:
    for key, name in (("poll", "A poll"), ("place", "A place"), ("gif", "A GIF from here"), ("share", "Something shared from Promptly"), ("event_id", "A plan")):
        if meta.get(key):
            return name
    return None


async def can_forward(db: AsyncSession, room_id: uuid.UUID, meta: dict[str, Any], words: str, files: list[RoomAttachment], *, voice: bool) -> None:
    from app.bridges.models import BridgeChat

    room = await db.get(Room, room_id)
    if room is not None and await db.get(BridgeChat, room_id) is not None:
        await check(db, room, words, files, {**{k: v for k, v in meta.items() if k != "voice"}, **({"voice": True} if voice else {})}, reply=False)


async def queue(db: AsyncSession, room: Room, msg: RoomMessage, atts: list[RoomAttachment]) -> None:
    from app.bridges import outbound

    await outbound.message(db, await _chat(db, room.id), msg, atts)


async def edit(db: AsyncSession, room: Room, msg: RoomMessage, text: str) -> None:
    from app.bridges import outbound

    await outbound.edit(db, await _chat(db, room.id), msg, text)


async def unsend(db: AsyncSession, room: Room, msg: RoomMessage) -> None:
    from app.bridges import outbound

    await outbound.unsend(db, await _chat(db, room.id), msg)


async def react(db: AsyncSession, room: Room, msg: RoomMessage, emoji: str) -> None:
    from app.bridges import outbound

    await outbound.react(db, await _chat(db, room.id), msg, emoji)


async def unreact(db: AsyncSession, room: Room, msg: RoomMessage, emoji: str) -> None:
    from app.bridges import outbound

    await outbound.unreact(db, await _chat(db, room.id), msg, emoji)


def kick() -> None:
    from app.bridges import outbound

    outbound.kick()


async def writing(db: AsyncSession, room: Room) -> None:
    from app.bridges import outbound

    await outbound.writing(db, room)


async def opened(room_id: uuid.UUID, seq: int) -> None:
    from app.bridges import outbound
    from app.database import SessionLocal

    async with SessionLocal() as db:
        room = await db.get(Room, room_id)
        if room is not None:
            await outbound.opened(db, room, seq)


def open_unsend():  # noqa: ANN202
    from app.bridges.models import BridgeOutbox

    return exists().where(BridgeOutbox.message_id == RoomMessage.id, BridgeOutbox.kind == "unsend", BridgeOutbox.state.in_(("queued", "handed")))


# ------------------------------------------------------------------ who and how loud


async def mode_from(db: AsyncSession, user_id: uuid.UUID, room_id: uuid.UUID, notify: str | None, hidden: bool | None) -> None:
    """The bell and "Remove from the list" of an ordinary chat, said of one
    from another app."""
    from app.bridges import modes

    chat = await _chat(db, room_id)
    if hidden is True:
        chat.mode = "hide"
    elif notify == "none":
        chat.mode = "quiet"
    elif notify is not None or hidden is False:
        chat.mode = "show"
    await db.flush()
    await modes.apply(db, user_id, chat.app, room_id)


async def name_of(db: AsyncSession, msg: RoomMessage) -> str | None:
    from app.bridges.models import BridgePerson

    p = await db.get(BridgePerson, msg.outside_id) if msg.outside_id else None
    return (p.name or "Someone") if p is not None else None


@dataclass
class Sender:
    name: str
    picture: str | None
    group: bool


async def sender(db: AsyncSession, room: Room, msg: RoomMessage) -> Sender | None:
    """Who a notification says it's from. None: say nothing (it's switched off
    here, or it isn't somebody at the other app)."""
    from app.bridges.models import BridgeChat, BridgePerson
    from app.bridges.out import picture_url
    from app.bridges.setup import on

    chat = await db.get(BridgeChat, room.id)
    p = await db.get(BridgePerson, msg.outside_id) if msg.outside_id else None
    if chat is None or p is None or not await on(db):
        return None
    return Sender(name=p.name or "Someone", picture=picture_url(p.avatar), group=chat.is_group)


async def titles(db: AsyncSession, user_id: uuid.UUID, rooms: list[Room]) -> dict[uuid.UUID, str]:
    """What each chat is called: its own name, or the people in it."""
    if not rooms:
        return {}
    from app.bridges.models import BridgeChat, BridgeMember, BridgePerson

    q = (
        select(BridgeChat.room_id, BridgePerson.name)
        .join(BridgeMember, BridgeMember.room_id == BridgeChat.room_id)
        .join(BridgePerson, BridgePerson.id == BridgeMember.person_id)
        .where(BridgeChat.room_id.in_([r.id for r in rooms]), BridgeChat.user_id == user_id)
        .order_by(BridgePerson.name)
    )
    who: dict[uuid.UUID, list[str]] = {}
    for rid, name in (await db.execute(q)).all():
        who.setdefault(rid, []).append(name or "Someone")
    from .names import people_words

    return {r.id: r.name or people_words(who.get(r.id, [])) for r in rooms}


async def people_called(db: AsyncSession, room_ids: list[uuid.UUID], words: set[str]) -> set[uuid.UUID]:
    """Those at other apps, in these chats, whose name begins with every word."""
    from app.bridges.models import BridgeMember, BridgePerson

    rows = (await db.execute(select(BridgePerson.id, BridgePerson.name).join(BridgeMember, BridgeMember.person_id == BridgePerson.id).where(BridgeMember.room_id.in_(room_ids)))).all()
    return {i for i, n in rows if all(any(part.startswith(w) for part in n.lower().split()) for w in words)}


async def for_the_bell(db: AsyncSession, msgs: list[RoomMessage]) -> tuple[dict[uuid.UUID, str], set[uuid.UUID]]:
    """Names of those at another app who wrote these, and which chats are groups."""
    whose = {m.outside_id for m in msgs if m.outside_id}
    if not whose:
        return {}, set()
    from app.bridges.models import BridgeChat, BridgePerson

    people = {i: n or "Someone" for i, n in (await db.execute(select(BridgePerson.id, BridgePerson.name).where(BridgePerson.id.in_(whose)))).all()}
    q = select(BridgeChat.room_id).where(BridgeChat.room_id.in_({m.room_id for m in msgs}), BridgeChat.is_group.is_(True))
    return people, set((await db.execute(q)).scalars())


async def tidy(db: AsyncSession) -> int:
    from app.bridges import inbound, media, outbound

    return await media.sweep(db) + await inbound.tidy(db) + await outbound.sweep(db)
