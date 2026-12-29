"""Take back one change the assistant made in an app file, and only that.

Each change keeps the state before it as a version, and here what it changed
(``made``) and the revision it left (``rev``), per person, in ``item_state``:
``ai:<user>`` is the old panel's thread, ``undo:<user>`` what chat changed.
"""
from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.files.models import FileVersion
from app.items import parts, service

KEEP = 60


class TooLate(Exception):
    """So much has changed since that it can't be taken out by itself."""


def _key(user: User) -> str:
    return f"undo:{user.id}"


async def remember(db: AsyncSession, user: User, row: Any, version: FileVersion | None, doc: Any) -> dict[str, str] | None:
    """Keep what a saved change did (not committed). What its card needs to
    offer Undo, or None when nothing changed."""
    from app.items.ai import _undo_note

    if version is None:
        return None
    kept = await service.get_state(db, row.id, _key(user))
    kept = kept if isinstance(kept, list) else []
    kept.append({"version_id": str(version.id), **await _undo_note(db, version, doc)})
    await service.set_state(db, row.id, _key(user), kept[-KEEP:])
    return {"kind": "item", "file": str(row.id), "version": str(version.id)}


async def undo(db: AsyncSession, user: User, file_id: uuid.UUID, version_id: uuid.UUID) -> Any:
    """Undo that change (not committed); what was done since stays. Asking
    twice changes nothing more. Returns the document. Raises
    :class:`TooLate`, ``service.ItemNotFound`` or ``service.ItemError``."""
    from app.items.ai import PatchError, _thread_key, apply_patch
    from app.items.unmerge import unmerge

    row, doc, _access = await service.load(db, user, file_id, need="edit", lock=True, recent=True)
    version = await db.get(FileVersion, version_id)
    change, where, thread = None, "", None
    for where in (_key(user), _thread_key(user)):
        thread = await service.get_state(db, row.id, where)
        change = next((t for t in thread if t.get("version_id") == str(version_id)), None) if isinstance(thread, list) else None
        if change is not None:
            break
    if version is None or version.file_id != row.id or version.kind != "item" or version.data is None or change is None:
        raise service.ItemNotFound()
    if change.get("undone"):
        return doc
    if change.get("rev") == doc.revision:
        target = parts.of_version(version, doc.kind)
    elif change.get("made"):
        made = change["made"]
        then, now, whole = await parts.pair(db, version, doc, parts.in_patch(parts.key_of(doc.kind), made))
        try:
            target = whole(unmerge(then, apply_patch(then, made), now))
        except (PatchError, ValueError, TypeError, IndexError, KeyError):
            raise TooLate() from None
    else:
        raise TooLate()
    await service.put_back(db, user, row, doc, target, label="Before undoing a change from Ask")
    change["undone"] = True
    await service.set_state(db, row.id, where, thread)
    return doc


__all__ = ["TooLate", "remember", "undo"]
