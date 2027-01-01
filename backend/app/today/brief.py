"""The brief at the top of Today: what matters, in the order it matters, said
in a few sentences. Rules and templates only: no model, no database, no clock
of its own. ``facts`` reads a day (gathered by ``day.py``) and says what is
worth saying, each with a weight and a thing to open; ``choose`` keeps the few
that fit; ``act_on`` picks the one button.

A model may say the same facts in its own words (``say.py``), checked against
``Fact.groups``. Everything here also works without one, for everybody.

What people wrote themselves (titles, names) only ever appears as a name that
links to its own thing. It is cleaned (one line, no links, not too long) and
can't add a sentence, an address or a button.

Of Health only the last night is read, and only if it was recorded: a night
nothing is known about is never mentioned (``health/nights.py``). Never read
here: Journal, Rooms, Porch, Passwords, Home.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from typing import Any

# ------------------------------------------------------------------- words

_LINK = re.compile(r"\b(?:https?://|www\.)\S+|\S+@\S+\.\S+", re.IGNORECASE)
# The end of a sentence, but not the dot of "Dr. Lee" or "St. Kilda".
_STOP = re.compile("".join(rf"(?<!\b{w})" for w in ("dr", "mr", "mrs", "ms", "st", "mt", "prof")) + r"\s*[.!?;:]+\s+", re.IGNORECASE)
_TAG = re.compile(r"</?[a-zA-Z][^<>]*>")
_MARKED = re.compile(r"!?\[([^\[\]]*)\]\([^()]*\)")
_NUMBERS = ("no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine")
LONGEST_NAME = 48


def clean(value: Any, most: int = LONGEST_NAME) -> str:
    """A title or a name as it may appear in the brief: one line, no links, no
    markup, and no end of a sentence it could hide a second one behind."""
    s = _MARKED.sub(r"\1", _TAG.sub("", str(value or "")))
    s = " ".join(_LINK.sub("", s).split())
    s = re.sub(r"[<>{}\[\]|`*_\\]+", "", s)
    s = _STOP.sub(", ", s).strip(" .,;:!?-–—\"'")
    if len(s) > most:
        s = s[: most - 1].rsplit(" ", 1)[0].rstrip(" ,") + "…"
    return s


def num(n: int) -> str:
    return _NUMBERS[n] if 0 <= n < len(_NUMBERS) else str(n)


def capital(s: str) -> str:
    return s[:1].upper() + s[1:]


def clock(at: datetime | time, h12: bool = True) -> str:
    """A time the way people say it: "3", "9:25", "7:30 pm". From nine to six a
    bare hour can only be one of the two; outside that it says which."""
    if not h12:
        return f"{at.hour:02d}:{at.minute:02d}"
    said = f"{at.hour % 12 or 12}" + (f":{at.minute:02d}" if at.minute else "")
    if at.hour == 0 and at.minute == 0:
        return "midnight"
    if at.hour == 12 and at.minute == 0:
        return "noon"
    if 9 <= at.hour < 19:
        return said
    return said + (" am" if at.hour < 12 else " pm")


def on_day(day: date, today: date) -> str:
    """ "today", "tomorrow", "on Friday", "on 3 March": before or after today."""
    n = (day - today).days
    if n == 0:
        return "today"
    if n == 1:
        return "tomorrow"
    if n == -1:
        return "yesterday"
    if abs(n) < 7:
        return f"on {day:%A}"
    return f"on {day.day} {day:%B}" + (f" {day.year}" if abs(n) > 300 else "")


def money(amount: str) -> str:
    return amount[:-3] if amount.endswith(".00") else amount


# ------------------------------------------------------------------- facts

Part = tuple[str, "str | None"]  # words, and what they open


@dataclass(frozen=True)
class Group:
    """Words that belong together ("Dentist", "10"). Whoever says the fact must
    say each of them, and nothing of another fact in between."""

    words: tuple[str, ...]
    # The word that carries the link, and where it goes.
    link: str | None = None
    url: str | None = None
    at: datetime | None = None
    # Other names in it, each with its own link ("Dentist and Call with Sam").
    more: tuple[Part, ...] = ()

    @property
    def names(self) -> tuple[Part, ...]:
        return (((self.link, self.url),) if self.link else ()) + self.more


@dataclass
class Fact:
    key: str
    kind: str
    weight: int
    parts: list[Part]
    groups: list[Group]
    day: str = "today"  # today, tomorrow or an ISO day: one sentence keeps to one
    # Which part of "Read me my day" it is (Account -> Voice).
    section: str = "events"
    # Never sent to a model.
    local: bool = False
    # Says that something isn't there: a sentence of its own, whoever says it.
    alone: bool = False
    # What else on the page says the same, so it needn't (``hub.build_attention``).
    covers: list[str] = field(default_factory=list)
    action: dict[str, Any] | None = None

    @property
    def text(self) -> str:
        return "".join(t for t, _ in self.parts)


def _s(*bits: Any) -> list[Part]:
    """Parts of a sentence. A tuple is words with a link."""
    out: list[Part] = []
    for b in bits:
        if isinstance(b, list):
            out += b
        elif isinstance(b, tuple):
            out.append(b)
        elif b:
            out.append((str(b), None))
    if out:
        out[0] = (capital(out[0][0]), out[0][1])
    return out


def _and(items: list[Any]) -> list[Any]:
    """a · a and b · a, b and c"""
    out: list[Any] = []
    for i, x in enumerate(items):
        if i:
            out.append(" and " if i == len(items) - 1 else ", ")
        out += x if isinstance(x, list) else [x]
    return out


BUSY_COUNT, BUSY_HOURS = 5, 6
LONG_WAIT = timedelta(hours=3)
CONTAINER = timedelta(hours=4)
DAY_ENDS = time(21, 0)
SICK = re.compile(r"^(?:i'?m |off |home |at home )?(?:sick|unwell)(?: ?(?:day|leave))?$", re.IGNORECASE)
_YEARLY = re.compile(r"\b(birthday|anniversary)\b", re.IGNORECASE)


def phase(now: datetime) -> str:
    return "night" if now.hour < 4 else "morning" if now.hour < 12 else "afternoon" if now.hour < 18 else "evening"


def _same(a: str, b: str) -> bool:
    return a.casefold() == b.casefold()


class Day:
    """A gathered day (a plain dict, see ``day.gather``), a little tidied."""

    def __init__(self, raw: dict[str, Any]) -> None:
        self.raw = raw
        self.now: datetime = raw["now"]
        self.today: date = self.now.date()
        self.h12: bool = raw.get("h12", True)
        self.failed: set[str] = set(raw.get("failed") or ())
        self.phase = phase(self.now)
        timed, whole, seen = [], [], set()
        for e in raw.get("events") or []:
            title = clean(e.get("title"))
            if not title:
                continue
            e = {**e, "title": title}
            # The same thing on two calendars is one thing.
            k = (title.casefold(), str(e.get("start")))
            if k in seen:
                continue
            seen.add(k)
            if e.get("continues") and not e.get("all_day") and not e.get("last_day"):
                # Since last night: on until it ends, and then no longer news.
                if e["end"] > self.now:
                    timed.append(e)
                continue
            (whole if e.get("all_day") or e.get("continues") else timed).append(e)
        timed.sort(key=lambda e: (e["start"], e["title"]))
        self.whole = whole
        self.timed = timed
        self.over = [e for e in timed if e["end"] <= self.now and e["start"] < self.now]
        self.under_way = [e for e in timed if e["start"] <= self.now < e["end"]]
        self.ahead = [e for e in timed if e["start"] > self.now]
        self.sick = next((e for e in whole if e.get("mine", True) and SICK.match(e["title"])), None)

    def t(self, at: datetime) -> str:
        return clock(at, self.h12)

    def on(self, d: date) -> str:
        return on_day(d, self.today)


def _named(e: dict[str, Any]) -> Part:
    return (e["title"], e.get("url"))


def _event_group(d: Day, e: dict[str, Any]) -> Group:
    return Group((e["title"], d.t(e["start"])), link=e["title"], url=e.get("url"), at=e["start"])


# ----------------------------------------------------------------- the day


def _clashes(d: Day) -> list[tuple[dict, dict]]:
    """Two of your own things at once. One long thing around a short one (a work
    day, a conference) isn't a clash, and neither is what others are going to."""
    mine = [e for e in d.under_way + d.ahead if e.get("mine", True)]
    out = []
    for i, a in enumerate(mine):
        for b in mine[i + 1:]:
            if b["start"] >= a["end"] or a["start"] >= b["end"]:
                continue
            long, short = (a, b) if a["end"] - a["start"] >= b["end"] - b["start"] else (b, a)
            if long["end"] - long["start"] >= CONTAINER and long["start"] <= short["start"] and short["end"] <= long["end"]:
                continue
            out.append((a, b))
    return out


def _clash_fact(d: Day, a: dict, b: dict) -> Fact:
    at = b["start"]
    if a["start"] == b["start"]:
        parts = _s(_named(a), " and ", _named(b), f" are both at {d.t(at)}.")
        words = (a["title"], b["title"], d.t(at), "both")
    else:
        parts = _s(_named(a), " and ", _named(b), f" overlap at {d.t(at)}.")
        words = (a["title"], b["title"], d.t(at), "overlap")
    return Fact(f"clash:{a.get('id')}:{b.get('id')}", "clash", 90, parts, [Group(words, a["title"], a.get("url"), a["start"], more=(_named(b),))])


def _listing(d: Day, events: list[dict], *, then: bool = True) -> list[Any]:
    """ "Dentist at 10, then Call with Sam at 2" """
    one = [[_named(e), f" at {d.t(e['start'])}"] for e in events]
    if len(one) == 2 and then:
        return [*one[0], ", then ", *one[1]]
    return _and(one)


def _day_fact(d: Day, *, leaving: dict | None, told: list[dict], others: bool) -> Fact | None:
    """The shape of what's left of today. ``told``: what the brief already says
    about it (a clash). ``others``: something else is on or due today."""
    told = ([leaving] if leaving else []) + told
    rest = [e for e in d.ahead if not any(e.get("id") == x.get("id") and e["start"] == x["start"] for x in told)]
    n = len(rest)
    tonight = d.phase == "evening"
    weekend = d.today.weekday() >= 5
    today = f"this {d.today:%A}" if weekend and d.phase == "morning" else "tonight" if tonight else "today"

    def fact(parts: list[Part], groups: list[Group], weight: int = 84, *, alone: bool = False) -> Fact:
        return Fact("day", "day", weight, parts, groups, alone=alone)

    def shape(events: list[dict]) -> list[Group]:
        return [_event_group(d, e) for e in events]

    if d.sick:
        # What's in the calendar may not happen. They know; the calendar doesn't.
        if not n:
            return None
        return fact(_s(*_listing(d, rest[:3], then=False), f" {'is' if n == 1 else 'are'} still in your calendar."), [*shape(rest[:3]), Group(("still",))])
    if told and n:
        lead = "After that, " if leaving and len(told) == 1 else "Besides that, "
        if n >= 4:
            first, last = rest[0], rest[-1]
            return fact(_s(lead, f"{num(n)} more things, from ", _named(first), f" at {d.t(first['start'])} to ", _named(last), f" at {d.t(last['start'])}."),
                        [Group((num(n),)), *shape([first, last])])
        return fact(_s(lead, *_listing(d, rest), "."), shape(rest))
    if told:
        return None

    now = d.under_way[-1] if d.under_way else None
    until = [_named(now), f" until {d.t(now['end'])}"] if now else []
    now_group = [Group((now["title"], d.t(now["end"])), link=now["title"], url=now.get("url"), at=now["start"])] if now else []
    if not n:
        if now:
            return fact(_s(*until, ", then nothing else today." if now["end"].date() == d.today else "."), now_group, alone=True)
        if "events" in d.failed or (d.raw.get("trip") or {}).get("phase") == "during":
            return None
        if tonight or d.over:
            if not (d.over or d.raw.get("calendar")):
                return None
            return fact(_s(f"Nothing {'else' if others else 'more'} {today}."), [Group(("nothing",))], alone=True)
        if not d.raw.get("calendar"):
            return None  # we don't know their day, so we don't call it empty
        if others or d.whole:
            return fact(_s("Nothing else is on."), [Group(("nothing",))], 63 if others else 45, alone=True)
        return fact(_s(f"Nothing planned {today}." if weekend else f"Nothing on {today}."), [Group(("nothing",))], alone=True)

    first, last = rest[0], rest[-1]
    if now and n <= 2:
        return fact(_s(*until, ", then ", *_listing(d, rest, then=False), "."), [*now_group, *shape(rest)])
    fresh = not d.over and not now
    far = first["start"] - d.now > LONG_WAIT and not tonight
    if n == 1:
        if far:
            return fact(_s("Nothing until ", *_listing(d, rest), "."), shape(rest), alone=True)
        if tonight:
            return fact(_s(*_listing(d, rest), " tonight."), shape(rest))
        return fact(_s("Just ", *_listing(d, rest), f" {today}." if fresh else " to go."), shape(rest), alone=True)
    if n <= 3:
        if far and n == 2:
            return fact(_s("Nothing until ", *_listing(d, [first]), ". After that, ", *_listing(d, [last]), "."), shape(rest), alone=True)
        return fact(_s(*_listing(d, rest), "."), shape(rest))
    if not fresh:
        return fact(_s(f"{num(n)} more things {today}: next is ", *_listing(d, [first]), ", and the last is ", *_listing(d, [last]), "."),
                    [Group((num(n),)), *shape([first, last])])
    hours = sum((e["end"] - e["start"]).total_seconds() for e in rest) / 3600
    full = "It's a full day: " if n >= BUSY_COUNT or hours >= BUSY_HOURS else ""
    return fact(_s(full, f"{num(n)} things{'' if full else ' ' + today}, from ", *_listing(d, [first]), " to ", *_listing(d, [last]), "."),
                [Group((num(n),)), *shape([first, last])])


def _whole_day_facts(d: Day, spoken_for: list[str]) -> list[Fact]:
    """What is on all day, and what started before today. Without a verb: a
    title can be one thing or many ("School holidays")."""
    out, plain = [], []
    for e in d.whole:
        if e is d.sick or any(_about(e["title"], x) for x in spoken_for):
            continue
        g = Group((e["title"],), link=e["title"], url=e.get("url"))
        if _YEARLY.search(e["title"]):
            out.append(Fact(f"whole:{e.get('id')}", "whole", 80, _s(_named(e), " is today."), [g]))
        elif e.get("last_day") and e.get("last_day") > d.today:
            until = d.on(e["last_day"]).removeprefix("on ")
            start = "" if e.get("continues") else ", from today"
            out.append(Fact(f"whole:{e.get('id')}", "whole", 47, _s(_named(e), f"{start} until {until}."), [Group((*g.words, until), g.link, g.url)]))
        elif e.get("continues"):
            out.append(Fact(f"whole:{e.get('id')}", "whole", 47, _s("The last day of ", _named(e), "."), [Group((*g.words, "last day"), g.link, g.url)]))
        else:
            plain.append(e)
    if plain:
        shown = plain[:2]
        more = len(plain) - len(shown)
        names: list[Any] = [_named(e) for e in shown] + ([f"{num(more)} more"] if more else [])
        out.append(Fact("whole", "whole", 46, _s("All day: ", *_and(names), "."),
                        [Group((e["title"],), e["title"], e.get("url")) for e in shown] + [Group(("all day", *((num(more),) if more else ())))]))
    return out


_COMMON_WORDS = frozenset("the a an and or of to in on at for with your my our trip holiday bill day birthday anniversary".split())


def _about(a: str, b: str) -> bool:
    """Whether two names are about the same thing ("Bali", "Bali trip")."""
    wa = {w for w in re.findall(r"\w+", a.casefold()) if w not in _COMMON_WORDS and len(w) > 1}
    wb = {w for w in re.findall(r"\w+", b.casefold()) if w not in _COMMON_WORDS and len(w) > 1}
    return bool(wa) and bool(wb) and (wa <= wb or wb <= wa)


def _tomorrow_facts(d: Day) -> list[Fact]:
    tomorrow = d.today + timedelta(days=1)
    rows = [{**r, "title": clean(r["title"])} for r in d.raw.get("coming") or [] if r["date"] == tomorrow and clean(r["title"])]
    timed = sorted((r for r in rows if r.get("at")), key=lambda r: r["at"])
    if d.phase != "evening":
        # Before that it matters only when it means going to bed on time.
        if timed and timed[0]["at"].time() < time(7, 30):
            e = timed[0]
            return [Fact("early", "tomorrow", 50, _s("An early start tomorrow: ", _named(e), f" at {d.t(e['at'])}."),
                         [Group((e["title"], d.t(e["at"]), "tomorrow"), e["title"], e.get("url"), e["at"])], day="tomorrow")]
        return []
    if not timed:
        if "events" in d.failed or "coming" in d.failed or not d.raw.get("calendar"):
            return []
        if rows:
            e = rows[0]
            return [Fact("tomorrow", "tomorrow", 58, _s("Tomorrow is ", _named(e), ", with nothing at a set time."),
                         [Group((e["title"], "tomorrow"), e["title"], e.get("url"))], day="tomorrow", alone=True)]
        return [Fact("tomorrow", "tomorrow", 40, _s("Nothing on tomorrow."), [Group(("nothing", "tomorrow"))], day="tomorrow", alone=True)]
    e, n = timed[0], len(timed)
    g = Group((e["title"], d.t(e["at"]), "tomorrow"), e["title"], e.get("url"), e["at"])
    if n == 1:
        parts = _s("Just ", _named(e), f" at {d.t(e['at'])} tomorrow.")
    elif n == 2:
        b = timed[1]
        return [Fact("tomorrow", "tomorrow", 78, _s("Tomorrow: ", *_listing(d, [{**x, "start": x["at"]} for x in timed]), "."),
                     [g, Group((b["title"], d.t(b["at"])), b["title"], b.get("url"), b["at"])], day="tomorrow")]
    else:
        parts = _s("Tomorrow starts with ", _named(e), f" at {d.t(e['at'])}, the first of {num(n)}.")
    return [Fact("tomorrow", "tomorrow", 78, parts, [g] + ([Group((num(n),))] if n > 2 else []), day="tomorrow", alone=n == 1)]


def _next_fact(d: Day) -> Fact | None:
    """After an empty day: when there is something again."""
    rows = [r for r in d.raw.get("coming") or [] if r["date"] > d.today and r["kind"] in ("event", "shift", "trip") and clean(r["title"])]
    if not rows:
        return None
    r = rows[0]
    title = clean(r["title"])
    on = d.on(r["date"])
    at = f" at {d.t(r['at'])}" if r.get("at") else ""
    words = (title, on.removeprefix("on "), *((d.t(r["at"]),) if r.get("at") else ()))
    return Fact("next", "next", 20, _s("Next is ", (title, r.get("url")), f" {on}{at}."), [Group(words, title, r.get("url"), r.get("at"))],
                day="tomorrow" if on == "tomorrow" else r["date"].isoformat())


# ------------------------------------------------------- leaving, travelling


def _leave_fact(d: Day) -> tuple[Fact, dict | None, bool] | None:
    """When to leave for the next place, and whether that's nearly now."""
    lv = d.raw.get("leave")
    if not lv or not clean(lv.get("title")):
        return None
    title = clean(lv["title"])
    # Down to five minutes: a brief that changes with every traffic light can't be calm.
    by: datetime = lv["by"]
    by = by.replace(minute=by.minute - by.minute % 5, second=0, microsecond=0)
    event = next((e for e in d.ahead if _same(e["title"], title)), None)
    if event is None:
        return None
    first = bool(d.ahead) and d.ahead[0] is event
    soon = by - d.now <= timedelta(minutes=30)
    late = by <= d.now
    minutes = int(lv.get("minutes") or 0)
    starts = d.t(event["start"])
    act = {"kind": "open", "key": f"leave:{event.get('id')}", "label": "Directions", "url": lv["url"]}
    base = {"section": "events", "covers": ["leave"]}
    if late:
        parts = _s((("Time to go"), lv["url"]), ": ", _named(event), f" is at {starts} and it's {minutes} minutes away.")
        return Fact(f"leave:{event.get('id')}", "leave", 99, parts, [Group((event["title"], starts, str(minutes)), event["title"], event.get("url"), event["start"], more=(("time to go", lv["url"]),))],
                    action=act, **base), event, True
    said = d.t(by)
    go = ((f"leave by {said}", lv["url"]),)
    if soon:
        parts = _s((f"Leave by {said}", lv["url"]), " for ", _named(event), f" at {starts}.")
        return Fact(f"leave:{event.get('id')}", "leave", 98, parts,
                    [Group((f"leave by {said}", event["title"], starts), event["title"], event.get("url"), event["start"], more=go)], action=act, **base), event, True
    if first and len(d.ahead) <= 3:
        return Fact(f"leave:{event.get('id')}", "leave", 83, _s((f"Leave by {said}", lv["url"]), "."), [Group((f"leave by {said}",), f"leave by {said}", lv["url"])], **base), event, False
    parts = _s((f"Leave by {said}", lv["url"]), " for ", _named(event), ".")
    return Fact(f"leave:{event.get('id')}", "leave", 82, parts, [Group((f"leave by {said}", event["title"]), event["title"], event.get("url"), more=go)], **base), event, False


def _tight_facts(d: Day) -> list[Fact]:
    """Too little time to get from one to the next."""
    out = []
    for x in d.raw.get("tight") or []:
        a, b = clean(x["a"]["title"]), clean(x["b"]["title"])
        began, ends, starts, minutes = d.t(x["a"]["start"]), d.t(x["a"]["end"]), d.t(x["b"]["start"]), int(x["minutes"])
        if not a or not b or x["b"]["start"] <= d.now:
            continue
        out.append(Fact(f"tight:{x['a'].get('id')}:{x['b'].get('id')}", "tight", 88,
                        _s((a, x["a"].get("url")), f" is from {began} to {ends}, and ", (b, x["b"].get("url")), f" at {starts} is {minutes} minutes away."),
                        [Group((a, began, ends), a, x["a"].get("url"), x["a"]["start"]), Group((b, starts, str(minutes)), b, x["b"].get("url"), x["b"]["start"])]))
    return out[:1]


def _double_key(x: dict[str, Any]) -> str:
    return f"double:{clean(x['who'], 30)}:{x['a'].get('id')}:{x['b'].get('id')}"


def _double_facts(d: Day) -> list[Fact]:
    """Somebody else on your calendars who is down for two things at once."""
    out = []
    for x in d.raw.get("double") or []:
        who, a, b = clean(x["who"], 30), clean(x["a"]["title"]), clean(x["b"]["title"])
        if not (who and a and b) or x["b"]["start"] <= d.now:
            continue
        at = d.t(x["b"]["start"])
        out.append(Fact(_double_key(x), "double", 81,
                        _s(f"{who} is down for both ", (a, x["a"].get("url")), " and ", (b, x["b"].get("url")), f" at {at}."),
                        [Group((who, a, b, at, "both"), a, x["a"].get("url"), x["b"]["start"], more=((b, x["b"].get("url")),))]))
    return out[:1]


def _trip_facts(d: Day) -> list[Fact]:
    t = d.raw.get("trip")
    title = clean((t or {}).get("title"))
    if not t or not title:
        return []
    out: list[Fact] = []
    url = t.get("url")
    for m in t.get("departs") or []:
        name, at = clean(m["title"]), m["at"]
        if not name or at <= d.now or at.date() > d.today + timedelta(days=1):
            continue
        tomorrow = at.date() > d.today
        said = clock(m["clock"], d.h12)
        out.append(Fact(f"departs:{name}:{at.isoformat()}", "trip", 85 if tomorrow else 92, _s((name, url), f" leaves at {said}{' tomorrow' if tomorrow else ''}."),
                        [Group((name, said, "leaves", *(("tomorrow",) if tomorrow else ())), name, url, None if tomorrow else at)], day="tomorrow" if tomorrow else "today"))
        break
    left = max(0, int(t.get("packing_total") or 0) - int(t.get("packed") or 0))
    if t.get("phase") == "during":
        day, of = int(t.get("day") or 1), int(t.get("of") or 1)
        if day == 1:
            out.append(Fact("trip", "trip", 93, _s((title, url), " starts today."), [Group((title, "starts"), title, url)], covers=["trip"]))
        elif of > 1:
            what = "the last day" if day == of else f"day {day} of {of}"
            out.append(Fact("trip", "trip", 48, _s(f"It's {what} of ", (title, url), "."), [Group((title, what), title, url)], covers=["trip"]))
        return out
    to_go = int(t.get("days_to_go") or 99)
    if to_go > 3:
        return out
    day = d.today + timedelta(days=to_go)
    on = d.on(day)
    if left:
        tail, words = f", with {num(left)} {'thing' if left == 1 else 'things'} still to pack.", (num(left), "pack")
    elif not t.get("packing_total"):
        tail, words = ". There's no packing list yet.", ("no packing list",)
    elif to_go == 1:
        tail, words = ", and everything's packed.", ("packed",)
    else:
        return out
    out.append(Fact("trip", "trip", 86 if to_go == 1 else 57, _s((title, url), f" starts {on}{tail}"),
                    [Group((title, on.removeprefix("on "), *words), title, url)], day="tomorrow" if to_go == 1 else day.isoformat(),
                    alone=not left, covers=["trip"]))
    return out


# --------------------------------------------------------- to do, to pay, to say


def _gap(d: Day) -> tuple[datetime, datetime] | None:
    """The longest free stretch left today: of the day itself, else of the evening."""
    by_day = _longest(d, time(18, 0))
    return by_day if by_day and by_day[1] - by_day[0] >= timedelta(hours=1) else _longest(d, DAY_ENDS)


def _longest(d: Day, until: time) -> tuple[datetime, datetime] | None:
    end = datetime.combine(d.today, until, tzinfo=d.now.tzinfo)
    at, best = d.now, None
    for e in sorted(d.under_way + d.ahead, key=lambda e: e["start"]):
        if e["start"] > at and (best is None or min(e["start"], end) - at > best[1] - best[0]):
            best = (at, min(e["start"], end))
        at = max(at, e["end"])
    if end > at and (best is None or end - at > best[1] - best[0]):
        best = (at, end)
    return best


def _task_name(t: dict[str, Any]) -> Part:
    return (clean(t["title"]), t.get("url"))


def _names_group(shown: list[dict], *more: str) -> list[Group]:
    """All the names and what is said of them, as one."""
    names = tuple(clean(t["title"]) for t in shown)
    return [Group((*names, *more), link=names[0], url=shown[0].get("url"), more=tuple(_task_name(t) for t in shown[1:]))]


def _task_facts(d: Day) -> list[Fact]:
    t = d.raw.get("tasks")
    if not t:
        return []
    order = lambda x: (-int(x.get("priority") or 0), x.get("time") or "99:99")  # noqa: E731
    due = sorted((x for x in t.get("today") or [] if clean(x["title"])), key=order)
    late = sorted((x for x in t.get("overdue") or [] if clean(x["title"])), key=lambda x: (-int(x.get("priority") or 0), x.get("due") or ""))
    n_due, n_late = max(len(due), int(t.get("today_count") or 0)), max(len(late), int(t.get("overdue_count") or 0))
    tomorrow = (d.today + timedelta(days=1)).isoformat()

    def move(rows: list[dict], why: str) -> dict[str, Any] | None:
        # A repeating task has its own rhythm, and one with a time its own moment.
        rows = [x for x in rows if x.get("id") and not x.get("time")]
        if not rows or not t.get("file_id"):
            return None
        return {"kind": "move", "key": f"move:{d.today.isoformat()}:{why}", "label": "Move to tomorrow" if len(rows) == 1 else "Move them to tomorrow",
                "file_id": t["file_id"], "tasks": [x["id"] for x in rows], "to": tomorrow}

    out: list[Fact] = []
    if due:
        evening = d.phase == "evening"
        top = int(due[0].get("priority") or 0) >= 3
        shown = due[: 1 if n_due > 2 else 2]
        others = n_due - len(shown)
        names: list[Any] = [_task_name(x) for x in shown] + ([f"{num(others)} other tasks" if others > 1 else "one other task"] if others else [])
        verb = "is" if n_due == 1 else "are"
        extra: tuple[str, ...] = (num(others),) if others else ()
        weight = 73 if top else 66
        action = None
        groups = _names_group(shown, *extra, "due")
        still = "still " if evening else ""
        parts = _s(*_and(names), f" {verb} {still}due today.")
        alone = False
        if n_due == 1 and due[0].get("time"):
            hh, mm = map(int, due[0]["time"].split(":"))
            at = d.t(datetime.combine(d.today, time(hh, mm)))
            parts, groups = _s(_task_name(due[0]), f" is due at {at}."), _names_group(shown, "due", at)
        elif evening:
            action, weight = move(due, "due"), 79 if d.ahead or d.under_way else 85
        elif not d.sick and any(not x.get("time") for x in due) and (len(d.ahead) >= 3 or _busy(d) >= timedelta(hours=4)):
            gap = _gap(d)
            if gap is None or gap[1] - gap[0] < timedelta(hours=1):
                parts = _s(*_and(names), f" {verb} due today, and there isn't a free hour left for {'it' if n_due == 1 else 'them'}.")
                groups, alone, weight, action = _names_group(shown, *extra, "due", "free hour"), True, 85, move(due, "due")
            elif gap[1] - gap[0] < timedelta(hours=4):
                a, b = d.t(gap[0]) if gap[0] > d.now else "now", d.t(gap[1])
                parts = _s(*_and(names), f" {verb} due today. Your longest free stretch is {a} to {b}.")
                groups, alone, weight = _names_group(shown, *extra, "due", f"{a} to {b}"), True, weight + 3
        out.append(Fact("due", "due", weight, parts, groups, section="tasks", covers=[], action=action, alone=alone))
    away = (d.raw.get("trip") or {}).get("phase") == "during"
    if late:
        shown = late[: 1 if n_late > 2 else 2]
        others = n_late - len(shown)
        oldest = min((x["due"] for x in late if x.get("due")), default=None)
        if d.sick:
            all_of_them = move(late, "overdue") if n_late == len(late) else None
            if n_late == 1:
                parts, groups = _s(_task_name(late[0]), " is overdue, but it can wait."), _names_group(shown, "overdue", "wait")
            else:
                parts, groups = _s(f"The {num(n_late)} ", ("overdue tasks", t.get("url")), " can wait."), [Group((num(n_late), "overdue", "wait"), "overdue", t.get("url"))]
            out.append(Fact("overdue", "overdue", 62, parts, groups, section="tasks", covers=["tasks"], action=all_of_them, local=True))
        elif n_late == 1:
            when = d.on(date.fromisoformat(late[0]["due"]))
            out.append(Fact("overdue", "overdue", 60, _s(_task_name(late[0]), f" was due {when}."), _names_group(shown, "due", when.removeprefix("on ")),
                            section="tasks", covers=["tasks"], day="past"))
        elif n_late >= 6 and oldest:
            when = d.on(date.fromisoformat(oldest)).removeprefix("on ")
            parts = _s(f"{num(n_late)} ", ("tasks", t.get("url")), f" are overdue, the oldest from {when}.")
            out.append(Fact("overdue", "overdue", 61, parts, [Group((num(n_late), "overdue", when), "overdue", t.get("url"))], section="tasks", covers=["tasks"], day="past"))
        else:
            names = [_task_name(x) for x in shown] + ([f"{num(others)} other tasks" if others > 1 else "one other task"] if others else [])
            out.append(Fact("overdue", "overdue", 61, _s(*_and(names), " are overdue."), _names_group(shown, *((num(others),) if others else ()), "overdue"),
                            section="tasks", covers=["tasks"], day="past"))
    if away:
        # Nothing at home gets done from there.
        for f in out:
            f.weight, f.action = 45, None
    return out


def _busy(d: Day) -> timedelta:
    end = datetime.combine(d.today, DAY_ENDS, tzinfo=d.now.tzinfo)
    total, at = timedelta(0), d.now
    for e in sorted(d.under_way + d.ahead, key=lambda e: e["start"]):
        a, b = max(e["start"], at), min(e["end"], end)
        if b > a:
            total, at = total + (b - a), b
    return total


def _card_facts(d: Day) -> list[Fact]:
    c = d.raw.get("cards")
    if not c or not c.get("count"):
        return []
    n = int(c["count"])
    title = clean(c.get("title"))
    if n == 1 and title:
        return [Fact("cards", "cards", 52, _s((title, c.get("url")), " is due in Workspaces."), [Group((title, "due", "Workspaces"), title, c.get("url"))], section="tasks")]
    return [Fact("cards", "cards", 50, _s(f"{num(n)} ", ("cards", "/workspaces"), " are due in Workspaces."), [Group((num(n), "cards", "due", "Workspaces"), "cards", "/workspaces")], section="tasks")]


def _bill_facts(d: Day) -> list[Fact]:
    by_day: dict[date, list[dict]] = {}
    for b in d.raw.get("bills") or []:
        if clean(b.get("name")) and 0 <= (b["date"] - d.today).days <= 2:
            by_day.setdefault(b["date"], []).append(b)
    out = []
    for day, bills in sorted(by_day.items()):
        n = (day - d.today).days
        on = d.on(day)
        shown = bills[:2]
        more = len(bills) - len(shown)
        names: list[Any] = [[(clean(b["name"]), b.get("url")), f" ({money(b['amount'])})"] for b in shown] + ([f"{num(more)} more"] if more else [])
        verb = "is" if len(bills) == 1 else "are"
        groups = [Group((clean(b["name"]), money(b["amount"])), clean(b["name"]), b.get("url")) for b in shown]
        groups[-1] = Group((*groups[-1].words, *((num(more),) if more else ()), "due", on.removeprefix("on ")), groups[-1].link, groups[-1].url)
        out.append(Fact(f"bill:{day.isoformat()}", "bill", (76, 56, 47)[n], _s(*_and(names), f" {verb} due {on}."), groups, section="bills",
                        day="today" if n == 0 else "tomorrow" if n == 1 else day.isoformat(), covers=[f"bill:{b['name']}" for b in shown]))
    return out[:2]


def _money_facts(d: Day) -> list[Fact]:
    """What's free to spend, on the days it's news: payday, and when it's
    below zero. The number is Budget's own, and never goes to a model."""
    b = d.raw.get("money")
    if not b:
        return []
    free, url, payday = str(b["free"]), b.get("url"), d.on(date.fromisoformat(b["payday"]))
    if b.get("over"):
        return [Fact("money", "money", 51, _s("You're over by ", (free, url), f", and payday is {payday}."), [Group((free,), free, url)], section="bills",
                     local=True, covers=["budget:over"])]
    if b.get("today_is_payday"):
        return [Fact("money", "money", 54, _s("It's payday, and ", (free, url), " is free to spend."), [Group((free,), free, url)], section="bills", local=True)]
    return []


def _people_facts(d: Day) -> list[Fact]:
    out: list[Fact] = []
    todays = [p for p in d.raw.get("people") or [] if p["in_days"] == 0 and clean(p["name"]) and p["kind"] in ("birthday", "anniversary")]
    by_kind = {k: [p for p in todays if p["kind"] == k] for k in ("birthday", "anniversary")}
    for kind, people in by_kind.items():
        if not people:
            continue
        shown = people[:3]
        names = _and([(clean(p["name"]), p.get("url")) for p in shown])
        groups = [Group((clean(p["name"]),), clean(p["name"]), p.get("url")) for p in shown]
        groups[-1] = Group((*groups[-1].words, kind), groups[-1].link, groups[-1].url)
        close = any(p.get("close") for p in people)
        out.append(Fact(f"{kind}:today", "birthday", 86 if close else 64, _s("It's ", *names, f"'s {kind} today."), groups, section="birthdays",
                        covers=[f"person:{p['name']}" for p in shown]))
    for p in d.raw.get("people") or []:
        n, name = p["in_days"], clean(p["name"])
        if p["kind"] != "birthday" or not name or not 1 <= n <= 7:
            continue
        day = d.today + timedelta(days=n)
        on = d.on(day)
        nothing = bool(p.get("close")) and not p.get("sorted")
        if not nothing and n > 1:
            continue
        g = Group((name, "birthday", on.removeprefix("on "), *(("no present",) if nothing else ())), name, p.get("url"))
        action = None
        if nothing and p.get("contact_id"):
            action = {"kind": "remind", "key": f"remind:{p['contact_id']}:{day.year}", "label": "Remind me to get one", "contact_id": p["contact_id"], "birthday": day.isoformat()}
        tail = f" is {on}. There's no present on your list yet." if nothing else f" is {on}."
        out.append(Fact(f"birthday:{p.get('contact_id') or name}", "birthday", 74 if nothing and n <= 3 else 63 if nothing else 54,
                        _s((name, p.get("url")), f"'s birthday{tail}"), [g], section="birthdays", day="tomorrow" if n == 1 else day.isoformat(), alone=nothing,
                        action=action, covers=[f"person:{p['name']}", f"suggestion:birthday:{p.get('contact_id')}:{day.year}"]))
    return out


def _waiting_facts(d: Day) -> list[Fact]:
    """Who is waiting for an answer. Names only: never what they wrote."""
    rows = [{**w, "name": clean(w.get("name"), 40)} for w in d.raw.get("waiting") or []]
    # Somebody in a chat (``rooms/waiting.py``) only after a day, only the one
    # who waits longest, and only if nobody does by email: the board's own tile
    # has them all, and Mail's line stays one a model may word.
    chats = sorted((w for w in rows if w["name"] and w.get("chat") and (d.today - w["since"].date()).days >= 1), key=lambda w: w["since"])[:1]
    rows = [w for w in rows if w["name"] and not w.get("chat")]
    chat = not rows
    rows = rows or chats
    if not rows:
        return []
    rows.sort(key=lambda w: (not w.get("known"), w["since"]))
    first, n = rows[0], len({w["name"] for w in rows})
    days = (d.today - first["since"].date()).days
    act = None
    # Only somebody in your own Contacts gets a button: an email can't give itself one.
    if first.get("known"):
        act = {"kind": "open", "key": f"reply:{first['key']}", "label": f"Reply to {first['name']}", "url": first["url"]}
    weight = (59 if first.get("known") else 49) + min(4, days)
    if n == 1:
        since = f" since {d.on(first['since'].date()).removeprefix('on ')}" if days >= 1 else ""
        if first.get("asked"):
            when = f" {d.on(first['since'].date())}" if days else ""
            parts = _s((first["name"], first["url"]), f" asked you something{when} and hasn't heard back.")
            words = (first["name"], "asked", *((d.on(first["since"].date()).removeprefix("on "),) if days else ()))
        else:
            parts, words = _s((first["name"], first["url"]), f" has been waiting for a reply{since}." if since else " is waiting for a reply."), (first["name"], "reply", *((since.removeprefix(" since "),) if since else ()))
        groups = [Group(words, first["name"], first["url"])]
    else:
        second = next(w for w in rows if w["name"] != first["name"])
        names: list[Any] = [(first["name"], first["url"])] + ([(second["name"], second["url"])] if n == 2 else [f"{num(n - 1)} others"])
        parts = _s(*_and(names), " are waiting for a reply.")
        groups = [Group((first["name"], *((second["name"],) if n == 2 else (num(n - 1),)), "reply"), first["name"], first["url"],
                        more=((second["name"], second["url"]),) if n == 2 else ())]
    return [Fact("waiting", "waiting", weight, parts, groups, section="mail", day="past", covers=[] if chat else ["mail"], action=act,
                 # Who writes to them in a chat is nothing a model hears of.
                 local=chat)]


def _weather_facts(d: Day) -> list[Fact]:
    """Only when it changes something you're doing."""
    w = d.raw.get("weather")
    if not w or (d.raw.get("trip") or {}).get("phase") == "during":
        return []
    out = [e for e in d.ahead if e.get("outing")]

    def during(hours: list[int]) -> tuple[dict, int] | None:
        for e in out:
            for h in hours:
                at = datetime.combine(d.today, time(h, 0), tzinfo=d.now.tzinfo)
                if e["start"] - timedelta(hours=1) <= at <= e["end"]:
                    return e, h
        return None

    hour = lambda h: d.t(datetime.combine(d.today, time(h, 0)))  # noqa: E731
    base = {"section": "weather"}
    storm = [h for h in w.get("storm") or [] if h >= d.now.hour]
    if storm:
        hit = during(storm)
        if hit:
            e = hit[0]
            return [Fact("weather", "weather", 72, _s(f"A storm is likely from {hour(storm[0])}, around ", _named(e), "."),
                         [Group(("storm", hour(storm[0]), e["title"]), e["title"], e.get("url"))], **base)]
        return [Fact("weather", "weather", 53, _s(f"A storm is likely from {hour(storm[0])}."), [Group(("storm", hour(storm[0])))], **base)]
    rain = [h for h in w.get("rain") or [] if h >= d.now.hour]
    hit = during(rain)
    if hit:
        e = hit[0]
        return [Fact("weather", "weather", 55, _s(f"Rain is likely from {hour(rain[0])}, so take a coat for ", _named(e), "."),
                     [Group(("rain", hour(rain[0]), e["title"]), e["title"], e.get("url"))], **base)]
    high, low = w.get("high"), w.get("low")
    if high is not None and high >= 36 and d.phase in ("morning", "afternoon") and d.now.hour < 15:
        return [Fact("weather", "weather", 51, _s(f"It gets to {round(high)} degrees today."), [Group((str(round(high)), "degrees"))], **base)]
    if low is not None and low <= 0 and out and d.now.hour < 9 and out[0]["start"].hour < 11:
        return [Fact("weather", "weather", 51, _s("It's freezing this morning, so give yourself a few extra minutes."), [Group(("freezing",))], alone=True, **base)]
    return []


SLEEP_WEIGHT = {"poor": 62, "good": 44, "fair": 31}


def _sleep_fact(d: Day, asked: bool) -> Fact | None:
    """How they slept, in the morning. ``raw["sleep"]`` is only there when the
    night was recorded, and has no ``level`` when it looks cut short: then
    there's nothing to say, and above all not that it was a bad one."""
    s = d.raw.get("sleep")
    if not s or not s.get("level") or d.now.hour < 4 or not (d.phase == "morning" or (asked and d.phase == "afternoon")):
        return None
    link = {"good": "slept well", "poor": "didn't sleep well", "fair": "slept"}[s["level"]]
    than = f", {s['than']}" if s.get("than") else ""
    if s["level"] == "fair":
        parts = _s("You ", (link, s.get("url")), f" {s['long']} last night{than}.")
    elif s["why"] == "restless" and s.get("awake"):
        parts = _s("You ", (link, s.get("url")), f" last night: {s['long']}, and awake for {s['awake']} in between.")
    else:
        parts = _s("You ", (link, s.get("url")), f" last night: {s['long']}{than}.")
    # Somebody's night is nothing a model hears of to word it.
    return Fact("sleep", "sleep", SLEEP_WEIGHT[s["level"]], parts, [Group((link, s["long"]), link, s.get("url"))], day="past", section="sleep", local=True, alone=True)


def facts(raw: dict[str, Any], *, asked: bool = False) -> list[Fact]:
    """Everything worth saying about this day, most important first. ``asked``:
    they want to hear it now, so the small hours are no reason to hold back."""
    d = Day(raw)
    out: list[Fact] = []
    leave = _leave_fact(d)
    leaving = leave[1] if leave and leave[2] else None
    clash = next(iter(_clashes(d)), None)
    if d.sick:
        out.append(Fact("sick", "sick", 100, _s("You're ", ("off sick", d.sick.get("url")), " today."), [Group(("off sick",), "off sick", d.sick.get("url"))], local=True))
    if leave:
        out.append(leave[0])
    if clash:
        out.append(_clash_fact(d, *clash))
    tight = _tight_facts(d)
    double = _double_facts(d)
    out += tight + double + _trip_facts(d)
    people = _people_facts(d)
    spoken_for = [clean((raw.get("trip") or {}).get("title"))] if any(f.key == "trip" for f in out) else []
    spoken_for += [clean(p["name"]) for p in raw.get("people") or [] if p["in_days"] == 0]
    whole = _whole_day_facts(d, spoken_for)
    todo = _task_facts(d) + _card_facts(d) + _bill_facts(d) + _money_facts(d)
    out += people + whole + todo + _waiting_facts(d)
    calm = d.phase == "night" and not asked
    others = any(f.day == "today" and f.kind not in ("whole", "sick") for f in out)
    told = list(clash) if clash else []
    if tight:
        told += [x for x in ((raw.get("tight") or [{}])[0].get(k) for k in "ab") if x]
    if double:
        told += [x for y in raw["double"] if double[0].key == _double_key(y) for x in (y["a"], y["b"])]
    day = _day_fact(d, leaving=leaving, told=told, others=others)
    tomorrow = _tomorrow_facts(d)
    empty = day is not None and day.groups[0].words == ("nothing",)
    if empty and tomorrow and tomorrow[0].groups[0].words[0] == "nothing":
        # One breath: "Nothing more tonight, and nothing on tomorrow."
        day.parts = _s(day.text.rstrip("."), ", and nothing on tomorrow.")
        day.groups, tomorrow = [Group(("nothing", "nothing", "tomorrow"))], []
    if day:
        out.append(day)
    out += tomorrow + _weather_facts(d)
    if raw.get("workout") and not d.sick and d.phase in ("morning", "afternoon") and clean(raw["workout"]["name"]):
        name = clean(raw["workout"]["name"])
        out.append(Fact("workout", "workout", 30, _s((name, raw["workout"].get("url")), " is planned for today."), [Group((name,), name, raw["workout"].get("url"))], local=True))
    slept = _sleep_fact(d, asked)
    if slept:
        out.append(slept)
    if calm:
        # Two in the morning is no time for a list.
        out = [f for f in out if f.weight >= 80]
    out.sort(key=lambda f: -f.weight)
    if day in out and (leaving or told):
        # "After that" and "Besides that" come right behind what they are about.
        about = [i for i, f in enumerate(out) if f.kind in ("clash", "tight", "double") or (leaving and f.kind == "leave")]
        if about:
            at = out.index(day)
            out.insert(about[-1] + (at > about[-1]), out.pop(at))
    if empty and not d.over and d.phase in ("morning", "afternoon") and len([f for f in out if f is not slept]) <= 2:
        nxt = _next_fact(d)
        # Not when the brief already says something about that day.
        if nxt and not any(f.day == nxt.day for f in out):
            out.append(nxt)
    return out


MOST_FACTS, MOST_WORDS = 5, 62


def choose(found: list[Fact]) -> list[Fact]:
    """The few that fit, in the order they are said. Never empty-handed: the
    heaviest is always in, however long."""
    out: list[Fact] = []
    words = 0
    for f in found:
        n = len(f.text.split())
        if out and (len(out) >= MOST_FACTS or words + n > MOST_WORDS):
            # The rest is lighter still. One long thing doesn't get to push out a short one.
            if len(out) >= MOST_FACTS:
                break
            continue
        out.append(f)
        words += n
    return out


def act_on(chosen: list[Fact], put_away: Any = (), *, quiet: bool = False) -> tuple[Fact, dict[str, Any]] | None:
    """The one button: the heaviest thing that has one and wasn't put away.
    After a "Not now" only having to leave speaks up again for a while."""
    for f in sorted(chosen, key=lambda f: -f.weight):
        if f.action and f.action["key"] not in put_away and (not quiet or f.kind == "leave"):
            return f, f.action
    return None


__all__ = ["Day", "Fact", "Group", "act_on", "capital", "choose", "clean", "clock", "facts", "num", "on_day", "phase"]
