"""Undo of what the assistant changed in a note (``change_note``), from its
card in the chat. Only that change goes back: a line somebody ticked or wrote
since stays. Words that changed again since can't go back by themselves."""
from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

from . import service
from .models import Note, NoteItem, NoteVersion


class TooLate(Exception):
    pass


async def take_back(db: AsyncSession, user: User, note: Note, back: dict[str, Any]) -> None:
    """``back`` as ``ChangeNoteTool`` wrote it. The caller holds the note's
    lock and commits."""
    if back.get("version"):
        v = await db.get(NoteVersion, uuid.UUID(back["version"]))
        if v is None or v.note_id != note.id or note.revision != back.get("revision"):
            raise TooLate
        was = {k: (v.snapshot or {}).get(k) for k in back.get("fields") or [] if k in ("title", "body_doc")}
        await service.patch(db, user, note, note.revision, await service.clean_changes(was), reason="ai")
    for iid, (now, before) in (back.get("words") or {}).items():
        it = await db.get(NoteItem, uuid.UUID(iid))
        if it is None or it.note_id != note.id or it.text != now:
            raise TooLate
        await service.update_item(db, user, note, it.id, {"text": before})
    if back.get("put"):
        await service.put_items(db, user, note, [
            {**r, "id": uuid.UUID(r["id"]), "parent_id": uuid.UUID(r["parent_id"]) if r.get("parent_id") else None,
             "checked_by": uuid.UUID(r["checked_by"]) if r.get("checked_by") else None}
            for r in back["put"]
        ])
    for tag, on in (back.get("labels") or {}).items():
        await service.add_label(db, user, note, uuid.UUID(tag), on=on)
    if "pinned" in back:
        await service.set_state(db, user, note, pinned=back["pinned"], board=None if back["pinned"] else True)


__all__ = ["TooLate", "take_back"]
