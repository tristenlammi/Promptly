"""What a person's page and the Contacts list say about being in touch.

    GET /api/people/nudges                     who you asked to be nudged about: the last time, and when you'll next see them;
                                               and which of your contacts are on this Promptly
    GET /api/people/{u|c|p}/…/moments          one person: the last calls, emails and plans, and what's coming

For the person's own eyes: the day of the last Rooms message counts here
(``rooms_day.py``). Nothing that reaches a model may use this file.
"""
from __future__ import annotations

import uuid
from datetime import date, timedelta
from typing import Any

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db

from . import rooms_day, touch
from .directory import Person
from .touch import Who

router = APIRouter()

#: "You're both at dinner on Friday" is said this many days ahead.
SOON = 14
AHEAD = 120
MAX_MOMENTS = 30


def event_out(o: dict[str, Any], first: date, last: date) -> dict[str, Any]:
    return {
        "kind": "plan", "id": f"plan:{o['event_id']}:{first.isoformat()}", "at": str(o.get("start")), "day": first.isoformat(), "last_day": last.isoformat(),
        "all_day": bool(o.get("all_day")), "title": o.get("title") or "Untitled event", "place": o.get("location") or "", "url": f"/calendar?event={o['event_id']}",
    }


@router.get("/nudges")
async def nudges(db: AsyncSession = Depends(get_db), viewer: User = Depends(get_current_user)) -> dict[str, Any]:
    """``last``: contact id → ``{day, how}``, and ``soon``: the next plan with
    them in the coming two weeks, for everyone with a nudge. ``users``: contact
    id → their account here (linked by you, or the same email), so the list
    knows where a message goes."""
    from app.items import service as items

    from .directory import match_accounts
    from .house import cards, joined
    from .router import _user_out

    found = await items.primary_file(db, viewer, "contacts")
    everyone = joined((found[1].data or {}).get("contacts", []) if found else [], await cards(db, viewer))
    users = {k: _user_out(u) for k, (u, _how) in (await match_accounts(db, viewer, everyone)).items()}
    contacts = [c for c in everyone if c.get("cadence_days")]
    who = await touch.who_of(db, viewer, contacts) if contacts else []
    last = await rooms_day.touched(db, viewer, contacts, who=who) if contacts else {}
    _tz, _now, today = touch.clock(viewer)
    ahead = await touch.safe(db, "calendar", lambda: touch.plans(db, viewer, who, today, today + timedelta(days=SOON)), []) if who else []
    soon: dict[str, Any] = {}
    for key, o, a, b in ahead:
        soon.setdefault(key, event_out(o, a, b))
    return {"last": {k: {"day": t.day, "how": t.how} for k, t in last.items()}, "soon": soon, "users": users}


async def moments_of(db: AsyncSession, viewer: User, p: Person) -> dict[str, Any]:
    from .directory import _emails

    is_me = p.user is not None and p.user.id == viewer.id
    if is_me:
        return {"last": None, "coming": [], "moments": []}
    contact = p.contact or {"id": "them"}
    emails = [*_emails(contact), *([p.user.email.strip().lower()] if p.user is not None and p.user.email else [])]
    who = Who(contact["id"], p.name, p.user.id if p.user else None, tuple(dict.fromkeys(emails)))
    last = (await rooms_day.touched(db, viewer, [contact], who=[who])).get(who.key)
    _tz, now, today = touch.clock(viewer)
    calls = await touch.safe(db, "calls", lambda: touch.calls_with(db, viewer, who.user_id), []) if who.user_id else []
    emails_ = await touch.safe(db, "mail", lambda: touch.emails_with(db, viewer, who), [])
    plans = await touch.safe(db, "calendar", lambda: touch.plans(db, viewer, [who], today - touch.PLANS_BACK, today + timedelta(days=AHEAD)), [])
    coming: list[dict[str, Any]] = []
    past: list[dict[str, Any]] = []
    seen: set[str] = set()
    for _k, o, a, b in plans:
        ends = touch.moment(o.get("end"))
        if b > today or (b == today and (o.get("all_day") or ends is None or ends > now)):
            if str(o["event_id"]) not in seen:  # a repeating one: the next time it's on
                seen.add(str(o["event_id"]))
                coming.append(event_out(o, a, b))
        else:
            past.append(event_out(o, a, b))
    logged = [
        {"kind": "logged", "id": f"logged:{i['id']}", "at": i["date"], "day": i["date"], "type": i.get("type") or "other", "title": i.get("notes") or ""}
        for i in contact.get("interactions", [])[:MAX_MOMENTS]
    ]
    moments = sorted([*calls, *emails_, *past[-15:], *logged], key=lambda m: (m["day"], str(m["at"])), reverse=True)
    return {"last": {"day": last.day, "how": last.how} if last else None, "coming": coming[:12], "moments": moments[:MAX_MOMENTS]}


@router.get("/u/{user_id}/moments")
async def by_user(user_id: uuid.UUID, db: AsyncSession = Depends(get_db), viewer: User = Depends(get_current_user)) -> dict[str, Any]:
    from .router import _by_user

    return await moments_of(db, viewer, await _by_user(db, viewer, user_id))


@router.get("/c/{file_id}/{contact_id}/moments")
async def by_contact(file_id: uuid.UUID, contact_id: str, db: AsyncSession = Depends(get_db), viewer: User = Depends(get_current_user)) -> dict[str, Any]:
    from .router import _by_contact

    return await moments_of(db, viewer, await _by_contact(db, viewer, file_id, contact_id[:40]))


@router.get("/p/{person_id}/moments")
async def by_photos(person_id: uuid.UUID, db: AsyncSession = Depends(get_db), viewer: User = Depends(get_current_user)) -> dict[str, Any]:
    from .router import _by_photo_person

    return await moments_of(db, viewer, await _by_photo_person(db, viewer, person_id))
