"""Your shopping list: one list, in Notes.

"Add oat milk and eggs to my shopping list" from a chat or by voice, "Send to
list" in Recipes, the line at the bottom of Notes, the Shopping list in Tasks:
all of it ends up on the same list. Which one that is (:func:`find_note`):

1. the list you marked as your shopping list (``note_user_state.shopping``);
2. one shared with you that its owner marked, so a household has one;
3. a note whose title says it ("Shopping", "Groceries", …; any case, an emoji
   or colon is fine): a list before a text note, the last changed first.

Never an archived one. When there is none, the first thing to buy makes one
(:func:`ensure`). Once found for an add, the list is marked, so a new note
called "Shopping" later doesn't quietly take its place.

**Tasks**: its Shopping list is a way in, not a second list. What is put on it
there without a day, repeat, note, steps, priority or tags goes to the list in
Notes with the same save (:func:`take_from_tasks`); what was on it before the
app knew this moves the first time Notes looks (:func:`gather`). A task with
any of those is a task, and stays.
"""
from __future__ import annotations

import re
import uuid
from dataclasses import dataclass, field
from typing import Any

from fastapi import HTTPException
from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

from . import access
from .models import Note, NoteMember, NoteUserState

# Titles that mean "the shopping list" (compared after :func:`_plain`).
NAMES = ("shopping", "shopping list", "groceries", "grocery list", "grocery", "groceries list", "the shopping")
# What the person might call it in a chat.
ASKED = ("shopping list", "shopping", "groceries", "grocery list", "my shopping list", "the shopping list", "grocery")
NEW_TITLE = "Shopping"
NEW_COLOR = "sage"
TASKS_LIST_ID = "shopping"


def _plain(title: str) -> str:
    t = re.sub(r"[^\w\s]", " ", (title or "").casefold())
    return re.sub(r"\s+", " ", t).strip()


def means_shopping(words: str) -> bool:
    """Whether a chat's "which note" is the shopping list."""
    return _plain(words) in {_plain(a) for a in ASKED}


async def find_note(db: AsyncSession, user: User) -> Note | None:
    """Your shopping list, if you have one (see the module doc)."""
    st = NoteUserState
    base = (
        select(Note)
        .outerjoin(st, and_(st.note_id == Note.id, st.user_id == user.id))
        .where(access.visible_predicate(user.id), st.archived_at.is_(None))
        .order_by(Note.updated_at.desc())
    )
    mine = (await db.execute(base.where(st.shopping).limit(1))).scalars().first()
    if mine is not None:
        return mine
    theirs = select(NoteUserState.note_id).join(Note, and_(Note.id == NoteUserState.note_id, Note.owner_id == NoteUserState.user_id)).join(
        NoteMember, and_(NoteMember.note_id == NoteUserState.note_id, NoteMember.user_id == user.id)
    ).where(NoteUserState.shopping)
    shared = (await db.execute(base.where(Note.id.in_(theirs)).limit(1))).scalars().first()
    if shared is not None:
        return shared
    names = {_plain(n) for n in NAMES}
    rows = (await db.execute(base.where(func.length(Note.title) <= 40, func.lower(Note.title).op("~")("(shop|grocer)")).limit(50))).scalars()
    hits = [n for n in rows if _plain(n.title) in names]
    return min(hits, key=lambda n: (n.kind != "list", -n.updated_at.timestamp())) if hits else None


async def ensure(db: AsyncSession, user: User, *, as_list: bool = False) -> tuple[Note, bool]:
    """Your shopping list, locked and marked as such, made when you have none.
    ``as_list``: a text note called "Shopping" won't do. Returns (note, made).
    Flushed."""
    from . import service

    note = await find_note(db, user)
    if as_list and note is not None and note.kind != "list":
        note = None
    made = note is None
    if note is None:
        note, _ = await service.create(db, user, note_id=None, kind="list", title=NEW_TITLE, color=NEW_COLOR)
    note = await access.load(db, user, note.id, lock=True)
    if note.kind == "list":
        await service.set_state(db, user, note, shopping=True, by_aisle=made)
    return note, made


@dataclass
class Added:
    """What went on the list. ``already``: was on it, so it isn't there twice."""

    note: Note
    count: int
    item_ids: list[uuid.UUID] = field(default_factory=list)
    already: list[str] = field(default_factory=list)

    def said(self) -> str:
        from .service import display_title

        name = f"the note “{display_title(self.note)}”"
        there = f"{', '.join(self.already)} {'was' if len(self.already) == 1 else 'were'} already on it" if self.already else ""
        if not self.count:
            return f"Nothing new for {name}: {there}."
        return f"Added {self.count} item{'' if self.count == 1 else 's'} to {name}." + (f" {there[0].upper()}{there[1:]}." if there else "")


async def add_items(db: AsyncSession, user: User, note: Note, texts: list[str]) -> list[uuid.UUID]:
    """Append each text as an item (a text note gets a line each: one to tick
    when it has those, else a line of words). Flushed; the caller commits and
    tells the people on the note."""
    from . import body as B
    from . import service

    texts = [t.strip()[:1000] for t in texts if t and t.strip()]
    if not texts:
        return []
    if note.kind == "list" or await service.items_of(db, note.id):
        made: list[uuid.UUID] = []
        for t in texts:
            iid = uuid.uuid4()
            await service.add_item(db, user, note, item_id=iid, text=t)
            made.append(iid)
        return made
    doc = note.body_doc or {"type": "doc", "content": []}
    extra = (B.text_doc("\n".join(texts)) or {}).get("content") or []
    changes = await service.clean_changes({"body_doc": {"type": "doc", "content": [*doc.get("content", []), *extra]}})
    await service.patch(db, user, note, note.revision, changes)
    return []


async def add(db: AsyncSession, user: User, texts: list[str]) -> Added:
    """Put ``texts`` on your shopping list. Flushed."""
    from . import service
    from .memory import key_of

    texts = [t.strip() for t in texts if t and t.strip()]
    if not texts:
        raise service.bad("Nothing to add.")
    note, _made = await ensure(db, user)
    have = {key_of(i.text) for i in await service.items_of(db, note.id) if not i.checked}
    new: list[str] = []
    already: list[str] = []
    for t in texts:
        (already if key_of(t) in have else new).append(t)
        have.add(key_of(t))
    return Added(note=note, count=len(new), item_ids=await add_items(db, user, note, new), already=already)


# ------------------------------------------------------------------ Tasks' Shopping list


def _to_buy(task: dict[str, Any], lists: set[str]) -> bool:
    """A task that is only a thing to buy: on Tasks' Shopping list, open, and
    nothing else about it that a list in Notes couldn't keep."""
    return (
        task.get("list_id") in lists
        and not task.get("done")
        and not any(task.get(k) for k in ("due", "time", "repeat", "notes", "steps", "priority", "tags"))
        and bool(str(task.get("title") or "").strip())
    )


def _shopping_lists(data: dict[str, Any]) -> set[str]:
    names = {_plain(n) for n in NAMES}
    return {x["id"] for x in data.get("lists") or [] if x.get("id") == TASKS_LIST_ID or _plain(x.get("name") or "") in names}


async def take_from_tasks(db: AsyncSession, user: User | None, owner_id: uuid.UUID, data: dict[str, Any]) -> tuple[dict[str, Any], set[str]]:
    """A Tasks file is about to be saved: the things to buy on it go to the
    owner's list in Notes instead. Returns the file without them, and their
    task ids. Flushed; only the file's owner's own saves move anything."""
    if user is None or user.id != owner_id:
        return data, set()
    lists = _shopping_lists(data)
    moving = [t for t in data.get("tasks") or [] if _to_buy(t, lists)] if lists else []
    if not moving:
        return data, set()
    from .events import note_event
    from .reminders import tell_after_commit

    moving.sort(key=lambda t: (t.get("order") or 0, t.get("created_at") or ""))
    try:
        async with db.begin_nested():
            added = await add(db, user, [t["title"] for t in moving])
    except HTTPException:  # a full list: they stay where they are
        return data, set()
    tell_after_commit(db, await access.participants(db, added.note), note_event(added.note))
    gone = {t["id"] for t in moving}
    return {**data, "tasks": [t for t in data["tasks"] if t["id"] not in gone]}, gone


async def gather(db: AsyncSession, user: User) -> int:
    """What is still on Tasks' Shopping list from before, moved over (saving
    the file does it). How many. Flushed."""
    from app.items import service as items

    from .reminders import _edit_tasks

    found = await items.primary_file(db, user, "tasks")
    if found is None:
        return 0
    row, doc = found
    data = doc.data or {}
    n = sum(_to_buy(t, _shopping_lists(data)) for t in data.get("tasks") or [])
    if not n:
        return 0

    async def as_it_is(_ctx: Any, _spec: Any, _data: dict[str, Any]) -> None:
        return None

    try:
        await _edit_tasks(db, user, row.id, as_it_is)
    except (items.ItemNotFound, items.ItemError):
        return 0
    return n


__all__ = ["ASKED", "Added", "NAMES", "NEW_TITLE", "add", "add_items", "ensure", "find_note", "gather", "means_shopping", "take_from_tasks"]
