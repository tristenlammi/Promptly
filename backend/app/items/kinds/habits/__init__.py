"""Habits — what you'd like to do again and again (kind ``habits``): circles
you tap, the same ones in Today and Tasks.

Modules: ``models`` (the file), ``engine`` (which days count, ``hits``; the
page's ``engine.ts`` is its mirror), ``actions`` (the assistant's hands, and
``tap_habit``: one tap, wherever it comes from), ``follow`` (ticks from other
apps), ``together`` + ``circles`` (one habit with your family), ``swap``
(task ↔ habit), ``ideas`` (one small change), ``reminders``, ``routes``,
``brief`` (the assistant's prompt), ``text`` (what chat and search read)."""
from __future__ import annotations

from datetime import date, timedelta

from app.items.spec import ItemContext, ItemSpec

from . import engine as E
from .actions import ACTIONS
from .archive import archive
from .brief import AI_BRIEF, AI_SUGGESTIONS, ai_context
from .models import MAX_LOGS, HabitsData
from .reminders import reminders
from .routes import router
from .text import to_text


def _migrate(data: dict, version: int) -> dict:
    """1 to 2. Something you're giving up used to count every day without a
    slip; now a day counts once it's ticked. The days that did count are
    ticked here, so nobody's history changes under them."""
    if version >= 2:
        return data
    yesterday = date.today() - timedelta(days=1)
    for h in data.get("habits") or []:
        first = E.start_of(h)
        if h.get("type") != "avoid" or first is None:
            continue
        last = min(yesterday, E.parse_day(h["end_date"])) if h.get("end_date") else yesterday
        have = {x["day"] for x in h.get("logs") or []}
        clean = [d for d, s in E.day_statuses(h, last + timedelta(days=1)) if s == E.MISSED and d <= last and d.isoformat() not in have]
        room = max(0, MAX_LOGS - len(have))
        h["logs"] = sorted([*(h.get("logs") or []), *({"day": d.isoformat(), "value": 0} for d in clean[-room:] if room)], key=lambda x: x["day"])
    return data


def template(ctx: ItemContext) -> dict:
    return HabitsData().model_dump(mode="json")


SPEC = ItemSpec(
    kind="habits",
    name="Habits",
    tagline="Tap a circle and it's done.",
    description=(
        "Your habits are circles you tap, on one page and beside your tasks. Done or not, a number of glasses, minutes, or "
        "something you're giving up; every day, on some days, or a few times a week. You see how many of the last 30 days "
        "you did it: a missed day is one missed day and nothing starts over. A habit can tick itself when you finish a "
        "workout, reach your protein, write in your journal or finish a lesson, and you can do one together with your "
        "family. Bring your history from Loop Habit Tracker or any CSV, and take it all out again."
    ),
    category="Habits & journal",
    icon="circle-check-big",
    color="#7B6CD9",
    suffix=".habits",
    model=HabitsData,
    version=2,
    migrate=_migrate,
    template=template,
    to_text=to_text,
    actions=ACTIONS,
    ai_brief=AI_BRIEF,
    ai_suggestions=AI_SUGGESTIONS,
    ai_placeholder="Did my vitamins and two waters",
    ai_context=ai_context,
    # Years of ticks are for the engine; the assistant reads what they add up to.
    ai_hidden_keys=("logs", "history", "reviews", "task"),
    ai_web=False,
    reads=("journal", "health", "workout", "meals", "tasks"),
    reminders=reminders,
    router=router,
    archive=archive,
    replaces="Replaces Streaks, Loop Habit Tracker, Habitify and Way of Life",
    highlights=[
        "One tap, wherever you see the circle: in Habits, Today, Tasks, a widget or a reminder",
        "26 of the last 30 days: a miss costs one day and nothing starts over",
        "Add one in a line: “read 20 minutes every evening”",
        "Ticks itself from Workout, Macros, Journal, Study and Health",
        "Say “did my vitamins and two glasses of water” and it's ticked",
        "Do one habit together with your family",
        "Turn a repeating task into a habit, and back",
        "Your history from Loop Habit Tracker or any CSV, and everything out again",
    ],
)
