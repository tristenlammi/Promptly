"""One small change for a habit that slips, worked out from its own days.

No model is needed for it: the page offers it on Sundays, a habit's own sheet
shows it, and the assistant reads the same one (``small_change``), so nobody
gets three different pieces of advice. ``change`` is ``edit_habit``'s own
arguments: one press makes it.
"""
from __future__ import annotations

from datetime import date, timedelta

from . import engine as E

MIN_DAYS = 14  # younger than this, it's too early to say
STRUGGLING = 0.6
_NUMBERS = {1: "once", 2: "twice", 3: "three times", 4: "four times", 5: "five times"}


def _smaller(n: float) -> float:
    """About half, on a number people would say."""
    half = n / 2
    for step in (1, 5, 10, 50, 100, 500):
        if n <= step * 20:
            return float(max(step, int(half / step + 0.5) * step))
    return float(int(half))


def _settled(h: dict, today: date) -> list[tuple[date, bool]]:
    """The last 30 days it was on: (day, was it done)."""
    lo = today - timedelta(days=E.HITS_DAYS)
    return [(d, s == E.DONE) for d, s in E.day_statuses(h, today) if d >= lo and s in (E.DONE, E.MISSED)]


def _unit(h: dict) -> str:
    return "minutes" if h.get("type") == "duration" else (h.get("unit") or "times")


def _rate(rows: list[tuple[date, bool]]) -> float:
    return sum(ok for _, ok in rows) / len(rows) if rows else 1.0


def idea_for(h: dict, today: date) -> dict | None:
    """``{habit, name, say, button, change}``, or None when it's fine as it is."""
    start = E.start_of(h)
    if h.get("archived") or start is None or (today - start).days < MIN_DAYS:
        return None

    def offer(say: str, button: str, **change: object) -> dict:
        return {"habit": h["id"], "name": h["name"], "say": say, "button": button, "change": {"habit": h["id"], **change}}

    target = float(h.get("target") or 1)
    sized = h.get("type") in ("count", "duration") and _smaller(target) < target
    small = _smaller(target)
    if E.is_flexible(h):
        done = E.hits(h, today)["done"]
        s = h["schedule"]
        want = s["times"] * (30 / 7 if s["kind"] == "per_week" else 1)
        if done >= want * STRUGGLING or s["times"] <= 1:
            return None
        fewer = max(1, s["times"] - 1)
        span = "week" if s["kind"] == "per_week" else "month"
        often = _NUMBERS.get(fewer, f"{fewer} times")
        return offer(f"Shall we make it {often} a {span}? Easier to keep, and you can always do more.", f"Make it {often}", schedule={**s, "times": fewer})
    rows = _settled(h, today)
    if len(rows) < 7:
        return None
    ends = [r for r in rows if r[0].weekday() >= 5]
    week = [r for r in rows if r[0].weekday() < 5]
    if ends and week and _rate(week) - _rate(ends) >= 0.3 and _rate(ends) < STRUGGLING:
        if sized:
            if (h.get("day_targets") or {}).get("5"):
                return None  # already smaller there
            return offer(
                f"Weekends are where it slips. Shall we make it {E.fmt(small)} {_unit(h)} then? Small enough that it still happens.",
                f"Make it {E.fmt(small)} at weekends", day_targets={"5": small, "6": small},
            )
        if h["schedule"]["kind"] == "daily" and h.get("type") != "avoid":
            return offer("It goes well in the week and slips at the weekend. Shall we give it the weekend off?", "Weekdays only", schedule={"kind": "weekdays", "days": [0, 1, 2, 3, 4]})
    if _rate(rows) >= STRUGGLING:
        return None
    if sized and not h.get("source"):
        return offer(f"Shall we make it {E.fmt(small)} {_unit(h)}? Small enough for a bad day, and you can always do more.", f"Make it {E.fmt(small)}", target=small, day_targets={})
    if h.get("time_of_day") == "evening" and h.get("type") != "avoid" and not h.get("source"):
        change: dict = {"time_of_day": "morning"}
        if h.get("reminders"):
            change["reminders"] = ["08:00"]
        return offer("Evenings get busy. Shall we try it in the morning?", "Move it to the morning", **change)
    if h["schedule"]["kind"] == "daily" and h.get("type") != "avoid":
        times = min(5, max(2, round(_rate(rows) * 7) + 1))
        often = _NUMBERS[times]
        return offer(f"Shall we make it {often} a week, on whichever days suit? Easier to keep than every day.", f"Make it {often} a week", schedule={"kind": "per_week", "times": times})
    return None


def one_idea(data: dict, today: date) -> dict | None:
    """The one habit that needs it most, never a list of them."""
    best: tuple[float, dict] | None = None
    for h in E.active(data):
        got = idea_for(h, today)
        if got is None:
            continue
        rate = _rate(_settled(h, today)) if not E.is_flexible(h) else 0.5
        if best is None or rate < best[0]:
            best = (rate, got)
    return best[1] if best else None


def sunday_idea(data: dict, today: date) -> dict | None:
    """What the page offers on a Sunday (or the day they chose), until it's
    taken or put away. ``week`` is what ``settings.idea_week`` then holds."""
    s = data.get("settings") or {}
    week = E.week_start_of(today, 0).isoformat()
    if today.weekday() != int(s.get("review_weekday", 6)) or s.get("idea_week") == week:
        return None
    got = one_idea(data, today)
    return {**got, "week": week} if got else None
