"""How much you hear of a chat: show, quiet or hide.

An app has one, and so may a chat; the chat's own wins, except that a hidden
app hides all of it. Everything starts in Show: only the person puts something
in Quiet. A chat they muted in the other app is shown like any other, without
notifications, until they say here how loud it is. What comes out is written to
the settings every room already has (``RoomMember.notify`` and ``hidden``), so
the badge, the pushes and the list need no rule of their own."""
from __future__ import annotations

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.rooms.models import RoomMember

from .models import BridgeAccount, BridgeChat, BridgePrefs

MODES = ("show", "quiet", "hide")


def effective(app: str, own: str | None) -> str:
    return "hide" if app == "hide" else own or app


def put(st: RoomMember, chat: BridgeChat, app: str) -> None:
    mode = effective(app, chat.mode)
    st.notify = None if mode == "show" and not chat.hushed else "none"
    st.hidden = mode == "hide"
    if st.hidden:
        st.pinned_at = None


async def apply(db: AsyncSession, user_id: uuid.UUID, app: str, room_id: uuid.UUID | None = None) -> None:
    """After a change of an app's or a chat's mode. The caller commits."""
    acc = await account(db, user_id, app)
    q = select(BridgeChat, RoomMember).join(RoomMember, (RoomMember.room_id == BridgeChat.room_id) & (RoomMember.user_id == user_id)).where(BridgeChat.user_id == user_id, BridgeChat.app == app)
    if room_id is not None:
        q = q.where(BridgeChat.room_id == room_id)
    for chat, st in (await db.execute(q)).all():
        put(st, chat, acc.mode if acc else "show")


async def account(db: AsyncSession, user_id: uuid.UUID, app: str) -> BridgeAccount | None:
    return (await db.execute(select(BridgeAccount).where(BridgeAccount.user_id == user_id, BridgeAccount.app == app))).scalar_one_or_none()


async def accounts(db: AsyncSession, user_id: uuid.UUID) -> list[BridgeAccount]:
    return list((await db.execute(select(BridgeAccount).where(BridgeAccount.user_id == user_id).order_by(BridgeAccount.created_at))).scalars())


async def prefs(db: AsyncSession, user_id: uuid.UUID) -> BridgePrefs:
    row = await db.get(BridgePrefs, user_id)
    if row is None:
        row = BridgePrefs(user_id=user_id, rooms_mode="show", grouped=False, not_same=[])
        db.add(row)
        await db.flush()
    return row


async def rooms_mode(db: AsyncSession, user_id: uuid.UUID) -> str:
    """The mode of Rooms' own chats. Without another app there is no such
    thing: they simply show."""
    q = select(BridgePrefs.rooms_mode).where(BridgePrefs.user_id == user_id, select(BridgeAccount.id).where(BridgeAccount.user_id == user_id).exists())
    return await db.scalar(q) or "show"
