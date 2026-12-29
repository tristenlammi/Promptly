"""An open note, told to the assistant ("Ask about this page").

The app only says which note is open (``frontend/src/notes/ask.ts``); this
reads it, after checking that the person can open it. ``others``: someone else
wrote part of it, so a chat has to treat it as outside content (no writes
without a yes), as ``read_note`` does.
"""
from __future__ import annotations

import uuid
from typing import Any

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

from . import access


async def describe(db: AsyncSession, user: User, note_id: uuid.UUID | str) -> dict[str, Any] | None:
    """``{name, text, others, url}``, or None when they can't open it."""
    from app.chat.tools.notes import others_wrote

    from .ai import note_text
    from .service import display_title

    try:
        note = await access.load(db, user, uuid.UUID(str(note_id)))
    except (HTTPException, ValueError):
        return None
    text, _own = await note_text(db, note)
    return {
        "name": display_title(note),
        "text": f"The person has this {'list' if note.kind == 'list' else 'note'} of theirs open in Notes (id {note.id}):\n{text}",
        "others": await others_wrote(db, user, [note]),
        "url": f"/notes/n/{note.id}",
    }


__all__ = ["describe"]
