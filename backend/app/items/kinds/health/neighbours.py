"""What Health shows from Workout and Macros: one quiet line each, and today's
water. Read when the page asks, never kept here.

**If you rebuild one of those apps**, its one function below is all that
changes: it takes that app's file as it's saved and says what's in it.
"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Any

_WORDS = ("no", "once", "twice", "three times", "four times", "five times", "six times", "seven times")


def _times(n: int) -> str:
    return _WORDS[n] if n < len(_WORDS) else f"{n} times"


def from_workout(data: dict, today: date) -> str:
    """"Trained three times this week", or "" when there's nothing to say."""
    since = (today - timedelta(days=6)).isoformat()
    n = sum(1 for w in data.get("workouts") or [] if since <= w["date"] <= today.isoformat())
    return f"Trained {_times(n)} in the last week" if n else ""


def from_macros(data: dict, today: date) -> str:
    """"About 2,150 kcal a day", over the days of the last week with food in
    them. Today isn't over, so it doesn't count yet."""
    days = data.get("days") or {}
    eaten = []
    for i in range(1, 8):
        day = days.get((today - timedelta(days=i)).isoformat()) or {}
        kcal = sum(float((e.get("n") or {}).get("kcal") or 0) for e in day.get("entries") or [])
        if kcal > 0:
            eaten.append(kcal)
    return f"About {round(sum(eaten) / len(eaten) / 10) * 10:,} kcal a day" if len(eaten) >= 3 else ""


def water(data: dict, today: date) -> dict[str, Any]:
    """Today's water in Macros: ``{ml, goal}``."""
    from app.items.kinds.meals.science import targets_for

    day = (data.get("days") or {}).get(today.isoformat()) or {}
    goal = targets_for(data.get("targets") or {}, today.isoformat()).get("water_ml")
    return {"ml": int(day.get("water_ml") or 0), "goal": int(goal) if goal else None}
