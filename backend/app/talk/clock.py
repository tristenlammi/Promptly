"""The phone's own timers and alarms, as it told this conversation.

Promptly for Android keeps them itself (``clock/Clock.kt``) and rings without a
server. While you talk it sends what's running (``clock {timers, alarms}``, in
``hello`` and again at every change), so "how long is left", "add five minutes"
and "cancel the pasta timer" are answered here from the words, without a model.
Nothing is stored: it lasts as long as the conversation.

A change goes back as ``action {type: "clock", do, id, seconds?}``. ``do``:
``pause | resume | add | cancel | snooze | stop`` and ``off | skip`` for alarms
(``skip``: only the next time it would ring). The phone does it and sends the
new state.

Two things that fit aren't guessed between: it says which, and you choose.
"""
from __future__ import annotations

import re
import time
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any

from app.talk import readback

MOST = 30
_DAYS = "monday tuesday wednesday thursday friday saturday sunday".split()


@dataclass
class Timer:
    id: str
    label: str
    left_s: float
    paused: bool = False
    ringing: bool = False
    seen: float = field(default_factory=time.monotonic)

    def left(self) -> int:
        gone = 0 if self.paused or self.ringing else time.monotonic() - self.seen
        return max(0, round(self.left_s - gone))


@dataclass
class Alarm:
    id: str
    label: str
    hour: int
    minute: int
    days: list[int] = field(default_factory=list)
    next: datetime | None = None  # the phone's own time; None: it's off
    ringing: bool = False


@dataclass
class Now:
    timers: list[Timer] = field(default_factory=list)
    alarms: list[Alarm] = field(default_factory=list)

    @property
    def ringing(self) -> list[Timer | Alarm]:
        return [x for x in (*self.alarms, *self.timers) if x.ringing]


def _rows(v: Any) -> list[dict[str, Any]]:
    return [r for r in v if isinstance(r, dict)][:MOST] if isinstance(v, list) else []


def _label(v: Any) -> str:
    return " ".join(str(v or "").split())[:60]


def parse(msg: Any) -> Now | None:
    """What the phone sent, or None. Every value is checked: it's said out loud."""
    if not isinstance(msg, dict):
        return None
    now = Now()
    for r in _rows(msg.get("timers")):
        try:
            now.timers.append(Timer(str(r["id"])[:64], _label(r.get("label")), min(86_400.0 * 2, max(0.0, float(r["left_s"]))), bool(r.get("paused")), bool(r.get("ringing"))))
        except (KeyError, TypeError, ValueError):
            continue
    for r in _rows(msg.get("alarms")):
        try:
            hour, minute = int(r["hour"]), int(r["minute"])
            if not (0 <= hour <= 23 and 0 <= minute <= 59):
                continue
            days = sorted({int(d) for d in r.get("days") or [] if 1 <= int(d) <= 7})
            at = datetime.fromisoformat(str(r["next"])).replace(tzinfo=None) if r.get("next") else None
            now.alarms.append(Alarm(str(r["id"])[:64], _label(r.get("label")), hour, minute, days, at, bool(r.get("ringing"))))
        except (KeyError, TypeError, ValueError):
            continue
    return now


# ------------------------------------------------------------------ saying it
def left_words(seconds: int) -> str:
    """ "3 minutes and 20 seconds", "12 minutes", "1 hour and 5 minutes"."""
    if seconds >= 600:
        seconds = max(60, round(seconds / 60) * 60)
    return readback.spoken_length(seconds) or "no time"


def at_words(hour: int, minute: int) -> str:
    return f"{hour % 12 or 12}" + (f":{minute:02d}" if minute else "") + (" AM" if hour < 12 else " PM")


def day_words(at: datetime, today: date) -> str:
    ahead = (at.date() - today).days
    return "today" if ahead == 0 else "tomorrow" if ahead == 1 else f"on {_DAYS[at.weekday()].capitalize()}"


def repeat_words(days: list[int]) -> str:
    """ "every weekday", "every Monday and Wednesday"."""
    if len(days) == 7:
        return "every day"
    if days == [1, 2, 3, 4, 5]:
        return "every weekday"
    if days == [6, 7]:
        return "every weekend"
    return f"every {_list([_DAYS[d - 1].capitalize() for d in days])}"


def _list(names: list[str]) -> str:
    return names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"


def _the(t: Timer | Alarm) -> str:
    if isinstance(t, Timer):
        return f"{t.label} timer" if t.label else "timer"
    return f"{t.label} alarm" if t.label else f"{at_words(t.hour, t.minute)} alarm"


def _name(t: Timer | Alarm) -> str:
    """To tell two apart."""
    if isinstance(t, Alarm):
        return at_words(t.hour, t.minute) + (f", {t.label}" if t.label else "")
    return t.label or f"the one with {left_words(t.left())} left"


# ------------------------------------------------------------------ what was asked
_U = r"(?:second|sec|minute|min|hour|hr)s?"
_WHICH = r"(?P<which>(?:[a-z0-9:]+ ){0,4}?)"
_THE = r"(?:(?:the|my|that|this|all|all my|all the|all of my|all of the|both|every|our) )?"
_LEFT = [
    re.compile(rf"how (?:long|much time|much longer)(?: is| have i got| do i have| does it have)?(?: there)?(?: left| to go| remaining)?(?: (?:on|for|in|until) {_THE}{_WHICH}timers?(?: goes off| ends| is done| is up)?)?"),
    re.compile(rf"(?:check|what is left on|how is|what is) {_THE}{_WHICH}timers?(?: at| doing)?"),
    re.compile(r"(?:do i have|are there|have i got|is there) (?:any |a )?timers?(?: running| set| going| on)?|(?:what|which) timers (?:do i have|are there|are running|have i got)(?: running| set| on)?"),
]
_ADD = [
    re.compile(rf"(?:add|give (?:it|me)|put) (?:another |an extra )?(?P<len>.+? {_U}|half an hour)(?: more)?(?: (?:to|on) (?:it|that|{_THE}{_WHICH}timer))?"),
    re.compile(rf"(?:(?:add|give (?:it|me)|put) )?(?P<len>[0-9]+ more {_U})(?: (?:on|for|to) (?:it|that|{_THE}{_WHICH}timer))?"),
    re.compile(rf"(?:another )?(?P<len>[0-9]+ {_U}|a {_U}) more(?: (?:on|for|to) (?:it|that|{_THE}{_WHICH}timer))?"),
    re.compile(rf"another (?P<len>[0-9]+ {_U}|{_U})(?: (?:on|for|to) (?:it|that|{_THE}{_WHICH}timer))?"),
]
_TIMER_DO = re.compile(
    rf"(?P<do>cancel|stop|end|delete|remove|clear|turn off|switch off|get rid of|pause|hold|resume|continue|unpause|restart|carry on with) (?P<all>all |both |every )?{_THE}{_WHICH}(?P<many>timers?)"
)
_ALARMS_ASK = re.compile(
    r"(?:what|which) alarms? (?:do i have|have i got|are|is)(?: set| on| there)?(?: for)?(?: tomorrow| today| tonight)?"
    r"|(?:do i have|have i got|is there|are there) (?:an |any )?alarms?(?: set| on)?(?: for)?(?: tomorrow| today| tonight)?"
    r"|(?:when|what time) (?:is|are|does|will) (?:my |the )?(?:next )?alarms?(?: set for| set| go off| ring| going off| for)?(?: tomorrow| today| tonight)?"
    r"|(?:when|what time) (?:am i|will i be) (?:waking up|getting up)(?: tomorrow)?"
    r"|(?:is|are) my alarms? (?:set|on)(?: for tomorrow)?"
    r"|(?:check|list|show me|show|read out|what are) (?:all )?(?:my |the )?alarms?"
)
_ALARM_DO = re.compile(
    rf"(?:cancel|turn off|switch off|stop|delete|remove|clear|disable|skip|get rid of) (?P<all>all |both |every )?{_THE}(?P<which>(?:[a-z0-9:]+ ){{0,5}}?)alarms?(?P<rest>(?: (?:for|at|on) [a-z0-9: ]+| tomorrow| today| tonight)?)"
)
_QUIET = re.compile(r"(?:stop|stop it|shut up|be quiet|quiet|silence|enough|turn it off|off|ok stop|i am up|i am awake|(?:stop|turn off|silence|dismiss) (?:the |my |that )?(?:alarm|timer|ringing|noise))")
_SNOOZE = re.compile(rf"(?:snooze)(?: it| (?:the |my )?alarm)?(?: for (?P<len>.+))?|(?P<more>[0-9]+) more {_U}(?: please)?")


@dataclass
class Said:
    say: str
    action: dict[str, Any] | None = None
    ok: bool = True


def _find(items: list[Any], which: str) -> list[Any]:
    words = [w for w in which.split() if w not in ("the", "my", "that", "this", "running", "current", "next", "other", "one", "for", "all")]
    if not words:
        return items
    named = [t for t in items if t.label and set(words) <= set(_plain(t.label).split())]
    return named or [t for t in items if t.label and _plain(t.label) in " ".join(words)]


def _plain(s: str) -> str:
    return " ".join(re.sub(r"[^a-z0-9 ]+", " ", s.lower()).split())


def _act(do: str, id_: str, **more: Any) -> dict[str, Any]:
    return {"type": "clock", "do": do, "id": id_, **more}


def handle(s: str, now: Now, today: date, length: Any) -> Said | None:
    """What was said (already plain words, ``instant.norm``), or None when it
    isn't plainly about these. ``length`` reads "1 hour and 30 minutes"."""
    if now.ringing:
        m = _SNOOZE.fullmatch(s)
        first = now.ringing[0]
        if m is not None:
            seconds = length(m["len"]) if m["len"] else int(m["more"]) * 60 if m["more"] and "min" in s else None
            if isinstance(first, Alarm):
                if (m["len"] or m["more"]) and not seconds:
                    return None
                return Said(f"Snoozed for {readback.spoken_length(seconds or 600)}.", _act("snooze", first.id, seconds=seconds or 600))
            return Said(f"{readback.spoken_length(seconds or 60).capitalize()} more.", _act("add", first.id, seconds=seconds or 60))
        if _QUIET.fullmatch(s):
            return Said("Okay.", _act("stop", "*"))
    return _timers(s, now, length) or _alarms(s, now, today)


def _timers(s: str, now: Now, length: Any) -> Said | None:
    for shape in _ADD:
        m = shape.fullmatch(s)
        if m is None:
            continue
        much = m["len"].replace(" more ", " ")
        seconds = length(much if re.match(r"[0-9]|an? |half", much) else f"a {much}")
        if not seconds or not 1 <= seconds <= 86_400:
            return None
        t = _one(now.timers, m["which"] or "", "timer")
        if t is None or isinstance(t, Said):
            # "Add ten minutes" with nothing running could be about anything.
            return t if "timer" in s else None
        return Said(f"Added. {_cap(left_words(t.left() + seconds))} left.", _act("add", t.id, seconds=seconds))
    for shape in _LEFT:
        m = shape.fullmatch(s)
        if m is None:
            continue
        # "How long is left" on its own, with no timer, is about something else.
        if not now.timers and "timer" not in s:
            return None
        return Said(_left(now, (m.groupdict().get("which") or "")))
    m = _TIMER_DO.fullmatch(s)
    if m is None:
        return None
    do = {"pause": "pause", "hold": "pause", "resume": "resume", "continue": "resume", "unpause": "resume", "carry on with": "resume"}.get(m["do"], "cancel")
    if m["do"] == "restart":
        return None
    if do == "cancel" and (m["all"] or (m["many"] == "timers" and not m["which"].strip())) and len(now.timers) > 1:
        return Said(f"All {len(now.timers)} timers cancelled.", _act("cancel", "*"))
    pool = now.timers if do == "cancel" else [t for t in now.timers if t.paused == (do == "resume") and not t.ringing]
    if not pool and now.timers:
        return Said(f"{'It is' if len(now.timers) == 1 else 'They are'} {'not paused' if do == 'resume' else 'already paused'}.".replace("It is", "It's").replace("They are", "They're"))
    t = _one(pool, m["which"], "timer")
    if t is None or isinstance(t, Said):
        return t or Said("There's no timer running.", ok=False)
    done = {"cancel": "cancelled", "pause": f"paused, with {left_words(t.left())} left", "resume": f"going again, {left_words(t.left())} left"}[do]
    return Said(f"{_cap(_the(t))} {done}.", _act(do, t.id))


def _left(now: Now, which: str) -> str:
    if not now.timers:
        return "There's no timer running."
    found = _find(now.timers, which)
    if not found:
        return f"There's no {which.strip()} timer. You have {_list([_name(t) for t in now.timers])}."

    def line(t: Timer) -> str:
        if t.ringing:
            return "it's done"
        return left_words(t.left()) + (" left, paused" if t.paused else " left")

    if len(found) == 1:
        t = found[0]
        return f"{_cap(t.label)}: {line(t)}." if t.label and len(now.timers) > 1 else f"{_cap(line(t))}."
    return _cap("; ".join(f"{t.label or 'one'}, {line(t)}" for t in sorted(found, key=lambda t: t.left())[:4])) + "."


def _one(items: list[Any], which: str, what: str) -> Any:
    """The one meant; a question when it isn't clear; None when there are none."""
    if not items:
        return None
    found = _find(items, which)
    if len(found) == 1:
        return found[0]
    if not found:
        return Said(f"There's no {which.strip()} {what}. You have {_list([_name(t) for t in items[:4]])}.", ok=False)
    return Said(f"Which one: {_list([_name(t) for t in found[:4]]).replace(' and ', ' or ')}?", ok=False)


def _alarms(s: str, now: Now, today: date) -> Said | None:
    coming = sorted((a for a in now.alarms if a.next), key=lambda a: a.next or datetime.max)
    if _ALARMS_ASK.fullmatch(s):
        day = re.search(r"\b(tomorrow|today|tonight)\b", s)
        if day:
            coming = [a for a in coming if a.next and day_words(a.next, today) == ("tomorrow" if day[1] == "tomorrow" else "today")]
        if not coming:
            return Said(f"No, there's no alarm set{' for ' + day[1] if day else ''}.")
        first = coming[0]
        if len(coming) == 1 or re.match(r"when|what time|is ", s):
            return Said(f"{_cap(_when(first, today))}.")
        extra = f", and {len(coming) - 4} more" if len(coming) > 4 else ""
        return Said(f"{len(coming)} alarms: {_list([_when(a, today) for a in coming[:4]])}{extra}.")
    m = _ALARM_DO.fullmatch(s)
    if m is None:
        return None
    if not coming:
        return Said("There's no alarm set.", ok=False)
    if m["all"] and len(coming) > 1:
        return Said(f"All {len(coming)} alarms are off.", _act("off", "*"))
    found, about = coming, f"{m['which']} {m['rest']}"
    day = re.search(r"\b(tomorrow|today|tonight)\b", about)
    if day:
        found = [a for a in found if a.next and day_words(a.next, today) == ("tomorrow" if day[1] == "tomorrow" else "today")]
        if not found:
            return Said(f"There's no alarm for {day[1]}.", ok=False)
    # "tomorrow's alarm" is "tomorrow s alarm" by now.
    about = " ".join(re.sub(r"\b(?:tomorrow|today|tonight|s|for|at|on|the|my|next|morning)\b", " ", about).split())
    if about:
        from app.talk.instant import _time

        at = _time(about)
        if at is not None:
            hour, minute, half = at
            hours = {hour} if half == "24" else {hour % 12 + (12 if half == "pm" else 0)} if half else {hour % 12, hour % 12 + 12}
            found = [a for a in found if a.hour in hours and a.minute == minute]
        else:
            found = [a for a in found if a.label and set(about.split()) <= set(_plain(a.label).split())]
        if not found:
            return Said(f"I can't find that one. You have {_list([_name(a) for a in coming[:4]])}.", ok=False)
    if len(found) > 1:
        return Said(f"Which one: {_list([_name(a) for a in found[:4]]).replace(' and ', ' or ')}?", ok=False)
    a = found[0]
    if a.days and a.next:
        # One that comes back: only the next time, and it says so.
        return Said(f"Your {_the(a)} won't ring {day_words(a.next, today)}. It's still on after that.", _act("skip", a.id))
    return Said(f"Your {_the(a)} is off.", _act("off", a.id))


def _when(a: Alarm, today: date) -> str:
    called = f", {a.label}" if a.label else ""
    return f"{at_words(a.hour, a.minute)} {day_words(a.next, today)}{called}" if a.next else at_words(a.hour, a.minute)


def _cap(s: str) -> str:
    return s[:1].upper() + s[1:]


# ------------------------------------------------------------------ for the model
def listed(now: Now, today: date) -> str:
    rows = [f"- timer {t.label or '(no name)'}: " + ("ringing" if t.ringing else f"{left_words(t.left())} left" + (", paused" if t.paused else "")) for t in now.timers]
    for a in now.alarms:
        on = f"rings {day_words(a.next, today)}" if a.next else "off"
        rows.append(f"- alarm {at_words(a.hour, a.minute)} {a.label or '(no name)'}: {on}" + (f", {repeat_words(a.days)}" if a.days else ""))
    return "\n".join(rows) or "No timers or alarms."


def change(now: Now, do: str, which: str, seconds: int | None, today: date) -> Said:
    """The model's ``my_clock``: the same moves, by name."""
    alarm = do in ("turn_off_alarm", "skip_alarm")
    pool: list[Any] = [a for a in now.alarms if a.next] if alarm else now.timers
    said = _plain_time(which)
    if alarm and said is not None:
        found: Any = [a for a in pool if at_words(a.hour, a.minute) == said]
        t = found[0] if len(found) == 1 else _one(pool, "", "alarm")
    else:
        t = _one(pool, re.sub(r"\b(?:timers?|alarms?)\b", "", _plain(which)).strip(), "alarm" if alarm else "timer")
    if t is None:
        return Said("There's no alarm set." if alarm else "There's no timer running.", ok=False)
    if isinstance(t, Said):
        return t
    if do == "add":
        if not seconds or not -86_400 <= seconds <= 86_400:
            return Said("How much time should I add?", ok=False)
        return Said(f"Done. {_cap(left_words(max(1, t.left() + seconds)))} left.", _act("add", t.id, seconds=seconds))
    if do == "skip_alarm":
        return Said(f"Your {_the(t)} won't ring {day_words(t.next, today)}." + (" It's still on after that." if t.days else ""), _act("skip" if t.days else "off", t.id))
    if do == "turn_off_alarm":
        return Said(f"Your {_the(t)} is off.", _act("off", t.id))
    words = {"cancel": "cancelled", "pause": "paused", "resume": "going again"}
    return Said(f"{_cap(_the(t))} {words[do]}.", _act(do, t.id))


def _plain_time(which: str) -> str | None:
    from app.talk.instant import _time, norm

    at = _time(norm(which))
    if at is None or not at[2]:
        return None
    hour, minute, half = at
    return at_words(hour if half == "24" else hour % 12 + (12 if half == "pm" else 0), minute)
