"""Chat messages answered by rules, at once and without a model: food that is
plainly one of the person's own ("log my usual breakfast", "half my smoothie",
"same as yesterday"), and "undo that" right after it.

The rules are Macros' own (``items/kinds/meals/quick.py``), the same ones its
box and Talk use. Anything they don't plainly know is ``None`` here and goes to
the model as always; nothing has been touched then.

The reply is saved like any other, with a tool card that can undo it. What was
asked ("Which one: …?") or just logged ("only one egg") is kept on that card
(``meta["food"]``) and counts for the very next message only.
"""
from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.chat.models import Conversation, Message

logger = logging.getLogger("promptly.chat")

MOST = 240  # a longer message is a conversation


@dataclass
class Instant:
    says: str
    calls: list[dict[str, Any]] = field(default_factory=list)


def call_of(said: Any, words: str) -> dict[str, Any]:
    """The tool card of something Macros did (or asked) by rule."""
    meta: dict[str, Any] = {
        "source": "instant",
        "item": said.title,
        "kind": "meals",
        "url": f"/files/item/{said.file}",
        "summary": said.says,
        "food": {"asked": said.pending(), "logged": said.logged},
    }
    if said.undo:
        meta["undo"] = said.undo
    if said.actions:
        meta["action"] = said.actions[-1]["action"]
    return {"id": f"instant_{uuid.uuid4().hex[:16]}", "name": "use_item", "ok": said.ok, **({} if said.ok else {"error": said.says}), "meta": meta}


def _food(calls: list[dict] | None) -> dict[str, Any]:
    for c in reversed(calls or []):
        meta = c.get("meta") or {}
        if isinstance(meta.get("food"), dict) and not meta.get("undone"):
            return meta["food"]
    return {}


async def _open_macros(db: AsyncSession, user: User, ref: dict | None) -> uuid.UUID | None:
    """The Macros file open beside the Ask panel, if that's what is open."""
    if not isinstance(ref, dict) or not ref.get("id"):
        return None
    from app.items import service

    try:
        row, doc, access = await service.load(db, user, uuid.UUID(str(ref["id"])), recent=True)
    except (ValueError, service.ItemError, service.ItemNotFound):
        return None
    return row.id if doc.kind == "meals" and access == "edit" and row.trashed_at is None else None


async def answer(db: AsyncSession, user: User, conv: Conversation, asked: Message) -> Instant | None:
    """The reply to this message, or None for the model."""
    text = (asked.content or "").strip()
    if not text or len(text) > MOST or asked.attachments or conv.visibility == "workspace":
        return None
    from app.items.kinds.meals import quick
    from app.talk.lists import is_undo

    before = await db.get(Message, asked.parent_id) if asked.parent_id else None
    if before is not None and (before.role != "assistant" or before.conversation_id != conv.id):
        before = None
    calls = list(before.tool_calls or []) if before is not None else []
    if is_undo(text):
        return await _undo(db, user, before, calls)
    food = _food(calls)
    file_id = await _open_macros(db, user, asked.looking_at)
    said = await quick.do(db, user, text, loose=file_id is not None, just=food.get("logged"), pending=food.get("asked"), file_id=file_id)
    if said is None:
        return None
    return Instant(" ".join(x for x in (said.says, said.left) if x), [call_of(said, text)])


async def _undo(db: AsyncSession, user: User, before: Message | None, calls: list[dict]) -> Instant | None:
    """"Undo that": what the reply just before it changed in Macros, and only that."""
    from app.chat import undo

    mine = [c for c in calls if undo.undoable(c)]
    if before is None or not mine or any((c.get("meta") or {}).get("kind") != "meals" for c in mine):
        return None
    try:
        await undo.undo_reply(db, user, before.id)
    except undo.CantUndo as e:
        return Instant(str(e))
    what = str((mine[0].get("meta") or {}).get("summary") or "")
    what = what[:1].lower() + what[1:].rstrip(".") if len(mine) == 1 and what.startswith("Logged ") else ""
    return Instant(f"Taken back: {what.removeprefix('logged ')}." if what else "Taken back.")


async def save(db: AsyncSession, conv: Conversation, asked: Message, got: Instant) -> Message:
    reply = Message(conversation_id=conv.id, role="assistant", content=got.says, parent_id=asked.id, tool_calls=got.calls or None, read_outside_content=False)
    db.add(reply)
    await db.flush()
    conv.active_leaf_message_id = reply.id
    conv.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(reply)
    return reply


async def events(db: AsyncSession, user: User, conversation_id: uuid.UUID, message_id: uuid.UUID) -> list[dict[str, Any]] | None:
    """What the stream sends for an instant answer, already saved; None when
    the model should answer. A fault here never costs an answer."""
    try:
        conv, asked = await db.get(Conversation, conversation_id), await db.get(Message, message_id)
        got = await answer(db, user, conv, asked) if conv is not None and asked is not None else None
    except Exception:  # noqa: BLE001
        logger.exception("The instant answer failed; asking the model")
        await db.rollback()
        return None
    if got is None:
        await db.rollback()  # lets go of the file it may have looked at
        return None
    conv, asked = await db.get(Conversation, conversation_id), await db.get(Message, message_id)
    if conv is None or asked is None:
        return [{"error": "This chat isn't there any more."}, {"done": True}]
    reply = await save(db, conv, asked, got)
    out: list[dict[str, Any]] = []
    for c in got.calls:
        out.append({"event": "tool_started", "id": c["id"], "name": c["name"]})
        out.append({"event": "tool_finished", "attachments": None, "sources": None, "elapsed_ms": 0, **c})
    out.append({"delta": got.says})
    out.append(
        {"done": True, "message_id": str(reply.id), "created_at": reply.created_at.isoformat(), "content": reply.content, "sources": None, "tool_calls": got.calls or None, "attachments": None}
    )
    return out


__all__ = ["Instant", "answer", "call_of", "events"]
