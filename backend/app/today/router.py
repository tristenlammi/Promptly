"""Today (#U2) and the everyday half of the search box (#U11).

    GET  /api/today            the day: events, tasks, habits, workout, meals,
                               on-this-day photos, unread rooms, my work
                               and the brief above it all (``day.py``)
    PUT  /api/today/morning    the morning summary push: on/off, time, and how much it says
    PUT  /api/today/brief/settings     the model that words the brief, or none
    POST /api/today/beginning/close    a new person's first days: put away
    POST /api/today/brief/act|not-now|undo|offer-closed   its one button
    GET  /api/today/search     events, contacts, tasks, mail and notes matching ``q``

Search covers your calendar events (not free/busy-only calendars, not ones
you removed), your Contacts and your Tasks. Rooms messages are never
searched here — they're private to each room.
"""
from __future__ import annotations

import logging
import re
import uuid
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db

logger = logging.getLogger("promptly.today")

router = APIRouter()


@router.get("")
async def today(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    from . import core, day, hub, push, weather

    out = await core.build(db, user)
    await hub.extend(db, user, out)
    await _really_due(db, user, out)
    # The bell shows the same (``app/bell``), and needn't work it out again.
    from app.bell.live import remember_day

    await remember_day(user.id, out["attention"])
    out["brief"] = None
    if "brief" not in ((user.settings or {}).get("today_hidden") or []):
        try:
            out["brief"] = await day.for_today(db, user, out)
            day.said_already(out)
        except Exception:  # noqa: BLE001 — the board still stands without it
            out["brief"] = None
            await core.trouble(db, user, out, "brief")
    try:
        # Beside Mail's, the people in your chats: for this page and nobody else.
        who = await day.who_waits(db, user, out, out.pop("raw", None))
        if who:
            out["sections"]["waiting"] = who
    except Exception:  # noqa: BLE001
        await core.trouble(db, user, out, "waiting")
    out.pop("chats", None)
    out["weather"] = None
    if "weather" not in ((user.settings or {}).get("today_hidden") or []):
        try:
            # What is held already: the page never waits for a forecast.
            data = await weather.forecast(db, user, wait=False)
            out["weather"] = weather.tile(data, datetime.fromisoformat(out["now"])) if data else None
        except Exception:  # noqa: BLE001
            await core.trouble(db, user, out, "weather")
    out["beginning"], out["offers"] = None, []
    try:
        from . import beginning

        out["beginning"], out["offers"] = await beginning.for_today(db, user)
    except Exception:  # noqa: BLE001
        await core.trouble(db, user, out, "beginning")
    out["brief_settings"] = day.settings_of(user)
    out["morning"] = await push.prefs(db, user)
    return out


async def _really_due(db: AsyncSession, user: User, out: dict[str, Any]) -> None:
    """Only on the page: someone you called, wrote to or saw isn't "due a
    catch-up", whatever the Contacts file alone says. The day of your last
    Rooms message counts too, which is why it's here and not in ``hub``: what
    ``hub`` makes also goes to the briefing."""
    from . import core

    people = out["sections"].get("people")
    if not people or not people["catchup"]:
        return
    try:
        from app.items import service
        from app.people.rooms_day import touched

        from .hub import people_section

        found = await service.primary_file(db, user, "contacts")
        if found is None:
            return
        data = found[1].data or {}
        days = {k: t.day for k, t in (await touched(db, user, [c for c in data.get("contacts", []) if c.get("cadence_days")])).items()}
        fresh = people_section(found[0].id, data, datetime.fromisoformat(out["now"]).date(), days)
        if fresh:
            out["sections"]["people"] = fresh
        else:
            del out["sections"]["people"]
    except Exception:  # noqa: BLE001 — the card can do without
        await core.trouble(db, user, out, "people")


@router.get("/briefing")
async def briefing(
    car: bool = Query(False),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """ "Read me my day": the script to speak, and its parts for the captions
    (Talk phase 2). The brief on Today, read out; no model call."""
    from . import briefing as b

    return await b.build(db, user, car=car)


class MorningIn(BaseModel):
    on: bool
    time: str = Field(default="08:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    # The whole brief in the notification. None: as it was.
    full: bool | None = None


@router.put("/morning")
async def set_morning(body: MorningIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    from . import push

    return await push.set_prefs(db, user, body.on, body.time, full=body.full)


# ------------------------------------------------------- waiting for you


class Was(BaseModel):
    id: uuid.UUID
    needs_reply: bool | None = None
    waiting: bool = False
    owed: bool = False


class NoReplyIn(BaseModel):
    key: str = Field(min_length=1, max_length=400)


class ReplyAfterAllIn(NoReplyIn):
    was: list[Was] = Field(default_factory=list, max_length=500)


@router.post("/waiting/no-reply")
async def no_reply(body: NoReplyIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    from . import day

    return {"was": await day.no_reply(db, user, body.key)}


@router.post("/waiting/undo", status_code=204)
async def reply_after_all(body: ReplyAfterAllIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    from . import day

    await day.reply_after_all(db, user, body.key, [w.model_dump() for w in body.was])


@router.post("/beginning/close", status_code=204)
async def close_beginning(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    """Somebody new has seen enough of it."""
    from . import beginning

    await beginning.close(db, user)


# --------------------------------------------------------------- the brief


class BriefSettingsIn(BaseModel):
    model_config = {"protected_namespaces": ()}

    # Both empty: off.
    provider_id: uuid.UUID | None = None
    model_id: str | None = Field(default=None, max_length=200)
    # It may also be told who's waiting for a reply (from their mail).
    mail: bool = False


class BriefKeyIn(BaseModel):
    key: str = Field(min_length=1, max_length=400)


@router.put("/brief/settings")
async def brief_settings(body: BriefSettingsIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    from . import day

    return await day.set_model(db, user, body.provider_id, body.model_id, body.mail)


@router.post("/brief/act")
async def brief_act(body: BriefKeyIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    from . import day

    return await day.act(db, user, body.key)


@router.post("/brief/undo", status_code=204)
async def brief_undo(body: BriefKeyIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    from . import day

    await day.undo(db, user, body.key)


@router.post("/brief/not-now", status_code=204)
async def brief_not_now(body: BriefKeyIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    from . import day

    await day.not_now(db, user, body.key)


@router.post("/brief/offer-closed", status_code=204)
async def brief_offer_closed(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    from . import day

    await day.close_offer(db, user)


# ------------------------------------------------------------------ search


def _hit(text: str, q: str) -> bool:
    return q in (text or "").lower()


def search_contacts(file_id, data: dict, q: str, limit: int) -> list[dict]:  # noqa: ANN001
    from app.items.kinds.contacts.logic import display_name

    out = []
    for c in data.get("contacts", []):
        name = display_name(c)
        hay = [name, c.get("nickname", ""), c.get("relation", ""), c.get("company", ""), c.get("title", ""), *c.get("tags", [])]
        hay += [x.get("value", "") for x in c.get("emails", [])]
        phones = [x.get("value", "") for x in c.get("phones", [])]
        digits = re.sub(r"\D", "", q)
        if any(_hit(h, q) for h in hay) or (len(digits) >= 3 and any(digits in re.sub(r"\D", "", p) for p in phones)):
            sub = " · ".join(x for x in (c.get("company", ""), (c.get("emails") or [{}])[0].get("value", ""), (c.get("phones") or [{}])[0].get("value", "")) if x)
            out.append({"id": c["id"], "name": name, "detail": sub, "favorite": bool(c.get("favorite")),
                        "url": f"/apps/contacts/{file_id}?c={c['id']}"})
    out.sort(key=lambda h: (not h["name"].lower().startswith(q), not h["favorite"], h["name"].lower()))
    return out[:limit]


def search_tasks(file_id, data: dict, q: str, limit: int) -> list[dict]:  # noqa: ANN001
    from app.items.kinds.tasks import logic as L

    hits = [t for t in data.get("tasks", []) if _hit(t.get("title", ""), q) or _hit(t.get("notes", ""), q) or any(_hit(x, q) for x in t.get("tags", []))]
    hits.sort(key=lambda t: (t["done"], L.sort_key(t)))
    return [
        {"id": t["id"], "title": t["title"], "done": t["done"], "due": t.get("due"), "time": t.get("time"),
         "list": L.list_name(data, t.get("list_id", "inbox")), "url": f"/apps/tasks/{file_id}"}
        for t in hits[:limit]
    ]


@router.get("/search")
async def search(
    q: str = Query(..., min_length=1, max_length=200),
    limit: int = Query(5, ge=1, le=20),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict[str, Any]:
    from app.calendars import lookup
    from app.items import service

    term = q.strip().lower()
    if len(term) < 2:
        return {"events": [], "contacts": [], "tasks": [], "tags": [], "mail": [], "notes": [], "porch": []}
    events = [
        {"id": e["id"], "event_id": e["event_id"], "title": e["title"], "start": e["start"], "all_day": e["all_day"],
         "location": e.get("location") or "", "url": f"/calendar?event={e['event_id']}"}
        for e in await lookup.search(db, user, q, limit=limit * 2)
        if not e.get("busy_only")
    ][:limit]
    contacts: list[dict] = []
    from app.people.house import cards, joined

    house = await cards(db, user)
    for i, (row, doc) in enumerate(await service.list_items(db, user, "contacts", limit=5, archives=False)):
        known = joined((doc.data or {}).get("contacts", []), house, add=i == 0)
        contacts += search_contacts(row.id, {"contacts": known}, term.lstrip("#"), limit)
    tasks: list[dict] = []
    for row, doc in await service.list_items(db, user, "tasks", limit=5, archives=False):
        tasks += search_tasks(row.id, doc.data or {}, term.lstrip("#"), limit)
    # Shared tags (#tags): matching tags, and events carrying one by name.
    from app.tags import search_hook

    tags, tagged_events = await search_hook.everyday(db, user, term, limit, {e["event_id"] for e in events})
    events = (events + tagged_events)[:limit]
    notes: list[dict] = []
    try:
        # Notes (app/notes): only notes you can open.
        from app.notes.today import search as notes_search

        notes = await notes_search(db, user, q.strip(), limit)
    except Exception:  # noqa: BLE001 — the other results still matter
        logger.exception("notes search failed")
    mail: list[dict] = []
    try:
        from app.mail.apps import quick_search

        mail = await quick_search(db, user, q.strip(), limit)
    except Exception:  # noqa: BLE001 — the other results still matter
        logger.exception("mail search failed")
    porch: list[dict] = []
    try:
        from app.porch.search import quick as porch_quick

        porch = await porch_quick(db, user, q.strip(), limit)
    except Exception:  # noqa: BLE001
        logger.exception("porch search failed")
    return {"events": events, "contacts": contacts[:limit], "tasks": tasks[:limit], "tags": tags, "mail": mail, "notes": notes, "porch": porch}
