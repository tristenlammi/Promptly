"""An app file (Tasks, Budget, Health…) open beside the Ask panel.

The person's own file comes whole, as its page's assistant always had it: the
data, what the app knows about its subject (``ai_brief``) and the actions. One
somebody else owns is only named: ``read_item`` opens it and marks the turn."""
from __future__ import annotations

import json
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.looking import MAX_CHARS, Look, as_uuid, one_line, thing

# The JSON goes along up to here; past it, the app's own summary does.
DATA_CHARS = 12_000
BRIEF_CHARS = 5_000


@thing("item")
async def item(db: AsyncSession, user: User, id: str) -> Look | None:
    from app.chat.tools.items import _acts, _line
    from app.items import parts, service
    from app.items.ai import ai_view
    from app.items.registry import get_spec

    row, doc, access = await service.load(db, user, as_uuid(id), recent=True)
    spec = get_spec(doc.kind)
    if spec is None or row.trashed_at is not None:
        return None
    edit = access == "edit"
    tools = (*spec.looking_tools, "read_item", "use_item", "change_item")
    head = f"their {spec.name} app (`{doc.kind}`), file_id {row.id}"
    acts = "What use_item can do here:\n" + ("\n".join(_line(a) for a in _acts(spec, edit=edit, here=True)) or "(nothing)")
    if row.user_id != user.id:
        head += f", which someone shared with them ({'they can change it' if edit else 'to read only'}). Use read_item to see what's in it"
        return Look(f"{head}.\n{acts}", tools=tools, item=row.id)
    ctx = service.make_context(db, user, row.id, spec)
    told = [head + ("." if edit else " (they can only read it).")]
    if spec.ai_brief.strip():
        told.append(f"About {spec.name}:\n{spec.ai_brief.strip()[:BRIEF_CHARS]}")
    long = parts.guard(doc.data) is not None  # years of days: they don't fit anyway
    raw = "" if spec.looking is not None or long else json.dumps(ai_view(spec, doc.data), ensure_ascii=False, separators=(",", ":"))
    if spec.looking is not None:
        told.append(spec.looking(doc.data, ctx)[:DATA_CHARS])
    elif not long and len(raw) <= DATA_CHARS and not spec.ai_summary:
        told.append(f"What's in it now (JSON):\n{raw}")
    else:
        text = await parts.ask(db, doc.data, lambda data: service.text_for(spec, service.title_of(row), data, user))
        told.append(f"This is a summary; read_item with a `path` gives the exact part.\n{text[:DATA_CHARS]}")
    if spec.ai_context is not None:
        try:
            told.append((await parts.ask(db, doc.data, lambda data: spec.ai_context(data, ctx)))[:6000])
        except Exception:  # noqa: BLE001 — a help, never a reason to fail the turn
            pass
    told.append(acts)
    text = "\n\n".join(p for p in told if p)
    return Look(text[:MAX_CHARS], tools=tools, private=not spec.chat_raw, item=row.id)


@thing("contact")
async def contact(db: AsyncSession, user: User, id: str) -> Look | None:
    """One card in the person's own address book, or somebody from House."""
    from app.items import service
    from app.items.ai import ai_view
    from app.items.registry import get_spec
    from app.people import house

    tools = ("find_person", "everything_about", "read_item", "use_item")
    shared = "House, the people everybody at home shares"
    found = await service.primary_file(db, user, "contacts")
    if found is None:
        return None
    row, doc = found
    card: dict[str, Any] | None = next((c for c in (doc.data or {}).get("contacts", []) if c.get("id") == id), None)
    if row.user_id != user.id:
        return None
    if card is None:
        # Known only from House: others at home wrote it, so it's named, not told.
        if not id.startswith(house.PREFIX) or await house.find(db, user, row.id, id) is None:
            return None
        return Look(f"someone from {shared}. find_person with the name `{id}` shows who it is", tools=tools[:2])
    in_house = bool(card.get("house_id")) and card["house_id"] in await house.cards(db, user)
    filled = {k: v for k, v in ai_view(get_spec("contacts"), card).items() if v not in (None, "", [], {}, False)}
    return Look(
        f"the card of {one_line(' '.join(str(card.get(k) or '') for k in ('first', 'last'))) or 'someone'} in their Contacts (contact id {id}):\n"
        + json.dumps(filled, ensure_ascii=False)[:6000]
        + (f"\nThey're in {shared}, too: find_person with the name `{id}` shows the numbers kept there." if in_house else ""),
        tools=tools,
        item=row.id,
    )
