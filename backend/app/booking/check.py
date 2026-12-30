"""Does the page say what the card says? Plain looking, no model.

A small model can misread a table of times, and a page can change between the
card and the press ("that time has just been taken, the next one is 4:15 pm").
So the server looks itself: at the card before it is shown, and at the page
again before every press the person's yes covers. In doubt it says so, and in
doubt after the press there is a new card.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime, time
from typing import Any
from zoneinfo import ZoneInfo

_MONTH = {m: i + 1 for i, m in enumerate(("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"))}
_MON = r"(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)(?:[a-z]*)\.?"
_CLOCK = re.compile(r"(?<![\d:.$€£])(\d{1,2})(?:([:.h])(\d{2}))?(?::\d{2})?\s*(a\.?m\.?|p\.?m\.?)?(?![\d%])", re.I)
_DAY_MONTH = re.compile(rf"\b(\d{{1,2}})(?:st|nd|rd|th)?\s+(?:of\s+)?{_MON}\b", re.I)
_MONTH_DAY = re.compile(rf"\b{_MON}\s+(\d{{1,2}})(?:st|nd|rd|th)?\b(?!:)", re.I)
_ISO = re.compile(r"\b20\d\d-(\d{2})-(\d{2})\b")
_SLASH = re.compile(r"(?<![\d/])(\d{1,2})[/.](\d{1,2})[/.](?:20)?\d\d(?!\d)")
_NUMBER = r"((?:\d{1,3}(?:[ ,.]\d{3})+|\d+)(?:[.,]\d{1,2})?)(?!\d)"
_PRICE = re.compile(rf"(?:[$€£¥₹]|\b(?:aud|usd|nzd|cad|eur|gbp|chf|kr)\b)\s?{_NUMBER}|(?<![\d.,]){_NUMBER}\s?(?:[€£]|\b(?:aud|usd|nzd|cad|eur|gbp|chf|kr|dollars|euros?)\b)", re.I)
# "Held for 9:59" is a clock that runs down, not a time of day.
_COUNTDOWN = re.compile(r"\b(remain|left|expire|held|hold|timer|session|countdown|seconds|minutes to)\w*", re.I)


def times_in(text: str) -> set[time]:
    """Every time of day a text could mean. "3:30" is half past three both ways."""
    out: set[time] = set()
    for m in _CLOCK.finditer(text or ""):
        h, sep, mins, half = int(m[1]), m[2], m[3], (m[4] or "").lower().replace(".", "")
        if mins is None and not half:
            continue
        if sep == "." and not half:  # a price, or a version
            continue
        mi = int(mins or 0)
        if h > 23 or mi > 59 or (half and not 1 <= h <= 12):
            continue
        if not half and _COUNTDOWN.search(text[max(0, m.start() - 20) : m.end() + 12]):
            continue
        if half:
            out.add(time(h % 12 + (12 if half == "pm" else 0), mi))
        else:
            out.add(time(h, mi))
            if 1 <= h <= 11:
                out.add(time(h + 12, mi))
    return out


def days_in(text: str) -> set[tuple[int, int]]:
    """Every ``(month, day)`` a text could mean. "6/1/2027" is read both ways."""
    out: set[tuple[int, int]] = set()

    def add(mo: int, d: int) -> None:
        if 1 <= mo <= 12 and 1 <= d <= 31:
            out.add((mo, d))

    text = text or ""
    for m in _DAY_MONTH.finditer(text):
        add(_MONTH[m[2][:3].lower()], int(m[1]))
    for m in _MONTH_DAY.finditer(text):
        add(_MONTH[m[1][:3].lower()], int(m[2]))
    for m in _ISO.finditer(text):
        add(int(m[1]), int(m[2]))
    for m in _SLASH.finditer(text):
        add(int(m[1]), int(m[2]))
        add(int(m[2]), int(m[1]))
    return out


def _amount(raw: str) -> float | None:
    raw = raw.replace(" ", "")
    # 1.234,50 and 1,234.50: the last mark with two digits after it is the decimal one.
    m = re.fullmatch(r"(.*?)[.,](\d{1,2})", raw)
    whole, cents = (m[1], m[2].ljust(2, "0")) if m else (raw, "0")
    whole = re.sub(r"[.,]", "", whole)
    return float(f"{whole or 0}.{cents}") if (whole or "0").isdigit() else None


def prices_in(text: str) -> set[float]:
    out = set()
    for m in _PRICE.finditer(text or ""):
        v = _amount(m[1] or m[2])
        if v is not None:
            out.add(v)
    return out


def price_of(said: Any) -> float | None:
    """The number in a price as the model wrote it: "$95", "95.00", 95."""
    if isinstance(said, bool) or said is None:
        return None
    if isinstance(said, (int, float)):
        return float(said)
    m = re.search(_NUMBER, str(said))
    return _amount(m[1]) if m else None


@dataclass
class Page:
    """What a page says of days, times and prices."""

    times: set[time] = field(default_factory=set)
    days: set[tuple[int, int]] = field(default_factory=set)
    prices: set[float] = field(default_factory=set)

    @classmethod
    def of(cls, text: str) -> "Page":
        return cls(times_in(text), days_in(text), prices_in(text))


def missing(page: Page, *, start: datetime, tz: ZoneInfo, price: float | None) -> list[str]:
    """What of the card the page doesn't say: ``time``, ``day``, ``price``."""
    local = start.astimezone(tz)
    out = []
    if local.time().replace(second=0, microsecond=0) not in page.times:
        out.append("time")
    if (local.month, local.day) not in page.days:
        out.append("day")
    if price is not None and price not in page.prices:
        out.append("price")
    return out


def changed(before: Page, now: Page, *, start: datetime, end: datetime | None, tz: ZoneInfo, price: float | None, unsure: list[str]) -> list[str]:
    """What has changed since the card: the page says a day, time or price that
    was neither on the page the card was made from nor on the card, or says
    others and no longer the card's own."""
    s, e = start.astimezone(tz), (end or start).astimezone(tz)
    own_t = {s.time().replace(second=0, microsecond=0), e.time().replace(second=0, microsecond=0)}
    own_d = {(s.month, s.day), (e.month, e.day)}
    clock = datetime.now(tz)
    # The page's own clock and today's date aren't the appointment's.
    now_t = {t for t in now.times if abs(t.hour * 60 + t.minute - clock.hour * 60 - clock.minute) > 3 and abs((t.hour + 12) % 24 * 60 + t.minute - clock.hour * 60 - clock.minute) > 3 or t in own_t}
    now_d = now.days - ({(clock.month, clock.day), (clock.day, clock.month)} - own_d)
    out = []
    if now_t - before.times - own_t or (now_t and "time" not in unsure and not now_t & own_t):
        out.append("time")
    if now_d - before.days - own_d or (now_d and "day" not in unsure and not now_d & own_d):
        out.append("day")
    own_p = {price} if price is not None else set()
    if now.prices - before.prices - own_p or (price is not None and now.prices and "price" not in unsure and price not in now.prices):
        out.append("price")
    return out


_DONE = re.compile(
    r"\b(confirmed|booked|you'?re (all )?(set|in)|all set|thank(s| you)|see you|reference|confirmation (number|code|email)|"
    r"we('ll| will| look forward| have sent| have received)|scheduled|(?<!rights )reserved|reservation (number|code|is)|success(ful(ly)?)?|"
    r"bestätigt|confirmé|confirmad[ao])\b",
    re.I,
)
# "If you're unable to come" is on a page that worked, so only what says it didn't.
_NOT = re.compile(
    r"\b(nothing (has been|was) booked|(not|isn'?t|wasn'?t) (yet |been |yet been )?(booked|confirmed|complete)|no longer available|(just|already) (been )?taken|"
    r"fully booked|something went wrong|was declined|please (complete|fill|enter|select|choose|agree))\b",
    re.I,
)


_BUTTON = re.compile(r"\[\d+ button[^\]\n]*\]\s?([^\[\n]{1,120})")
_BOOKS = re.compile(r"\b(book|confirm|reserve|complete|finish|finali[sz]e|place|pay|schedule|request|(submit|send) (my |your |the |this )?(booking|request|appointment))\b", re.I)
_GOES = re.compile(r"\b(continue|next|submit|proceed)\b", re.I)
_SURE = re.compile(
    r"\b(you'?re (all )?(booked|set)|(booking|appointment|reservation) (is |has been |was )?(now )?(confirmed|booked|complete)|(is|has been) (booked|confirmed)|thank(s| you) for (your )?booking)\b",
    re.I,
)
_ONCE = re.compile(r"\b(once|when|until|before|after|if) (your |the )?(booking|appointment|reservation) (is|has been)\b", re.I)
_ELSE = re.compile(r"\b(another|again|new|cancel|change|manage|view|see|print|close|calendar)\b", re.I)


def buttons_in(text: str) -> set[str]:
    """What the buttons of a page are called."""
    return {" ".join(m[1].split()).lower() for m in _BUTTON.finditer(text or "")}


def label_of(text: str, number: int) -> str:
    m = re.search(rf"\[{number} [^\]\n]*\]\s?([^\[\n]{{1,120}})", text or "")
    return " ".join(m[1].split()) if m else ""


#: A box as the page is told: [4 checkbox "I agree to the terms", required: off]
_BOX = re.compile(r'\[(\d+) (?:checkbox|switch)(?: "([^"\n]*)")?([^\]\n]*): off\]')
_AGREES = re.compile(r"\b(agree|accept|consent|terms|authori[sz]e|polic(y|ies))\b", re.I)


@dataclass(frozen=True)
class Box:
    number: int
    label: str


def is_box(text: str, number: int) -> bool:
    return any(int(m[1]) == number for m in _BOX.finditer(text or ""))


def boxes_to_agree(text: str, tried: int | None = None) -> list[Box]:
    """The boxes that must be ticked before it can be booked, and that agree to
    something: they go on the card, and the person's yes ticks them. The rest,
    such as one for a newsletter, stay as they are. ``tried``: one the model
    pressed, on a site that doesn't say which are required."""
    out = []
    for m in _BOX.finditer(text or ""):
        n, label = int(m[1]), " ".join((m[2] or "").split())
        if label and _AGREES.search(label) and ("required" in m[3] or n == tried):
            out.append(Box(n, label))
    return out[:4]


def still_open(text: str, before: set[str] | frozenset[str] = frozenset(), *, only: re.Pattern[str] | None = None) -> str:
    """The button a page still has to book or go on with. ``before``: buttons
    that were there all along, such as "Book now" at the top of every page."""
    for b in sorted(buttons_in(text) - before):
        if (_BOOKS.search(b) or (only is None and _GOES.search(b))) and not _ELSE.search(b):
            return b
    return ""


def surely_booked(text: str) -> bool:
    return bool(_SURE.search(text or "")) and not _ONCE.search(text or "") and not _NOT.search(text or "")


def looks_booked(text: str, before: set[str] | frozenset[str] = frozenset()) -> bool:
    """Does a page that was read after the press say that it worked? One that
    still has a button to book with is only a step on the way, whatever it says
    of the confirmation it will send."""
    if not _DONE.search(text or "") or _NOT.search(text or "") or still_open(text, before, only=_BOOKS):
        return False
    return surely_booked(text) or not still_open(text, before)


# "Review booking", "Continue to summary", "Check your details", and nothing longer.
_REVIEW = re.compile(
    r"(?:(?:continue|proceed|go|next|on)\s*(?:to|:|-|,)?\s*)?"
    r"(?:(?:review|preview)(?:\s+(?:your|my|the|this))?(?:\s+(?:booking|appointment|reservation))?(?:\s+(?:details|summary|information))?"
    r"|check\s+(?:(?:your|my|the|this)\s+)?(?:(?:booking|appointment|reservation)(?:\s+(?:details|summary|information))?|details|summary|information)"
    r"|(?:to\s+)?(?:(?:your|my|the)\s+)?(?:(?:booking|appointment)\s+)?summary)"
    r"\s*[\u203a\u00bb\u2192>]*",
    re.I,
)
_MEANS_IT = re.compile(
    r"\b(by (pressing|clicking|tapping|continuing|selecting|choosing|proceeding|submitting)|(when|once|if|after|as soon as) you (press|click|tap|continue|select|proceed|submit)|"
    r"(will|to) be (charged|billed|booked)|card (number|details)|credit card|\bcv[cv]\b|expiry|last step|final step)\b",
    re.I,
)


def only_reviews(label: str, text: str) -> bool:
    """A button that only leads to a summary, by the whole of its name, on a page
    that doesn't say that pressing it does more. No model is asked."""
    return bool(_REVIEW.fullmatch(" ".join((label or "").split()))) and not _MEANS_IT.search(text or "")


def says_so(note: str, text: str) -> bool:
    """Whether a note of the model's is made of words the page has. Small models
    like to add a kind one of their own ("Bring something to fill in")."""
    said = {w[:5] for w in re.findall(r"[^\W_]{4,}|\d+", note.lower())}
    there = {w[:5] for w in re.findall(r"[^\W_]{4,}|\d+", (text or "").lower())}
    return not said or len(said & there) >= 0.7 * len(said)


_ANYONE = re.compile(r"(any|no preference|anyone|whoever|first available|next available)\b", re.I)


def person(name: str) -> str:
    """Who it is with. "Any therapist" is nobody."""
    return "" if _ANYONE.match(name) else name


def says_not(text: str) -> bool:
    """Does it say, in so many words, that nothing was booked?"""
    return bool(_NOT.search(text or ""))
