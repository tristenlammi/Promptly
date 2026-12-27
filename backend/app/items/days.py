"""Which day something is logged on: today, unless the person named another.

A conversation with an app can go on for days. The assistant is told today's
date, but it also reads its own older replies ("Logged to today (Sat 26 Dec)")
and copied the day from there: Monday's breakfast went to Saturday. So the
older messages say when they were sent (``ai.run_turn``), and what is here
refuses another day when the person's own words name none.
"""
from __future__ import annotations

import re
from datetime import date, datetime, timedelta
from typing import Any

from .spec import ActionError, ItemContext

# What logs something that happened, and which of its arguments say when.
# Not plans (a trip, a workout next week), corrections of an entry, or what a
# document says (a blood test, a receipt: those are dated by the paper).
LOGS: dict[str, dict[str, tuple[str, ...]]] = {
    "meals": {"log_foods": ("date",), "log_saved_meal": ("date",), "copy_day": ("to_date",), "log_water": ("date",), "set_day": ("date",), "log_weight": ("date",)},
    "health": {"log_metrics": ("at",), "log_symptom": ("at",), "log_dose": ("day", "at"), "log_period": ("start",)},
    "habits": {"log_habit": ("day",), "log_habits": ("day",)},
    "workout": {"log_workout": ("date",)},
    "journal": {"add_entry": ("date",)},
}

# "At 10 pm", said just after midnight, is a time and not another day.
SAME_SPELL = timedelta(hours=12)
# "Yes" answers what was said just before it, not something from this morning.
ANSWER_WITHIN = timedelta(minutes=15)

_WEEKDAYS = "monday|tuesday|wednesday|thursday|friday|saturday|sunday"
_SHORT = "mon|tues?|wed|thur?s?|fri|sat|sun"
_MONTHS = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?"
_COUNT = r"\d+|a|an|one|two|three|four|five|six|seven|a couple(?: of)?|a few|few|several"
# Other languages: enough to not stand in the way. Whoever writes them is asked at worst.
_ELSEWHERE = (
    "ayer|anteayer|mañana|hier|avant-hier|demain|gestern|vorgestern|morgen|ieri|domani|ontem|anteontem|amanhã|gisteren|eergisteren|"
    "lunes|martes|miércoles|jueves|viernes|sábado|domingo|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|"
    "montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|maandag|dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag|"
    "lunedì|martedì|mercoledì|giovedì|venerdì|sabato|domenica|segunda|terça|quarta|quinta|sexta"
)
_NAMES_A_DAY = re.compile(
    rf"""\b(?:
        yesterday | yday | tomorrow | last\ night | (?:the\ )?other\ (?:day|night) | overnight
      | (?:the\ )?(?:day|night)\ before
      | (?:{_COUNT})\ (?:day|night|week)s?\ (?:ago|before|earlier|back)
      | (?:every|each|all|this|past|last|previous|these|those|next)\ (?:(?:{_COUNT})\ )?(?:days?|nights?|week|weekend|month)
      | (?:for|over)\ (?:the\ )?(?:{_COUNT})\ (?:days|nights|weeks) | (?:whole|entire|rest\ of\ the)\ (?:week|month)
      | weekend | {_WEEKDAYS} | mon | tues? | wed | thur?s? | fri
      | (?:on|last|this|since|from|until|till|to|for|every|and|next)\ (?:{_SHORT})
      | (?:{_MONTHS})\.?\ (?:the\ )?\d{{1,2}} | \d{{1,2}}(?:st|nd|rd|th)?\ (?:of\ )?(?:{_MONTHS})
      | (?:the|on)\ \d{{1,2}}(?:st|nd|rd|th)
      | \d{{4}}-\d{{1,2}}-\d{{1,2}} | \d{{1,2}}[/.\-]\d{{1,2}}[/.\-]\d{{2,4}} | (?:on|for|from)\ (?:the\ )?\d{{1,2}}/\d{{1,2}}
      | christmas | boxing\ day | new\ year'?s | easter
      | {_ELSEWHERE}
    )\b""",
    re.IGNORECASE | re.VERBOSE,
)


def names_a_day(text: str) -> bool:
    return bool(_NAMES_A_DAY.search(" ".join((text or "").replace("’", "'").split())))


def words(message: str, before: list[tuple[str, str]] | None = None) -> str:
    """The person's words to look for a day in: their message, and when it only
    answers something said a moment ago, that too. ``before``: ``(role, text)``
    of the last question and answer, when they are recent."""
    out = [message or ""]
    for role, text in before or []:
        # Its own statements ("Logged on Saturday 26 December") name no day for them.
        if role == "user" or (text or "").rstrip().endswith("?"):
            out.append(text or "")
    return "\n".join(out)


def _found(value: Any, keys: tuple[str, ...]) -> list[str]:
    if isinstance(value, dict):
        return [str(v) for k, v in value.items() if k in keys and v] + [x for k, v in value.items() if k not in keys for x in _found(v, keys)]
    if isinstance(value, list):
        return [x for v in value for x in _found(v, keys)]
    return []


def _another_day(ctx: ItemContext, given: str, also: date | None) -> str | None:
    """The day this argument means, when that isn't today."""
    said = given.strip().lower()
    if said in ("today", ctx.today.isoformat()):
        return None
    if said in ("yesterday", "tomorrow"):
        return said
    try:
        if len(said) > 10:
            at = datetime.fromisoformat(given.strip().replace("Z", "+00:00"))
            at = at.replace(tzinfo=ctx.tz) if at.tzinfo is None else at.astimezone(ctx.tz)
            return None if at.date() == ctx.today or timedelta(0) <= ctx.now - at <= SAME_SPELL else at.date().isoformat()
        day = date.fromisoformat(said)
    except ValueError:
        return None  # not a day at all: the action says so itself
    return None if day == also else day.isoformat()


class AnotherDay(ActionError):
    """Not shown to the person: the assistant puts it right by itself."""


def check(ctx: ItemContext, kind: str, action: str, args: Any, data: dict) -> None:
    """Refuse to log on a day the person didn't name. Only when an assistant
    does it (``ctx.said``): on the page you choose the day yourself."""
    keys = LOGS.get(kind, {}).get(action)
    if ctx.said is None or not keys or names_a_day(ctx.said):
        return
    also = None
    if kind == "habits":  # their day can end after midnight
        from .kinds.habits.actions import today_for

        also = today_for(ctx, data)
    other = next((d for d in (_another_day(ctx, g, also) for g in _found(args, keys)) if d), None)
    if other:
        raise AnotherDay(
            f"Nothing was logged: that is for {other}, but today is {ctx.now:%A} {ctx.today.isoformat()} and their message names no other day. "
            f"Call it again with {' and '.join(keys)} left out (or today's), so it goes on today. Days in older messages are not about this one. "
            "Only if you really can't tell which day they mean, ask them."
        )
