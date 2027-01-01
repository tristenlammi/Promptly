""" "Read me my day" (Talk phase 2, WP-T12).

The brief at the top of Today (``day.py``), read out: the same facts in the
same words, whoever put them (``by``), so what it says is what Today shows.
Reading it aloud never asks a model. A greeting before it, the weather in one
plain line when the brief had no reason to bring it up, and "That's it.", or
"The rest is on Today." when the brief had no room for everything.

Which parts it reads is yours to choose (Account -> Voice, ``users.settings
.briefing_sections``); each line of the brief belongs to one of
:data:`SECTIONS`. In the car the mail is left out.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

SECTIONS = ("weather", "sleep", "events", "tasks", "bills", "birthdays", "mail")
END = "That's it."
MORE = "The rest is on Today."
# Asked for in any Talk conversation (the fast path, no model).
PHRASES = (
    "read me my day", "read my day", "brief me", "morning briefing", "my morning briefing", "give me my briefing",
    "read me my briefing", "whats my day", "what's my day",
)


def asked(words: str) -> bool:
    plain = " ".join("".join(ch for ch in words.lower() if ch.isalnum() or ch in " '").split())
    plain = plain.removeprefix("hey promptly ").removeprefix("promptly ").removeprefix("please ").removesuffix(" please")
    return plain in PHRASES or plain.replace("'", "") in PHRASES


def chosen(user: User) -> tuple[str, ...]:
    raw = (user.settings or {}).get("briefing_sections")
    if not isinstance(raw, list):
        return SECTIONS
    return tuple(s for s in SECTIONS if s in raw)


async def build(db: AsyncSession, user: User, *, car: bool = False, now: datetime | None = None) -> dict[str, Any]:
    """``{"script", "sections": [{key, text}]}`` for this person, now."""
    from . import core, day, hub, weather

    now = (now or datetime.now(timezone.utc)).astimezone(core.zone_of(user))
    want = set(chosen(user))
    if car:
        want.discard("mail")
    out = await core.build(db, user, now, photos=False)
    try:
        await hub.extend(db, user, out)
    except Exception:  # noqa: BLE001 - what core made still makes a briefing
        await core.trouble(db, user, out, "hub")
    got = None
    try:
        got = await day.for_today(db, user, out, may_ask=False, button=False, asked=True, leave_out=set(SECTIONS) - want)
    except Exception:  # noqa: BLE001
        await core.trouble(db, user, out, "brief")
    parts = [(x["section"], "".join(t for t, _ in x["parts"])) for x in (got or {}).get("lines") or []]
    if "weather" in want and not any(k == "weather" for k, _ in parts):
        try:
            line = await weather.line(db, user, now)
        except Exception:  # noqa: BLE001
            await core.trouble(db, user, out, "weather")
            line = None
        if line:
            parts.insert(0, ("weather", line))
    gaps = (got or {}).get("gaps") or []
    if gaps:
        parts.append(("gaps", f"I couldn't read {' or '.join(gaps)} just now."))
    if not parts and got is None and "brief" in out["failed"]:
        parts.append(("gaps", "I couldn't read your day just now."))
    greeting = core.greeting(now, user)
    script = " ".join([f"{greeting}.", *(t for _, t in parts), MORE if (got or {}).get("more") else END]) if parts else f"{greeting}. There's nothing to tell you about today. {END}"
    return {"script": script, "sections": [{"key": k, "text": t} for k, t in parts], "greeting": greeting}
