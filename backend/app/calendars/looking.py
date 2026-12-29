"""An event open beside the Ask panel. One somebody else made is only named by
its id and time: its title and notes are their words."""
from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.looking import Look, as_uuid, one_line, thing

_TOOLS = ("calendar_events", "calendar_change_event", "calendar_free_times")


@thing("event")
async def event(db: AsyncSession, user: User, id: str) -> Look | None:
    from app.calendars import core, recur

    # The page's id for one day of a repeating event: "<event>:<occurrence>".
    raw, _, occurrence = id.partition(":")
    ev, m, att = await core.load_event(db, as_uuid(raw), user)
    if core.busy_only(m, att):
        return None
    tz = recur.zone(core.user_tz(user))
    start = ev.start_at.astimezone(tz)
    when = f"{start:%A %Y-%m-%d}" + (" (all day)" if ev.all_day else f" {start:%H:%M} to {ev.end_at.astimezone(tz):%H:%M}")
    if ev.repeat:
        when = f"first on {when}, repeats: {recur.describe(ev.repeat)}"
    at = f"event_id {ev.id}" + (f", occurrence {one_line(occurrence, 40)}" if occurrence else "")
    if ev.created_by != user.id:
        return Look(f"an event somebody else made, {when} ({at}). Use calendar_events for that day to see what it is", tools=_TOOLS)
    lines = [f"an event of theirs, “{one_line(ev.title) or 'Untitled event'}”, {when} ({at})"]
    if ev.location:
        lines.append(f"Place: {one_line(ev.location, 300)}")
    if ev.description:
        lines.append(f"Notes: {ev.description[:3000]}")
    atts = [a for a in (await core.attendees_of(db, [ev.id])).get(ev.id, []) if a.user_id != user.id]
    if atts:
        names = await core.users_map(db, {a.user_id for a in atts})
        lines.append("Guests: " + ", ".join(f"{(names.get(str(a.user_id)) or {}).get('username', '?')} ({a.status})" for a in atts[:40]))
    return Look("\n".join(lines), tools=_TOOLS)
