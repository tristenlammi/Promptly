"""Finding a trip, event or person by what it's called: for Ctrl+K and for
the assistant ("What do I need for Saturday's trip?"). Only the viewer's own
view: trips they can open, events they can see, people they know."""
from __future__ import annotations

from datetime import date, timedelta
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

from . import rules
from .subject import _clock, _date

# What people put around a name when they ask about it.
_FILLER = frozenset("the a an my our trip trips event person to in on for with about of everything s".split())


def _words(q: str) -> list[str]:
    return [w for w in rules.norm(q).split() if w not in _FILLER]


def _match(words: list[str], hay: str) -> int:
    """0 no; more is better: every word starts a word of the text."""
    have = hay.split()
    if not words or not all(any(h.startswith(w) for h in have) for w in words):
        return 0
    return 3 if hay.startswith(" ".join(words)) else 2 if set(words) <= set(have) else 1


async def trips(db: AsyncSession, user: User, words: list[str], *, day: date | None = None) -> list[dict[str, Any]]:
    from app.items import service as items
    from app.items.kinds.trip.trips import title_of
    from app.places.core import _trip_files

    _tz, _now, today = _clock(user)
    out = []
    for row, doc in await _trip_files(db, user):
        await items.upgrade(db, doc)
        for t in (doc.data or {}).get("trips", []):
            start, end = _date(t.get("start")), _date(t.get("end") or t.get("start"))
            if day is not None and (start is None or end is None or not start <= day <= end):
                continue
            places = [d.get("name") or "" for d in t.get("destinations") or []]
            score = _match(words, rules.norm(" ".join([title_of(t), *places, *(d.get("country") or "" for d in t.get("destinations") or [])]))) if words else 1
            if not score:
                continue
            past = end is not None and end < today
            detail = " · ".join(x for x in (rules.span_text(start, end) + f" {start.year}" if start and end else "", ", ".join(places[:3])) if x)
            # Now and next first, then without days, then the latest past ones.
            near = abs((start - today).days) if start else 5000
            out.append({"kind": "trip", "id": f"{row.id}:{t['id']}", "title": title_of(t), "detail": detail or "Trip", "emoji": t.get("emoji") or "✈️", "thumb": None,
                        "url": f"/apps/trip/{row.id}?trip={t['id']}", "past": past, "_sort": (past, -score, near)})
    out.sort(key=lambda x: x["_sort"])
    return out


async def people(db: AsyncSession, user: User, words: list[str]) -> list[dict[str, Any]]:
    from app.people.directory import directory
    from app.people.router import _crop

    out = []
    seen: set[str] = set()

    def add(kind: str, id_: str, name: str, detail: str, url: str, thumb: str | None) -> None:
        score = _match(words, rules.norm(name))
        if score and id_ not in seen:
            seen.add(id_)
            out.append({"kind": kind, "id": id_, "title": name, "detail": detail, "emoji": None, "thumb": thumb, "url": url, "past": False, "_sort": (-score, name.lower())})

    known: set[Any] = set()
    for p in await directory(db, user):
        if p.user is not None:
            known.add(p.user.id)
        detail = p.label or ("On Promptly" if p.user is not None else (p.contact or {}).get("company") or "Contact" if p.contact else "In your photos")
        if p.contact is not None:
            id_ = f"{p.file_id}:{p.contact['id']}"
            add("contact", id_, p.name, detail, f"/people/c/{id_.replace(':', '/')}", _crop(p.cover, user))
        elif p.person_id is not None:
            add("person", str(p.person_id), p.name, detail, f"/people/p/{p.person_id}", _crop(p.cover, user))
    from sqlalchemy import select

    q = select(User).where(User.disabled.is_(False), User.id != user.id).order_by(User.username).limit(500)
    for u in (await db.execute(q)).scalars():
        if u.id not in known:
            add("user", str(u.id), u.username, "On Promptly", f"/people/u/{u.id}", None)
    out.sort(key=lambda x: x["_sort"])
    return out


async def events(db: AsyncSession, user: User, words: list[str], *, day: date | None = None) -> list[dict[str, Any]]:
    from app.today.core import occurrences_between

    tz, _now, today = _clock(user)
    first, last = (day, day) if day is not None else (today - timedelta(days=30), today + timedelta(days=365))
    out = []
    seen: set[str] = set()
    for o, a, b in await occurrences_between(db, user, first, last, tz):
        eid = str(o["event_id"])
        score = _match(words, rules.norm(o.get("title"))) if words else 1
        if not score or (eid in seen and not b >= today):
            continue
        row = {"kind": "event", "id": eid, "title": o.get("title") or "Untitled event", "detail": rules.span_text(a, b), "emoji": None, "thumb": None, "on": a.isoformat(),
               "url": f"/calendar?event={eid}", "past": b < today, "_sort": (b < today, -score, abs((a - today).days))}
        if eid in seen:
            # A repeating one: the next time it's on.
            i = next(i for i, x in enumerate(out) if x["id"] == eid)
            if row["_sort"] < out[i]["_sort"]:
                out[i] = row
            continue
        seen.add(eid)
        out.append(row)
    out.sort(key=lambda x: x["_sort"])
    return out


async def find(db: AsyncSession, user: User, q: str, *, kinds: tuple[str, ...] = ("trip", "person"), day: date | None = None, limit: int = 5) -> list[dict[str, Any]]:
    words = _words(q) if q.strip() else []
    if not words and day is None and kinds != ("trip",):
        return []  # nothing to go by (just "my trip" means the next one)
    out: list[dict[str, Any]] = []
    if "trip" in kinds:
        out += (await trips(db, user, words, day=day))[:limit]
    if "event" in kinds:
        out += (await events(db, user, words, day=day))[:limit]
    if "person" in kinds and words:
        out += (await people(db, user, words))[:limit]
    return [{k: v for k, v in x.items() if k != "_sort"} for x in out]


__all__ = ["events", "find", "people", "trips"]
