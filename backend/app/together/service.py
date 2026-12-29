"""Everything about one thing, for one viewer, put together.

:func:`gather` answers a *part* at a time: ``first`` (what's next, links
someone made, and the small apps) and ``rest`` (mail, files, notes, photos),
so a page shows something at once and the slower things arrive after. Every
source runs on its own: its own database session, a time limit, and if it
fails the page simply says so and shows the others.
"""
from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import date, datetime
from typing import Any
from weakref import WeakKeyDictionary

from sqlalchemy import and_, delete, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.links import refs
from app.links import service as links
from app.links.models import EntityLink

from . import rules, sources
from .models import TogetherNo
from .sources import FIRST, GROUP_OF, MAX_ITEMS, MAX_MIGHT, OTHER, REST, Found, Item
from .subject import Subject, load

logger = logging.getLogger("promptly.together")

#: How long one source may take before the page goes without it.
TIMEOUT_SECONDS = 4.0
#: Database connections all pages being gathered may use at once: the pool
#: is shared with everything else.
SLOTS = 8
_by_loop: WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Semaphore] = WeakKeyDictionary()


def _slots() -> asyncio.Semaphore:
    """One for the running event loop (a semaphore belongs to its loop)."""
    return _by_loop.setdefault(asyncio.get_running_loop(), asyncio.Semaphore(SLOTS))

TITLES = {key: title for key, (title, _fn) in (*FIRST.items(), *REST.items())} | {OTHER: "Also linked"}
ORDER = [*FIRST, OTHER, *REST]
NEXT = 4


async def _run(key: str, fn: sources.Source, user: User, s: Subject) -> tuple[str, Found | None]:
    from app.database import SessionLocal

    async def go() -> Found:
        async with SessionLocal() as db:
            return await fn(db, user, s)

    try:
        async with _slots():
            return key, await asyncio.wait_for(go(), timeout=TIMEOUT_SECONDS)
    except Exception:  # noqa: BLE001 — one app never takes the page down with it
        logger.warning("gathering %s for a %s failed", key, s.group, exc_info=True)
        return key, None


# ------------------------------------------------------------------ links


async def _links(db: AsyncSession, user: User, s: Subject) -> Found:
    """What someone linked by hand, and what mentions it. Both as the viewer
    sees them: a link to something they can't open isn't there."""
    out: list[Item] = []
    have: set[tuple[str, str]] = set(s.refs)
    for kind, id_ in s.refs:
        got = await links.connections(db, user, kind, id_)
        for x in got["linked"]:
            item = _from_card(x, "Added by hand", link_id=x["link_id"])
            if item.ref not in have:
                have.add(item.ref)
                out.append(item)
        for x in got["mentioned_in"]:
            item = _from_card(x, "Mentions it")
            if item.ref not in have:
                have.add(item.ref)
                out.append(item)
    return Found(out)


def _from_card(x: dict, why: str, *, link_id: str | None = None) -> Item:
    return Item(
        x["kind"], x["id"], x.get("title") or "Untitled", why, subtitle=x.get("subtitle") or "", href=x.get("href"), thumb=x.get("thumb") or x.get("image_url"),
        emoji=x.get("emoji"), link_id=link_id, outside=x["kind"] in ("mail", "file", "room_msg", "porch_post"),
    )


def _about(s: Subject, kinds: Any, ids: Any) -> Any:
    return or_(*(and_(kinds == k, ids == i) for k, i in s.refs))


async def _said_no(db: AsyncSession, user: User, s: Subject) -> set[tuple[str, str]]:
    rows = await db.execute(select(TogetherNo.thing_kind, TogetherNo.thing_id).where(TogetherNo.user_id == user.id, _about(s, TogetherNo.about_kind, TogetherNo.about_id)))
    return {(k, i) for k, i in rows}


async def _linked_already(db: AsyncSession, s: Subject) -> set[tuple[str, str]]:
    """The other side of every link (whoever can see it): never offered again."""
    out: set[tuple[str, str]] = set()
    a = select(EntityLink.target_kind, EntityLink.target_id).where(EntityLink.link_type == "link", _about(s, EntityLink.source_kind, EntityLink.source_id))
    b = select(EntityLink.source_kind, EntityLink.source_id).where(EntityLink.link_type == "link", _about(s, EntityLink.target_kind, EntityLink.target_id))
    for q in (a, b):
        out |= {(k, i) for k, i in await db.execute(q)}
    return out


# ------------------------------------------------------------ who sees it


async def seen_by(db: AsyncSession, s: Subject, ref: tuple[str, str], names: dict[uuid.UUID, str]) -> list[str]:
    """Who else would see this thing on the page if it were added: people who
    can open the page *and* already the thing itself (a link opens nothing)."""
    if ref[0] in ("mail", "place"):
        return []  # an email and a saved place are only ever their owner's
    out = []
    for uid, name in names.items():
        other = await db.get(User, uid)
        if other is not None and await refs.resolve(db, other, *ref) is not None:
            out.append(name)
    return out


async def _names(db: AsyncSession, ids: list[uuid.UUID]) -> dict[uuid.UUID, str]:
    if not ids:
        return {}
    rows = await db.execute(select(User.id, User.username).where(User.id.in_(ids), User.disabled.is_(False)).order_by(User.username).limit(12))
    return {i: n for i, n in rows}


# ------------------------------------------------------------ what's next


def _trip_moments(s: Subject) -> list[dict[str, Any]]:
    from app.items.kinds.trip import logic

    out = []
    for e in logic.booking_events(s.data, s.tz):
        if e["at"] is not None and e["at"] >= s.now:
            out.append({"kind": "booking", "id": e["booking_id"], "title": f"{e['word']}: {e['title']}", "sub": "", "day": e["date"], "time": e["time"] or None, "at": e["at"], "href": s.href, "type": e["type"]})
    for d in s.data.get("days") or []:
        for it in d.get("items") or []:
            at = logic.item_instant(s.data, d["date"], it.get("time"), s.tz)
            if at is not None and at >= s.now and it.get("status") != "done" and not it.get("booking_id"):
                out.append({"kind": "plan", "id": it["id"], "title": it["title"], "sub": it.get("place") or "", "day": d["date"], "time": it["time"], "at": at, "href": s.href, "type": it.get("type")})
    return out


def _moment(day: str, time: str | None, s: Subject) -> datetime:
    hh, mm = (int(x) for x in (time or "23:59").split(":")[:2])
    d = date.fromisoformat(day)
    return datetime(d.year, d.month, d.day, hh, mm, tzinfo=s.tz)


def _birthday(s: Subject) -> dict[str, Any] | None:
    b = str((s.data.contact or {}).get("birthday") or "") if s.person is not None else ""
    parts = b.split("-")
    try:
        month, day = int(parts[-2]), int(parts[-1])
        year = int(parts[0]) if len(parts) == 3 and len(parts[0]) == 4 else 0
    except (ValueError, IndexError):
        return None
    for y in (s.today.year, s.today.year + 1):
        try:
            on = date(y, month, day)
        except ValueError:
            on = date(y, 3, 1)  # 29 February
        if on >= s.today:
            break
    if (on - s.today).days > 45:
        return None
    turns = f"Turns {on.year - year}" if year > 1900 else ""
    return {"kind": "birthday", "id": "birthday", "title": f"{s.title}'s birthday", "sub": turns, "day": on.isoformat(), "time": None, "at": _moment(on.isoformat(), None, s), "href": s.href}


def next_up(s: Subject, items: list[Item]) -> list[dict[str, Any]]:
    """The soonest few: bookings and plans, events, tasks with a day."""
    rows = _trip_moments(s) if s.trip is not None else []
    if (b := _birthday(s)) is not None:
        rows.append(b)
    booked = [r["title"] for r in rows]
    for i in items:
        if not i.sure or not i.when:
            continue
        if i.kind == "event":
            if i.extra.get("all_day") or len(i.when) <= 10:
                day, clock = i.when[:10], None
                if (i.extra.get("last") or day) < s.today.isoformat():
                    continue
                at = _moment(day, None, s)
            else:
                at = datetime.fromisoformat(i.when.replace("Z", "+00:00")).astimezone(s.tz)
                if at < s.now:
                    continue
                day, clock = at.date().isoformat(), at.strftime("%H:%M")
            # The same flight as a booking and as a calendar event is one thing.
            if any(r["day"] == day and _alike(r["title"], i.title) for r in rows if r["title"] in booked):
                continue
            rows.append({"kind": "event", "id": i.id, "title": i.title, "sub": i.subtitle, "day": day, "time": clock, "at": at, "href": i.href})
        elif i.kind == "task":
            rows.append({"kind": "task", "id": i.id, "title": i.title, "sub": "Overdue" if i.extra.get("overdue") else "", "day": i.when, "time": i.extra.get("time"), "at": _moment(i.when, i.extra.get("time"), s), "href": i.href})
        elif i.kind == "trip" and s.person is not None and i.when >= s.today.isoformat():
            rows.append({"kind": "trip", "id": i.id, "title": i.title, "sub": "", "day": i.when, "time": None, "at": _moment(i.when, None, s), "href": i.href, "emoji": i.emoji})
    rows.sort(key=lambda r: r["at"])
    return [{**r, "at": r["at"].isoformat(), "days": (date.fromisoformat(r["day"]) - s.today).days} for r in rows[:NEXT]]


def _alike(a: str, b: str) -> bool:
    return bool(set(rules.meaning(a)) & set(rules.meaning(b)))


def ready(s: Subject) -> list[dict[str, str]]:
    """How the trip itself stands, in a few words each."""
    if s.trip is None or (s.trip.end is not None and s.trip.end < s.today):
        return []
    from app.items.kinds.trip import logic

    out: list[dict[str, str]] = []
    n = sum(1 for b in s.data.get("bookings") or [] if b.get("status") != "cancelled")
    if n:
        out.append({"key": "bookings", "text": f"{n} booking{'' if n == 1 else 's'}"})
    p = logic.packing_progress(s.data)
    if p["total"]:
        left = p["total"] - p["packed"]
        out.append({"key": "packing", "text": f"{left} to pack" if left else "All packed"})
    todo = [d for d in s.data.get("documents") or [] if d.get("status") == "todo"]
    if todo:
        name = todo[0].get("title") or str(todo[0].get("type") or "document").replace("_", " ").capitalize()
        out.append({"key": "documents", "text": f"{name} to sort" if len(todo) == 1 else f"{len(todo)} documents to sort"})
    return out


# ----------------------------------------------------------------- gather


async def gather(user: User, kind: str, id_: str, part: str = "first", *, on: date | None = None, only: set[str] | None = None) -> dict[str, Any]:
    """One part of the page for ``user``. Raises ``subject.NotHere``."""
    from app.database import SessionLocal

    async with SessionLocal() as db:
        s = await load(db, user, kind, id_, on=on)
        no = await _said_no(db, user, s)
        linked = await _linked_already(db, s)
        names = await _names(db, s.others)
    wanted: dict[str, sources.Source] = {}
    if part in ("first", "all"):
        wanted |= {"links": _links, **{k: fn for k, (_t, fn) in FIRST.items()}}
    if part in ("rest", "all"):
        wanted |= {k: fn for k, (_t, fn) in REST.items()}
    if only is not None:
        wanted = {k: fn for k, fn in wanted.items() if k in only or k == "links"}
    done = dict(await asyncio.gather(*(_run(k, fn, user, s) for k, fn in wanted.items())))

    groups: dict[str, dict[str, Any]] = {}
    maybe: list[tuple[str, Item]] = []
    every: list[Item] = []
    seen: set[tuple[str, str]] = set(s.refs)

    def put(key: str, item: Item) -> None:
        groups.setdefault(key, {"items": [], "count": 0, "note": "", "more_href": None})["items"].append(item)
        every.append(item)
        seen.add(item.ref)

    for item in (done.get("links") or Found()).items:
        if item.ref in no:
            continue  # someone else's link: hidden for whoever said no
        put(GROUP_OF.get(item.kind, OTHER), item)
    for key in ORDER:
        found = done.get(key)
        if key == "links" or not found:
            continue
        for item in found.items:
            if item.ref in seen or item.ref in no or (item.ref in linked and part == "rest"):
                continue
            if item.sure:
                put(key, item)
            else:
                seen.add(item.ref)
                maybe.append((key, item))
        if key in groups:
            groups[key]["note"] = found.note
            if found.count is not None:
                groups[key]["count"] = found.count
    out_groups = []
    for key in ORDER:
        g = groups.get(key)
        if not g:
            continue
        items = g["items"]
        out_groups.append(
            {"key": key, "title": TITLES[key], "count": max(g["count"], len(items)), "note": g["note"], "items": [i.out() for i in items[:MAX_ITEMS]]}
        )
    might = []
    if maybe:
        async with SessionLocal() as db:
            for key, item in maybe[:MAX_MIGHT]:
                might.append({**item.out(), "group": key, "seen_by": await seen_by(db, s, item.ref, names) if names else []})
    return {
        "about": {"kind": s.kind, "id": s.id, "type": s.group, "title": s.title, "href": s.href, "emoji": s.emoji},
        "shared_with": list(names.values()),
        "next": next_up(s, every) if part != "rest" else [],
        "ready": ready(s) if part != "rest" else [],
        "groups": out_groups,
        "might": might,
        # Apps that couldn't be read just now ("Emails"): said, never hidden.
        "failed": [TITLES.get(k, "Links") for k, f in done.items() if f is None],
    }


# ------------------------------------------------------------ yes and no


async def add(db: AsyncSession, user: User, s: Subject, thing: tuple[str, str]) -> dict[str, Any] | None:
    """The viewer says it belongs: an ordinary link, so it shows wherever
    links show. None when they can't see it. Flushed."""
    row = await links.add_link(db, user, (s.kind, s.id), thing)
    if row is None:
        return None
    await _forget_no(db, user, s, thing)
    return {"link_id": str(row.id), "seen_by": await seen_by(db, s, thing, await _names(db, s.others))}


async def say_no(db: AsyncSession, user: User, s: Subject, thing: tuple[str, str]) -> None:
    """The viewer says it doesn't belong. Remembered for them alone: a link
    they made is taken off, one somebody else made stays for the others.
    Flushed."""
    ref = (refs.store_kind(thing[0]), refs.normalise(*thing))
    pairs = [links.canonical(mine, ref) for mine in s.refs]
    for a, b in pairs:
        await db.execute(
            delete(EntityLink).where(
                EntityLink.link_type == "link", EntityLink.created_by == user.id, EntityLink.source_kind == a[0], EntityLink.source_id == a[1], EntityLink.target_kind == b[0], EntityLink.target_id == b[1]
            )
        )
    await db.execute(
        pg_insert(TogetherNo).values(user_id=user.id, about_kind=s.kind, about_id=s.id, thing_kind=ref[0], thing_id=ref[1]).on_conflict_do_nothing()
    )
    await db.flush()


async def _forget_no(db: AsyncSession, user: User, s: Subject, thing: tuple[str, str]) -> None:
    kind, id_ = refs.store_kind(thing[0]), refs.normalise(*thing)
    await db.execute(
        delete(TogetherNo).where(TogetherNo.user_id == user.id, TogetherNo.thing_kind == kind, TogetherNo.thing_id == id_, _about(s, TogetherNo.about_kind, TogetherNo.about_id))
    )
    await db.flush()


async def undo_no(db: AsyncSession, user: User, s: Subject, thing: tuple[str, str]) -> None:
    await _forget_no(db, user, s, thing)


__all__ = ["TIMEOUT_SECONDS", "add", "gather", "next_up", "ready", "say_no", "seen_by", "undo_no"]
