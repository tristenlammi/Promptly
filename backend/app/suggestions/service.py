"""The suggestions Today shows, and what their one button does."""
from __future__ import annotations

import copy
import uuid
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

from app.mail.models import MailAccount

from .models import Suggestion
from .scan import choice

# What Today is sent: it shows up to five, and the next is there as soon as one is answered.
SHOWN = 10
BIRTHDAY_FROM, BIRTHDAY_TO = 3, 14  # days ahead: time enough to still get something
SETTING, NOT_NOW = "suggestions", "suggestions_offer_closed"


def _out(s: Suggestion) -> dict[str, Any]:
    d = s.details or {}
    return {
        "id": str(s.id), "kind": s.kind, "title": s.title, "day": s.day.isoformat(), "end": d.get("end") or s.day.isoformat(),
        "time": d.get("time") or "", "end_time": d.get("end_time") or "", "place": d.get("place") or "", "note": d.get("note") or "",
        "url": d.get("url") or "", "from": d.get("from") or "", "about": d.get("about") or "mail",
        # What it is about, for the brief above it (``today/brief.py``): it says so there, or here, not both.
        "key": f"suggestion:{s.key}" if d.get("about") == "birthday" else "",
    }


async def _birthdays(db: AsyncSession, user: User, today: date) -> None:
    """Someone in your Contacts has a birthday coming: a reminder to get something."""
    from app.items.kinds.contacts import logic as L
    from app.today.core import _primary, item_url

    found = await _primary(db, user, "contacts")
    if not found:
        return
    base = item_url("contacts", found[0].id)
    for x in L.upcoming_dates(found[1].data or {}, today, BIRTHDAY_TO, others=False):
        if x["in_days"] < BIRTHDAY_FROM or not x["name"].strip():
            continue
        await _birthday(db, user, x, f"{base}?c={x['contact_id']}", today)


def birthday_key(contact_id: str, year: int) -> str:
    return f"birthday:{contact_id}:{year}"[:200]


async def _birthday(db: AsyncSession, user: User, x: dict[str, Any], url: str, today: date) -> None:
    day = date.fromisoformat(x["date"])
    await db.execute(insert(Suggestion).values(
        id=uuid.uuid4(), user_id=user.id, key=birthday_key(x["contact_id"], day.year), kind="task",
        title=f"Get something for {x['name']}"[:200], day=max(today, day - timedelta(days=2)),
        details={"about": "birthday", "from": x["name"][:120], "birthday": day.isoformat(), "url": url},
    ).on_conflict_do_nothing(constraint="uq_suggestions_user_key"))


async def answered(db: AsyncSession, user: User) -> set[str]:
    """The birthdays whose suggestion was taken or put away: not brought up again."""
    rows = await db.execute(select(Suggestion.key).where(Suggestion.user_id == user.id, Suggestion.state != "new", Suggestion.key.startswith("birthday:")))
    return set(rows.scalars())


async def remind_of_birthday(db: AsyncSession, user: User, contact_id: str, today: date) -> dict[str, Any]:
    """The brief's "Remind me to get one": the same as that suggestion's button,
    also for people who don't use Suggestions."""
    from app.items.kinds.contacts import logic as L
    from app.today.core import _primary, item_url

    found = await _primary(db, user, "contacts")
    people = L.upcoming_dates(found[1].data or {}, today, BIRTHDAY_TO, others=False) if found else []
    x = next((p for p in people if p["contact_id"] == contact_id), None)
    if x is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="That birthday isn't there any more.")
    await _birthday(db, user, x, f"{item_url('contacts', found[0].id)}?c={contact_id}", today)
    key = birthday_key(contact_id, date.fromisoformat(x["date"]).year)
    sid = await db.scalar(select(Suggestion.id).where(Suggestion.user_id == user.id, Suggestion.key == key))
    return await accept(db, user, sid) | {"id": str(sid)}


async def section(db: AsyncSession, user: User, today: date, tz: Any) -> dict[str, Any] | None:
    """For Today. ``on`` False: they're off, and may be offered once."""
    from app.mail.bookings import _alike
    from app.today.core import _primary, occurrences_between

    if choice(user) is None:
        if (user.settings or {}).get(NOT_NOW) or not await db.scalar(select(MailAccount.id).where(MailAccount.user_id == user.id).limit(1)):
            return None
        return {"on": False, "items": [], "more": 0}
    await _birthdays(db, user, today)
    await db.commit()
    rows = (await db.execute(
        select(Suggestion).where(Suggestion.user_id == user.id, Suggestion.state == "new", Suggestion.day >= today).order_by(Suggestion.day, Suggestion.created_at).limit(30)
    )).scalars().all()
    # Already on your calendar, or in Tasks from that same email.
    events = [r for r in rows if r.kind == "event"]
    busy = await occurrences_between(db, user, events[0].day, events[-1].day, tz) if events else []
    tasks = await _primary(db, user, "tasks") if any(r.kind == "task" for r in rows) else None
    notes = [t.get("notes") or "" for t in (tasks[1].data or {}).get("tasks", [])] if tasks else []

    def known(s: Suggestion) -> bool:
        url = (s.details or {}).get("url") or ""
        if s.kind == "task":
            return bool(url) and any(url in n for n in notes)
        return any(
            (url and url in (o.get("description") or "")) or (first == s.day and _alike(o.get("title") or "", f"{s.title} {(s.details or {}).get('from') or ''}"))
            for o, first, _last in busy
        )

    left = [s for s in rows if not known(s)]
    return {"on": True, "items": [_out(s) for s in left[:SHOWN]], "more": max(0, len(left) - SHOWN)}


async def urls(db: AsyncSession, user: User) -> set[str]:
    """The conversations something was suggested for, whatever became of it."""
    rows = (await db.execute(select(Suggestion.details["url"].astext).where(Suggestion.user_id == user.id, Suggestion.kind.in_(("event", "task"))))).scalars()
    return {u for u in rows if u}


async def _mine(db: AsyncSession, user: User, sid: uuid.UUID) -> Suggestion:
    got = await db.scalar(select(Suggestion).where(Suggestion.id == sid, Suggestion.user_id == user.id).with_for_update())
    if got is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="That suggestion isn't there any more.")
    return got


async def _task(db: AsyncSession, user: User, action: str, args: dict[str, Any]) -> tuple[str, Any]:
    from app.items import service
    from app.items.registry import get_spec

    row, _ = await service.open_app(db, user, "tasks")
    row, doc, _access = await service.load(db, user, row.id, lock=True)
    spec = get_spec("tasks")
    data = copy.deepcopy(doc.data)
    outcome = await service.run_action(service.make_context(db, user, row.id, spec), spec, data, action, args)
    await service.save_data(db, user, row, doc, data, base_revision=None)
    return str(row.id), outcome


async def accept(db: AsyncSession, user: User, sid: uuid.UUID) -> dict[str, Any]:
    """The one button: into the calendar, or into Tasks."""
    s = await _mine(db, user, sid)
    if s.state == "done":
        raise HTTPException(status.HTTP_409_CONFLICT, detail="That's already added.")
    d = s.details or {}
    note = "\n".join(x for x in (d.get("note"), f"From an email: {d['url']}" if d.get("about", "mail") == "mail" and d.get("url") else "") if x)
    if s.kind == "event":
        from app.calendars import service as calendar

        end = d.get("end") or s.day.isoformat()
        timed = bool(d.get("time"))
        if timed:
            zone = ZoneInfo(calendar.core.user_tz(user))
            start_at = datetime.fromisoformat(f"{s.day.isoformat()}T{d['time']}").replace(tzinfo=zone)
            end_at = datetime.fromisoformat(f"{end}T{d['end_time']}").replace(tzinfo=zone) if d.get("end_time") else start_at + timedelta(hours=1)
        event = await calendar.create_event(db, user, calendar.EventFields(
            title=s.title, description=note, location=d.get("place") or "", all_day=not timed,
            start=start_at.isoformat() if timed else s.day.isoformat(), end=end_at.isoformat() if timed else end,
        ), ping_guests=False)
        s.made = {"event_id": str(event.id)}
        url = f"/calendar?event={event.id}"
    else:
        about = d.get("about") == "birthday"
        words = f"{d.get('from')}'s birthday is on {date.fromisoformat(d['birthday']):%A %d %B}.".replace(" 0", " ") if about and d.get("birthday") else note
        file_id, outcome = await _task(db, user, "add_tasks", {"tasks": [{"title": s.title, "notes": words, "due": s.day.isoformat(), **({"time": d["time"]} if d.get("time") else {})}]})
        s.made = {"file_id": file_id, "task_id": _made_id(outcome)}
        url = f"/apps/tasks/{file_id}"
    s.state = "done"
    await db.commit()
    return {"url": url, "undo": bool(s.made.get("event_id") or s.made.get("task_id"))}


def _made_id(outcome: Any) -> str | None:
    rows = outcome.result
    return str(rows[0]["id"]) if isinstance(rows, list) and rows else None


async def dismiss(db: AsyncSession, user: User, sid: uuid.UUID) -> None:
    s = await _mine(db, user, sid)
    if s.state == "new":
        s.state = "dismissed"
    await db.commit()


async def undo(db: AsyncSession, user: User, sid: uuid.UUID) -> None:
    """Takes back what the button added, or a cross that was pressed by mistake."""
    from app.items.spec import ActionError

    s = await _mine(db, user, sid)
    made = s.made or {}
    if s.state == "done" and made.get("event_id"):
        from app.calendars import service as calendar

        try:
            await calendar.delete_event(db, user, uuid.UUID(made["event_id"]))
        except HTTPException:
            pass  # Gone from the calendar already.
    elif s.state == "done" and made.get("task_id"):
        try:
            await _task(db, user, "delete_tasks", {"tasks": [made["task_id"]]})
        except ActionError:
            pass  # Gone from Tasks already.
    s.state, s.made = "new", None
    await db.commit()
