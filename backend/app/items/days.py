"""Which day something is logged on: today, unless the person named another.

A conversation with an app can go on for days. The assistant is told today's
date, but it also reads its own older replies ("Logged to today (Sat 26 Dec)")
and copied the day from there: Monday's breakfast went to Saturday. So the
older messages say when they were sent (``ai.run_turn``), and what is here
refuses another day when the person's own words name none. A day that only
says where to copy *from* ("same breakfast as yesterday", "yesterday's
leftovers") names none: that food is for today.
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
    "meals": {"log_foods": ("date",), "log_saved_meal": ("date",), "copy_day": ("to_date",), "log_usual": ("date",), "log_water": ("date",), "set_day": ("date",), "log_weight": ("date",),
              "edit_entry": ("move_to_date",), "change_logged": ("move_to_date",)},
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
_DAY = rf"""(?:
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
    )"""
_NAMES_A_DAY = re.compile(rf"\b{_DAY}\b", re.IGNORECASE | re.VERBOSE)
# Where to copy from, not where to put it. "For yesterday" and "to yesterday"
# still say where it goes.
_FROM_A_DAY = re.compile(
    rf"""\b(?:
        (?:same|like|copy|repeat|duplicate)\b (?:(?!\b(?:for|to)\b)[^.,;!?\n]){{0,50}}? \b(?:as|from|like|of|had|ate|have|did)\ (?:on\ |the\ )?{_DAY}
      | (?:like|copy|repeat|duplicate)\ (?:the\ |all\ of\ |everything\ from\ )?{_DAY}
      | {_DAY}'s\ (?:[a-z]+\ )?(?:leftovers?|left\ over) | leftovers?\b [^.,;!?\n]{{0,30}}? \b(?:from|of)\ (?:the\ )?{_DAY}
      | {_DAY}'s\ (?:[a-z]+\ ){{1,2}}again
      | (?:bought|made|cooked|baked|prepped|got|opened|ordered)\ (?:[a-z]+\ ){{0,3}}?(?:on\ )?{_DAY}
    )\b""",
    re.IGNORECASE | re.VERBOSE,
)


def _tidy(text: str) -> str:
    return " ".join((text or "").replace("’", "'").split())


def for_a_day(text: str) -> str:
    """Their words without the days they only copy from."""
    return _FROM_A_DAY.sub(" ", "\n".join(_tidy(x) for x in (text or "").split("\n")))


def names_a_day(text: str) -> bool:
    return bool(_NAMES_A_DAY.search(_tidy(for_a_day(text))))


_NUMBER = {"a": 1, "an": 1, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "a couple": 2, "a couple of": 2}
_WEEKDAY = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
_MONTH = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]


def _date(year: int, month: int, day: int) -> date | None:
    try:
        return date(year, month, day)
    except ValueError:
        return None


def _means(said: str, today: date, small_hours: bool) -> set[date] | None:
    """The days one phrase can mean, or None when that isn't clear ("the other day")."""
    s = re.sub(r"^(?:on|last|this|since|from|until|till|to|for|every|and|next|the)\ ", "", said.lower().strip())
    back = lambda n: {today - timedelta(days=n)}  # noqa: E731
    if s in ("yesterday", "yday"):
        return back(1)
    if s == "last night" or said.lower() == "last night":
        return {today, today - timedelta(days=1)} if small_hours else back(1)
    if s == "tomorrow":
        return back(-1)
    if m := re.fullmatch(rf"({_COUNT}) (day|night|week)s? (?:ago|before|earlier|back)", s):
        n = int(m[1]) if m[1].isdigit() else _NUMBER.get(m[1])
        return None if n is None or n > 400 else back(n * (7 if m[2] == "week" else 1))
    if s in ("day before", "night before"):
        return None
    if s[:3] in _WEEKDAY and re.fullmatch(rf"{_WEEKDAYS}|{_SHORT}", s) and not said.lower().startswith("every"):
        near = (today.weekday() - _WEEKDAY.index(s[:3])) % 7
        return {today - timedelta(days=near + 7 * i) for i in (-1, 0, 1)}
    if m := re.fullmatch(r"(\d{4})-(\d{1,2})-(\d{1,2})", s):
        got = _date(int(m[1]), int(m[2]), int(m[3]))
        return {got} if got else None
    m = re.fullmatch(rf"({_MONTHS})\.? (?:the )?(\d{{1,2}})", s)
    n = re.fullmatch(rf"(\d{{1,2}})(?:st|nd|rd|th)? (?:of )?({_MONTHS})", s)
    if m or n:
        month, day = (m[1], int(m[2])) if m else (n[2], int(n[1]))  # type: ignore[index]
        years = {_date(today.year + i, _MONTH.index(month[:3]) + 1, day) for i in (-1, 0, 1)}
        return {x for x in years if x} or None
    if m := re.fullmatch(r"(\d{1,2})(?:st|nd|rd|th)", s):
        y, mo = today.year, today.month
        around = {_date(y + (mo + i - 1) // 12, (mo + i - 1) % 12 + 1, int(m[1])) for i in (-1, 0, 1)}
        return {x for x in around if x} or None
    if m := re.fullmatch(r"(\d{1,2})[/.\-](\d{1,2})(?:[/.\-](\d{2,4}))?", s):
        years = [int(m[3]) + (2000 if len(m[3]) == 2 else 0)] if m[3] else [today.year - 1, today.year, today.year + 1]
        both = {_date(y, b, a) for y in years for a, b in ((int(m[1]), int(m[2])), (int(m[2]), int(m[1])))}
        return {x for x in both if x} or None
    return None


def named(text: str, today: date, *, small_hours: bool = False) -> tuple[set[date], bool]:
    """The days somebody's words name for something they log, and whether
    that's certain (False: also something vague, "over the weekend")."""
    # "The day before yesterday" is one day, not yesterday and one before it.
    t = re.sub(r"\b(?:the )?(?:day|night) before (?:yesterday|last)\b", "2 days ago", _tidy(for_a_day(text)), flags=re.I)
    out: set[date] = set()
    certain = True
    for m in _NAMES_A_DAY.finditer(t):
        days = _means(m[0], today, small_hours)
        if days is None:
            certain = False
        else:
            out |= days
    return out, certain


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


def _the_day_they_said(ctx: ItemContext, args: Any, keys: tuple[str, ...]) -> None:
    """They named a day: it's that one (or today), not a third one the model made up."""
    days, certain = named(ctx.said or "", ctx.today, small_hours=ctx.now.date() != ctx.today)
    if not days or not certain:
        return
    for given in _found(args, keys):
        other = _another_day(ctx, given, None)
        if other in (None, "yesterday", "tomorrow"):
            got = {"yesterday": ctx.today - timedelta(days=1), "tomorrow": ctx.today + timedelta(days=1)}.get(other or "")
            if got is None:
                continue
        else:
            got = date.fromisoformat(other)
        if got not in days:
            latest = max((d for d in days if d <= ctx.today), default=min(days))
            raise AnotherDay(
                f"Nothing was logged: that is for {got:%A} {got.isoformat()}, which isn't the day in their message. Today is {ctx.today:%A} "
                f"{ctx.today.isoformat()}, so they mean {latest:%A} {latest.isoformat()}. Call it again with that day."
            )


class AnotherDay(ActionError):
    """Not shown to the person: the assistant puts it right by itself."""


def check(ctx: ItemContext, kind: str, action: str, args: Any, data: dict) -> None:
    """Refuse to log on a day the person didn't name. Only when an assistant
    does it (``ctx.said``): on the page you choose the day yourself."""
    keys = LOGS.get(kind, {}).get(action)
    if ctx.said is None or not keys:
        return
    also = ctx.now.date() if ctx.now.date() != ctx.today else None  # still last night here, by the app's own day
    if names_a_day(ctx.said):
        _the_day_they_said(ctx, args, keys)
        return
    if kind == "habits":  # their day can end after midnight
        from .kinds.habits.actions import today_for

        also = today_for(ctx, data)
    other = next((d for d in (_another_day(ctx, g, also) for g in _found(args, keys)) if d), None)
    if other:
        raise AnotherDay(
            f"Nothing was logged: that is for {other}, but today is {ctx.today:%A} {ctx.today.isoformat()} and their message names no other day. "
            f"Call it again with {' and '.join(keys)} left out (or today's), so it goes on today. Days in older messages are not about this one. "
            "Only if you really can't tell which day they mean, ask them."
        )
