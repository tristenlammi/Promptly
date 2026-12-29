"""Timers, alarms, the weather and what's free to spend, answered without a model.

"Set a timer for ten minutes", "wake me up at half past six", "will it rain
tomorrow": said to Talk, these are worked out here, so they happen as soon as
the words are in and cost nothing.

**It never guesses.** The whole sentence has to fit one of a few shapes; one
with anything more in it (a place, a second request, "every weekday") returns
``None`` and the model answers instead, as before. An alarm at a time that
could be morning or evening goes to the model too, which asks.

* A clear alarm is set at once and said back with its day, unlike the model's,
  which waits for a yes: here the words themselves were the time.
* Promptly's own clock on the phone says what's running (``clock.py``), so "how
  long is left" and "cancel the pasta timer" are answered from that. On a phone
  that uses its own clock app instead, nothing can be asked: it says so.
* The weather is Home's (``app/today/weather.py``: the same forecast as Today,
  and nothing new leaves the server). No Home place, weather off, on a trip, or
  a phone in another time zone: the model answers.

* What's free to spend is Budget's own number, and "can we afford it" its own
  answer (``items/kinds/budget``). It's :attr:`Answer.private`: a locked phone
  is asked to unlock first. Nobody without a budget gets here.

Pure, apart from :func:`answer` and :func:`warm`: :func:`parse` takes the words
and :func:`weather_words` the forecast.
"""
from __future__ import annotations

import asyncio
import logging
import re
from collections import Counter
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from app.auth.models import User
from app.talk import clock as phone_clock
from app.talk import readback
from app.today import weather

logger = logging.getLogger("promptly.talk")

MAX_TIMER_S = 86_400
LIKELY = weather.LIKELY
MAYBE = 20  # % below which it's a plain no

IN_THE_CLOCK = "It's in your phone's clock app. I can start timers and alarms, but I can't check or stop them."
TOO_FAR = "I can only set an alarm up to a day ahead. Ask me to remind you instead."


@dataclass
class Ask:
    """What was asked. ``kind``: timer | alarm | clock | weather | money."""

    kind: str
    seconds: int = 0
    label: str = ""
    hour: int = 0
    minute: int = 0
    half: str = ""  # "am" | "pm" | "" (not said)
    waking: bool = False
    when: str = ""  # alarm: "" | today | tonight | tomorrow. weather: see _WHEN
    about: str = ""  # weather: sky | temp | rain | storm
    days: list[int] = field(default_factory=list)  # alarm: every one of these (1 Monday)
    cents: int = 0  # money: the price of what they'd like


@dataclass
class Answer:
    say: str
    name: str
    ok: bool = True
    action: dict[str, Any] | None = None
    cards: list[dict[str, Any]] = field(default_factory=list)
    private: bool = False  # not on a locked phone


# ------------------------------------------------------------------ words
_ONES = {w: n for n, w in enumerate(
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen "
    "eighteen nineteen".split())}
_TENS = {w: n for n, w in zip(range(20, 100, 10), "twenty thirty forty fifty sixty seventy eighty ninety".split())}
_START = re.compile(
    r"^(?:(?:hey|hi|ok|okay)\s+)?promptly\s+|^(?:please|can you|could you|would you|will you|i want you to|i need you to|just|hey|okay|ok|now)\s+"
)
_END = re.compile(r"\s+(?:please|thanks|thank you|for me|promptly)$")


def norm(text: Any) -> str:
    """Lower case, numbers as digits, no punctuation but a time's colon."""
    s = str(text or "").lower().replace("\u2019", "'").replace("-", " ")
    s = re.sub(r"\b([ap])\.?\s?m\b\.?", r"\1m", s)
    s = re.sub(r"(\d)([ap]m)\b", r"\1 \2", s)
    s = re.sub(r"\b(what|how|it|there|long)'s\b", r"\1 is", s)
    s = re.sub(r"\bit'll\b", "it will", s)
    s = re.sub(r"(\d)[.:](\d)", r"\1:\2", s)
    s = re.sub(r"[^a-z0-9: ]+", " ", s)
    s = re.sub(r"(?<!\d):|:(?!\d)", " ", s)
    out: list[str] = []
    tens = False
    for w in s.split():
        if w in _ONES and tens and 0 < _ONES[w] < 10:
            out[-1] = str(int(out[-1]) + _ONES[w])
            tens = False
        elif w in _ONES or w in _TENS:
            out.append(str(_ONES.get(w, _TENS.get(w))))
            tens = w in _TENS
        else:
            out.append(w)
            tens = False
    s = " ".join(out)
    before = None
    while before != s:
        before = s
        s = _END.sub("", _START.sub("", s)).strip()
    return s


# ------------------------------------------------------------------ timers
_UNIT = {"second": 1, "sec": 1, "minute": 60, "min": 60, "hour": 3600, "hr": 3600}
_U = r"(?:second|sec|minute|min|hour|hr)s?"
_ONE = rf"(?:\d+(?::\d+)?|an?)(?: and a half)? {_U}(?: and a half)?"
_LENGTH = rf"(?:half an hour|(?:a )?quarter of an hour|3 quarters of an hour|{_ONE}(?: (?:and )?{_ONE})*)"
_NAME = r"[a-z0-9]+(?: [a-z0-9]+){0,3}"
_MAKE = r"(?:(?:set|start|make|create|put on|give me|add|begin|run|do|i need|i want)(?: me)? )?"
_ART = r"(?:(?:an?|another|the|my|new|a new) )?"
_TIMER = [
    re.compile(rf"{_MAKE}{_ART}(?P<pre>[a-z]+ (?:[a-z]+ )?)?timer (?:for |of |to |at )?(?P<len>{_LENGTH})(?: from now)?(?: (?:called|named|labell?ed|for) (?:the |my )?(?P<name>{_NAME}))?"),
    re.compile(rf"{_MAKE}{_ART}(?P<len>{_LENGTH}) timer(?: (?:called|named|labell?ed|for) (?:the |my )?(?P<name>{_NAME}))?"),
    re.compile(rf"{_MAKE}{_ART}timer (?:called|named|labell?ed|for) (?:the |my )?(?P<name>{_NAME}?) (?:for|of) (?P<len>{_LENGTH})"),
    re.compile(rf"wake me(?: up)? in (?P<len>{_LENGTH})(?P<name>)"),
]
_CLOCK = re.compile(
    r"(?:(?:cancel|stop|pause|delete|remove|clear|end|reset|turn off) (?:the |my |that |all |all my |all the |this )?(?:[a-z0-9]+ ){0,3}?timers?"
    r"|(?:cancel|delete|remove|clear) (?:the |my |that |all |all my |all the |this )?(?:[a-z0-9: ]+ )?alarms?"
    r"|how (?:long|much time|much longer)(?: is| have i got| do i have)?(?: left| to go| remaining)?(?: (?:on|for|in|until) (?:the |my )?(?:[a-z0-9]+ ){0,2}timers?(?: goes off| ends| is done)?)"
    r"|(?:check|what is left on) (?:the |my )?timers?)"
)
# "Set a timer and dim the lights": two requests, not a timer's name.
_NOT_A_NAME = re.compile(r"\b(?:and|then|also|every|when|if|minutes?|hours?|seconds?|tomorrow|today|timers?|alarms?)\b")


def length(text: str) -> int | None:
    """ "1 hour and 30 minutes" in seconds. Each unit once, biggest first."""
    fixed = {"half an hour": 1800, "a quarter of an hour": 900, "quarter of an hour": 900, "3 quarters of an hour": 2700}
    if text in fixed:
        return fixed[text]
    total, last = 0.0, 99_999
    for n, half_a, unit, half_b in re.findall(rf"(\d+(?::\d+)?|an?)( and a half)? ({_U})( and a half)?", text):
        size = _UNIT[unit.rstrip("s")]
        if size >= last or (half_a and half_b):
            return None
        last = size
        many = 1.0 if n in ("a", "an") else float(n.replace(":", "."))
        total += (many + (0.5 if half_a or half_b else 0)) * size
    return round(total) or None


def _timer(s: str) -> Ask | None:
    for shape in _TIMER:
        m = shape.fullmatch(s)
        if m is None:
            continue
        groups = m.groupdict()
        name = (groups.get("name") or groups.get("pre") or "").strip()
        name = re.sub(r"^(?:an?|another|the|my|new)\b ?", "", name)
        seconds = length(m["len"])
        if seconds is None or not 1 <= seconds <= MAX_TIMER_S or _NOT_A_NAME.search(name):
            return None
        return Ask("timer", seconds=seconds, label=name)
    return None


# ------------------------------------------------------------------ alarms
_ALARM = re.compile(
    rf"(?:{_MAKE}{_ART}alarm|(?P<wake>wake me(?: up)?))(?P<rest>(?: .+)?)"
)
_HALVES = {
    "in the morning": "am", "this morning": "am", "morning": "am", "in the afternoon": "pm", "this afternoon": "pm",
    "in the evening": "pm", "this evening": "pm", "evening": "pm", "afternoon": "pm", "at night": "night", "tonight": "night", "night": "night",
}
_NAMED = re.compile(rf" (?:called|named|labell?ed) (?:the |my )?(?P<name>{_NAME})$")


def _time(s: str) -> tuple[int, int, str] | None:
    """ "half past 6", "6:30 pm", "7 30", "noon": the hour, the minutes, and
    which half of the day if it was said."""
    if s in ("noon", "midday", "12 noon"):
        return 12, 0, "24"
    if s in ("midnight", "12 midnight"):
        return 0, 0, "24"
    m = re.fullmatch(r"(?:(half|quarter|\d{1,2})(?: minutes?)? (past|to) )?(\d{1,2})(?::(\d{2})| (?:oh? )?(\d{1,2}))?(?: o ?clock)?(?: (am|pm))?", s)
    if m is None:
        m = re.fullmatch(r"(\d{1,2})(\d{2})(?: (am|pm))", s)
        if m is None:
            return None
        hour, minute, half = int(m[1]), int(m[2]), m[3]
        return (hour, minute, half) if 1 <= hour <= 12 and minute <= 59 else None
    hour, minute, half = int(m[3]), int(m[4] or m[5] or 0), m[6] or ""
    if m[1]:
        if m[4] or m[5]:
            return None
        off = {"half": 30, "quarter": 15}.get(m[1]) or int(m[1])
        if not 1 <= off <= 30 or not 1 <= hour <= 12:
            return None
        if m[2] == "to":
            if half and hour == 12:
                half = "pm" if half == "am" else "am"  # ten to 12 pm is 11:50 am
            hour, minute = (hour - 1 or 12), 60 - off
        else:
            minute = off
    if minute > 59 or hour > 23:
        return None
    if hour > 12 or hour == 0 or (m[4] and m[3].startswith("0")):
        return None if half else (hour, minute, "24")
    return hour, minute, half


_DAY = "(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)"
_EVERY = re.compile(rf" (?:(?:every|each) (?P<one>day|morning|weekday|weekday morning|weekend|{_DAY}(?:(?: and)? {_DAY})*)|(?:on )?(?P<many>weekdays|weekends|{_DAY}s(?:(?: and)? {_DAY}s)*))\b")


def _repeat(words: str) -> list[int]:
    if words.startswith("weekday"):
        return [1, 2, 3, 4, 5]
    if words.startswith("weekend"):
        return [6, 7]
    if words in ("day", "morning"):
        return [1, 2, 3, 4, 5, 6, 7]
    return sorted({_DAYS.index(d) + 1 for d in re.findall(_DAY, words)})


def _alarm(s: str) -> Ask | None:
    every = _EVERY.search(s)
    if every is not None:
        words = every["one"] or every["many"]
        ask = _alarm(f"{s[: every.start()]}{' in the morning' if words.endswith('morning') else ''}{s[every.end():]}")
        if ask is None or ask.when or ask.days:
            return None
        ask.days = _repeat(words)
        return ask
    m = _ALARM.fullmatch(s)
    if m is None or not m["rest"]:
        return None
    rest, label, when, half = m["rest"], "", "", ""
    named = _NAMED.search(rest)
    if named:
        label, rest = named["name"], rest[: named.start()]
        if _NOT_A_NAME.search(label):
            return None
    for word in ("tomorrow", "today"):
        if re.search(rf"\b{word}\b", rest):
            when, rest = word, re.sub(rf"(?: for| on)? {word}\b", "", rest, count=1)
            break
    for words, means in _HALVES.items():
        if re.search(rf" {words}\b", rest):
            half, rest = means, re.sub(rf"(?: for)? {words}\b", "", rest, count=1)
            when = when or ("tonight" if words == "tonight" else "today" if words.startswith("this ") else "")
            break
    at = _time(re.sub(r"^(?:for|at|to|by|set for)\s+", "", " ".join(rest.split())))
    if at is None:
        return None
    hour, minute, said = at
    if half and said:
        if said == "24" or (half != "night" and said != half):
            return None
        half = said
    return Ask("alarm", hour=hour, minute=minute, half=said or half, waking=bool(m["wake"]), when=when, label=label)


def alarm_at(ask: Ask, now: datetime) -> datetime | str | None:
    """When it will ring. ``TOO_FAR`` when the clock app can't do it, and None
    when it isn't certain which half of the day is meant."""

    def coming(hour: int) -> datetime:
        at = now.replace(hour=hour, minute=ask.minute, second=0, microsecond=0)
        return at if at > now else at + timedelta(days=1)

    h = ask.hour % 12
    if ask.half == "24":
        hour = ask.hour
    elif ask.half in ("am", "pm"):
        hour = h + (12 if ask.half == "pm" else 0)
    elif ask.half == "night":
        if ask.hour not in (6, 7, 8, 9, 10, 11, 12):
            return None
        hour = 0 if ask.hour == 12 else h + 12
    else:
        usual = h if 5 <= ask.hour <= 11 or (ask.waking and ask.hour in (3, 4)) else h + 12
        if ask.waking or ask.when == "tomorrow":
            if usual >= 12:
                return None
        elif coming(usual) > coming((usual + 12) % 24):
            return None  # 7 said at 3 in the afternoon: tonight, or tomorrow morning?
        hour = usual
    at = coming(hour)
    ahead = (at.date() - now.date()).days
    if ask.when == "tomorrow" and ahead == 0:
        return TOO_FAR
    if ask.when == "today" and ahead == 1:
        return None
    return at


# ------------------------------------------------------------------ weather
_DAYS = "monday tuesday wednesday thursday friday saturday sunday".split()
_WHEN = re.compile(
    r"\b(?:(?:on |for |this )?(?P<day>" + "|".join(_DAYS) + r")"
    r"|(?:for )?(?P<week>(?:the |this |next )?(?:weekend)|(?:the |this )?(?:week|next few days|week ahead|rest of the week))"
    r"|(?:for )?(?P<rel>tomorrow|today|tonight|this morning|this afternoon|this evening|right now|now|at the moment|later today|later))\b"
)
_IS = r"(?:(?:is|will|does|do you think|are we going to|is there|it is|it will|is it|will it|will there|does it|there is|there be|it|be|going to|gonna|get|getting|supposed to|meant to|have|see|any|much|a|some|lots of|the|to|we|you think) )*"
_ABOUT = {
    "sky": re.compile(r"(?:(?:what is|how is|what will|how will|tell me|give me|check|show me|what does|get) )?(?:the )?(?:weather|forecast)(?: (?:forecast|report|be|like|look|looking|look like|doing|going to be|for|will be|is))*"),
    "temp": re.compile(
        r"(?:(?:what is|what will|tell me|check|how is) )?(?:the )?temperature(?: (?:be|like|going to be|for|is))*"
        r"|how (?:hot|warm|cold) (?:is|will|does|is it|it is|it will)(?: (?:it|be|get|going to|going to be|going to get))*"
        r"|" + _IS + r"(?:hot|warm|cold|chilly|freezing)"
        r"|what is the (?:high|low|top)"
    ),
    "rain": re.compile(
        r"" + _IS + r"(?:rain|raining|rainy|wet|showers|dry)"
        r"|(?:what is|what are) the (?:chances?) of (?:rain|showers|it raining)"
        r"|(?:do|will|am|are) (?:i|we) (?:going to )?need (?:an umbrella|a raincoat|a rain jacket|my umbrella|my raincoat)"
        r"|should (?:i|we) (?:take|bring|pack|grab) (?:an umbrella|a raincoat|a rain jacket|my umbrella|my raincoat)"
    ),
    "storm": re.compile(r"" + _IS + r"(?:storm|storms|storming|stormy|thunderstorms?)|what are the chances of (?:a storm|storms)"),
}


def _weather(s: str) -> Ask | None:
    when = "now" if re.search(r"\braining\b", s) and not re.search(r"\b(?:going to|will)\b", s) else ""
    m = _WHEN.search(s)
    if m is not None:
        when = m["day"] or ("weekend" if m["week"] and "weekend" in m["week"] else "week" if m["week"] else m["rel"])
        if (m["week"] or "").startswith("next weekend"):
            return None
        when = {"right now": "now", "at the moment": "now", "later": "later", "later today": "later"}.get(when, when)
        part = re.match(r" (morning|afternoon|evening|night)\b", s[m.end():])
        end = m.end()
        if part:
            when, end = f"{when} {part[1]}", end + part.end()
        s = f"{s[: m.start()]} {s[end:]}"
        if _WHEN.search(s):
            return None
    s = " ".join(re.sub(r"\b(?:outside|out there|out|like in)\b", " ", s).split())
    s = re.sub(r" (?:in|on|for)$", "", s)
    for about, shape in _ABOUT.items():
        if shape.fullmatch(s):
            return Ask("weather", about=about, when=when)
    return None


# ------------------------------------------------------------------ money
_WE = r"(?:i|we)"
_TILL = r"(?: (?:today|now|right now|this week|this fortnight|this month|(?:until|till|before) (?:the next |next )?payday))?"
_LEFT = re.compile(
    rf"how much (?:money )?(?:can|could) {_WE} (?:still )?spend{_TILL}"
    rf"|how much (?:money )?(?:do {_WE} have|have {_WE} got|have {_WE}|is there|is) (?:left |free )?to spend{_TILL}"
    rf"|how much money (?:do {_WE} have|have {_WE} got|have {_WE}|is|is there) left{_TILL}"
    r"|how much (?:do (?:i|we) have|have (?:i|we) got|is|is there) left (?:in (?:the|my|our) budget|(?:until|till|before) payday)"
    r"|(?:what is|how is|check|tell me) (?:my|our|the) budget(?: (?:looking|going|doing|at))?(?: like)?"
    r"|what is (?:free|left) to spend"
)
_AFFORD = re.compile(rf"can {_WE} afford (?:(?!\d)[a-z ]+? (?:at|for|that is) )?(?:about |around )?(?P<n>\d{{1,6}}(?::\d{{2}})?)(?: (?:dollars|bucks))?(?: (?:for|on) [a-z ]+)?")


def _money(s: str) -> Ask | None:
    if _LEFT.fullmatch(s):
        return Ask("money")
    m = _AFFORD.fullmatch(s)
    if m is None or re.search(r"\bhundred|thousand|grand\b", s):
        return None
    whole, _, part = m["n"].partition(":")
    return Ask("money", cents=int(whole) * 100 + int(part or 0))


async def _budget(user: User, ask: Ask) -> Answer | None:
    from app.database import SessionLocal
    from app.items import service
    from app.items.kinds.budget import money
    from app.items.kinds.budget.glance import owner_today

    async with SessionLocal() as db:
        found = await service.primary_file(db, user, "budget")
        if found is None:
            return None
        today = await owner_today(db, found[0])
        data = found[1].data
        say = money.can_afford(data, today, ask.cents)["say"] if ask.cents else money.free_to_spend(data, today)["say"]
    return Answer(say, "my_money", private=True)


def parse(text: Any) -> Ask | None:
    s = norm(text)
    if not s or len(s) > 120:
        return None
    if _CLOCK.fullmatch(s):
        return Ask("clock")
    return _timer(s) or _alarm(s) or _weather(s) or _money(s)


# ------------------------------------------------------------------ the forecast, in words
@dataclass
class Hour:
    at: datetime
    code: int
    chance: int
    temp: float


def hours_of(data: dict[str, Any]) -> list[Hour]:
    h = data.get("hourly") or {}
    out = []
    for t, c, p, d in zip(h.get("time") or [], h.get("weather_code") or [], h.get("precipitation_probability") or [], h.get("temperature_2m") or []):
        try:
            out.append(Hour(datetime.fromisoformat(str(t)), int(c), int(p or 0), float(d)))
        except (TypeError, ValueError):
            continue
    return out


def _deg(v: float) -> str:
    n = round(v)
    return f"minus {-n}" if n < 0 else str(n)


def _clock(hour: int) -> str:
    return f"{hour % 12 or 12} {'AM' if hour < 12 else 'PM'}"


def _sky(code: int, night: bool = False) -> str:
    word = weather.sky(code).lower()
    return {"sunny": "clear", "mostly sunny": "mostly clear"}.get(word, word) if night else word


def _dark(hour: int) -> bool:
    return hour >= 19 or hour < 5


def _wet(h: Hour) -> bool:
    return 51 <= h.code <= 67 or 80 <= h.code <= 82 or h.code >= 95


def _look(h: Hour) -> int:
    """The sky that hour. Rain that isn't likely is cloud, so what's said about
    the sky and about rain never disagree."""
    return 3 if _wet(h) and h.chance < LIKELY else h.code


def _usual(rows: list[Hour]) -> int:
    return Counter(_look(h) for h in rows).most_common(1)[0][0]


def _named(day: date, today: date) -> str:
    ahead = (day - today).days
    return "today" if ahead == 0 else "tomorrow" if ahead == 1 else f"on {day:%A}"


def _spell(when: str, rows: list[Hour], now: datetime, about: str) -> str:
    """Rain or a storm in these hours: when, and how likely."""
    storm = about == "storm"
    what = "a storm" if storm else "rain"
    hits = [h for h in rows if (h.code >= 95 if storm else _wet(h)) and h.chance >= LIKELY]
    if hits:
        first = hits[0]
        last = first
        for h in hits[1:]:
            if h.at - last.at > timedelta(hours=1):
                break
            last = h
        what = "a storm is" if storm else "rain is"
        if first.at <= now:
            return f"Yes, {what} likely now, until about {_clock((last.at.hour + 1) % 24)}."
        return f"Yes, {what} likely {when} from about {_clock(first.at.hour)}.".replace("  ", " ")
    if storm:
        return f"No storms look likely {when}.".replace(" .", ".")
    top = max(rows, key=lambda h: h.chance)
    if top.chance >= MAYBE:
        return f"Maybe. There's a {round(top.chance, -1)} percent chance of {what} {when}, around {_clock(top.at.hour)}.".replace(" ,", ",")
    return f"No, it looks dry {when}.".replace(" .", ".")


def _coming(rows: list[Hour], now: datetime) -> str:
    """ " Rain likely from 3 PM.", or nothing."""
    for storm in (True, False):
        for h in rows:
            if h.at > now and h.chance >= LIKELY and (h.code >= 95 if storm else _wet(h) and h.code < 95):
                return f" {'A storm' if storm else 'Rain'} likely from {_clock(h.at.hour)}."
    return ""


def _card(title: str, rows: list[dict[str, str]]) -> dict[str, Any]:
    return {"kind": "weather", "meta": {"title": title, "rows": rows}}


def weather_words(ask: Ask, data: dict[str, Any], now: datetime) -> tuple[str, dict[str, Any] | None] | None:
    """What to say, and the card beside it. ``now`` is Home's own time."""
    now = now.replace(tzinfo=None)
    every, today = hours_of(data), now.date()
    if not every:
        return None
    days: dict[date, list[Hour]] = {}
    for h in every:
        days.setdefault(h.at.date(), []).append(h)
    ahead = [h for h in every if h.at > now - timedelta(hours=1)]

    def one_line(day: date) -> tuple[str, float, float]:
        rows = days[day]
        # A storm that's been and gone isn't today's weather any more.
        left = [h for h in ahead if h.at.date() == day] or rows
        light = [h for h in left if 6 <= h.at.hour <= 20] or left
        likely = [h.code for h in light if _wet(h) and h.chance >= LIKELY]
        sky = "stormy" if any(c >= 95 for c in likely) else "rainy" if likely else _sky(_usual(light))
        return sky, min(h.temp for h in rows), max(h.temp for h in rows)

    def day_row(day: date) -> dict[str, str]:
        sky, _low, high = one_line(day)
        return {"at": "", "day": "Today" if day == today else f"{day:%a}", "title": f"{sky.capitalize()}, {round(high)}\u00b0"}

    # Several days.
    if ask.when in ("week", "weekend"):
        picked = [d for d in sorted(days) if d >= today and len(days[d]) >= 20 and (ask.when == "week" or d.weekday() >= 5)]
        picked = picked[:2] if ask.when == "weekend" else picked[:7]
        if ask.when == "weekend" and today.weekday() == 6:
            picked = [d for d in picked if d == today]
        if not picked:
            return None
        card = _card("The weekend at home" if ask.when == "weekend" else "The week at home", [day_row(d) for d in picked])
        if ask.about in ("rain", "storm"):
            found = [d for d in picked if one_line(d)[0] in (("stormy",) if ask.about == "storm" else ("rainy", "stormy"))]
            what = "Storms are" if ask.about == "storm" else "Rain is"
            if found:
                names = [_named(d, today) for d in found]
                return f"Yes. {what} likely {_list(names)}.", card
            return ("No storms look likely." if ask.about == "storm" else "No, it looks dry."), card
        if ask.when == "weekend":
            return " ".join(f"{'Today' if d == today else format(d, '%A')}: {one_line(d)[0]}, {_deg(one_line(d)[2])} degrees." for d in picked), card
        highs = [one_line(d)[2] for d in picked]
        wet = [d for d in picked if one_line(d)[0] in ("rainy", "stormy")]
        tops = f"highs of {_deg(min(highs))} to {_deg(max(highs))} degrees" if round(min(highs)) != round(max(highs)) else f"highs of {_deg(max(highs))} degrees"
        if not wet:
            return f"It looks dry all week, with {tops}.", card
        if len(wet) == len(picked):
            return f"Some rain every day, with {tops}.", card
        return f"Rain is likely {_list([_named(d, today) for d in wet])}. Otherwise dry, with {tops}.", card

    # A part of a day.
    base, _, part = ask.when.partition(" ")
    if base == "this":
        base = "today"
    if base in ("tonight", "later"):
        base, part = "today", {"tonight": "night", "later": "later"}[base]
    if base in _DAYS:
        day = today + timedelta(days=(_DAYS.index(base) - today.weekday()) % 7)
    else:
        day = today + timedelta(days=1) if base == "tomorrow" else today
    if day not in days:
        return None
    midnight = datetime(day.year, day.month, day.day)
    if part and part != "later":
        first, last = {"morning": (6, 12), "afternoon": (12, 18), "evening": (17, 22), "night": (18, 30)}[part]
        rows = [h for h in ahead if midnight + timedelta(hours=first) <= h.at < midnight + timedelta(hours=last)]
        if not rows:
            return None  # this morning, asked in the afternoon
        name = {"today": "tonight" if part == "night" else f"this {part}"}.get(_named(day, today), f"{_named(day, today)} {part}")
    elif day == today:
        rows = [h for h in ahead if h.at.date() == today]
        name = "later today" if part else "today"
    else:
        rows, name = days[day], _named(day, today)
    if not rows:
        return None
    steps = [h for h in (ahead if day == today and not part else rows)][:: 3 if len(rows) > 6 or not part else 2][:4]
    if day != today and not part:
        steps = [h for h in rows if h.at.hour in (6, 9, 12, 15, 18)]
    title = name.removeprefix("on ")
    card = _card(
        f"{title[0].upper()}{title[1:]} at home",
        [{"at": f"{h.at:%H:%M}", "day": "", "title": f"{round(h.temp)}\u00b0, {_sky(_look(h), _dark(h.at.hour))}"} for h in steps],
    )

    if ask.when == "now" and ask.about in ("rain", "storm"):
        near = rows[0]
        if (near.code >= 95 if ask.about == "storm" else _wet(near)) and near.chance >= LIKELY:
            return _spell("", rows, now, ask.about), card
        return ("There shouldn't be a storm right now." if ask.about == "storm" else "It shouldn't be raining right now.") + _coming(rows, now), card
    if ask.about in ("rain", "storm"):
        return _spell(name, rows, now, ask.about), card

    low, high = min(h.temp for h in rows), max(h.temp for h in rows)
    start = "" if ask.when in ("", "now", "today") else f"{name[0].upper()}{name[1:]}"
    if not start:
        near = rows[0]
        says = f"It's {_deg(near.temp)} degrees now" if ask.about == "temp" else f"{_sky(_look(near), _dark(near.at.hour)).capitalize()}, {_deg(near.temp)} degrees now"
        if ask.when == "now":
            return f"{says}.", card
        if round(high) > round(near.temp):
            says += f", going up to {_deg(high)}."
        else:
            cool = min((h.temp for h in ahead if h.at < now + timedelta(hours=12)), default=low)
            says += f", going down to {_deg(cool)}." if round(cool) < round(near.temp) else "."
        return says + (_coming(rows, now) if ask.about == "sky" else ""), card
    if part == "night":
        body = f"down to {_deg(low)} degrees"
    elif part:
        body = f"around {_deg(high)} degrees"
    else:
        body = f"{_deg(low)} to {_deg(high)} degrees"
    if ask.about == "temp":
        return f"{start}: {body}.", card
    sky = _sky(_usual(rows), part == "night") if part else one_line(day)[0]
    return f"{start}: {sky}, {body}.{_coming(rows, now)}", card


def _list(names: list[str]) -> str:
    return names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"


# ------------------------------------------------------------------ answering
def clock_answer(ask: Ask, caps: list[str], now: datetime, own: bool = False) -> Answer | None:
    """``own``: Promptly's clock on the phone, which can repeat an alarm."""
    if ask.kind == "clock":
        return Answer(IN_THE_CLOCK, "set_timer", ok=False) if {"timer", "alarm"} & set(caps) else None
    extra = {"label": ask.label} if ask.label else {}
    if ask.kind == "timer":
        if "timer" not in caps:
            return None
        action = {"type": "set_timer", "seconds": ask.seconds, **extra}
        return Answer(f"Done, {readback.clock_words(action)}.", "set_timer", action=action)
    if "alarm" not in caps:
        return None
    at = alarm_at(ask, now)
    if at is None or (ask.days and not own):
        return None
    if ask.days and isinstance(at, datetime):
        action = {"type": "set_alarm", "hour": at.hour, "minute": at.minute, "days": ask.days, **extra}
        called = f", called {ask.label}" if ask.label else ""
        return Answer(f"Done, an alarm for {phone_clock.at_words(at.hour, at.minute)} {phone_clock.repeat_words(ask.days)}{called}.", "set_alarm", action=action)
    if isinstance(at, str):
        return Answer(at, "set_alarm", ok=False)
    action = {"type": "set_alarm", "hour": at.hour, "minute": at.minute, **extra}
    clock = readback.clock_words({"type": "set_alarm", "hour": at.hour, "minute": at.minute})
    called = f", called {ask.label}" if ask.label else ""
    return Answer(f"Done, {clock} {'today' if at.date() == now.date() else 'tomorrow'}{called}.", "set_alarm", action=action)


def _zone(tz: str | None, user: User) -> ZoneInfo:
    from app.items.service import zone_for

    try:
        return ZoneInfo(tz) if tz else zone_for(user)
    except Exception:  # noqa: BLE001 - a zone this server doesn't know
        return zone_for(user)


async def answer(
    user: User, text: str, *, caps: list[str], tz: str | None, away: bool, clock: phone_clock.Now | None = None, now: datetime | None = None
) -> Answer | None:
    """The answer, or None for the model. ``away`` is on a trip or in the
    car, where Home's weather isn't what's meant. ``clock``: what's in
    Promptly's clock on the phone, when that's what rings."""
    here = _zone(tz, user)
    now = now.astimezone(here) if now else datetime.now(here)
    if clock is not None:
        got = phone_clock.handle(norm(text), clock, now.date(), length)
        if got is not None:
            return Answer(got.say, "my_clock", ok=got.ok, action=got.action)
    ask = parse(text)
    if ask is None:
        return None
    if ask.kind == "clock" and clock is not None:
        return None
    if ask.kind == "money":
        return await _budget(user, ask)
    if ask.kind != "weather":
        return clock_answer(ask, caps, now, own=clock is not None)
    if away:
        return None
    from app.database import SessionLocal

    async with SessionLocal() as db:
        data = await weather.forecast(db, user)
    if not data:
        return None
    try:
        home = now.astimezone(ZoneInfo(str(data["timezone"])))
    except Exception:  # noqa: BLE001 - no zone given: the phone's will do
        home = now
    if home.utcoffset() != now.utcoffset():
        return None
    got = weather_words(ask, data, home)
    return None if got is None else Answer(got[0], "weather", cards=[got[1]] if got[1] else [])


async def warm(user: User) -> None:
    """Have the forecast ready before it's asked for (kept for half an hour)."""
    from app.database import SessionLocal

    try:
        async with SessionLocal() as db:
            await weather.forecast(db, user, wait=False)
    except Exception:  # noqa: BLE001 - it's fetched when asked for instead
        logger.info("talk: the forecast couldn't be fetched ahead")
