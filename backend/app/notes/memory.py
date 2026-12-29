"""What a list has learnt (``note_item_memory``, one row per thing and list):

* **Bought often**: how many shops something was ticked off in. Counted when
  the ticked ones leave the list ("Finish the shop") or start again ("Untick
  all"), not at every tap, and taken back when that is undone.
* **Its aisle**: when someone drags a thing to another aisle, that is where
  it goes from then on, whoever adds it and from wherever, over the word
  list's answer (``aisles.aisle_of``).

It belongs to the list, so a household shares it, and goes with the note.
"""
from __future__ import annotations

import re
import uuid
from collections.abc import Iterable
from typing import Any

from sqlalchemy import case, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from .models import NoteItem, NoteItemMemory

OFTEN = 24  # how many the app is given to choose from
OFTEN_FROM = 2  # once is not often


def key_of(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip()).casefold()[:120]


def _tidy(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip())[:200]


async def bought(db: AsyncSession, note_id: uuid.UUID, items: Iterable[NoteItem], by: int = 1) -> None:
    """These were bought from the list (``by=-1``: not after all)."""
    rows = {key_of(i.text): _tidy(i.text) for i in items if i.checked and i.parent_id is None and key_of(i.text)}
    if not rows:
        return
    stmt = insert(NoteItemMemory).values(
        [{"note_id": note_id, "key": k, "text": t, "times": max(by, 0)} for k, t in rows.items()]
    )
    set_: dict[str, Any] = {"times": func.greatest(NoteItemMemory.times + by, 0)}
    if by > 0:
        set_ |= {"text": stmt.excluded.text, "last_at": func.now()}
    await db.execute(stmt.on_conflict_do_update(index_elements=["note_id", "key"], set_=set_))


async def aisle_is(db: AsyncSession, note_id: uuid.UUID, text: str, aisle: str) -> None:
    """Someone put this thing in ``aisle``: it goes there from now on."""
    if not key_of(text):
        return
    stmt = insert(NoteItemMemory).values(note_id=note_id, key=key_of(text), text=_tidy(text), aisle=aisle, times=0)
    await db.execute(stmt.on_conflict_do_update(index_elements=["note_id", "key"], set_={"aisle": aisle}))


async def aisle_for(db: AsyncSession, note_id: uuid.UUID, text: str) -> str:
    from .aisles import AISLES, aisle_of

    row = await db.get(NoteItemMemory, (note_id, key_of(text)))
    return row.aisle if row is not None and row.aisle in AISLES else aisle_of(text)


async def out(db: AsyncSession, note_id: uuid.UUID) -> dict[str, Any]:
    """For the app: ``often`` (the most bought first) and ``placed`` (where
    this list keeps what someone moved)."""
    often = (
        await db.execute(
            select(NoteItemMemory.text, NoteItemMemory.aisle)
            .where(NoteItemMemory.note_id == note_id, NoteItemMemory.times >= OFTEN_FROM)
            .order_by(NoteItemMemory.times.desc(), NoteItemMemory.last_at.desc())
            .limit(OFTEN)
        )
    ).all()
    placed = (
        await db.execute(
            select(NoteItemMemory.key, NoteItemMemory.aisle)
            .where(NoteItemMemory.note_id == note_id, NoteItemMemory.aisle.is_not(None))
            .order_by(case((NoteItemMemory.times > 0, 0), else_=1), NoteItemMemory.last_at.desc())
            .limit(500)
        )
    ).all()
    return {"often": [t for t, _ in often], "placed": {k: a for k, a in placed}}


__all__ = ["OFTEN", "aisle_for", "aisle_is", "bought", "key_of", "out"]
