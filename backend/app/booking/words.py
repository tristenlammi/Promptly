"""Days and times as the card says them, and as a small model understands them."""
from __future__ import annotations

import re
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo, available_timezones

from app.calendars import recur


def clock(at: datetime) -> str:
    """"3:30 pm", "3 pm"."""
    return at.strftime("%I:%M %p").lstrip("0").lower().replace(":00 ", " ")


def day(at: datetime | date) -> str:
    return f"{at:%a} {at.day} {at:%b}"


def long_day(at: datetime | date) -> str:
    return f"{at:%A} {at.day} {at:%B}"


def when(start: datetime, end: datetime | None, tz: str, mine: str) -> dict[str, str]:
    """One time in the words the card shows, on the clock of the place. ``also``
    is said when the person's own clock says something else then."""
    zone, home = recur.zone(tz), recur.zone(mine)
    s = start.astimezone(zone)
    out = {
        "start": start.astimezone(timezone.utc).isoformat(),
        "end": end.astimezone(timezone.utc).isoformat() if end else "",
        "tz": tz,
        "day": day(s),
        "long_day": long_day(s),
        "time": clock(s),
        "until": clock(end.astimezone(zone)) if end else "",
        "also": "",
    }
    h = start.astimezone(home)
    if h.utcoffset() != s.utcoffset():
        other = f"{day(h)}, " if h.date() != s.date() else ""
        place = tz.rsplit("/", 1)[-1].replace("_", " ")
        out["also"] = f"The time in {place}. {other}{clock(h)} for you."
    return out


def zone_of(raw: object, mine: str) -> str:
    """The place's time zone when the model named a real one, else the person's."""
    name = str(raw or "").strip()
    return name if name in available_timezones() else mine


def exists(at: datetime, tz: ZoneInfo) -> bool:
    """Not in the hour that is skipped when the clocks go forward."""
    return at.replace(tzinfo=tz).astimezone(timezone.utc).astimezone(tz).replace(tzinfo=None) == at.replace(tzinfo=None)


def calendar_words(now: datetime, asked: datetime) -> str:
    """What day it is and what "next week" means, so that no model has to count."""
    today = now.date()
    monday = today - timedelta(days=today.weekday())
    then = monday + timedelta(days=7)
    lines = [
        f"Now it is {long_day(now)} {now.year}, {clock(now)} ({now.tzinfo}).",
        f"This week is {day(monday)} to {day(monday + timedelta(days=6))}. Next week is {day(then)} to {day(then + timedelta(days=6))} {(then + timedelta(days=6)).year}.",
    ]
    if asked.date() != today:
        lines.append(f"They asked for this on {long_day(asked)}: read \"tomorrow\" and \"next week\" from that day.")
    return "\n".join(lines)


_PHONE = re.compile(r"[^\d+()\-. ext]", re.I)


def phone(raw: object) -> str:
    said = " ".join(str(raw or "").split())
    said = _PHONE.sub("", said).strip()[:40]
    return said if sum(c.isdigit() for c in said) >= 5 else ""


def link(raw: object) -> str:
    said = str(raw or "").strip()[:600]
    return said if re.match(r"^https?://[^\s\"'<>]+$", said, re.I) else ""


def line(raw: object, most: int) -> str:
    said = " ".join(str(raw or "").split())
    return said if len(said) <= most else said[: most - 1].rstrip() + "…"
