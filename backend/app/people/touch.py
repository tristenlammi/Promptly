"""When you were last in touch with someone: your calls on Promptly, your email
and the plans in your calendar, without you writing anything down.

Worked out when it's asked for and never stored. Everything is the viewer's
own: calls they were in, their mailboxes, events they can see. The assistant
may use this file. The day of the last message in Rooms is NOT here: it's in
``rooms_day.py``, for the person's own eyes.
"""
from __future__ import annotations

import logging
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

logger = logging.getLogger("promptly.people.touch")

#: How far back is looked. Longer ago than this reads as "a long while".
BACK = timedelta(days=400)
#: Repeating events are worked out one by one, so plans are looked at less far back.
PLANS_BACK = timedelta(days=200)


@dataclass(frozen=True)
class Touch:
    day: str  # YYYY-MM-DD in the viewer's time zone
    how: str  # call | email | plan | logged | rooms


@dataclass(frozen=True)
class Who:
    """One person to look for. ``key`` is the caller's own (a contact id)."""

    key: str
    name: str = ""
    user_id: uuid.UUID | None = None
    emails: tuple[str, ...] = ()


def clock(viewer: User) -> tuple[Any, datetime, date]:
    from app.today.core import zone_of

    tz = zone_of(viewer)
    now = datetime.now(tz)
    return tz, now, now.date()


async def who_of(db: AsyncSession, viewer: User, contacts: list[dict]) -> list[Who]:
    """The accounts and addresses of these contacts of the viewer's."""
    from app.items.kinds.contacts.logic import display_name

    from .directory import _emails, match_accounts

    matched = await match_accounts(db, viewer, contacts)
    out = []
    for c in contacts:
        u = matched.get(c["id"], (None, ""))[0]
        emails = [*_emails(c), *([u.email.strip().lower()] if u is not None and u.email else [])]
        out.append(Who(c["id"], display_name(c), u.id if u else None, tuple(dict.fromkeys(emails))))
    return out


# ------------------------------------------------------------------ the three sources


async def _calls(db: AsyncSession, viewer: User, who: list[Who]) -> dict[str, date]:
    """A call you were both in (one nobody answered doesn't count)."""
    ids: dict[uuid.UUID, list[str]] = {}
    for w in who:
        if w.user_id and w.user_id != viewer.id:
            ids.setdefault(w.user_id, []).append(w.key)
    if not ids:
        return {}
    tz, now, _today = clock(viewer)
    rows = await db.execute(
        text(
            "SELECT them.user_id AS uid, max(c.started_at) AS at FROM call_participants me "
            "JOIN calls c ON c.id = me.call_id AND c.kind = 'dm' AND c.answered_at IS NOT NULL AND c.started_at > :since "
            "JOIN call_participants them ON them.call_id = c.id AND them.user_id = ANY(:ids) AND them.first_joined_at IS NOT NULL "
            "WHERE me.user_id = :me AND NOT me.hidden AND me.first_joined_at IS NOT NULL GROUP BY them.user_id"
        ),
        {"me": viewer.id, "ids": list(ids), "since": now - BACK},
    )
    return {key: r.at.astimezone(tz).date() for r in rows for key in ids[r.uid]}


async def _mail(db: AsyncSession, viewer: User, who: list[Who]) -> dict[str, date]:
    """The newest email from them, or from you to them. Newsletters don't count."""
    from app.mail.router import _SEARCHABLE, _my_account_ids
    from app.together.sources import _any_phrase

    accounts = await _my_account_ids(db, viewer)
    mine = {str(a).lower() for a in (await db.execute(text("SELECT email FROM mail_accounts WHERE id = ANY(:a)"), {"a": accounts})).scalars()}
    keys: dict[str, list[str]] = {}
    for w in who:
        for e in w.emails:
            if e not in mine:
                keys.setdefault(e, []).append(w.key)
    if not accounts or not keys:
        return {}
    tz, now, _today = clock(viewer)
    found: dict[str, datetime] = {}
    addrs = list(keys)
    for i in range(0, len(addrs), 40):
        part = addrs[i : i + 40]
        params: dict[str, Any] = {"accounts": accounts, "emails": part, "since": now - BACK}
        rows = await db.execute(
            text(
                "SELECT lower(m.from_addr) AS addr, max(m.sent_at) AS at FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id "
                f"WHERE m.account_id = ANY(:accounts) AND f.role NOT IN ('trash', 'spam', 'drafts') AND {_SEARCHABLE} @@ {_any_phrase(part, params)} "
                "AND lower(m.from_addr) = ANY(:emails) AND m.unsubscribe = '' AND m.sent_at > :since GROUP BY 1"
            ),
            params,
        )
        for r in rows:
            found[r.addr] = max(found.get(r.addr, r.at), r.at)
    # What you sent: a mailbox has one Sent folder, read by date.
    rows = await db.execute(
        text(
            "SELECT lower(x->>'addr') AS addr, max(s.sent_at) AS at FROM (SELECT m.to_addrs, m.cc_addrs, m.sent_at FROM mail_messages m "
            " WHERE m.folder_id = ANY(ARRAY(SELECT id FROM mail_folders WHERE account_id = ANY(:accounts) AND role = 'sent')) AND m.sent_at > :since "
            " ORDER BY m.sent_at DESC LIMIT 3000) AS s, jsonb_array_elements(s.to_addrs || s.cc_addrs) AS x "
            "WHERE lower(x->>'addr') = ANY(:emails) GROUP BY 1"
        ),
        {"accounts": accounts, "emails": addrs, "since": now - BACK},
    )
    for r in rows:
        found[r.addr] = max(found.get(r.addr, r.at), r.at)
    out: dict[str, date] = {}
    for addr, at in found.items():
        day = min(at, now).astimezone(tz).date()
        for k in keys.get(addr, []):
            out[k] = max(out.get(k, day), day)
    return out


async def _guests(db: AsyncSession, emails: list[str]) -> set[tuple[str, str]]:
    if not emails:
        return set()
    rows = await db.execute(
        text("SELECT event_id, lower(email) AS email FROM cal_external_guests WHERE lower(email) = ANY(:e) AND status <> 'declined' LIMIT 5000"), {"e": emails}
    )
    return {(str(r.event_id), r.email) for r in rows}


async def plans(db: AsyncSession, viewer: User, who: list[Who], first: date, last: date) -> list[tuple[str, dict, date, date]]:
    """(key, event, first day, last day) for every event with one of them,
    soonest first: they're invited or organise it, or its title names them in
    full ("Dinner with Priya Shah"; a first name alone says too little)."""
    from app.today.core import occurrences_between
    from app.together.rules import PersonFacts, has, norm
    from app.together.sources import _people_at

    tz, _now, _today = clock(viewer)
    rows = await occurrences_between(db, viewer, first, last, tz)
    guests = await _guests(db, [e for w in who for e in w.emails])
    people = [(w, str(w.user_id or ""), PersonFacts(w.name).full) for w in who if w.user_id != viewer.id]
    out = []
    for o, a, b in rows:
        at, eid, title = _people_at(o), str(o["event_id"]), norm(o.get("title"))
        out += [
            (w.key, o, a, b) for w, uid, full in people
            if (uid and uid in at) or any((eid, e) in guests for e in w.emails) or (full and has(full, title))
        ]
    out.sort(key=lambda x: (x[2], str(x[1].get("start"))))
    return out


async def _plans(db: AsyncSession, viewer: User, who: list[Who]) -> dict[str, date]:
    _tz, now, today = clock(viewer)
    out: dict[str, date] = {}
    for key, o, _a, b in await plans(db, viewer, who, today - PLANS_BACK, today):
        # Tonight's dinner hasn't happened yet.
        if not o.get("all_day") and moment(o.get("start")) and moment(o["start"]) > now:
            continue
        day = min(b, today)
        out[key] = max(out.get(key, day), day)
    return out


def moment(v: Any) -> datetime | None:
    try:
        return datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    except ValueError:
        return None


# ------------------------------------------------------------------ one person, in more detail


async def calls_with(db: AsyncSession, viewer: User, user_id: uuid.UUID, limit: int = 15) -> list[dict[str, Any]]:
    """Your calls with them, newest first: the same ones your call history shows."""
    rows = await db.execute(
        text(
            "SELECT c.id, c.media, c.started_at, c.answered_at, c.ended_at, c.started_by, me.ring, r.kind AS room FROM call_participants me "
            "JOIN calls c ON c.id = me.call_id AND c.kind = 'dm' AND c.ended_at IS NOT NULL JOIN rooms r ON r.id = c.room_id "
            "WHERE me.user_id = :me AND NOT me.hidden AND EXISTS (SELECT 1 FROM call_participants t WHERE t.call_id = c.id AND t.user_id = :them "
            " AND (r.kind = 'dm' OR t.first_joined_at IS NOT NULL)) ORDER BY c.started_at DESC LIMIT :n"
        ),
        {"me": viewer.id, "them": user_id, "n": limit},
    )
    tz, _now, _today = clock(viewer)
    out = []
    for r in rows:
        seconds = int((r.ended_at - r.answered_at).total_seconds()) if r.answered_at else 0
        out.append({
            "kind": "call", "id": f"call:{r.id}", "at": r.started_at.isoformat(), "day": r.started_at.astimezone(tz).date().isoformat(), "video": r.media == "video",
            "group": r.room != "dm", "mine": r.started_by == viewer.id, "answered": bool(r.answered_at) and (r.started_by == viewer.id or r.ring == "answered"), "seconds": seconds,
        })
    return out


async def emails_with(db: AsyncSession, viewer: User, who: Who, limit: int = 15) -> list[dict[str, Any]]:
    """The conversations you had by email, by who wrote last and when."""
    from app.together import rules
    from app.together.sources import _person_mail
    from app.together.subject import Subject

    if not who.emails:
        return []
    tz, now, today = clock(viewer)
    s = Subject(refs=[("person", who.key)], title=who.name, href="", emoji=None, today=today, now=now, tz=tz, person=rules.PersonFacts(who.name, list(who.emails)))
    out = []
    for i in (await _person_mail(db, viewer, s)).items[:limit]:
        at = moment(i.when)
        if at is not None:
            out.append({"kind": "email", "id": f"email:{i.id}", "at": i.when, "day": at.astimezone(tz).date().isoformat(), "title": i.title, "from_them": i.why.startswith("From "), "url": i.href})
    return out


# ------------------------------------------------------------------ all of them


async def safe(db: AsyncSession, what: str, fn: Callable[[], Awaitable[Any]], empty: Any) -> Any:
    """One app's trouble never hides the others."""
    try:
        async with db.begin_nested():
            return await fn()
    except Exception:  # noqa: BLE001
        logger.warning("in touch: %s couldn't be read", what, exc_info=True)
        return empty


def newest(*found: tuple[str, dict[str, Any]]) -> dict[str, Touch]:
    """The latest day for each person, and what it was."""
    out: dict[str, Touch] = {}
    for how, days in found:
        for key, day in days.items():
            iso = day if isinstance(day, str) else day.isoformat()
            if key not in out or iso > out[key].day:
                out[key] = Touch(iso, how)
    return out


async def last(db: AsyncSession, viewer: User, contacts: list[dict], *, who: list[Who] | None = None) -> dict[str, Touch]:
    """Contact id → the last time you were in touch, by call, email, plan or
    something you wrote down. Never says anything about Rooms."""
    from app.items.kinds.contacts.logic import last_logged

    who = who if who is not None else await who_of(db, viewer, contacts)
    if not who:
        return {}
    return newest(
        ("call", await safe(db, "calls", lambda: _calls(db, viewer, who), {})),
        ("plan", await safe(db, "calendar", lambda: _plans(db, viewer, who), {})),
        ("email", await safe(db, "mail", lambda: _mail(db, viewer, who), {})),
        ("logged", {c["id"]: d for c in contacts if (d := last_logged(c))}),
    )


__all__ = ["Touch", "Who", "calls_with", "clock", "emails_with", "last", "moment", "newest", "plans", "safe", "who_of"]
