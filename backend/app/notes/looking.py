"""A note open beside the Ask panel. A note with somebody else's words in it is
only named: ``read_note`` opens it and marks the turn, as in any chat."""
from __future__ import annotations

from types import SimpleNamespace

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.looking import Look, as_uuid, one_line, thing

_TOOLS = ("read_note", "add_to_note", "tick_note_items", "create_note")


@thing("note")
async def note(db: AsyncSession, user: User, id: str) -> Look | None:
    from app.chat.tools.notes import _others_wrote
    from app.notes import access
    from app.notes.service import display_title, items_of

    n = await access.load(db, user, as_uuid(id))
    what = "a checklist" if n.kind == "list" else "a note"
    if await _others_wrote(SimpleNamespace(db=db, user=user), [n]):
        return Look(f"{what} other people write in too, note id {n.id}. Use read_note to see what's in it", tools=_TOOLS)
    head = f"{what} of theirs, “{one_line(display_title(n))}”, note id {n.id}"
    if n.kind == "list":
        rows = [("    " if i.parent_id else "") + ("[x] " if i.checked else "[ ] ") + f"{i.text} (item {i.id})" for i in await items_of(db, n.id)]
        body = "\n".join(rows) or "(nothing on it)"
    else:
        body = (n.body_text or "").strip() or "(no text)"
    return Look(f"{head}:\n{body[:12_000]}", tools=_TOOLS)
