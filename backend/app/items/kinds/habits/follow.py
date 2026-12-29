"""Habits that tick themselves from the person's other apps.

A habit's ``source.rule`` names what it follows. ``RULES`` below says, for
each, which app's data holds it and how to read a day out of it: always with
that app's own functions and goals, never a copy of them. Nothing else in
Promptly knows about this.

**If you rebuild one of those apps**, only this is needed:

* An app kept in an item file (Workout, Macros, Journal, Health) has nothing
  to do: ``items/service.py::save_data`` calls :func:`after_save` with the
  file before and after each save. If the shape of what's saved changes,
  change that app's one line in ``RULES``.
* An app with tables of its own (Study) calls :func:`happened` once, where the
  thing is finished.

What a tick from another app may do:

* It only writes days that this save changed, so a save about something else
  never ticks a habit again.
* A tick by hand is never undone or lowered. When a person unticks what an app
  ticked, their no is kept (``src="off"``).
* Take the workout away and its tick goes too.
* Days follow the person's own end of the day (``settings.day_ends_at``).
"""
from __future__ import annotations

import copy
import logging
import uuid
from collections.abc import Callable
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.items.parts import opened

from . import engine as E

logger = logging.getLogger("promptly.items.habits.follow")

# Older days are left as they are (archiving an app's old data isn't undoing it).
WINDOW = timedelta(days=45)

# Set while a habit is being ticked from here, so that save doesn't start another.
_TICKING: ContextVar[bool] = ContextVar("habits_ticking", default=False)

# The habit's day of a moment in the other app's file: (calendar day, moment) → day.
DayOf = Callable[[str, "str | None"], "date | None"]


@dataclass(frozen=True)
class Rule:
    kind: str  # the app
    app: str  # its name, for people
    how: str  # "Ticks itself …"
    # Each day's amount. For something that just happens (a workout), how many
    # times, or the minutes when the habit counts minutes (``timed``).
    amounts: Callable[[dict, DayOf, bool], dict[date, float]] | None = None
    # The app's own goal for a day. None: it's done when it happened at all.
    goal: Callable[[dict, date], float | None] | None = None
    unit: str = ""


def _add(out: dict[date, float], d: date | None, n: float) -> None:
    if d is not None and n > 0:
        out[d] = out.get(d, 0) + n


def _workouts(data: dict, day_of: DayOf, timed: bool) -> dict[date, float]:
    out: dict[date, float] = {}
    for w in data.get("workouts") or []:
        n = (w.get("duration_s") or 0) / 60 if timed else 1
        _add(out, day_of(w["date"], w.get("ended_at") or w.get("started_at")), max(1, round(n)))
    return out


def _entries(data: dict, day_of: DayOf, timed: bool) -> dict[date, float]:
    """That there is an entry, and never a word of it."""
    out: dict[date, float] = {}
    for e in data.get("entries") or []:
        _add(out, day_of(e["date"], f"{e['date']}T{e.get('time') or '12:00'}"), 1)
    return out


def _eaten(what: str) -> Callable[[dict, DayOf, bool], dict[date, float]]:
    def amounts(data: dict, day_of: DayOf, timed: bool) -> dict[date, float]:
        out: dict[date, float] = {}
        # No further back than the days at hand (parts.py): further than WINDOW.
        for d, day in opened(data.get("days")).items():
            n = float(day.get("water_ml") or 0) if what == "water_ml" else sum(float((x.get("n") or {}).get(what) or 0) for x in day.get("entries") or [])
            _add(out, day_of(d, None), n)
        return out

    return amounts


def _eat_goal(what: str) -> Callable[[dict, date], float | None]:
    def goal(data: dict, day: date) -> float | None:
        from app.items.kinds.meals.science import targets_for

        return targets_for(data.get("targets") or {}, day.isoformat()).get(what)

    return goal


def _measured(metric: str) -> Callable[[dict, DayOf, bool], dict[date, float]]:
    def amounts(data: dict, day_of: DayOf, timed: bool) -> dict[date, float]:
        from app.items.kinds.health.science import daily

        out: dict[date, float] = {}
        for d, n in daily(data, metric).items():
            _add(out, day_of(d, None), n)
        return out

    return amounts


def _weighed(data: dict, day_of: DayOf, timed: bool) -> dict[date, float]:
    """That there's a weigh-in, and never the number."""
    out: dict[date, float] = {}
    for r in data.get("readings") or []:
        if r.get("metric") == "weight":
            _add(out, day_of(r["at"][:10], r["at"]), 1)
    return out


def _health_goal(metric: str, otherwise: float) -> Callable[[dict, date], float | None]:
    def goal(data: dict, day: date) -> float | None:
        g = next((g for g in data.get("goals") or [] if g.get("metric") == metric and g.get("target")), None)
        return float(g["target"]) if g else otherwise

    return goal


RULES: dict[str, Rule] = {
    "workout": Rule("workout", "Workout", "when you finish a workout", _workouts),
    "entry": Rule("journal", "Journal", "when you write an entry", _entries),
    "lesson": Rule("study", "Study", "when you finish a lesson"),
    "protein": Rule("meals", "Macros", "when you reach your protein", _eaten("protein"), _eat_goal("protein"), "g protein"),
    "water": Rule("meals", "Macros", "when you reach your water", _eaten("water_ml"), _eat_goal("water_ml"), "ml"),
    "weigh_in": Rule("health", "Health", "when you weigh yourself", _weighed),
    "steps": Rule("health", "Health", "when you reach your steps", _measured("steps"), _health_goal("steps", 8000), "steps"),
    "sleep": Rule("health", "Health", "when you sleep long enough", _measured("sleep"), _health_goal("sleep", 7.5), "hours"),
}
KINDS = frozenset(r.kind for r in RULES.values() if r.amounts)


# ------------------------------------------------------------------ one habit


def value_for(h: dict, day: date, amount: float, goal: float | None) -> float:
    """What the habit's own circle shows for what the other app has: the same
    share of its own goal, so "reached there" is always "done here"."""
    rules = E.config_on(h, day)
    kind, target = rules.get("type", "yes_no"), E.target_on(rules, day)
    if amount <= 0:
        return 0.0
    if goal is None:  # it happened
        return 1.0 if kind == "yes_no" else float(amount)
    share = amount / goal if goal > 0 else 1.0
    if kind == "yes_no":
        return 1.0 if share >= 1 - 1e-9 else 0.0
    value = float(round(target * share, 0 if target >= 20 else 1))
    return max(value, target) if share >= 1 - 1e-9 else min(value, target - (1 if target >= 20 else 0.1))


def put_day(h: dict, day: date, value: float, rule: str, at: str) -> bool:
    """Write one day as the other app has it. False when it stays as it is."""
    from .actions import _get_log, _put_log
    from .models import MAX_LOGS

    old = _get_log(h, day)
    src = (old or {}).get("src") or ""
    if src == "off":
        return False
    if value <= 0:
        if old is None or src != rule:
            return False
        h["logs"] = [x for x in h["logs"] if x["day"] != day.isoformat()]
        return True
    if old is not None and src != rule and not old.get("skipped"):
        if E.is_met(E.config_on(h, day), old, day, day) or float(old.get("value") or 0) >= value:
            return False
    if old is not None and src == rule and float(old.get("value") or 0) == value:
        return False
    if old is None and len(h.get("logs") or []) >= MAX_LOGS:
        return False
    _put_log(h, day, {"value": value, "note": (old or {}).get("note", ""), "skipped": False, "reason": "", "at": at, "src": rule})
    return True


def day_reader(boundary: int, tz: Any) -> DayOf:
    def day_of(day: str, moment: str | None) -> date | None:
        try:
            d = E.parse_day(day)
            if not moment or not boundary:
                return d
            at = datetime.fromisoformat(moment.replace("Z", "+00:00"))
            at = at.astimezone(tz) if at.tzinfo else at
        except ValueError:
            return None
        # Just after midnight still belongs to the evening before. A moment that
        # isn't about that day (typed in later) says nothing.
        return E.logical_today(at, boundary) if at.date() == d else d

    return day_of


def _follow(h: dict, before: dict, after: dict, day_of: DayOf, today: date, at: str, *, since: date) -> bool:
    """Bring one habit up to date with the days that differ between two states
    of the app it follows."""
    rule = RULES.get((h.get("source") or {}).get("rule") or "")
    if rule is None or rule.amounts is None:
        return False
    timed = h.get("type") == "duration"
    old, new = rule.amounts(before, day_of, timed), rule.amounts(after, day_of, timed)
    changed = False
    for day in sorted(old.keys() | new.keys()):
        if old.get(day) == new.get(day) or day < since or day > today:
            continue
        goal = None if rule.goal is None else (h["source"].get("target") or rule.goal(after, day))
        if rule.goal is not None and not goal:
            continue  # no goal there: nothing to reach
        if day == today and rule.goal is not None:
            _same_goal(h, rule, float(goal), today)
        changed = put_day(h, day, value_for(h, day, new.get(day, 0), goal), h["source"]["rule"], at) or changed
    return changed


def _same_goal(h: dict, rule: Rule, goal: float, today: date) -> None:
    """The goal moved in the other app: the circle's own number moves with it
    (from today on), as long as it counts in the same thing."""
    if h.get("type") == "count" and h.get("unit") == rule.unit and not h.get("day_targets") and float(h.get("target") or 0) != goal:
        was = E.config_snapshot(h)
        h["target"] = goal
        E.note_config_change(h, was, today)


# ------------------------------------------------------------------ the hooks


async def _own_habits(db: AsyncSession, owner: User, wanted: Callable[[dict], bool]):  # noqa: ANN202
    """The person's Habits file, locked, when a habit in it follows this."""
    from app.items import service

    found = await service.primary_file(db, owner, "habits")
    if found is None or not any(wanted(h) for h in E.active(found[1].data or {})):
        return None
    row, doc, _access = await service.load(db, owner, found[0].id, need="edit", lock=True)
    return row, doc


async def _save(db: AsyncSession, owner: User, row: Any, doc: Any, data: dict) -> None:
    from app.items.service import save_data

    token = _TICKING.set(True)
    try:
        await save_data(db, owner, row, doc, data, base_revision=None, source="sync", trash_removed=False)
    finally:
        _TICKING.reset(token)


async def after_save(db: AsyncSession, user: User | None, row: Any, kind: str, before: dict, after: dict) -> None:
    """Called by ``save_data`` after every save. An app that habits can follow
    was saved: tick what changed. Habits was saved and a habit follows an app
    from now on: see what that app already has for today."""
    if _TICKING.get() or (kind not in KINDS and kind != "habits"):
        return
    owner = user if user is not None and user.id == row.user_id else await db.get(User, row.user_id)
    if owner is None:
        return
    try:
        async with db.begin_nested():  # one habit gone wrong never costs them the workout
            if kind == "habits":
                await _started(db, owner, row, before, after)
            else:
                await _app_saved(db, owner, kind, before, after)
    except Exception:  # noqa: BLE001
        logger.exception("ticking habits after a %s save failed", kind)


def _times(owner: User, data: dict) -> tuple[DayOf, date, str]:
    from app.items.service import zone_for

    tz = zone_for(owner)
    now = datetime.now(tz)
    boundary = int((data.get("settings") or {}).get("day_ends_at") or 0)
    return day_reader(boundary, tz), E.logical_today(now, boundary), now.isoformat(timespec="seconds")


async def _app_saved(db: AsyncSession, owner: User, kind: str, before: dict, after: dict) -> None:
    def follows(h: dict) -> bool:
        rule = RULES.get((h.get("source") or {}).get("rule") or "")
        return rule is not None and rule.kind == kind

    got = await _own_habits(db, owner, follows)
    if got is None:
        return
    row, doc = got
    data = copy.deepcopy(doc.data)
    day_of, today, at = _times(owner, data)
    changed = [_follow(h, before, after, day_of, today, at, since=max(today - WINDOW, E.start_of(h) or today)) for h in E.active(data) if follows(h)]
    if any(changed):
        await _save(db, owner, row, doc, data)


async def _started(db: AsyncSession, owner: User, row: Any, before: dict, after: dict) -> None:
    was = {h["id"]: (h.get("source") or {}).get("rule") for h in before.get("habits") or []}
    new = [h["id"] for h in E.active(after) if h.get("source") and was.get(h["id"]) != h["source"]["rule"]]
    if not new:
        return
    from app.items.models import ItemDocument

    doc = await db.get(ItemDocument, row.id)
    data = copy.deepcopy(doc.data)
    if await fill(db, owner, data, new, days=1):
        await _save(db, owner, row, doc, data)


async def fill(db: AsyncSession, owner: User, data: dict, ids: list[str], *, days: int) -> int:
    """Tick the last ``days`` days of these habits from what their apps already
    hold (in place). Returns how many days it wrote."""
    from app.items.service import primary_file

    day_of, today, at = _times(owner, data)
    since = today - timedelta(days=days - 1)
    n = 0
    for h in data.get("habits") or []:
        rule = RULES.get((h.get("source") or {}).get("rule") or "")
        if h["id"] not in ids or rule is None:
            continue
        had = {x["day"]: (x["value"], x["skipped"]) for x in h.get("logs") or []}
        if rule.amounts is None:
            total: dict[date, float] = {}
            for when, minutes in await _lessons(db, owner, since):
                day = E.logical_today(when, int((data.get("settings") or {}).get("day_ends_at") or 0))
                _add(total, day if day >= since else None, max(1.0, round(minutes)) if h.get("type") == "duration" else 1.0)
            for day, amount in total.items():
                put_day(h, day, value_for(h, day, amount, None), "lesson", at)
        else:
            found = await primary_file(db, owner, rule.kind, recent=True)
            if found is not None:
                _follow(h, {}, found[1].data or {}, day_of, today, at, since=since)
        n += sum(1 for x in h["logs"] if had.get(x["day"]) != (x["value"], x["skipped"]))
    return n


# ------------------------------------------------------- apps with their own tables


def _count(h: dict, day: date, minutes: float, rule: str, at: str) -> bool:
    from .actions import _get_log

    old = _get_log(h, day)
    so_far = float(old["value"]) if old and old.get("src") == rule else 0.0
    return put_day(h, day, value_for(h, day, so_far + (max(1.0, round(minutes)) if h.get("type") == "duration" else 1.0), None), rule, at)


async def happened(db: AsyncSession, user_id: uuid.UUID, rule: str, *, when: datetime, minutes: float = 0) -> None:
    """Something a habit can follow was finished in an app without an item file.
    Call it once, in the same transaction. Never raises."""
    try:
        async with db.begin_nested():
            owner = await db.get(User, user_id)
            got = await _own_habits(db, owner, lambda h: (h.get("source") or {}).get("rule") == rule) if owner else None
            if got is None:
                return
            row, doc = got
            data = copy.deepcopy(doc.data)
            _day_of, today, at = _times(owner, data)
            from app.items.service import zone_for

            day = min(today, E.logical_today(when.astimezone(zone_for(owner)), int(data["settings"].get("day_ends_at") or 0)))
            if any([_count(h, day, minutes, rule, at) for h in E.active(data) if (h.get("source") or {}).get("rule") == rule]):
                await _save(db, owner, row, doc, data)
    except Exception:  # noqa: BLE001
        logger.exception("ticking habits after a %s failed", rule)


async def _lessons(db: AsyncSession, owner: User, since: date) -> list[tuple[datetime, float]]:
    from sqlalchemy import select

    from app.items.service import zone_for
    from app.study.models import StudySession, StudySubject

    rows = await db.execute(
        select(StudySession.started_at, StudySession.ended_at)
        .join(StudySubject, StudySubject.id == StudySession.subject_id)
        .where(StudySubject.user_id == owner.id, StudySession.kind != "placement", StudySession.status == "done", StudySession.ended_at.is_not(None))
        .where(StudySession.ended_at >= datetime.combine(since, datetime.min.time(), tzinfo=zone_for(owner)))
    )
    return [(b.astimezone(zone_for(owner)), lesson_minutes(a, b)) for a, b in rows]


def lesson_minutes(started: datetime, ended: datetime) -> float:
    """A sitting left open overnight isn't eight hours of study."""
    return min(90.0, max(1.0, (ended - started).total_seconds() / 60))


async def offers(db: AsyncSession, owner: User) -> dict[str, dict]:
    """What a new habit could follow: only apps the person already uses, with
    the goal those have. ``{rule: {app, how, goal, unit}}``."""
    from app.items.service import primary_file

    out: dict[str, dict] = {}
    today = datetime.now().date()
    for name, rule in RULES.items():
        goal = None
        if rule.amounts is None:
            from sqlalchemy import select

            from app.study.models import StudySubject

            if (await db.execute(select(StudySubject.id).where(StudySubject.user_id == owner.id).limit(1))).first() is None:
                continue
        else:
            found = await primary_file(db, owner, rule.kind, recent=True)
            if found is None:
                continue
            goal = rule.goal(found[1].data or {}, today) if rule.goal else None
            if rule.goal and not goal:
                continue
        out[name] = {"app": rule.app, "kind": rule.kind, "how": rule.how, "goal": goal, "unit": rule.unit}
    return out
