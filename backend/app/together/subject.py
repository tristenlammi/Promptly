"""The thing a page is about, as the viewer may see it, and what the rules
need to know of it (:class:`rules.TripFacts` …).

Seeing it at all goes through the app's own access rule; anything the viewer
can't open is :class:`NotHere`, whatever the reason.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.links import refs

from . import rules

KINDS = ("trip", "event", "contact", "person", "user")

Ref = tuple[str, str]


class NotHere(Exception):
    """It doesn't exist, or it isn't the viewer's to see."""


@dataclass
class Subject:
    #: What its links and "Not this" are kept under, the main one first (a
    #: person can be a contact, a face in Photos and an account at once).
    refs: list[Ref]
    title: str
    href: str
    emoji: str | None
    today: date
    now: datetime
    tz: ZoneInfo
    trip: rules.TripFacts | None = None
    event: rules.EventFacts | None = None
    person: rules.PersonFacts | None = None
    #: The app's own data: the trip (a view the trip logic reads), the event
    #: row, or the :class:`app.people.directory.Person`.
    data: Any = None
    #: Is the viewer going on this trip (or is it theirs)?
    mine: bool = True
    #: Everyone else who can open the page.
    others: list[uuid.UUID] = field(default_factory=list)

    @property
    def kind(self) -> str:
        return self.refs[0][0]

    @property
    def id(self) -> str:
        return self.refs[0][1]

    @property
    def group(self) -> str:
        """trip, event or person."""
        return "trip" if self.trip else "event" if self.event else "person"


def _clock(user: User) -> tuple[ZoneInfo, datetime, date]:
    from app.notifications.quiet import zone_of

    tz = zone_of(user.settings)
    now = datetime.now(tz)
    return tz, now, now.date()


async def file_readers(db: AsyncSession, file_id: uuid.UUID) -> set[uuid.UUID]:
    """Everyone who can open an app file: its owner, and people it (or a
    folder it's in) was shared with."""
    from app.files.link_roles import alive_link_sql

    rows = await db.execute(
        text(
            "WITH RECURSIVE up(id) AS ("
            "  SELECT folder_id FROM files WHERE id = :f AND folder_id IS NOT NULL"
            "  UNION SELECT p.parent_id FROM file_folders p JOIN up ON p.id = up.id WHERE p.parent_id IS NOT NULL) "
            "SELECT user_id AS u FROM files WHERE id = :f "
            "UNION SELECT rg.grantee_user_id FROM resource_grants AS rg WHERE rg.grantee_user_id IS NOT NULL AND "
            f"{alive_link_sql('rg')} AND ((rg.resource_type = 'file' AND rg.resource_id = :f) "
            " OR (rg.resource_type = 'folder' AND rg.resource_id IN (SELECT id FROM up)))"
        ),
        {"f": file_id},
    )
    return {r.u for r in rows if r.u is not None}


# ------------------------------------------------------------------- trips


def _date(s: Any) -> date | None:
    try:
        return date.fromisoformat(str(s)[:10]) if s else None
    except ValueError:
        return None


def trip_facts(trip: dict, siblings: list[dict]) -> rules.TripFacts:
    from app.items.kinds.trip.trips import title_of

    spots = [rules.Spot(d.get("name") or "", d.get("country") or "", d.get("lat"), d.get("lng")) for d in trip.get("destinations") or []]
    live = [b for b in trip.get("bookings") or [] if b.get("status") != "cancelled"]
    flights = []
    for b in live:
        n = "".join(c for c in (b.get("number") or "") if c.isalnum())
        if b.get("type") == "flight" and 3 <= len(n) <= 6 and n[:2].isalnum() and n[2:].isdigit() and any(c.isalpha() for c in n[:2]):
            flights.append(rules.Flight(n.lower(), n.upper(), _date(b.get("start"))))
    start, end = _date(trip.get("start")), _date(trip.get("end") or trip.get("start"))
    facts = rules.TripFacts(
        title=title_of(trip),
        start=start,
        end=end,
        spots=spots,
        refs=rules.usable_refs(b.get("confirmation") for b in live),
        flights=flights,
        booked=[
            rules.Booked(b.get("title") or "", b.get("provider") or "", b.get("address") or "", b.get("cost_minor"), (b.get("currency") or trip.get("home_currency") or "").upper())
            for b in live
        ],
        people={},
        user_ids={str(x["user_id"]): x.get("name") or "" for x in trip.get("travellers") or [] if x.get("user_id")},
    )
    mine = {n for n, _ in (*facts.names, *facts.wordy)}
    for other in siblings:
        if other.get("id") == trip.get("id"):
            continue
        s, e = _date(other.get("start")), _date(other.get("end") or other.get("start"))
        if s is None or e is None:
            continue
        names, wordy = rules.trip_names(title_of(other), [rules.Spot(d.get("name") or "", d.get("country") or "") for d in other.get("destinations") or []])
        if mine & {n for n, _ in (*names, *wordy)}:
            facts.others.append((s, e))
    return facts


async def _trip(db: AsyncSession, user: User, id_: str) -> Subject:
    from app.crossapp import trips as cross
    from app.items import service as items
    from app.items.kinds.trip import logic, trips

    fid, _, tid = id_.partition(":")
    try:
        file_id = uuid.UUID(fid)
        row, doc, trip = await cross._load(db, user, file_id, tid)  # noqa: SLF001 — the trip's own way in
    except (HTTPException, ValueError):
        raise NotHere from None
    if row.trashed_at is not None:
        raise NotHere
    siblings = list((doc.data or {}).get("trips", []))
    if row.user_id != user.id:
        own = await items.primary_file(db, user, "trip")
        if own is not None:
            siblings += list((own[1].data or {}).get("trips", []))
    facts = trip_facts(trip, siblings)
    view = trips.view(doc.data or {}, trip)
    readers = await file_readers(db, file_id)
    # Who is going, so an email from them counts for more: accounts, and the
    # viewer's own contacts (only the viewer's).
    accounts = [uuid.UUID(u) for u in facts.user_ids if refs._uuid(u) and uuid.UUID(u) != user.id]  # noqa: SLF001
    if accounts:
        for u in (await db.execute(select(User).where(User.id.in_(accounts), User.disabled.is_(False)))).scalars():
            if u.email:
                facts.people[u.email.lower()] = facts.user_ids[str(u.id)] or u.username
    facts.user_ids.pop(str(user.id), None)
    contact_ids = {t["contact_id"]: t.get("name") or "" for t in trip.get("travellers") or [] if t.get("contact_id")}
    if contact_ids:
        from app.people.directory import _emails

        for _r, d in await items.list_items(db, user, "contacts", archives=False):
            for c in (d.data or {}).get("contacts", []):
                if c.get("id") in contact_ids:
                    for e in _emails(c):
                        facts.people.setdefault(e, contact_ids[c["id"]])
    tz, now, today = _clock(user)
    return Subject(
        refs=[("trip", f"{file_id}:{tid}")],
        title=trips.title_of(trip),
        href=f"/apps/trip/{file_id}?trip={tid}",
        emoji=trip.get("emoji") or "✈️",
        today=today, now=now, tz=tz,
        trip=facts,
        data=view,
        mine=row.user_id == user.id or logic.me_id(trip, str(user.id)) is not None,
        others=[u for u in readers if u != user.id],
    )


# ------------------------------------------------------------------ events


async def _event(db: AsyncSession, user: User, id_: str, on: date | None) -> Subject:
    from app.calendars import core
    from app.calendars.models import CalExternalGuest
    from app.today.core import event_days

    try:
        ev, member, att = await core.load_event(db, uuid.UUID(id_), user)
    except (HTTPException, ValueError):
        raise NotHere from None
    if core.busy_only(member, att):
        raise NotHere  # free/busy only: not even its title is theirs to see
    tz, now, today = _clock(user)
    days = event_days({"all_day": ev.all_day, "start": core.iso(ev.start_at, ev.all_day), "end": core.end_iso(ev.end_at, ev.all_day)}, tz)
    first, last = days or (ev.start_at.date(), ev.end_at.date())
    if on is not None and ev.repeat:
        last = on + (last - first)
        first = on
    atts = (await core.attendees_of(db, [ev.id])).get(ev.id, [])
    ids = {a.user_id for a in atts} | ({ev.created_by} if ev.created_by else set())
    ids.discard(user.id)
    guests: dict[str, str] = {}
    if ids:
        for u in (await db.execute(select(User).where(User.id.in_(ids), User.disabled.is_(False)))).scalars():
            if u.email:
                guests[u.email.lower()] = u.username
    for g in (await db.execute(select(CalExternalGuest).where(CalExternalGuest.event_id == ev.id))).scalars():
        guests[g.email.lower()] = g.name or g.email
    seen_by = core.people_on(ev, await core.member_ids(db, ev.calendar_id), atts)
    return Subject(
        refs=[("event", str(ev.id))],
        title=ev.title or "Event",
        href=f"/calendar?event={ev.id}",
        emoji=None,
        today=today, now=now, tz=tz,
        event=rules.EventFacts(ev.title or "", ev.location or "", first, last, bool(ev.repeat), guests),
        data=ev,
        others=[u for u in seen_by if u != user.id],
    )


# ------------------------------------------------------------------ people


async def _person(db: AsyncSession, user: User, kind: str, id_: str) -> Subject:
    from app.people import router as people
    from app.people.directory import _emails, directory

    try:
        if kind == "user":
            p = await people._by_user(db, user, uuid.UUID(id_))  # noqa: SLF001
        elif kind == "person":
            p = await people._by_photo_person(db, user, uuid.UUID(id_))  # noqa: SLF001
        else:
            fid, _, cid = id_.partition(":")
            p = await people._by_contact(db, user, uuid.UUID(fid), cid)  # noqa: SLF001
    except (HTTPException, ValueError):
        raise NotHere from None
    ids: list[Ref] = []
    if p.contact is not None and p.file_id is not None:
        ids.append(("contact", f"{p.file_id}:{p.contact['id']}"))
    if p.person_id is not None:
        ids.append(("person", str(p.person_id)))
    if p.user is not None:
        ids.append(("user", str(p.user.id)))
    emails = list(dict.fromkeys([*(_emails(p.contact) if p.contact else []), *([p.user.email.lower()] if p.user is not None and p.user.email and p.user.id != user.id else [])]))
    counts: dict[str, int] = {}
    for q in await directory(db, user):
        first = (rules.norm(q.name).split() or [""])[0]
        counts[first] = counts.get(first, 0) + 1
    tz, now, today = _clock(user)
    others: list[uuid.UUID] = []
    if ids[0][0] == "contact" and p.file_id is not None:
        others = [u for u in await file_readers(db, p.file_id) if u != user.id]
    href = {"contact": lambda i: "/people/c/" + i.replace(":", "/"), "person": lambda i: f"/people/p/{i}", "user": lambda i: f"/people/u/{i}"}
    return Subject(
        refs=ids,
        title=p.name,
        href=href[ids[0][0]](ids[0][1]),
        emoji=None,
        today=today, now=now, tz=tz,
        person=rules.PersonFacts(p.name, emails, str(p.user.id) if p.user is not None else None, counts),
        data=p,
        others=others,
    )


async def load(db: AsyncSession, user: User, kind: str, id_: str, *, on: date | None = None) -> Subject:
    if kind not in KINDS or not refs.valid(kind, id_):
        raise NotHere
    id_ = refs.normalise(kind, id_)
    if kind == "trip":
        return await _trip(db, user, id_)
    if kind == "event":
        return await _event(db, user, id_, on)
    return await _person(db, user, kind, id_)


__all__ = ["KINDS", "NotHere", "Subject", "file_readers", "load", "trip_facts"]
