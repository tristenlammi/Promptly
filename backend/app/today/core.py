"""What today holds, across Promptly, for one person — in their own time zone.

:func:`build` is the whole Today page in one call (and what the morning push
reads). Each section is there only when the person uses that part of
Promptly (a Tasks app, a habit list, a meal plan…); each item links into its
app. Everything here is the person's own or shared with them the usual way —
other people's events, rooms and photos never appear, rooms show only names
and unread counts (never message text), and free/busy-only calendars,
hidden events and ones you said no to are left out.

Queries stay cheap: each app's one file is read once, events for one day,
photos with a LIMIT.
"""
from __future__ import annotations

import logging
import sys
import uuid
from datetime import date, datetime, time, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import extract, func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

logger = logging.getLogger("promptly.today")

UTC = timezone.utc
MAX_LIST = 12
SLOT_ORDER = {"breakfast": 0, "lunch": 1, "dinner": 2, "snack": 3}


def zone_of(user: User) -> ZoneInfo:
    from app.items.service import zone_for

    return zone_for(user)


def day_bounds(day: date, tz: ZoneInfo) -> tuple[datetime, datetime]:
    """[local midnight, next local midnight) as UTC instants."""
    start = datetime.combine(day, time(0, 0), tzinfo=tz)
    end = datetime.combine(day + timedelta(days=1), time(0, 0), tzinfo=tz)
    return start.astimezone(UTC), end.astimezone(UTC)


def first_name(user: User) -> str:
    raw = str((user.settings or {}).get("display_name") or user.username or "").strip()
    name = raw.split()[0] if raw else ""
    return name[:1].upper() + name[1:] if name else ""


def greeting(now: datetime, user: User) -> str:
    """By the person's own clock (``now`` is in their zone). The evening runs
    to 2 am; from then until 4 it's just late."""
    h = now.hour
    name = first_name(user)
    if 2 <= h < 4:
        return f"Up late, {name}" if name else "Up late"
    part = "morning" if 4 <= h < 12 else "afternoon" if 12 <= h < 18 else "evening"
    return f"Good {part}, {name}" if name else f"Good {part}"


def item_url(kind: str, file_id: uuid.UUID | str, extra: str = "") -> str:
    return f"/apps/{kind}/{file_id}{extra}"


# ------------------------------------------------------------------ events


def directions_url(location: str) -> str:
    """Open this place in P Maps (its place panel has Directions)."""
    from urllib.parse import quote

    return f"/maps?q={quote(location.strip()[:200])}"


def _local_day(iso: str, tz: ZoneInfo) -> date | None:
    try:
        return datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(tz).date()
    except ValueError:
        return None


def event_days(o: dict, tz: ZoneInfo) -> tuple[date, date] | None:
    """The first and last calendar day an occurrence is on, for this person.

    An all-day event is whole dates, the same in every time zone (the
    calendar stores them at UTC midnight, so they must not be turned into
    local instants: in Brisbane that put one day's event on two days). A
    timed event is on the local days it runs across; one ending exactly at
    midnight doesn't count the next day."""
    if o.get("all_day"):
        try:
            first = date.fromisoformat(str(o["start"])[:10])
            last = date.fromisoformat(str(o.get("end") or o["start"])[:10])
        except ValueError:
            return None
        return first, max(first, last)
    first = _local_day(str(o["start"]), tz)
    if first is None:
        return None
    last = first
    try:
        end = datetime.fromisoformat(str(o.get("end") or "").replace("Z", "+00:00")).astimezone(tz)
        last = max(first, (end - timedelta(seconds=1)).date())
    except ValueError:
        pass
    return first, last


async def occurrences_between(db: AsyncSession, user: User, first: date, last: date, tz: ZoneInfo) -> list[tuple[dict, date, date]]:
    """Your events on any day from ``first`` to ``last`` (each occurrence
    once, with the days it's on) — not free/busy-only ones (someone else's
    time), not hidden ones (``occurrences_out`` drops those), not ones you
    declined. One query for the whole range."""
    from app.calendars import core as cal

    # A day wider each side: all-day events sit at UTC midnight, outside the
    # local window when you're far from UTC. ``event_days`` then decides.
    start = day_bounds(first - timedelta(days=1), tz)[0]
    end = day_bounds(last + timedelta(days=1), tz)[1]
    events = await cal.visible_events(db, user, start, end)
    out = []
    for o in await cal.occurrences_out(db, user, events, start, end):
        if o.get("busy_only") or o.get("my_status") == "declined":
            continue
        days = event_days(o, tz)
        if days is None or days[1] < first or days[0] > last:
            continue
        out.append((o, days[0], days[1]))
    return out


async def events_on(db: AsyncSession, user: User, day: date, tz: ZoneInfo, limit: int = 50) -> list[dict]:
    """Your events on ``day`` (see :func:`occurrences_between`).

    ``continues``: it started on an earlier day (a stay, a conference), so
    its start time isn't a time today. ``last_day``: the day it runs to,
    when that's after today."""
    out = []
    for o, first, last in await occurrences_between(db, user, day, day, tz):
        location = o.get("location") or ""
        out.append(
            {
                "id": o["id"],
                "event_id": o["event_id"],
                "title": o["title"] or "Untitled event",
                "start": o["start"],
                "end": o["end"],
                "all_day": o["all_day"],
                "location": location,
                "color": o.get("color"),
                "url": f"/calendar?event={o['event_id']}",
                "directions": directions_url(location) if location.strip() else None,
                "continues": first < day,
                "last_day": last.isoformat() if last > day else None,
            }
        )
    # All-day first, then by time.
    out.sort(key=lambda e: (not e["all_day"], e["start"]))
    return out[:limit]


async def has_calendar(db: AsyncSession, user: User) -> bool:
    from app.calendars.models import CalAttendee, CalMember

    q = select(CalMember.calendar_id).where(CalMember.user_id == user.id).limit(1)
    if (await db.execute(q)).first():
        return True
    q2 = select(CalAttendee.event_id).where(CalAttendee.user_id == user.id).limit(1)
    return (await db.execute(q2)).first() is not None


def local_clock(iso: str, tz: ZoneInfo) -> str:
    """``HH:MM`` in ``tz`` of a client ISO instant (``…Z``)."""
    try:
        return datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(tz).strftime("%H:%M")
    except ValueError:
        return ""


# ------------------------------------------------------------------ photos


async def photos_where(db: AsyncSession, user: User, conds: list, limit: int) -> tuple[int, list[dict]]:
    """Your own library's photos matching ``conds`` (count, first ``limit``
    with fresh thumbnail links) — never shared or family ones."""
    from app.files.models import FileMedia, UserFile
    from app.photos.library import in_library
    from app.photos.models import PhotoAsset
    from app.photos.router import _item

    where = [in_library(user.id), PhotoAsset.archived_at.is_(None), *conds]
    total = (
        await db.execute(select(func.count()).select_from(PhotoAsset).join(UserFile, UserFile.id == PhotoAsset.file_id).where(*where))
    ).scalar_one()
    if not total:
        return 0, []
    rows = (
        await db.execute(
            select(PhotoAsset, UserFile, FileMedia)
            .join(UserFile, UserFile.id == PhotoAsset.file_id)
            .outerjoin(FileMedia, FileMedia.file_id == PhotoAsset.file_id)
            .where(*where)
            .order_by(PhotoAsset.quality.desc().nulls_last(), PhotoAsset.taken_local)
            .limit(limit)
        )
    ).all()
    items = [_item(a, r, m, user) for a, r, m in rows]
    items.sort(key=lambda i: i["taken_local"])
    return int(total), items


async def on_this_day(db: AsyncSession, user: User, today: date, limit: int = 6) -> dict | None:
    """Photos taken on today's date in earlier years."""
    from app.photos.models import PhotoAsset

    conds = [
        extract("month", PhotoAsset.taken_local) == today.month,
        extract("day", PhotoAsset.taken_local) == today.day,
        extract("year", PhotoAsset.taken_local) < today.year,
    ]
    total, items = await photos_where(db, user, conds, limit)
    if not total:
        return None
    years = sorted({int(i["taken_local"][:4]) for i in items}, reverse=True)
    return {"count": total, "items": items, "years": years, "url": "/photos"}


async def photos_taken_on(db: AsyncSession, user: User, day: date, limit: int = 24) -> tuple[int, list[dict]]:
    """Your photos taken on ``day`` (their local wall clock)."""
    from app.photos.models import PhotoAsset

    start = datetime.combine(day, time(0, 0))
    conds = [PhotoAsset.taken_local >= start, PhotoAsset.taken_local < start + timedelta(days=1)]
    return await photos_where(db, user, conds, limit)


# ------------------------------------------------------------------ items (pure)


def tasks_section(file_id: uuid.UUID, data: dict, today: date) -> dict:
    from app.items.kinds.tasks import logic as L

    b = L.buckets(data, today)

    def brief(t: dict) -> dict:
        return {
            "id": t["id"],
            "title": t["title"],
            "due": t.get("due"),
            "time": t.get("time"),
            "priority": t.get("priority", 0),
            "list": L.list_name(data, t.get("list_id", "inbox")) if t.get("list_id", "inbox") != "inbox" else "",
            # Straight to this task, not just the list.
            "url": item_url("tasks", file_id, f"?task={t['id']}"),
        }

    return {
        "file_id": str(file_id),
        "url": item_url("tasks", file_id),
        "overdue_count": len(b["overdue"]),
        "today_count": len(b["today"]),
        "overdue": [brief(t) for t in b["overdue"][:MAX_LIST]],
        "today": [brief(t) for t in b["today"][:MAX_LIST]],
    }


def habits_section(file_id: uuid.UUID, data: dict, now: datetime) -> dict | None:
    """Today's habits, as their circles are drawn above the tasks (Today, the
    Tasks app, the widgets). ``left`` counts what has to be today: one that's
    on "3 times a week" with days to spare is there to tap, but isn't to go."""
    from app.items.kinds.habits import engine as E

    s = data.get("settings") or {}
    today = E.logical_today(now, int(s.get("day_ends_at") or 0))
    week_start = int(s.get("week_start") or 0)
    out = []
    left = 0
    for h in E.active(data):
        try:
            st = E.today_status(h, today, week_start)
            goal = E.target_on(h, today)
        except Exception:  # noqa: BLE001 — one odd habit mustn't hide the rest
            logger.exception("habit today_status failed")
            continue
        if st.get("skipped") or not (st.get("due") or st.get("done")):
            continue
        per = st.get("period")
        must = not per or per["required"] - per["done"] >= per["left"]
        left += not st.get("done") and must
        out.append(
            {
                "id": h["id"],
                "name": h["name"],
                "emoji": h.get("emoji", ""),
                "icon": h.get("icon", ""),
                "color": h.get("color"),
                "type": h.get("type", "yes_no"),
                "target": goal,
                "unit": h.get("unit", ""),
                "done": bool(st.get("done")),
                "value": st.get("value", 0),
                "must": must,
                "in_tasks": h.get("in_tasks", True) is not False,
                "source": h.get("source"),
                "circle_id": h.get("circle_id"),
                "timer": (h.get("active_timer") or {}).get("started_at"),
            }
        )
    if not out:
        return None
    return {
        "file_id": str(file_id),
        "url": item_url("habits", file_id),
        "day": today.isoformat(),
        "habits": out,
        "left": left,
    }


async def habit_circles(db: AsyncSession, user: User, section: dict) -> list[dict]:
    """Who has done the habits we do together today: a piece of the circle each."""
    if not any(h["circle_id"] for h in section["habits"]):
        return []
    from app.items.kinds.habits.together import state

    return (await state(db, user, date.fromisoformat(section["day"])))["circles"]


def workout_section(file_id: uuid.UUID, data: dict, today: date) -> dict | None:
    """What's planned today, and what was done without a plan (a run, a class)."""
    from app.items.kinds.workout import science as sci

    d = today.isoformat()
    sessions = [s for s in data.get("planned", []) if s.get("date") == d and s.get("status") in ("planned", "done")]
    sessions += [
        {"id": w["id"], "name": w.get("name"), "time": sci.began(w), "status": "done", "exercises": w.get("exercises"), "detail": sci.in_short(w, data)}
        for w in sci.unplanned(data, d, (today + timedelta(days=1)).isoformat())
    ]
    if not sessions:
        return None
    sessions.sort(key=lambda s: s.get("time") or "99:99")
    return {
        "file_id": str(file_id),
        "url": item_url("workout", file_id),
        "sessions": [
            {
                "id": s["id"],
                "name": s.get("name") or "Workout",
                "time": s.get("time"),
                "status": s.get("status", "planned"),
                "exercises": len(s.get("exercises") or []),
                "detail": s.get("detail") or "",
            }
            for s in sessions
        ],
    }


def meals_section(file_id: uuid.UUID, data: dict, today: date) -> dict | None:
    d = today.isoformat()
    recipes = {r["id"]: r for r in data.get("recipes", [])}
    entries = [e for e in data.get("plan", []) if e.get("date") == d]
    if not entries:
        return None
    entries.sort(key=lambda e: SLOT_ORDER.get(e.get("slot", "dinner"), 9))
    out = []
    for e in entries:
        r = recipes.get(e.get("recipe_id") or "")
        out.append(
            {
                "id": e["id"],
                "slot": e.get("slot", "dinner"),
                "title": e.get("title") or (r["title"] if r else "") or "Meal",
                "cooked": bool(e.get("cooked")),
                "leftovers": bool(e.get("leftovers_of")),
            }
        )
    return {"file_id": str(file_id), "url": item_url("mealplan", file_id, "?tab=plan"), "meals": out}


async def trouble(db: AsyncSession, user: User, out: dict[str, Any] | None, key: str) -> None:
    """One part of Today failed (called from its ``except``). The page goes on
    without it, but remembers which: a day whose calendar couldn't be read
    isn't an empty one. After a database error the session is put right again,
    or everything after this part would fail with it."""
    logger.exception("today %s section failed", key)
    if out is not None and key not in out.setdefault("failed", []):
        out["failed"].append(key)
    if isinstance(sys.exc_info()[1], SQLAlchemyError) or not db.is_active:
        await db.rollback()
        await db.refresh(user)


async def _primary(db: AsyncSession, user: User, kind: str, out: dict[str, Any] | None = None):  # noqa: ANN202
    from app.items import service

    try:
        found = await service.primary_file(db, user, kind, recent=True)  # Today is about now
    except Exception:  # noqa: BLE001
        await trouble(db, user, out, kind)
        return None
    if found is None:
        return None
    _row, doc = found
    await service.upgrade(db, doc)
    return found


# ------------------------------------------------------------------ rooms


async def rooms_unread(db: AsyncSession, user: User, limit: int = 8) -> dict | None:
    """Rooms with unread messages — names and counts only, never what was
    said. Muted rooms (and spaces) and hidden DMs are left out, the same
    rule as the app badge."""
    from app.rooms.models import Room, RoomMember, RoomSpace, RoomSpaceMember

    levels = {
        sm.space_id: sm.notify
        for sm in (await db.execute(select(RoomSpaceMember).where(RoomSpaceMember.user_id == user.id))).scalars()
    }
    states = {m.room_id: m for m in (await db.execute(select(RoomMember).where(RoomMember.user_id == user.id))).scalars()}
    dm_ids = [rid for rid, m in states.items() if not m.hidden]
    if not levels and not dm_ids:
        return None
    q = select(Room).where(Room.space_id.in_(list(levels)) | (Room.space_id.is_(None) & Room.id.in_(dm_ids)))
    hits: list[tuple[Room, int]] = []
    for r in (await db.execute(q)).scalars():
        st = states.get(r.id)
        level = (st.notify if st and st.notify else None) or (levels.get(r.space_id) if r.space_id else None) or "all"
        if level == "none":
            continue
        n = max(0, r.last_seq - (st.last_read_seq if st else 0))
        if n:
            hits.append((r, n))
    if not hits:
        return {"total": 0, "rooms": [], "url": "/rooms"}
    hits.sort(key=lambda x: x[0].last_message_at or datetime.min.replace(tzinfo=UTC), reverse=True)
    shown = hits[:limit]
    space_ids = {r.space_id for r, _ in shown if r.space_id}
    spaces = (
        {s.id: s.name for s in (await db.execute(select(RoomSpace).where(RoomSpace.id.in_(space_ids)))).scalars()}
        if space_ids
        else {}
    )
    # DMs and unnamed groups are named for the other people in them.
    nameless = [r.id for r, _ in shown if r.space_id is None]
    others: dict[uuid.UUID, list[str]] = {}
    if nameless:
        rows = (
            await db.execute(
                select(RoomMember.room_id, User.username)
                .join(User, User.id == RoomMember.user_id)
                .where(RoomMember.room_id.in_(nameless), RoomMember.user_id != user.id)
            )
        ).all()
        for rid, uname in rows:
            others.setdefault(rid, []).append(uname)
    out = []
    for r, n in shown:
        if r.space_id:
            name, where = r.name or "Room", spaces.get(r.space_id, "")
        else:
            people = sorted(others.get(r.id, []))
            name = r.name or (", ".join(people[:3]) + (f" +{len(people) - 3}" if len(people) > 3 else "")) or "Direct message"
            where = "Direct message" if r.kind == "dm" else "Group"
        out.append({"id": str(r.id), "name": name, "where": where, "dm": r.space_id is None, "unread": n, "url": f"/rooms/r/{r.id}"})
    return {"total": sum(n for _, n in hits), "rooms": out, "url": "/rooms"}


# ------------------------------------------------------------------ workspaces


async def work_section(db: AsyncSession, user: User, today: date, tz: ZoneInfo) -> dict | None:
    """Your open workspace cards (overdue, then due soonest, then undated),
    today's shifts and the week's coming ones — what the My work page held."""
    from app.workspaces.router import _my_shifts, my_work

    cards = (await my_work(db=db, user=user)).cards
    week = await _my_shifts(db, user, days=8)
    shifts = [s for s in week if s.date == today.isoformat()]
    upcoming = [s for s in week if s.date > today.isoformat()][:5]
    if not cards and not shifts and not upcoming:
        return None

    def due_day(c) -> date | None:  # noqa: ANN001
        if c.due_at is None:
            return None
        d = c.due_at if c.due_at.tzinfo else c.due_at.replace(tzinfo=UTC)
        return d.astimezone(tz).date()

    due = [c for c in cards if (due_day(c) or date.max) <= today]
    cards = sorted(cards, key=lambda c: due_day(c) or date.max)

    def shift(s) -> dict:  # noqa: ANN001
        return {
            "date": s.date,
            "workspace": s.workspace_title,
            "roster": s.roster_title,
            "start": s.start,
            "end": s.end,
            "hours": s.hours,
            "note": s.note,
            "url": f"/workspaces/{s.workspace_id}?item={s.roster_item_id}",
        }

    return {
        "open_count": len(cards),
        "due_count": len(due),
        "url": "/workspaces",
        "cards": [
            {
                "id": str(c.id),
                "title": c.title,
                "workspace": c.workspace_title,
                "board": c.board_title,
                "due": due_day(c).isoformat() if due_day(c) else None,
                "overdue": (due_day(c) or date.max) < today,
                "url": f"/workspaces/{c.workspace_id}?item={c.board_item_id}&card={c.id}" if c.board_item_id else f"/workspaces/{c.workspace_id}",
            }
            for c in cards[:30]
        ],
        "shifts": [shift(s) for s in shifts],
        "upcoming": [shift(s) for s in upcoming],
    }


# ------------------------------------------------------------------ the page


async def build(db: AsyncSession, user: User, now: datetime | None = None, *, photos: bool = True) -> dict[str, Any]:
    """Everything for the Today page. ``now`` defaults to the person's own
    "now"; sections they don't use are absent."""
    tz = zone_of(user)
    now = (now or datetime.now(UTC)).astimezone(tz)
    today = now.date()
    out: dict[str, Any] = {
        "date": today.isoformat(),
        "tz": str(tz),
        "now": now.isoformat(),
        "greeting": greeting(now, user),
        "sections": {},
        # The parts that couldn't be read just now (:func:`trouble`).
        "failed": [],
    }
    sec = out["sections"]

    try:
        events = await events_on(db, user, today, tz)
        if events or await has_calendar(db, user):
            sec["events"] = {"events": events, "url": "/calendar"}
    except Exception:  # noqa: BLE001 — one part's trouble costs that part, never the page
        await trouble(db, user, out, "events")

    async def app(key: str, kind: str, make: Any) -> None:
        found = await _primary(db, user, kind, out)
        if not found:
            return
        try:
            value = make(found[0].id, found[1].data)
        except Exception:  # noqa: BLE001
            await trouble(db, user, out, key)
            return
        if value:
            sec[key] = value

    await app("tasks", "tasks", lambda fid, d: tasks_section(fid, d, today))
    await app("habits", "habits", lambda fid, d: habits_section(fid, d, now))
    if "habits" in sec:
        try:
            sec["habits"]["circles"] = await habit_circles(db, user, sec["habits"])
        except Exception:  # noqa: BLE001
            await trouble(db, user, out, "habits")
    await app("workout", "workout", lambda fid, d: workout_section(fid, d, today))
    await app("meals", "mealplan", lambda fid, d: meals_section(fid, d, today))

    if photos:
        try:
            p = await on_this_day(db, user, today)
            if p:
                sec["photos"] = p
        except Exception:  # noqa: BLE001
            await trouble(db, user, out, "photos")
    try:
        r = await rooms_unread(db, user)
        if r and r["total"]:
            sec["rooms"] = r
    except Exception:  # noqa: BLE001
        await trouble(db, user, out, "rooms")
    try:
        w = await work_section(db, user, today, tz)
        if w:
            sec["work"] = w
    except Exception:  # noqa: BLE001
        await trouble(db, user, out, "work")
    return out


__all__ = [
    "build", "day_bounds", "directions_url", "event_days", "events_on", "occurrences_between", "greeting", "local_clock", "on_this_day", "photos_taken_on",
    "rooms_unread", "tasks_section", "habits_section", "habit_circles", "workout_section", "meals_section", "trouble", "zone_of",
]
