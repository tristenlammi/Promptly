"""When everyone you want to be nudged about was last in touch, for the weekly
"time to catch up" notification.

It goes to the person alone, so the day of the last Rooms message counts too.
That's why it's a file of its own: ``reminders.py`` also writes the text the
assistant reads, and the assistant never learns that day.
"""
from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User


async def facts(db: AsyncSession, user: User, data: dict) -> dict:
    who = [c for c in data.get("contacts", []) if c.get("cadence_days")]
    if not who or not data.get("settings", {}).get("reconnect_digest", True):
        return {}
    from app.people.rooms_day import touched

    return {"touched": {k: t.day for k, t in (await touched(db, user, who)).items()}}
