"""Chats and people of other apps, as Rooms' pages get them."""
from __future__ import annotations

import uuid
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.avatars import default_color_for_user
from app.auth.models import User
from app.rooms import core

from . import modes
from .kinds import KINDS
from .models import BridgeAccount, BridgeChat, BridgeMember, BridgePerson

#: A part that is away this long is said; most come back within seconds.
PARTLY = timedelta(minutes=3)

#: Pictures of people and groups over there: ``rooms/outside/<name>``.
PICTURES = "rooms/outside"


def picture_url(name: str | None) -> str | None:
    return core.signed_url("roomoutside", name, f"/api/rooms/apps/pictures/{name}") if name else None


def person_out(p: BridgePerson) -> dict[str, Any]:
    """Like ``core.user_out``, and ``outside``: not somebody of this server."""
    name = p.name or "Someone"
    return {"id": str(p.id), "username": name, "name": name, "short": name.split()[0], "avatar_url": picture_url(p.avatar), "color": default_color_for_user(p.id), "outside": p.app}


async def people_map(db: AsyncSession, ids: Iterable[uuid.UUID]) -> dict[str, dict]:
    ids = {i for i in ids if i}
    if not ids:
        return {}
    return {str(p.id): person_out(p) for p in (await db.execute(select(BridgePerson).where(BridgePerson.id.in_(ids)))).scalars()}


def _yes(v: Any) -> bool:
    return isinstance(v, int) and v > 0


def able(can: dict[str, Any]) -> dict[str, Any]:
    """What a page may offer in this chat, from the bridge's own words. What
    isn't said to work isn't offered."""
    files = can.get("file") or {}

    def kind(name: str) -> dict[str, Any] | None:
        f = files.get(name)
        types = [t for t, lvl in (f.get("mime_types") or {}).items() if _yes(lvl)] if isinstance(f, dict) else []
        return {"types": types, "max": int(f.get("max_size") or 0), "words": _yes(f.get("caption"))} if types else None

    return {
        "text_max": int(can.get("max_text_length") or core.MAX_BODY),
        "reply": _yes(can.get("reply")),
        "react": _yes(can.get("reaction")),
        # How many different ones each person may leave on a message.
        "react_count": int(can.get("reaction_count") or 0),
        "edit": _yes(can.get("edit")),
        "edit_for": int(can.get("edit_max_age") or 0),
        "unsend": _yes(can.get("delete")),
        "unsend_for": int(can.get("delete_max_age") or 0),
        "typing": bool(can.get("typing_notifications")),
        "photo": kind("m.image"),
        "video": kind("m.video"),
        "voice": kind("org.matrix.msc3245.voice"),
        "audio": kind("m.audio"),
        "file": kind("m.file"),
    }


async def chats_out(db: AsyncSession, room_ids: list[uuid.UUID], user: User) -> dict[uuid.UUID, dict[str, Any]]:
    """What a chat of another app has besides what every room has. Only ever
    for its owner: anybody else gets nothing here."""
    chats = list((await db.execute(select(BridgeChat).where(BridgeChat.room_id.in_(room_ids), BridgeChat.user_id == user.id))).scalars())
    if not chats:
        return {}
    accs = {a.app: a for a in await modes.accounts(db, user.id)}
    members: dict[uuid.UUID, list[tuple[BridgeMember, BridgePerson]]] = {}
    q = select(BridgeMember, BridgePerson).join(BridgePerson, BridgePerson.id == BridgeMember.person_id).where(BridgeMember.room_id.in_([c.room_id for c in chats])).order_by(BridgePerson.name, BridgePerson.id)
    for m, p in (await db.execute(q)).all():
        members.setdefault(m.room_id, []).append((m, p))
    out = {}
    for c in chats:
        acc: BridgeAccount | None = accs.get(c.app)
        here = members.get(c.room_id, [])
        face = c.avatar
        if not c.is_group:
            face = next((p.avatar for _m, p in here if p.id == c.person_id), None) or c.avatar
        out[c.room_id] = {
            "app": c.app,
            "group": c.is_group,
            "mode": modes.effective(acc.mode if acc else "show", c.mode),
            "own_mode": c.mode,
            # Muted over there: shown, without notifications.
            "muted": c.hushed,
            "avatar_url": picture_url(face),
            "person_id": str(c.person_id) if c.person_id else None,
            "members": [str(user.id), *(str(p.id) for _m, p in here)],
            "people": {str(p.id): person_out(p) for _m, p in here},
            "receipts": {str(p.id): {"read": m.read_seq, "delivered": m.read_seq} for m, p in here},
            "can": able(c.can or {}),
            "can_send": acc is not None and acc.state in ("on", "waiting"),
            "blocked": False,
            "no_older": c.no_older or acc is None or acc.state == "off",
        }
    return out


def app_out(kind_id: str, acc: BridgeAccount | None) -> dict[str, Any]:
    k = KINDS[kind_id]
    return {
        "id": k.id,
        "name": k.name,
        # What of it doesn't come here, in a sentence.
        "leaves": k.leaves,
        "account": {
            "name": acc.remote_name,
            "state": acc.state,
            # Connected, but not all of it: what is missing.
            "partly": k.partly if acc.state == "on" and acc.partly_at and datetime.now(UTC) - acc.partly_at >= PARTLY else None,
            "mode": acc.mode,
            "read_marks": acc.read_marks,
            "connected_at": acc.connected_at.isoformat() if acc.connected_at else None,
        } if acc else None,
    }
