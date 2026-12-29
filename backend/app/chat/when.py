"""Days and times the way people (and models) say them, in the person's own
time zone: "thursday 3pm", "tomorrow", "14 Jan", "next week", "15:00".

Chat tools take these beside plain ISO dates, so a model doesn't have to
count days itself (small ones get it wrong), and every tool answers with the
weekday and date it understood. Nothing is guessed: what isn't a day or a
time here is an error that says what to write.

"Thursday" is the coming one; said on a Thursday it is next week's (today is
"today"). "Next Thursday" is the one in next week, Monday to Sunday.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

_DAYS = {"mon": 0, "tue": 1, "wed": 2, "thu": 3, "fri": 4, "sat": 5, "sun": 6}
_MONTHS = {m: i + 1 for i, m in enumerate(("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"))}
_DAY = r"(mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?"
_MONTH = r"(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*"
_NUM = {"a": 1, "an": 1, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "ten": 10}


class NotADay(ValueError):
    """Not a day or time this knows."""

    def __init__(self, raw: str) -> None:
        super().__init__(f"“{raw}” isn't a day or time I can read. Write YYYY-MM-DD or YYYY-MM-DDTHH:MM.")


@dataclass
class When:
    day: date | None = None
    at: time | None = None

    def iso(self) -> str:
        if self.day is None:
            return self.at.strftime("%H:%M") if self.at else ""
        return f"{self.day.isoformat()}T{self.at:%H:%M}" if self.at else self.day.isoformat()


def _time(text: str) -> tuple[time | None, str]:
    """A time in ``text``, and the text without it."""
    for rx, kind in (
        (r"\bhalf past (\d{1,2}) ?(am|pm)?\b", "half"),
        (r"\b(?:at )?(\d{1,2})[:.](\d{2}) ?(am|pm)?\b", "clock"),
        (r"\b(?:at )?(\d{1,2}) ?(am|pm)\b", "hour"),
        (r"\b(?:at )?(noon|midday|midnight)\b", "word"),
    ):
        m = re.search(rx, text)
        if not m:
            continue
        rest = (text[: m.start()] + " " + text[m.end():]).strip()
        if kind == "word":
            return time(0 if m[1] == "midnight" else 12), rest
        h, mins = int(m[1]), int(m[2]) if kind == "clock" else 30 if kind == "half" else 0
        half = m[2] if kind in ("hour", "half") else m[3]
        if half and not 1 <= h <= 12:
            return None, text
        if half:
            h = h % 12 + (12 if half == "pm" else 0)
        if h > 23 or mins > 59:
            return None, text
        return time(h, mins), rest
    return None, text


def _day(text: str, today: date, *, month_first: bool) -> date | None:
    t = re.sub(r"\b(on|the|of|for|this coming|coming)\b", " ", text)
    t = re.sub(r"\s+", " ", t).strip(" ,.")
    if not t:
        return None
    if t in ("today", "tonight", "this morning", "this afternoon", "this evening", "now"):
        return today
    if t in ("tomorrow", "tomorrow morning", "tomorrow afternoon", "tomorrow evening", "tomorrow night", "tmrw"):
        return today + timedelta(days=1)
    if t in ("yesterday", "last night"):
        return today - timedelta(days=1)
    if t in ("day after tomorrow",):
        return today + timedelta(days=2)
    if t in ("next week",):
        return today + timedelta(days=7)
    if t in ("weekend", "this weekend"):
        return today + timedelta(days=(5 - today.weekday()) % 7)
    if m := re.fullmatch(r"in (\w+) (day|week|month)s?|(\w+) (day|week)s? from now", t):
        raw, unit = (m[1], m[2]) if m[1] else (m[3], m[4])
        n = int(raw) if raw.isdigit() else _NUM.get(raw)
        if n is None or n > 1000:
            return None
        if unit == "month":
            y, mo = divmod(today.month - 1 + n, 12)
            for d in range(today.day, 27, -1):
                try:
                    return date(today.year + y, mo + 1, d)
                except ValueError:
                    continue
            return date(today.year + y, mo + 1, min(today.day, 28))
        return today + timedelta(days=n * (7 if unit == "week" else 1))
    if m := re.fullmatch(rf"(?:(this|next|last) )?{_DAY}(?: (next week|week))?(?: (?:morning|afternoon|evening|night))?", t):
        wd = _DAYS[m[2][:3]]
        monday = today - timedelta(days=today.weekday())
        if m[1] == "next" or m[3] == "next week":
            return monday + timedelta(days=7 + wd)
        if m[1] == "last":
            return today - timedelta(days=(today.weekday() - wd) % 7 or 7)
        ahead = (wd - today.weekday()) % 7 or (0 if m[1] == "this" else 7)
        return today + timedelta(days=ahead + (7 if m[3] == "week" else 0))
    # "Thu 14 Jan 2027": the weekday is only decoration.
    t = re.sub(rf"^{_DAY},? (?=\d|[a-z]{{3}})", "", t)
    year = None
    if m := re.search(r"\b(20\d\d)$", t):
        year, t = int(m[1]), t[: m.start()].strip(" ,")
    d = mo = None
    if m := re.fullmatch(rf"(\d{{1,2}})(?:st|nd|rd|th)? {_MONTH}", t):
        d, mo = int(m[1]), _MONTHS[m[2]]
    elif m := re.fullmatch(rf"{_MONTH} (\d{{1,2}})(?:st|nd|rd|th)?", t):
        d, mo = int(m[2]), _MONTHS[m[1]]
    elif m := re.fullmatch(r"(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?", t):
        a, b = int(m[1]), int(m[2])
        d, mo = (b, a) if month_first else (a, b)
        if m[3]:
            year = int(m[3]) + (2000 if len(m[3]) == 2 else 0)
    elif m := re.fullmatch(r"(\d{1,2})(?:st|nd|rd|th)", t):
        d = int(m[1])
        for step in range(3):
            y, mo0 = divmod(today.month - 1 + step, 12)
            try:
                got = date(today.year + y, mo0 + 1, d)
            except ValueError:
                continue
            if got >= today:
                return got
        return None
    if d is None or mo is None:
        return None
    try:
        got = date(year or today.year, mo, d)
        # "14 January", said in December, is the coming one.
        return got if year or got >= today - timedelta(days=60) else date(today.year + 1, mo, d)
    except ValueError:
        return None


def parse(raw: object, tz: ZoneInfo, *, now: datetime | None = None, month_first: bool = False) -> When:
    """What ``raw`` says: a day, a time, or both. Raises :class:`NotADay`."""
    text = " ".join(str(raw or "").split())
    if not text:
        raise NotADay("")
    try:
        if re.match(r"^\d{4}-\d{2}-\d{2}$", text):
            return When(day=date.fromisoformat(text))
        if re.match(r"^\d{4}-\d{2}-\d{2}(?:T| \d{2}:)", text):
            dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
            if dt.tzinfo is not None:
                dt = dt.astimezone(tz)
            return When(day=dt.date(), at=dt.time().replace(tzinfo=None, second=0, microsecond=0))
    except ValueError as e:
        raise NotADay(text) from e
    today = (now or datetime.now(tz)).astimezone(tz).date()
    low = text.lower().replace("a.m.", "am").replace("p.m.", "pm").replace("o'clock", "").strip()
    at, rest = _time(low)
    rest = re.sub(r"\b(at|from|by)\b\s*$|^\s*(at|from|by)\b", " ", rest).strip(" ,.")
    if not rest:
        if at is None:
            raise NotADay(text)
        return When(at=at)
    # An ISO day beside a spoken time: "2027-01-14 3pm".
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", rest):
        return When(day=date.fromisoformat(rest), at=at)
    day = _day(rest, today, month_first=month_first)
    if day is None:
        raise NotADay(text)
    return When(day=day, at=at)


def month_first(user: object) -> bool:
    """Whether they write 1/14 for 14 January (going by where they are)."""
    settings = getattr(user, "settings", None) or {}
    zone, place = str(settings.get("timezone") or ""), str(settings.get("location") or "").lower()
    return zone.startswith("US/") or (
        zone.startswith("America/") and any(x in place for x in ("usa", "united states", ", us"))
    )


__all__ = ["NotADay", "When", "month_first", "parse"]
