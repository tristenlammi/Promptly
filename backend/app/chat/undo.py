"""Take back what the assistant changed, from its card in the chat.

A tool that can be undone says so in ``meta["undo"]``, one of:

* ``{"kind": "item", "file", "version"}``: a change in an app file, taken out
  by itself (``items/undo.py``)
* ``{"note", "items"}`` / ``{"tasks", "items"}``: things put on a list
* ``{"note", "ticks", "checked"}``: ticks put on (or off) a list
* ``{"note", "made": true}``: a new note, which goes to the Trash
* ``{"note", "changed": {...}}``: a note changed (``notes/take_back.py``)
* ``{"event"}``: a new event nobody was invited to; it goes to the Trash

The rights are the person's own, now. ``meta["undone"]`` marks what was.
"""
from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.chat.models import Conversation, Message

TOO_LATE = "That has changed too much since to undo by itself. You can still go back to an earlier version in the app."
GONE = "That can't be undone any more."


class CantUndo(Exception):
    pass


async def take_back(db: AsyncSession, user: User, info: dict[str, Any]) -> None:
    """Undo one change. Commits. Raises :class:`CantUndo`."""
    from fastapi import HTTPException

    from app.items.service import ItemError, ItemNotFound

    try:
        await _take_back(db, user, info)
    except (HTTPException, ItemError, ItemNotFound, ValueError, KeyError) as e:
        await db.rollback()
        raise CantUndo(GONE) from e


async def _take_back(db: AsyncSession, user: User, info: dict[str, Any]) -> None:
    if info.get("kind") == "item":
        from app.items import undo as items_undo

        try:
            await items_undo.undo(db, user, uuid.UUID(str(info["file"])), uuid.UUID(str(info["version"])))
        except items_undo.TooLate as e:
            await db.rollback()
            raise CantUndo(TOO_LATE) from e
        await db.commit()
    elif info.get("note"):
        from app.chat.tools.base import ToolContext
        from app.chat.tools.notes import _tell
        from app.notes import access, service

        note = await access.load(db, user, uuid.UUID(str(info["note"])), lock=True)
        if info.get("made"):
            await service.trash(db, user, note)
        if info.get("changed"):
            from app.notes.take_back import TooLate, take_back as put_note_back

            try:
                await put_note_back(db, user, note, info["changed"])
            except TooLate as e:
                await db.rollback()
                raise CantUndo(TOO_LATE) from e
        for iid in info.get("items") or []:
            await service.delete_item(db, user, note, uuid.UUID(str(iid)))
        for iid in info.get("ticks") or []:
            await service.update_item(db, user, note, uuid.UUID(str(iid)), {"checked": not info.get("checked", True)})
        await db.commit()
        await _tell(ToolContext(db=db, user=user, conversation_id=uuid.uuid4(), user_message_id=uuid.uuid4(), turn={}), note)
    elif info.get("tasks"):
        from app.items import service as item_service
        from app.notes.reminders import _edit_tasks

        async def drop(ctx: Any, spec: Any, data: dict) -> None:
            await item_service.run_action(ctx, spec, data, "delete_tasks", {"tasks": [str(i) for i in info.get("items") or []]})

        await _edit_tasks(db, user, uuid.UUID(str(info["tasks"])), drop)
        await db.commit()
    elif info.get("event"):
        from app.calendars import service as calendars

        await calendars.delete_event(db, user, uuid.UUID(str(info["event"])))
        await db.commit()
    else:
        raise CantUndo(GONE)


def undoable(call: dict[str, Any]) -> bool:
    meta = call.get("meta") or {}
    return isinstance(meta.get("undo"), dict) and not meta.get("undone")


async def undo_reply(db: AsyncSession, user: User, message_id: uuid.UUID) -> list[dict[str, Any]]:
    """Undo everything one reply changed, last first. Returns its tool calls.
    What was undone before something couldn't be is kept, and marked."""
    message = (await db.execute(select(Message).where(Message.id == message_id))).scalar_one_or_none()
    conv = await db.get(Conversation, message.conversation_id) if message else None
    if message is None or conv is None or conv.user_id != user.id:
        raise LookupError
    for call_id in [c.get("id") for c in reversed(message.tool_calls or []) if undoable(c)]:
        info = next(c["meta"]["undo"] for c in message.tool_calls if c.get("id") == call_id)
        await take_back(db, user, info)
        # Read again under a lock: a card of the same reply may have been
        # answered meanwhile.
        message = (
            await db.execute(select(Message).where(Message.id == message_id).with_for_update().execution_options(populate_existing=True))
        ).scalar_one()
        message.tool_calls = [
            {**c, "meta": {**c["meta"], "undone": True}} if c.get("id") == call_id else c for c in message.tool_calls or []
        ]
        await db.commit()
    return list(message.tool_calls or [])
