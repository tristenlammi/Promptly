"""What belongs to a trip, an event or a person — every rule, in one place.

Pure functions: no database, no model. Each ``judge_*`` answers with a
:class:`Verdict` (``sure`` or not, and why in a few words) or None. **Sure**
things are shown as belonging; the rest go under "Might belong", where the
person adds them or says no. When in doubt the answer is None: missing
something is better than showing rubbish.

A trip
  email   sure   it has one of the trip's booking numbers
                 it names one of the trip's flights, on the day it flies
                 it's a booking for days inside the trip, and names the place
                 (or the airline, hotel … of one of the trip's bookings)
                 it's from someone on the trip and names the place in its
                 subject, before or during the trip
          might  a booking for the trip's days that doesn't say where
                 someone writes about the place, with a day inside the trip
                 someone writes about the place in the subject, before the trip
          never  a newsletter or advert, unless it carries a booking number
                 or its subject confirms a booking; anything whose days are
                 all outside the trip
  event   sure   during the trip, and its place or title names the trip's
                 place, title or one of its bookings
          might  during the trip with someone who's on it (not repeating)
                 names the place, in the months before the trip
  task    sure   its title, tag or list names the place or the trip, or it
                 has a booking number — and its day isn't after the trip
  note    sure   its title names the trip or place; or it has a booking number
          might  its text names the place and a day inside the trip
  file    sure   attached to the trip; its name or text has a booking number;
                 its name (or its folder's) names the trip or the place
          might  its text names the place and a day inside the trip
  place   sure   saved in Maps close to a destination, or on a list named after it
  photos  sure   your own, taken on the trip's days (near the trip, when the
                 photo knows where it was)
  money   sure   tagged with the trip, or paid to one of its bookings for
                 exactly what that booking cost
          might  paid to one of its bookings, another amount

**Two trips to one place.** Days decide. Something with no day counts for
the first trip there that ends after it was written, never for both.

**Names.** A trip is known by its destinations and by what's left of its
title without everyday words ("Bali trip" → "bali"; "Family holiday" →
nothing). Places that are also ordinary words (Nice, Reading, Split …) only
count next to their country.

An event
  sure   the email it came from; its invitation; something that has its
         title (two real words or more) or its venue, and its day; a task,
         note or file named after it, close to it
  might  its title without its day, from someone, shortly before it;
         a one-word title ("Dentist") only together with its day

A person
  sure   by their address or account, never by name alone: emails from or
         to them, events they're at, trips they're on, what you've shared;
         a task, note, file or payment that has their **full** name
  might  a task or note with their first name, when nobody else you know
         has it and it isn't also an ordinary word (Will, May, Mark …)
"""
from __future__ import annotations

import math
import re
import unicodedata
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any

from app.mail import bookings

#: How long before a trip or an event things about it are looked for.
BEFORE_TRIP = timedelta(days=270)
AFTER_TRIP = timedelta(days=21)
BEFORE_EVENT = timedelta(days=60)
AFTER_EVENT = timedelta(days=7)
#: A saved place this close to a destination belongs to the trip.
NEAR_KM = 40.0
#: How far from a destination a trip photo may have been taken (day trips).
PHOTO_KM = 150.0
LOOK_AT = 20_000


@dataclass(frozen=True)
class Verdict:
    sure: bool
    why: str


def sure(why: str) -> Verdict:
    return Verdict(True, why)


def might(why: str) -> Verdict:
    return Verdict(False, why)


# ------------------------------------------------------------------ words

# Words that say nothing about *which* trip or event it is.
_EVERYDAY = frozenset(
    "a an and at away back by day days dinner drinks event family for friends from fun get getaway girls "
    "go going holiday holidays honeymoon in lunch breakfast brunch coffee meeting meet call catchup catch up my "
    "next of on our out party plan planning road session the time to tour trip trips travel vacation "
    "visit visiting weekend week with work year years appointment birthday booking break adventure "
    "spring summer autumn winter easter christmas xmas school term long short quick first last "
    "monday tuesday wednesday thursday friday saturday sunday january february march april may june july "
    "august september october november december jan feb mar apr jun jul aug sep sept oct nov dec "
    "i we us me you your his her their s t re".split()
)
# Destinations that are also ordinary English words (or first names).
_WORDY_PLACES = frozenset(
    "nice reading bath split orange mobile cork hull deal battle sandwich rugby tours brest male bend eden "
    "victoria chelsea charlotte lourdes austin jackson bar hope home beach island lake river city park village".split()
)
# First names that are also ordinary words.
_WORDY_NAMES = frozenset(
    "will may mark grace joy hope faith rose june april august art bill chase chip dawn drew frank gene grant guy "
    "hunter iris ivy jade lance miles olive pat penny pearl ray rich rocky ruby sandy skip sky star summer sue "
    "violet ward wade dean earl duke king mum dad mom nan pop".split()
)

_NOT_WORD = re.compile(r"[^\w]+", re.UNICODE)


def norm(s: str | None) -> str:
    """Lower case, no accents, single spaces, no punctuation."""
    s = unicodedata.normalize("NFKD", s or "")
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    return " ".join(_NOT_WORD.sub(" ", s.replace("_", " ")).split())


def has(phrase: str, text: str) -> bool:
    """Is the (normalised) ``phrase`` in the (normalised) ``text``, as whole words?"""
    return bool(phrase) and f" {phrase} " in f" {text} "


def meaning(title: str | None) -> list[str]:
    """The words of a title that say which one it is."""
    return [w for w in norm(title).split() if w not in _EVERYDAY and not w.isdigit() and len(w) > 1]


def core(title: str | None) -> str:
    """The title without everyday words at its ends ("The Bali trip 2027" → "bali")."""
    words = norm(title).split()
    dull = lambda w: w in _EVERYDAY or w.isdigit() or len(w) < 2  # noqa: E731
    while words and dull(words[0]):
        words.pop(0)
    while words and dull(words[-1]):
        words.pop()
    return " ".join(words)


def km(a_lat: float, a_lon: float, b_lat: float, b_lon: float) -> float:
    p1, p2 = math.radians(a_lat), math.radians(b_lat)
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(b_lon - a_lon) / 2) ** 2
    return 6371 * 2 * math.asin(min(1.0, math.sqrt(h)))


# ------------------------------------------------------------------- days

_MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()
_M = bookings._MONTH  # noqa: SLF001 — the same month words, so both read dates alike
# "12–19 March 2027", "12 to 19 Mar"
_SPAN_DM = re.compile(rf"(?<!\d)(\d{{1,2}})(?:st|nd|rd|th)?\s*(?:-|–|—|to|until)\s*(\d{{1,2}})(?:st|nd|rd|th)?\s+(?:of\s+)?({_M})\b\.?(?:,?\s+(20\d{{2}}))?", re.IGNORECASE)
# "March 12–19, 2027"
_SPAN_MD = re.compile(rf"\b({_M})\.?\s+(\d{{1,2}})(?:st|nd|rd|th)?\s*(?:-|–|—|to|until)\s*(\d{{1,2}})(?:st|nd|rd|th)?(?!\d)(?:,?\s+(20\d{{2}}))?", re.IGNORECASE)
_QUOTED = re.compile(r"(?:^|\n)(?:>|On [^\n]{5,120}wrote:|-{2,}\s*Original Message)", re.IGNORECASE)


def day_text(d: date, *, year: bool = False) -> str:
    return f"{d.day} {_MONTHS[d.month - 1]}" + (f" {d.year}" if year else "")


def span_text(a: date, b: date | None = None) -> str:
    """"12–19 Mar", "28 Mar – 2 Apr", "12 Mar"."""
    if b is None or b == a:
        return day_text(a)
    if (a.year, a.month) == (b.year, b.month):
        return f"{a.day}–{b.day} {_MONTHS[a.month - 1]}"
    return f"{day_text(a)} – {day_text(b)}"


def _day(day: str, month: str, year: str | None, sent: date) -> date | None:
    m = bookings._DATE.match(f"{day} {month}" + (f" {year}" if year else ""))  # noqa: SLF001
    return bookings._resolve(m, sent) if m else None  # noqa: SLF001


def own_words(body: str | None) -> str:
    """What this email itself says, without the earlier one quoted under it."""
    body = (body or "")[:LOOK_AT]
    m = _QUOTED.search(body)
    return body[: m.start()] if m and m.start() > 40 else body


def days_in(text: str, written: date) -> list[tuple[date, date]]:
    """The days a text names, as (first, last). A date without a year is the
    next one after it was written; one we can't be certain of isn't there."""
    out: list[tuple[date, date]] = []
    taken: list[tuple[int, int]] = []
    for rx in (_SPAN_DM, _SPAN_MD):
        for m in rx.finditer(text):
            d1, d2, mon, year = (m[1], m[2], m[3], m[4]) if rx is _SPAN_DM else (m[2], m[3], m[1], m[4])
            a, b = _day(d1, mon, year, written), _day(d2, mon, year, written)
            if a and b and a <= b:
                out.append((a, b))
                taken.append(m.span())
    for m in bookings._DATE.finditer(text):  # noqa: SLF001
        if any(s <= m.start() < e for s, e in taken):
            continue
        d = bookings._resolve(m, written)  # noqa: SLF001
        if d is not None:
            out.append((d, d))
        if len(out) > 60:
            break
    return out


# ------------------------------------------------------------------- mail


@dataclass(frozen=True)
class Mail:
    """What the rules look at of one email."""

    subject: str
    body: str
    from_name: str
    from_addr: str
    to: tuple[str, ...]
    sent: date
    bulk: bool = False  # it can be unsubscribed from: a newsletter, an advert, a shop


# Words that say "this is booked", not "book now".
_BOOKED = re.compile(
    r"\b(?:(?:booking|reservation|order|appointment|ticket|flight|trip|stay)s?\s+(?:is\s+|are\s+|has been\s+)?(?:confirm\w*|reference|number|details|receipt|summary)"
    r"|confirmation\s+(?:number|code|of)|confirmed\s+(?:booking|reservation|stay)|booking\s+ref|your\s+(?:reservation|itinerary|e-?tickets?|tickets|boarding\s+pass)"
    r"|(?:is|are)\s+confirmed|e-?ticket|boarding\s+pass|itinerary)\b",
    re.IGNORECASE,
)


@dataclass
class Spot:
    """A destination."""

    name: str
    country: str = ""
    lat: float | None = None
    lon: float | None = None


@dataclass
class Flight:
    number: str  # "qf43"
    label: str  # "QF43"
    day: date | None


@dataclass
class Booked:
    """One of the trip's bookings, as the rules need it."""

    title: str
    provider: str = ""
    address: str = ""
    cost_minor: int | None = None
    currency: str = ""


@dataclass
class TripFacts:
    title: str
    start: date | None
    end: date | None
    spots: list[Spot] = field(default_factory=list)
    refs: list[str] = field(default_factory=list)  # booking numbers as written
    flights: list[Flight] = field(default_factory=list)
    booked: list[Booked] = field(default_factory=list)
    people: dict[str, str] = field(default_factory=dict)  # travellers' addresses → name
    user_ids: dict[str, str] = field(default_factory=dict)  # travellers' accounts → name
    # The days of the viewer's other trips to one of the same places.
    others: list[tuple[date, date]] = field(default_factory=list)

    # -- names
    names: list[tuple[str, str]] = field(init=False)  # (normalised, as people write it)
    wordy: list[tuple[str, str]] = field(init=False)  # only next to their country

    def __post_init__(self) -> None:
        self.names, self.wordy = trip_names(self.title, self.spots)

    @property
    def dated(self) -> bool:
        return self.start is not None

    def inside(self, a: date, b: date | None = None, slack: int = 0) -> bool:
        """Do these days fall within the trip?"""
        if self.start is None or self.end is None:
            return False
        s = timedelta(days=slack)
        return self.start - s <= a and (b or a) <= self.end + s

    def touches(self, a: date, b: date) -> bool:
        return self.start is not None and self.end is not None and a <= self.end and b >= self.start

    def owns(self, written: date) -> bool:
        """Something written on this day without days of its own: is it about
        this trip? (The first trip there that ends after it was written.)"""
        if self.start is None or self.end is None:
            return not any(e >= written for _s, e in self.others)
        if not (self.start - BEFORE_TRIP <= written <= self.end + AFTER_TRIP):
            return False
        earlier = [(s, e) for s, e in self.others if s < self.start]
        if any(e >= written for _s, e in earlier):
            return False
        # Written after this one ended: a later trip there takes it.
        return written <= self.end or not any(s > self.start for s, _e in self.others)

    def called(self, text: str) -> str | None:
        """The name of this trip the (normalised) text uses, as people write it."""
        for n, shown in self.names:
            if has(n, text):
                return shown
        for n, shown in self.wordy:
            if has(n, text):
                return shown
        return None

    def ref_in(self, raw: str) -> str | None:
        return find_ref(self.refs, raw)

    def booked_with(self, text: str) -> Booked | None:
        """One of the trip's bookings the text names, by its company or its name."""
        for b in self.booked:
            for n in (norm(b.provider), core(b.title)):
                if len(n) >= 4 and n not in _EVERYDAY and has(n, text):
                    return b
        return None


def trip_names(title: str, spots: Iterable[Spot]) -> tuple[list[tuple[str, str]], list[tuple[str, str]]]:
    names: list[tuple[str, str]] = []
    wordy: list[tuple[str, str]] = []
    for s in spots:
        n = norm(s.name)
        if len(n) < 3:
            continue
        if n in _WORDY_PLACES:
            if s.country:
                wordy.append((f"{n} {norm(s.country)}", s.name))
            continue
        names.append((n, s.name))
    c = core(title)
    if len(c) >= 4 and c not in _WORDY_PLACES and meaning(c) and c not in [n for n, _ in names]:
        names.append((c, _as_written(title, c)))
    return names, wordy


def _as_written(title: str, wanted: str) -> str:
    """The part of ``title`` that ``wanted`` is, with its capitals."""
    words = title.split()
    for i in range(len(words)):
        for j in range(len(words), i, -1):
            if norm(" ".join(words[i:j])) == wanted:
                return " ".join(words[i:j]).strip(" ,.:;-–!")
    return wanted.title()


_REF_OK = re.compile(r"^(?=.{5,24}$)[A-Za-z0-9][A-Za-z0-9\-/]*$")


def usable_refs(refs: Iterable[str | None]) -> list[str]:
    """Booking numbers worth looking for: five characters or more, and either
    with a digit in it or all capitals ("QWERTY", not "Marriott")."""
    out: list[str] = []
    for r in refs:
        for part in re.split(r"[\s,;]+", (r or "").strip()):
            if _REF_OK.match(part) and (any(c.isdigit() for c in part) or part.isupper()) and not _all_year(part) and part not in out:
                out.append(part)
    return out[:40]


def _all_year(s: str) -> bool:
    """A bare date or year isn't a booking number."""
    return bool(re.fullmatch(r"(?:19|20)\d{2}(?:[-/]\d{1,2}){0,2}", s))


def find_ref(refs: Iterable[str], raw: str) -> str | None:
    for r in refs:
        # Letters only: capitals must match, or "FAMILY" would be found in every email.
        flags = re.IGNORECASE if any(c.isdigit() for c in r) else 0
        if re.search(rf"(?<![A-Za-z0-9]){re.escape(r)}(?![A-Za-z0-9])", raw or "", flags):
            return r
    return None


def _stay(body: str, sent: date) -> tuple[date, date] | None:
    a = bookings._date_after(bookings._CHECK_IN, body, sent)  # noqa: SLF001
    b = bookings._date_after(bookings._CHECK_OUT, body, sent) if a else None  # noqa: SLF001
    return (a, b) if a and b and 0 < (b - a).days <= bookings.MAX_NIGHTS else None


def judge_trip_mail(t: TripFacts, m: Mail) -> Verdict | None:
    body = own_words(m.body)
    raw = f"{m.subject}\n{m.body[:LOOK_AT]}"
    ref = t.ref_in(raw)
    if ref:
        return sure(f"Has booking number {ref}")
    text = norm(f"{m.subject} {body}")
    subject = norm(m.subject)
    days = days_in(f"{m.subject}\n{body}", m.sent)
    for f in t.flights:
        if not re.search(rf"\b{f.number[:2]}\s?{f.number[2:]}\b", f"{m.subject}\n{body}", re.IGNORECASE):
            continue
        if f.day and any(a <= f.day <= b for a, b in days):
            return sure(f"Flight {f.label} on {day_text(f.day)}")
        if not days and not m.bulk and t.owns(m.sent):
            return might(f"Names flight {f.label}")
    booked = bool(_BOOKED.search(m.subject) or (not m.bulk and _BOOKED.search(body)))
    if m.bulk and not booked:
        return None  # a newsletter that names the place is still a newsletter
    named = t.called(text)
    known = t.booked_with(text)
    within = [(a, b) for a, b in days if t.inside(a, b, slack=1)]
    if booked and t.dated:
        stay = _stay(body, m.sent)
        if stay is not None and not t.inside(*stay, slack=1):
            return None  # another stay
        span = stay or (max(within, key=lambda s: s[1] - s[0]) if within else None)
        if span:
            if named or known:
                return sure(f"Booked for {span_text(*span)}")
            if stay:
                return might(f"Booked for {span_text(*span)}, the same days")
            return None
        if days:
            return None
    if m.bulk or not (named or known):
        return None
    who = t.people.get(m.from_addr.lower()) or next((t.people[a] for a in m.to if a in t.people), None)
    if days and t.dated:
        if not within:
            return None  # every day it names is before or after the trip
        return sure(f"About {named or known.title}, with {who}") if who and named and t.called(subject) else might(f"Mentions {named or known.title} and {span_text(*within[0])}")
    if named and t.called(subject) and t.owns(m.sent):
        return sure(f"About {named}, with {who}") if who else might(f"About {named}")
    return None


# ------------------------------------------------------------------ trips


@dataclass(frozen=True)
class Event:
    title: str
    location: str
    first: date
    last: date
    repeats: bool = False
    people: frozenset[str] = frozenset()  # accounts at it, the organiser included


def judge_trip_event(t: TripFacts, e: Event) -> Verdict | None:
    title, where = norm(e.title), norm(e.location)
    if t.touches(e.first, e.last):
        name = t.called(where)
        if name:
            return sure(f"In {name}, during the trip")
        for b in t.booked:
            if b.address and _same_address(b.address, e.location):
                return sure(f"At {b.title or b.provider}")
        name = t.called(title)
        if name:
            return sure(f"{name}, during the trip")
        known = t.booked_with(title)
        if known and not e.repeats:
            return sure(f"One of the bookings: {known.title or known.provider}")
        if not e.repeats:
            with_ = next((n for uid, n in t.user_ids.items() if uid in e.people), None)
            if with_:
                return might(f"During the trip, with {with_}")
        return None
    if t.start and e.last < t.start and e.first >= t.start - BEFORE_TRIP / 2 and not e.repeats:
        name = t.called(title)
        if name and t.owns(e.last):
            return might(f"Names {name}, before you go")
    return None


def _same_address(a: str, b: str) -> bool:
    na, nb = norm(a), norm(b)
    if not na or not nb:
        return False
    if len(na) >= 10 and len(nb) >= 10 and (has(na, nb) or has(nb, na)):
        return True
    sa = re.match(r"^(?:.*? )?(\d+[a-z]?) (\w+) (\w+)", na)
    return bool(sa) and has(f"{sa[1]} {sa[2]} {sa[3]}", nb)


def judge_trip_task(t: TripFacts, title: str, notes: str, tags: Iterable[str], list_name: str, due: date | None, made: date) -> Verdict | None:
    ref = t.ref_in(f"{title}\n{notes}")
    if ref:
        return sure(f"Has booking number {ref}")
    name = t.called(norm(title)) or next((n for x in tags if (n := t.called(norm(x)))), None)
    why = f"Names {name}" if name else ""
    if not name and (name := t.called(norm(list_name))):
        why = f"On your {list_name.strip()} list"
    if not name:
        return None
    if due is not None and t.end is not None and t.start is not None:
        if due > t.end + AFTER_TRIP or due < t.start - BEFORE_TRIP or not t.owns(due):
            return None
        return sure(why)
    return sure(why) if t.owns(made) else None


def judge_trip_text(t: TripFacts, title: str, text: str, written: date, *, folder: bool = False) -> Verdict | None:
    """A note, a file (its name and its text) or a folder."""
    ref = t.ref_in(f"{title}\n{text}")
    if ref:
        return sure(f"Has booking number {ref}")
    name = t.called(norm(title))
    if name:
        days = days_in(re.sub(r"[_.\-]+", " ", title), written)
        years = {int(y) for y in re.findall(r"(?<!\d)(20\d{2})(?!\d)", title)}
        if t.start and t.end:
            if days:
                return sure(f"Named {name}, {span_text(*days[0])}") if any(t.touches(a, b) for a, b in days) else None
            if years:
                if not years & {t.start.year, t.end.year}:
                    return None
                # Two trips there in one year: the day it was made decides.
                if any(s.year in years for s, _e in t.others) and not t.owns(written):
                    return None
                return sure(f"Named {name} {min(years)}")
        return sure(f"Named {name}") if t.owns(written) else None
    if folder or not text or not t.dated:
        return None
    name = t.called(norm(text[:LOOK_AT]))
    if name:
        within = [(a, b) for a, b in days_in(text[:LOOK_AT], written) if t.inside(a, b)]
        if within:
            return might(f"Mentions {name} and {span_text(*within[0])}")
    return None


def judge_trip_place(t: TripFacts, name: str, address: str, list_name: str, lat: float, lon: float) -> Verdict | None:
    called = t.called(norm(list_name))
    if called:
        return sure(f"On your {list_name.strip()} list")
    for s in t.spots:
        if s.lat is not None and s.lon is not None:
            away = km(s.lat, s.lon, lat, lon)
            if away <= NEAR_KM:
                return sure(f"Saved in Maps, in {s.name}" if away < 5 else f"Saved in Maps, {round(away)} km from {s.name}")
        elif t.called(norm(f"{address} {name}")):
            return sure(f"Saved in Maps, in {s.name}")
    return None


def judge_trip_payment(t: TripFacts, payee: str, description: str, cents: int, currency: str, day: date) -> Verdict | None:
    """A purchase in your Budget that isn't tagged with a trip yet."""
    if cents >= 0 or t.start is None or t.end is None or not (t.start - BEFORE_TRIP <= day <= t.end + AFTER_TRIP):
        return None
    text = norm(f"{payee} {description}")
    for b in t.booked:
        n = norm(b.provider)
        if len(n) < 3 or n in _EVERYDAY or not has(n, text):
            continue
        if b.cost_minor and b.cost_minor == -cents and b.currency == currency:
            return sure(f"What {b.provider} cost")
        return might(f"Paid to {b.provider}")
    return None


# ----------------------------------------------------------------- events


@dataclass
class EventFacts:
    title: str
    location: str
    first: date
    last: date
    repeats: bool = False
    guests: dict[str, str] = field(default_factory=dict)  # addresses of people at it → name

    words: list[str] = field(init=False)
    name: str = field(init=False)
    venue: str = field(init=False)

    def __post_init__(self) -> None:
        self.words = meaning(self.title)
        self.name = core(self.title)
        first = (self.location or "").split(",")[0]
        v = norm(first)
        # "12 Smith Street" or "Luna Park" says where; "Home" or "Zoom" doesn't.
        self.venue = v if len(v) >= 8 and " " in v else ""

    @property
    def strong(self) -> bool:
        """Two real words or more: the title alone says which event it is."""
        return len(self.words) >= 2

    def titled(self, text: str) -> bool:
        return bool(self.name) and has(self.name, text)

    def on(self, days: Iterable[tuple[date, date]]) -> bool:
        return any(a <= self.last and b >= self.first and (b - a).days <= max(7, (self.last - self.first).days + 2) for a, b in days)

    def close(self, d: date) -> bool:
        before = timedelta(days=14) if self.repeats else BEFORE_EVENT
        return self.first - before <= d <= self.last + AFTER_EVENT


def judge_event_mail(e: EventFacts, m: Mail) -> Verdict | None:
    if m.sent < e.first - timedelta(days=365) or m.sent > e.last + timedelta(days=30):
        return None
    body = own_words(m.body)
    subject, text = norm(m.subject), norm(f"{m.subject} {body}")
    booked = bool(_BOOKED.search(m.subject) or (not m.bulk and _BOOKED.search(body)))
    if m.bulk and not booked:
        return None
    days = days_in(f"{m.subject}\n{body}", m.sent)
    on = e.on(days)
    who = e.guests.get(m.from_addr.lower()) or next((e.guests[a] for a in m.to if a in e.guests), None)
    if on:
        if (e.strong and e.titled(text)) or has(e.venue, text):
            return sure(f"{'Booked for' if booked else 'About'} {span_text(e.first, e.last)}")
        if e.titled(text) and (booked or e.titled(subject)):
            return sure(f"Booked for {span_text(e.first, e.last)}") if booked and e.titled(subject) else might(f"Mentions {_as_written(e.title, e.name)} and {day_text(e.first)}")
        return None
    if days and all(d >= m.sent for d, _ in days):
        return None  # about another day
    if e.strong and e.titled(subject) and e.close(m.sent) and not m.bulk:
        return sure(f"Same title, with {who}") if who else might("Has the same title")
    return None


def judge_event_text(e: EventFacts, title: str, day: date | None, written: date) -> Verdict | None:
    """A task, note or file, by its name. ``day`` is its own (a task's)."""
    if not e.titled(norm(title)):
        return None
    if e.strong:
        if day is not None:
            return sure("Named after it") if e.close(day) else None
        named_days = days_in(re.sub(r"[_.\-]+", " ", title), written)
        if named_days:
            return sure("Named after it") if e.on(named_days) else None
        return sure("Named after it") if e.close(written) else None
    if day is not None and abs((day - e.first).days) <= 2:
        return might(f"Same word, due {day_text(day)}")
    return None


def as_event(e: EventFacts, people: Iterable[str] = ()) -> Event:
    return Event(title=e.title, location=e.location, first=e.first, last=e.last, repeats=e.repeats, people=frozenset(people))


# ----------------------------------------------------------------- people


@dataclass
class PersonFacts:
    name: str
    emails: list[str] = field(default_factory=list)
    user_id: str | None = None
    # Everyone else the viewer knows, by first name (to see whether it's shared).
    first_names: dict[str, int] = field(default_factory=dict)

    full: str = field(init=False)
    first: str = field(init=False)

    def __post_init__(self) -> None:
        words = norm(self.name).split()
        self.full = " ".join(words) if len(words) >= 2 and "@" not in self.name else ""
        f = words[0] if words else ""
        self.first = f if len(f) >= 3 and f not in _WORDY_NAMES and f not in _EVERYDAY and self.first_names.get(f, 0) <= 1 else ""


def judge_person_text(p: PersonFacts, title: str) -> Verdict | None:
    text = norm(title)
    if p.full and has(p.full, text):
        return sure(f"Names {p.name}")
    if p.first and has(p.first, text):
        return might(f"Names {p.name.split()[0]}")
    return None


__all__ = [
    "Booked", "Event", "EventFacts", "Flight", "Mail", "PersonFacts", "Spot", "TripFacts", "Verdict", "as_event", "core", "day_text",
    "days_in", "find_ref", "has", "judge_event_mail", "judge_event_text", "judge_person_text", "judge_trip_event", "judge_trip_mail",
    "judge_trip_payment", "judge_trip_place", "judge_trip_task", "judge_trip_text", "km", "meaning", "might", "norm", "own_words",
    "span_text", "sure", "usable_refs",
]
