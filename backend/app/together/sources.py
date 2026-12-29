"""Where the things on the page come from: one function per app.

Each reads what **the viewer** can open, through that app's own rule, and
lets :mod:`rules` decide. A source runs in a session of its own with a time
limit (:mod:`service`), so one that fails or is slow never holds up the rest.

Two parts, so the page has something to show at once: ``first`` (small
things read whole: the calendar, tasks, money, saved places, trips) and
``rest`` (searched by index: mail, files, notes, photos).
"""
from __future__ import annotations

import math
import re
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Any

from sqlalchemy import and_, exists, func, literal_column, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.links import refs

from . import rules
from .subject import Subject

#: At most this many of one kind on a page, and in "Might belong".
MAX_ITEMS = 40
MAX_MIGHT = 6


@dataclass
class Item:
    kind: str
    id: str
    title: str
    why: str
    sure: bool = True
    subtitle: str = ""
    href: str | None = None
    when: str | None = None  # ISO day or moment, to show and sort by
    thumb: str | None = None
    emoji: str | None = None
    #: Written by someone else (an email, a shared file): marked for the assistant.
    outside: bool = False
    #: Set once it's a link someone made.
    link_id: str | None = None
    #: The app's own details, for "what's next" (not sent to the page).
    extra: dict[str, Any] = field(default_factory=dict)

    @property
    def ref(self) -> tuple[str, str]:
        return (refs.store_kind(self.kind), self.id)

    def out(self) -> dict[str, Any]:
        return {
            "kind": self.kind, "id": self.id, "title": self.title, "why": self.why, "subtitle": self.subtitle, "href": self.href,
            "when": self.when, "thumb": self.thumb, "emoji": self.emoji, "link_id": self.link_id, "outside": self.outside,
        }


@dataclass
class Found:
    items: list[Item] = field(default_factory=list)
    #: How many there are when ``items`` is only the first of them.
    count: int | None = None
    #: One line about the whole group ("$1,240 so far").
    note: str = ""
    more_href: str | None = None


Source = Callable[[AsyncSession, User, Subject], Awaitable[Found]]


def _midnight(d: date) -> datetime:
    return datetime(d.year, d.month, d.day, tzinfo=timezone.utc)


def _written(at: datetime | None, s: Subject) -> date:
    return at.astimezone(s.tz).date() if at is not None else s.today


def _iso_day(v: str | None, s: Subject) -> date:
    """The day an app's own timestamp (or day) falls on, else today."""
    try:
        if v and len(v) > 10:
            return datetime.fromisoformat(v.replace("Z", "+00:00")).astimezone(s.tz).date()
        return date.fromisoformat(v) if v else s.today
    except ValueError:
        return s.today


# --------------------------------------------------------------- calendar


async def calendar(db: AsyncSession, user: User, s: Subject) -> Found:
    from app.today.core import occurrences_between

    if s.trip is not None:
        t = s.trip
        if t.start is None or t.end is None:
            return Found()
        rows = await occurrences_between(db, user, max(t.start - rules.BEFORE_TRIP / 2, min(s.today, t.start)), t.end, s.tz)
        judge = lambda o, a, b: rules.judge_trip_event(  # noqa: E731
            t, rules.Event(o.get("title") or "", o.get("location") or "", a, b, bool(o.get("repeat")), _people_at(o))
        )
    elif s.person is not None:
        rows = await occurrences_between(db, user, s.today, s.today + timedelta(days=90), s.tz)
        by_mail = await _events_with_guest(db, s.person.emails)
        judge = lambda o, _a, _b: _with_person(s, o, by_mail)  # noqa: E731
    else:
        return Found()
    out: list[Item] = []
    seen: set[str] = set()
    for o, first, last in rows:
        eid = str(o["event_id"])
        if eid in seen:
            continue
        v = judge(o, first, last)
        if v is None:
            continue
        seen.add(eid)
        out.append(event_item(o, first, last, v))
    return Found(out)


def event_item(o: dict, first: date, last: date, v: rules.Verdict) -> Item:
    return Item(
        "event", str(o["event_id"]), o.get("title") or "Untitled event", v.why, v.sure,
        subtitle=o.get("location") or "",
        href=f"/calendar?event={o['event_id']}",
        when=first.isoformat() if o.get("all_day") else str(o.get("start")),
        extra={"last": last.isoformat(), "all_day": bool(o.get("all_day"))},
    )


def _people_at(o: dict) -> frozenset[str]:
    going = {str(a["user_id"]) for a in o.get("attendees") or [] if a.get("status") != "declined"}
    return frozenset(going | ({str(o["created_by"])} if o.get("created_by") else set()))


async def _events_with_guest(db: AsyncSession, emails: list[str]) -> set[str]:
    from app.calendars.models import CalExternalGuest

    if not emails:
        return set()
    q = select(CalExternalGuest.event_id).where(func.lower(CalExternalGuest.email).in_(emails), CalExternalGuest.status != "declined").limit(500)
    return {str(x) for x in (await db.execute(q)).scalars()}


def _with_person(s: Subject, o: dict, by_mail: set[str]) -> rules.Verdict | None:
    p = s.person
    assert p is not None
    if p.user_id and p.user_id in _people_at(o):
        return rules.sure("You're both invited" if str(o.get("created_by")) != p.user_id else f"{p.name}'s event")
    if str(o["event_id"]) in by_mail:
        return rules.sure("Invited by email")
    return rules.judge_person_text(p, o.get("title") or "")


# ------------------------------------------------------------------ tasks


async def todo(db: AsyncSession, user: User, s: Subject) -> Found:
    from app.items import service as items
    from app.items.kinds.tasks import logic as L

    out: list[Item] = []
    for row, doc in await items.list_items(db, user, "tasks", limit=5, archives=False):
        data = doc.data or {}
        for t in data.get("tasks", []):
            if t.get("done"):
                continue
            title = t.get("title") or ""
            due = _iso_day(t["due"], s) if t.get("due") else None
            made = _iso_day(t.get("created_at"), s)
            list_name = L.list_name(data, t.get("list_id", "inbox")) if t.get("list_id", "inbox") != "inbox" else ""
            if s.trip is not None:
                v = rules.judge_trip_task(s.trip, title, t.get("notes") or "", t.get("tags") or [], list_name, due, made)
            elif s.event is not None:
                v = rules.sure("Made from this event") if f"/calendar?event={s.id}" in (t.get("notes") or "") else rules.judge_event_text(s.event, title, due, made)
            else:
                v = rules.judge_person_text(s.person, title) if s.person else None
            if v is None:
                continue
            out.append(
                Item("task", f"{row.id}:{t['id']}", title, v.why, v.sure, href=f"/apps/tasks/{row.id}?task={t['id']}", when=t.get("due"),
                     extra={"time": t.get("time"), "overdue": due is not None and due < s.today})
            )
    out.sort(key=lambda i: (i.when is None, i.when or "", i.title.lower()))
    return Found(out)


# ------------------------------------------------------------------ money


def _money(cents: int, currency: str) -> str:
    sign = "-" if cents < 0 else ""
    mark = {"AUD": "$", "USD": "$", "NZD": "$", "CAD": "$", "GBP": "£", "EUR": "€"}.get(currency, f"{currency} ")
    return f"{sign}{mark}{abs(cents) / 100:,.2f}".replace(".00", "")


async def money(db: AsyncSession, user: User, s: Subject) -> Found:
    from app.items import service as items

    found = await items.primary_file(db, user, "budget")
    if found is None:
        return Found()
    row, doc = found
    data = doc.data or {}
    cur = str((data.get("settings") or {}).get("currency") or "AUD").upper()
    out: list[Item] = []
    total = 0
    for t in data.get("transactions", []):
        if t.get("transfer"):
            continue
        cents = int(t.get("amount_cents") or 0)
        v: rules.Verdict | None = None
        if s.trip is not None:
            if t.get("trip_ref"):
                v = rules.sure("Tagged with this trip") if t["trip_ref"] == s.id else None
            else:
                v = rules.judge_trip_payment(s.trip, t.get("payee") or "", t.get("description") or "", cents, cur, _iso_day(t.get("date"), s))
        elif s.person is not None and s.person.full:
            v = rules.judge_person_text(s.person, t.get("payee") or "")
            v = v if v and v.sure else None
        if v is None:
            continue
        if v.sure:
            total -= cents
        out.append(
            Item("txn", f"{row.id}:{t['id']}", t.get("payee") or t.get("description") or "Purchase", v.why, v.sure, subtitle=_money(-cents if s.trip else cents, cur),
                 href=f"/apps/budget/{row.id}?tab=transactions&txn={t['id']}", when=t.get("date"))
        )
    out.sort(key=lambda i: i.when or "", reverse=True)
    return Found(out, note=f"{_money(total, cur)} so far" if s.trip and total > 0 else "")


# ----------------------------------------------------------------- places


async def places(db: AsyncSession, user: User, s: Subject) -> Found:
    from app.maps.models import MapPlace

    out: list[Item] = []
    rows = list((await db.execute(select(MapPlace).where(MapPlace.user_id == user.id, MapPlace.kind.not_in(("home", "work"))).limit(2000))).scalars())
    for p in rows:
        if s.trip is not None:
            v = rules.judge_trip_place(s.trip, p.name, p.address or "", p.list_name or "", p.lat, p.lon)
        elif s.event is not None and s.event.venue:
            v = rules.sure("Where it is") if rules.norm(p.name) == s.event.venue or rules.has(s.event.venue, rules.norm(p.address)) else None
        else:
            v = None
        if v is not None:
            out.append(place_item(p, v.why, v.sure))
    out.sort(key=lambda i: i.title.lower())
    return Found(out)


def place_href(p: Any) -> str:
    from urllib.parse import quote

    return f"/maps?to={p.lat},{p.lon},{quote(p.name)}"


def place_item(p: Any, why: str, sure: bool = True) -> Item:
    return Item("place", str(p.id), p.name, why, sure, subtitle=p.address or "", href=place_href(p))


# ------------------------------------------------------------------ trips


async def trips(db: AsyncSession, user: User, s: Subject) -> Found:
    """The trip an event is part of, or the trips someone is on."""
    from app.items import service as items
    from app.items.kinds.trip.trips import title_of
    from app.places.core import _trip_files

    from .subject import trip_facts

    if s.trip is not None:
        return Found()
    out: list[Item] = []
    contact = s.data.contact["id"] if s.person is not None and s.data.contact is not None else None
    for row, doc in await _trip_files(db, user):
        await items.upgrade(db, doc)
        every = (doc.data or {}).get("trips", [])
        for t in every:
            if s.event is not None:
                facts = trip_facts(t, every)
                v = rules.judge_trip_event(facts, rules.as_event(s.event))
                why = v.why if v and v.sure else ""
            else:
                on = any((s.person.user_id and x.get("user_id") == s.person.user_id) or (contact and x.get("contact_id") == contact) for x in t.get("travellers") or [])
                why = "Going on this trip" if on else ""
            if not why:
                continue
            out.append(
                Item("trip", f"{row.id}:{t['id']}", title_of(t), why, href=f"/apps/trip/{row.id}?trip={t['id']}", when=t.get("start"), emoji=t.get("emoji") or "✈️",
                     extra={"end": t.get("end") or t.get("start")})
            )
    out.sort(key=lambda i: i.when or "9999", reverse=s.person is not None)
    return Found(out)


# ------------------------------------------------------------------- mail

# The same words ``rules`` takes for "this is booked", to leave newsletters
# in the database.
_BOOKED_SQL = "confirm|itinerary|e-?ticket|boarding pass|your tickets|reservation|booking (ref|number|details)"
_BODY = "left(m.body_text, 20000)"
_MAIL_COLS = (
    "m.id, m.account_id, m.thread_key, m.subject, m.from_name, m.from_addr, m.to_addrs, m.cc_addrs, m.sent_at, m.unsubscribe <> '' AS bulk"
)


def _any_phrase(terms: list[str], params: dict[str, Any], key: str = "t", configs: tuple[str, ...] = ("simple",)) -> str:
    """A tsquery that matches any of the phrases (as typed: words in order)."""
    parts = []
    for i, term in enumerate(terms):
        params[f"{key}{i}"] = term
        parts += [f"phraseto_tsquery('{c}', :{key}{i})" for c in configs]
    return "(" + " || ".join(parts) + ")"


async def _mail_rows(db: AsyncSession, user: User, query: str, params: dict[str, Any], *, where: str = "", limit: int = 60, body: bool = True) -> list[Any]:
    """The viewer's own mail matching a tsquery (never trash, spam or drafts),
    newest first."""
    from app.mail.router import _SEARCHABLE, _my_account_ids

    accounts = await _my_account_ids(db, user)
    if not accounts:
        return []
    return list(
        (
            await db.execute(
                text(
                    f"SELECT {_MAIL_COLS}, {_BODY if body else repr('')} AS body FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id "
                    f"WHERE m.account_id = ANY(:accounts) AND f.role NOT IN ('trash', 'spam', 'drafts') AND {_SEARCHABLE} @@ {query} {where} "
                    "ORDER BY m.sent_at DESC LIMIT :n"
                ),
                {"accounts": accounts, "n": limit, **params},
            )
        ).all()
    )


def _addresses(row: Any) -> tuple[str, ...]:
    return tuple(str(a.get("addr") or "").lower() for a in [*(row.to_addrs or []), *(row.cc_addrs or [])] if isinstance(a, dict))


def _as_mail(row: Any, s: Subject) -> rules.Mail:
    return rules.Mail(row.subject or "", row.body or "", row.from_name or "", (row.from_addr or "").lower(), _addresses(row), _written(row.sent_at, s), bool(row.bulk))


_RE = re.compile(r"^(?:(?:re|fwd?|fw|aw)\s*:\s*)+", re.IGNORECASE)


def mail_item(row: Any, v: rules.Verdict) -> Item:
    return Item(
        "mail", f"{row.account_id}:{row.thread_key}", _RE.sub("", row.subject or "").strip() or "(No subject)", v.why, v.sure,
        subtitle=row.from_name or row.from_addr or "", href=f"/mail?open={row.account_id}/{row.thread_key}", when=row.sent_at.isoformat(), outside=True,
    )


def _threads(pairs: list[tuple[Any, rules.Verdict]]) -> list[Item]:
    """One entry per conversation: its best reason, its newest such email."""
    best: dict[tuple[Any, str], tuple[Any, rules.Verdict]] = {}
    for row, v in pairs:
        key = (row.account_id, row.thread_key)
        had = best.get(key)
        if had is None or (v.sure and not had[1].sure):
            best[key] = (row, v)
    out = [mail_item(row, v) for row, v in best.values()]
    out.sort(key=lambda i: i.when or "", reverse=True)
    return out


async def mail(db: AsyncSession, user: User, s: Subject) -> Found:
    if s.trip is not None:
        return Found(_threads(await _trip_mail(db, user, s, s.trip)))
    if s.event is not None:
        return Found(_threads(await _event_mail(db, user, s, s.event)))
    return await _person_mail(db, user, s)


async def _trip_mail(db: AsyncSession, user: User, s: Subject, t: rules.TripFacts) -> list[tuple[Any, rules.Verdict]]:
    start = t.start or s.today
    span = {"since": _midnight(start - timedelta(days=400)), "until": _midnight((t.end or s.today) + timedelta(days=60))}
    dates = "AND m.sent_at BETWEEN :since AND :until"
    rows: dict[uuid.UUID, Any] = {}
    # Booking and flight numbers first, on their own: they must not be
    # crowded out by everything that names the place.
    exact = [*t.refs, *(f.number for f in t.flights), *(f"{f.number[:2]} {f.number[2:]}" for f in t.flights)]
    if exact:
        params: dict[str, Any] = dict(span)
        for r in await _mail_rows(db, user, _any_phrase(exact, params), params, where=dates, limit=60):
            rows[r.id] = r
    names = [shown for _n, shown in (*t.names, *t.wordy)] + [n for n, _ in t.names] + [b.provider for b in t.booked if len(b.provider) >= 4]
    not_adverts = f"{dates} AND (m.unsubscribe = '' OR m.subject ~* '{_BOOKED_SQL}')"
    if names:
        params = dict(span)
        for r in await _mail_rows(db, user, _any_phrase(list(dict.fromkeys(names))[:24], params), params, where=not_adverts, limit=80):
            rows[r.id] = r
    if t.start is not None:
        # A booking for the first day that names neither place nor company.
        params = {**span, "first": _day_query(t.start)}
        q = "(to_tsquery('simple', 'booking | reservation | itinerary | booked') && to_tsquery('simple', :first))"
        for r in await _mail_rows(db, user, q, params, where=not_adverts, limit=20):
            rows[r.id] = r
    return [(r, v) for r in rows.values() if (v := rules.judge_trip_mail(t, _as_mail(r, s))) is not None]


def _day_query(d: date) -> str:
    """A day as an email may write it: "14 January", "January 14th", "2027-01-14"."""
    month = d.strftime("%B").lower()
    nth = {1: "st", 2: "nd", 3: "rd"}.get(d.day % 10 if d.day not in (11, 12, 13) else 0, "th")
    return f"((({d.day} | {d.day:02d} | {d.day}{nth}) & ({month} | {month[:3]})) | '{d.isoformat()}')"


async def _event_mail(db: AsyncSession, user: User, s: Subject, e: rules.EventFacts) -> list[tuple[Any, rules.Verdict]]:
    from app.mail.models import MailInvite
    from app.mail.router import _my_account_ids

    out: list[tuple[Any, rules.Verdict]] = []
    accounts = await _my_account_ids(db, user)
    if not accounts:
        return out
    # The email it was made from (its description says which), and its invitation.
    for acc, key in re.findall(r"/mail\?open=([0-9a-fA-F-]{36})/([0-9a-f]{40})", s.data.description or ""):
        if uuid.UUID(acc) in accounts and (row := await _newest(db, uuid.UUID(acc), key)) is not None:
            out.append((row, rules.sure("The email it came from")))
    uids = list((await db.execute(select(MailInvite.uid).where(MailInvite.user_id == user.id, MailInvite.event_id == s.data.id))).scalars())
    if uids:
        row = (
            await db.execute(
                text(f"SELECT {_MAIL_COLS}, '' AS body FROM mail_messages m WHERE m.account_id = ANY(:a) AND m.invite->>'uid' = ANY(:u) ORDER BY m.sent_at DESC LIMIT 1"),
                {"a": accounts, "u": uids},
            )
        ).first()
        if row is not None:
            out.append((row, rules.sure("Its invitation")))
    window = {"since": _midnight(e.first - timedelta(days=365)), "until": _midnight(e.last + timedelta(days=31))}
    where = f"AND m.sent_at BETWEEN :since AND :until AND (m.unsubscribe = '' OR m.subject ~* '{_BOOKED_SQL}')"
    seen: set[uuid.UUID] = set()
    asks: list[tuple[str, dict[str, Any]]] = []
    if e.strong:
        params: dict[str, Any] = {}
        asks.append((_any_phrase([e.name], params), params))
    if e.venue:
        params = {}
        asks.append((_any_phrase([e.venue], params, "v"), params))
    if e.name and not e.strong:
        params = {"day": _day_query(e.first)}
        asks.append((f"({_any_phrase([e.name], params)} && to_tsquery('simple', :day))", params))
    for query, params in asks:
        for r in await _mail_rows(db, user, query, {**window, **params}, where=where, limit=40):
            if r.id in seen:
                continue
            seen.add(r.id)
            v = rules.judge_event_mail(e, _as_mail(r, s))
            if v is not None:
                out.append((r, v))
    return out


async def _newest(db: AsyncSession, account: uuid.UUID, key: str) -> Any:
    return (
        await db.execute(
            text(
                f"SELECT {_MAIL_COLS}, '' AS body FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id "
                "WHERE m.account_id = :a AND m.thread_key = :k AND f.role NOT IN ('trash', 'spam', 'drafts') ORDER BY m.sent_at DESC LIMIT 1"
            ),
            {"a": account, "k": key},
        )
    ).first()


async def _person_mail(db: AsyncSession, user: User, s: Subject) -> Found:
    from app.mail.router import _my_account_ids

    p = s.person
    accounts = await _my_account_ids(db, user)
    if p is None or not accounts:
        return Found()
    pairs: list[tuple[Any, rules.Verdict]] = []
    if p.emails:
        params: dict[str, Any] = {"emails": p.emails}
        for r in await _mail_rows(db, user, _any_phrase(p.emails[:6], params), params, where="AND lower(m.from_addr) = ANY(:emails)", limit=40, body=False):
            pairs.append((r, rules.sure(f"From {p.name}")))
        # To them: the newest you sent (a mailbox has one Sent folder, read by date).
        sent = (
            await db.execute(
                text(
                    f"SELECT * FROM (SELECT {_MAIL_COLS}, '' AS body FROM mail_messages m WHERE m.folder_id = ANY(ARRAY("
                    " SELECT id FROM mail_folders WHERE account_id = ANY(:a) AND role = 'sent')) ORDER BY m.sent_at DESC LIMIT 2000) AS s "
                    "WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(s.to_addrs || s.cc_addrs) AS x WHERE lower(x->>'addr') = ANY(:emails)) "
                    "ORDER BY s.sent_at DESC LIMIT 20"
                ),
                {"a": accounts, "emails": p.emails},
            )
        ).all()
        pairs += [(r, rules.sure(f"To {p.name}")) for r in sent]
        pairs.sort(key=lambda x: x[0].sent_at, reverse=True)
    elif p.full:
        # No address to go by: someone who signs with exactly this name.
        params = {"name": p.name.lower()}
        rows = await _mail_rows(db, user, _any_phrase([p.name], params), params, where="AND lower(m.from_name) = :name AND m.unsubscribe = ''", limit=3, body=False)
        pairs = [(r, rules.might(f"From someone called {r.from_name}")) for r in rows]
    return Found(_threads(pairs))


# ------------------------------------------------------------------ files


async def files(db: AsyncSession, user: User, s: Subject) -> Found:
    out: list[Item] = []
    attached: dict[str, str] = {}
    if s.trip is not None:
        for d in s.data.get("documents") or []:
            for a in d.get("attachments") or []:
                attached.setdefault(str(a.get("file_id")), d.get("title") or str(d.get("type") or "document").replace("_", " ").capitalize())
        from app.items.kinds.trip.logic import booking_label

        for b in s.data.get("bookings") or []:
            for a in b.get("attachments") or []:
                attached.setdefault(str(a.get("file_id")), booking_label(b))
        terms = [*s.trip.refs, *(shown for _n, shown in (*s.trip.names, *s.trip.wordy)), *(n for n, _ in s.trip.names)]
        likes = [n for n, _ in (*s.trip.names, *s.trip.wordy)] + [r.lower() for r in s.trip.refs]
    elif s.event is not None:
        terms = [s.event.name] if s.event.strong else []
        likes = list(terms)
    else:
        assert s.person is not None
        return await _person_files(db, user, s)
    rows = await _files_like(db, user, list(dict.fromkeys(terms)), list(dict.fromkeys(likes)), list(attached))
    for r in rows:
        why = attached.get(str(r.id))
        if why:
            v: rules.Verdict | None = rules.sure(f"With {why}")
        elif s.trip is not None:
            v = rules.judge_trip_text(s.trip, _file_name(r.filename), r.body or "", _written(r.created_at, s))
        else:
            v = rules.judge_event_text(s.event, _file_name(r.filename), None, _written(r.created_at, s)) if s.event else None
        if v is not None:
            out.append(_file_item(r, v, user))
    if s.trip is not None:
        out += await _trip_folders(db, user, s, s.trip)
    out.sort(key=lambda i: (i.kind != "folder", not i.why.startswith("With "), i.title.lower()))
    return Found(out)


def _file_name(name: str) -> str:
    return re.sub(r"\.[A-Za-z0-9]{1,5}$", "", name or "")


def _file_item(r: Any, v: rules.Verdict, user: User) -> Item:
    from app.crossapp.shares import _file_label
    from app.files.office_router import editor_path

    href = editor_path(r) or f"/files/f/{r.id}"
    return Item("file", str(r.id), _file_name(r.filename) if r.source_kind == "document" else r.filename, v.why, v.sure, subtitle=_file_label(r), href=href,
                when=r.created_at.isoformat(), outside=r.user_id != user.id)


def _like(term: str) -> str:
    esc = term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return "%" + re.sub(r"[\s]+", "%", esc) + "%"


async def _files_like(db: AsyncSession, user: User, terms: list[str], likes: list[str], ids: list[str]) -> list[Any]:
    """Files the viewer can open whose name or text has one of the terms (or
    that are in ``ids``). Never app files, a document's inner pictures, or
    anything in the Photos library: those have their own places."""
    from app.files.access import readable_predicate

    from app.files.generated_kinds import HIDDEN_KINDS

    params: dict[str, Any] = {
        "reader_id": str(user.id),
        "ids": [i for i in ids if refs._uuid(i)],  # noqa: SLF001
        # App files have their own source; an AI document shows as its PDF.
        "never": [*sorted(HIDDEN_KINDS), "item", "markdown_source"],
    }
    find = ["SELECT id FROM files WHERE id = ANY(CAST(:ids AS uuid[]))"]
    if terms:
        find.append(f"(SELECT id FROM files WHERE trashed_at IS NULL AND content_tsv @@ {_any_phrase(terms, params, configs=('simple', 'english'))} LIMIT 3000)")
    if likes:
        params["likes"] = [_like(x) for x in likes if len(x) >= 3]
        find.append("(SELECT id FROM files WHERE trashed_at IS NULL AND lower(filename) LIKE ANY(:likes) LIMIT 3000)")
    sql = (
        f"WITH hits AS MATERIALIZED ({' UNION '.join(find)}) "
        "SELECT f.id, f.user_id, f.filename, f.mime_type, f.source_kind, f.size_bytes, f.created_at, left(f.content_text, 20000) AS body "
        "FROM files AS f JOIN hits ON hits.id = f.id "
        "WHERE COALESCE(f.source_kind, '') <> ALL(:never) "
        "AND (f.id = ANY(CAST(:ids AS uuid[])) OR NOT EXISTS (SELECT 1 FROM photo_assets AS pa WHERE pa.file_id = f.id)) "
        f"AND {readable_predicate('f')} ORDER BY f.created_at DESC LIMIT 80"
    )
    return list((await db.execute(text(sql), params)).all())


async def _trip_folders(db: AsyncSession, user: User, s: Subject, t: rules.TripFacts) -> list[Item]:
    from app.files.models import FileFolder

    likes = [func.lower(FileFolder.name).like(_like(n), escape="\\") for n, _ in t.names]
    if not likes:
        return []
    granted = text("file_folders.id IN (SELECT resource_id FROM resource_grants WHERE grantee_user_id = :me AND resource_type = 'folder')").bindparams(me=user.id)
    q = select(FileFolder).where(FileFolder.trashed_at.is_(None), FileFolder.system_kind.is_(None), or_(*likes), or_(FileFolder.user_id == user.id, granted)).limit(20)
    out = []
    for f in (await db.execute(q)).scalars():
        v = rules.judge_trip_text(t, f.name, "", _written(f.created_at, s), folder=True)
        if v is not None:
            own = f.user_id == user.id
            out.append(Item("folder", str(f.id), f.name, v.why, v.sure, subtitle="Folder", href=f"/files/folder/{f.id}" + ("" if own else "?scope=shared"), outside=not own))
    return out


async def _person_files(db: AsyncSession, user: User, s: Subject) -> Found:
    """What one of you shared straight with the other, and files with their
    full name on them."""
    from app.people.router import _files

    p = s.person
    assert p is not None
    out: list[Item] = []
    if s.data.user is not None and s.data.user.id != user.id:
        for f in await _files(db, user, s.data.user):
            folder = f["type"] == "folder"
            mine = f["direction"] == "mine"
            href = f"/files/folder/{f['id']}" + ("" if mine else "?scope=shared") if folder else None
            if href is None:
                got = await refs.resolve(db, user, "file", f["id"])
                if got is None:
                    continue
                href = got["href"]
            out.append(Item(f["type"], f["id"], f["name"], "You shared it" if mine else f"{p.name} shared it", subtitle="Folder" if folder else "", href=href, outside=not mine))
    if p.full:
        have = {i.id for i in out}
        for r in await _files_like(db, user, [], [p.full], []):
            v = rules.judge_person_text(p, _file_name(r.filename))
            if v is not None and v.sure and str(r.id) not in have:
                out.append(_file_item(r, v, user))
    return Found(out)


# ------------------------------------------------------------------ notes


async def notes(db: AsyncSession, user: User, s: Subject) -> Found:
    from app.notes import access
    from app.notes.models import Note
    from app.notes.service import display_title

    def one(n: Any, v: rules.Verdict) -> Item:
        body = " ".join((n.body_text or "").split())
        return Item("note", str(n.id), display_title(n), v.why, v.sure, subtitle=body[:80] if (n.title or "").strip() else "", href=f"/notes/n/{n.id}",
                    when=n.updated_at.isoformat(), outside=n.owner_id != user.id)

    out: list[Item] = []
    have: set[uuid.UUID] = set()
    if s.trip is not None:
        terms = [*s.trip.refs, *(shown for _n, shown in (*s.trip.names, *s.trip.wordy)), *(n for n, _ in s.trip.names)]
    elif s.event is not None:
        terms = [s.event.name] if s.event.strong else []
    else:
        assert s.person is not None
        if s.data.user is not None and s.data.user.id != user.id:
            from app.notes.people import shared_between

            for n in await shared_between(db, user, s.data.user):
                have.add(n.id)
                out.append(one(n, rules.sure("You both have it")))
        terms = [x for x in (s.person.full, s.person.first) if x]
    if not terms:
        return Found(out)
    q = None
    for t in dict.fromkeys(terms):
        for config in ("simple", "english"):
            one_q = func.phraseto_tsquery(config, t)
            q = one_q if q is None else q.op("||")(one_q)
    rows = (
        await db.execute(select(Note).where(access.visible_predicate(user.id), literal_column("notes.tsv").op("@@")(q)).order_by(Note.updated_at.desc()).limit(80))
    ).scalars()
    for n in rows:
        if n.id in have:
            continue
        title, body = display_title(n), n.search_text or n.body_text or ""
        if s.trip is not None:
            v = rules.judge_trip_text(s.trip, title, body, _written(n.created_at, s))
        elif s.event is not None:
            v = rules.judge_event_text(s.event, title, None, _written(n.created_at, s))
        else:
            v = rules.judge_person_text(s.person, title) if s.person else None
        if v is not None:
            out.append(one(n, v))
    return Found(out)


# ----------------------------------------------------------------- photos


async def photos(db: AsyncSession, user: User, s: Subject) -> Found:
    """The viewer's own photos from the days (never shared or family ones)."""
    from app.files.models import FileMedia
    from app.photos.models import PhotoAsset
    from app.today.core import photos_where

    if s.trip is None or s.trip.start is None or s.trip.end is None or s.trip.start > s.today:
        return Found()
    t = s.trip
    lat, lon = func.coalesce(FileMedia.lat_override, FileMedia.lat), func.coalesce(FileMedia.lon_override, FileMedia.lon)
    known = select(FileMedia.file_id).where(FileMedia.file_id == PhotoAsset.file_id, lat.is_not(None)).correlate(PhotoAsset)
    boxes = []
    for spot in t.spots:
        if spot.lat is None or spot.lon is None:
            continue
        up = rules.PHOTO_KM / 111.0
        side = up / max(0.05, abs(math.cos(math.radians(spot.lat))))
        boxes.append(and_(lat.between(spot.lat - up, spot.lat + up), lon.between(spot.lon - side, spot.lon + side)))
    conds: list[Any] = [
        PhotoAsset.taken_local >= datetime(t.start.year, t.start.month, t.start.day),  # noqa: DTZ001 — taken_local has no zone
        PhotoAsset.taken_local < datetime(t.end.year, t.end.month, t.end.day) + timedelta(days=1),  # noqa: DTZ001
    ]
    near = exists(known.where(or_(*boxes))) if boxes else None
    if near is not None:
        conds.append(or_(~exists(known), near) if s.mine else near)
    elif not s.mine:
        return Found()  # someone else's trip: your photos of those days are your own business
    count, rows = await photos_where(db, user, conds, 8)
    why = f"Taken {rules.span_text(t.start, t.end)}"
    items = [
        Item("photo", str(p["id"]), p.get("filename") or "Photo", why, href=f"/files/f/{p['id']}", when=str(p.get("taken_local")), thumb=p.get("thumb"))
        for p in rows
    ]
    return Found(items, count=count)


#: key → (name shown, source). The order is the page's.
FIRST: dict[str, tuple[str, Source]] = {
    "calendar": ("Calendar", calendar),
    "trips": ("Trips", trips),
    "todo": ("To do", todo),
    "money": ("Money", money),
    "places": ("Places", places),
}
REST: dict[str, tuple[str, Source]] = {
    "mail": ("Emails", mail),
    "files": ("Files", files),
    "notes": ("Notes", notes),
    "photos": ("Photos", photos),
}
#: Where a hand-made link of each kind goes.
GROUP_OF = {
    "event": "calendar", "trip": "trips", "task": "todo", "txn": "money", "place": "places", "mail": "mail", "file": "files", "folder": "files",
    "witem": "files", "note": "notes", "photo": "photos", "album": "photos",
}
OTHER = "linked"

__all__ = ["FIRST", "Found", "GROUP_OF", "Item", "MAX_ITEMS", "MAX_MIGHT", "OTHER", "REST", "place_href"]
