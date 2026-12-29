"""The calendar from any chat: "what's on this weekend?", "add dinner at
Mum's Sunday 6pm and invite Sam".

* ``calendar_events`` — the person's events in a range (only ones they can
  see: their calendars, and events they're invited to).
* ``calendar_add_event`` — add an event, optionally inviting people.
* ``calendar_change_event`` — move, edit, delete, or answer an invite.
* ``calendar_free_times`` — when the user and others are all free (other
  people's calendars only ever say "not available", never what).

Everything takes the person's own words: an event is "the dentist", a guest is
"mum", a day is "thursday 3pm" in their own time zone. ``settle`` turns those
into the exact event, account and time before anyone is asked to confirm, and
two events that fit are never picked between: the error lists them.

The writes act straight away (invites send notifications), so — like
``use_item`` — they refuse on a turn that read outside content; the person
has to ask again. Event notes written by someone else count as outside
content.

Category ``calendar``: with the Tools toggle, for everyone.
"""
from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any

from app.chat.tools.base import Tool, ToolContext, ToolError, ToolResult

UTC = timezone.utc
_DAYS = {"mon": 0, "tue": 1, "wed": 2, "thu": 3, "fri": 4, "sat": 5, "sun": 6}

_REPEAT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "description": "Only for a repeating event.",
    "properties": {
        "freq": {"type": "string", "enum": ["daily", "weekly", "monthly", "yearly"]},
        "interval": {"type": "integer"},
        "weekdays": {"type": "array", "items": {"type": "string"}, "description": "['mon','wed']"},
        "monthly": {"type": "string", "enum": ["day", "weekday"], "description": "Same date, or same weekday (2nd Tuesday)."},
        "until": {"type": "string", "description": "Last date."},
        "count": {"type": "integer"},
    },
    "required": ["freq"],
}


_LABEL_SCHEMA: dict[str, Any] = {
    "type": "string",
    "description": "One of the user's own labels ('Work').",
}
# The fields that change the event itself (a label alone is the user's own).
_CHANGE_KEYS = ("title", "start", "end", "all_day", "location", "description", "add_guests", "remove_guests", "repeat", "stop_repeating")


async def _label(ctx: ToolContext, name: Any):  # noqa: ANN202
    """The user's own label called ``name`` (never anyone else's)."""
    if not isinstance(name, str) or not name.strip():
        return None
    from app.calendars import labels

    lb = await labels.by_name(ctx.db, ctx.user, name)
    if lb is None:
        have = ", ".join(x.name for x in await labels.mine(ctx.db, ctx.user)) or "none yet"
        raise ToolError(f"No label called “{name.strip()}”. Your labels: {have}.")
    return lb


def _repeat(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict) or not raw.get("freq"):
        return None
    out = dict(raw)
    days = []
    for d in raw.get("weekdays") or []:
        if isinstance(d, int):
            days.append(d)
        elif str(d)[:3].lower() in _DAYS:
            days.append(_DAYS[str(d)[:3].lower()])
    out["weekdays"] = days
    return out


async def _resolve_people(ctx: ToolContext, names: list[str]) -> list[uuid.UUID]:
    """The accounts these people are: usernames, emails, or what the person
    calls them ("mum"). See ``who.py``."""
    from app.chat.tools import who

    ids: list[uuid.UUID] = []
    for raw in names:
        n = str(raw).strip().lstrip("@")
        if not n:
            continue
        if n.lower() in {"me", "myself", ctx.user.username.lower(), (ctx.user.email or "").lower()}:
            continue
        uid = (await who.account(ctx, raw)).id
        if uid != ctx.user.id and uid not in ids:
            ids.append(uid)
    return ids


async def _usernames(ctx: ToolContext, names: Any) -> list[str]:
    """The same people by username: what a held change is saved with."""
    from sqlalchemy import select

    from app.auth.models import User

    ids = await _resolve_people(ctx, [str(x) for x in names or []])
    rows = dict((await ctx.db.execute(select(User.id, User.username).where(User.id.in_(ids)))).all()) if ids else {}
    return [rows[i] for i in ids if i in rows]


def _when_of(ctx: ToolContext, raw: Any):  # noqa: ANN202
    """A day and/or time in the person's own time zone."""
    from app.calendars import core, recur
    from app.chat import when

    try:
        return when.parse(raw, recur.zone(core.user_tz(ctx.user)), month_first=when.month_first(ctx.user))
    except when.NotADay as e:
        raise ToolError(str(e)) from e


def _date_of(ctx: ToolContext, raw: Any, default: date) -> date:
    if not raw:
        return default
    got = _when_of(ctx, raw)
    return got.day or default


# Said about any event: not what tells two of them apart.
_PLAIN_WORDS = {
    "the", "a", "an", "my", "our", "his", "her", "their", "with", "at", "on", "for", "to", "of", "in", "and", "from", "this", "that", "next",
    "appointment", "appointments", "appt", "meeting", "event", "booking", "thing", "session", "calendar", "one",
}


def _tokens(text: str) -> set[str]:
    import re

    from app.chat.tools.select import plain

    return {re.sub(r"'?s$", "", w) if len(w) > 3 else w for w in re.findall(r"[\w']+", plain(text))}


def _over(o: dict[str, Any], tz: Any) -> bool:
    if o["all_day"]:
        return date.fromisoformat(o["end"][:10]) < datetime.now(tz).date()
    return datetime.fromisoformat(o["end"].replace("Z", "+00:00")) < datetime.now(UTC)


async def find_event(ctx: ToolContext, words: str, on: Any = None) -> dict[str, Any]:
    """The one event the words mean: ``{event_id, occurrence, start, …}`` of
    its next occurrence (or the one ``on`` that day). Several, or none, is an
    error that says what to do."""
    from app.calendars import core, recur

    tz_name = core.user_tz(ctx.user)
    tz = recur.zone(tz_name)
    now = datetime.now(tz)
    said = " ".join(str(words).split())[:80]
    every = _tokens(said)
    want = every - _PLAIN_WORDS or every
    if not want:
        raise ToolError("Say which event, by its name.")

    async def between(first: datetime, last: datetime) -> list[dict]:
        a, b = first.astimezone(UTC), last.astimezone(UTC)
        return [
            o for o in await core.occurrences_out(ctx.db, ctx.user, await core.visible_events(ctx.db, ctx.user, a, b), a, b)
            if not o.get("busy_only")
        ]

    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    if on:
        day = _when_of(ctx, on).day or now.date()
        d0 = datetime.combine(day, datetime.min.time(), tz)
        spans = [(d0, d0 + timedelta(days=1))]
    else:
        # What's coming first; then what was, not long ago.
        spans = [(midnight, midnight + timedelta(days=400)), (midnight - timedelta(days=60), midnight)]
    near: list[dict] = []
    for first, last in spans:
        rows = await between(first, last)
        ids = {uuid.UUID(a["user_id"]) for o in rows for a in o["attendees"]}
        users = await core.users_map(ctx.db, ids)
        best: dict[str, dict] = {}
        rank = 9
        for o in rows:
            title = _tokens(o["title"])
            rest = title | _tokens(o["location"]) | {
                w for a in o["attendees"] for w in _tokens(users.get(a["user_id"], {}).get("username", ""))
            }
            r = 0 if o["title"].strip().lower() == said.lower() else 1 if want <= title else 2 if want <= rest else 9
            if r == 9:
                if want & title and len(near) < 6 and all(n["event_id"] != o["event_id"] for n in near):
                    near.append(o)
                continue
            if r < rank:
                best, rank = {}, r
            if r == rank:
                # A series: its next time, not this morning's that's over.
                if o["event_id"] not in best or (_over(best[o["event_id"]], tz) and not on):
                    best[o["event_id"]] = o
        if len(best) == 1:
            return next(iter(best.values()))
        if best:
            listed = "\n".join(_fmt_occ(o, tz_name, users, {}, notes=False) for o in list(best.values())[:8])
            raise ToolError(f"{len(best)} events match “{said}”. Ask the user which one, then call again with its event_id:\n{listed}")
    where = f" on {spans[0][0]:%a %d %b}" if on else ""
    if near:
        listed = "\n".join(_fmt_occ(o, tz_name, {}, {}, notes=False) for o in near[:5])
        raise ToolError(f"No event called “{said}”{where}. The nearest, if it's one of these ask first:\n{listed}")
    raise ToolError(f"No event called “{said}”{where} on their calendar. Look with calendar_events, or offer to add it.")


async def _calendar_id(ctx: ToolContext, name: str | None) -> uuid.UUID | None:
    from sqlalchemy import select

    from app.calendars.models import CalCalendar, CalMember

    if not name:
        return None
    rows = (
        await ctx.db.execute(
            select(CalCalendar).join(CalMember, CalMember.calendar_id == CalCalendar.id).where(CalMember.user_id == ctx.user.id)
        )
    ).scalars().all()
    want = name.strip().lower()
    hit = [c for c in rows if c.name.lower() == want] or [c for c in rows if want in c.name.lower()]
    if not hit:
        raise ToolError(f"No calendar called “{name}”. Calendars: " + ", ".join(c.name for c in rows))
    return hit[0].id


def _untrusted(ctx: ToolContext) -> None:
    from app.chat.tools.base import guard_write

    guard_write(ctx, "changing the calendar")


def _fmt_occ(o: dict, tz_name: str, users: dict, cal_names: dict, label_names: dict | None = None, *, notes: bool = True) -> str:
    """One line about an event. ``notes=False`` where the turn isn't marked:
    an invitation's notes are somebody else's words (R-019)."""
    from app.calendars import recur

    if o["all_day"]:
        s, e = date.fromisoformat(o["start"]), date.fromisoformat(o["end"])
        when = f"{s:%a %d %b %Y}" + (f" – {e:%a %d %b}" if e != s else "") + " (all day)"
    else:
        tz = recur.zone(tz_name)
        s = datetime.fromisoformat(o["start"].replace("Z", "+00:00")).astimezone(tz)
        e = datetime.fromisoformat(o["end"].replace("Z", "+00:00")).astimezone(tz)
        when = f"{s:%a %d %b %Y %H:%M}–{e:%H:%M}" if s.date() == e.date() else f"{s:%a %d %b %H:%M} – {e:%a %d %b %H:%M}"
    bits = [f"- {when} · {o['title']}"]
    if o["location"]:
        bits.append(f"@ {o['location']}")
    bits.append(f"[{cal_names.get(o['calendar_id'], 'invited')}]")
    if o["created_by"]:
        bits.append(f"organiser {users.get(o['created_by'], {}).get('username', '?')}")
    if o["attendees"]:
        bits.append("guests " + ", ".join(f"{users.get(a['user_id'], {}).get('username', '?')} ({a['status']})" for a in o["attendees"]))
    if o["my_status"]:
        bits.append(f"your answer: {o['my_status']}")
    if o.get("label_id") and label_names and o["label_id"] in label_names:
        bits.append(f"label {label_names[o['label_id']]}")
    if o["repeat"]:
        bits.append("repeats: " + recur.describe(o["repeat"]))
    line = " · ".join(bits) + f" · event_id {o['event_id']} occurrence {o['occurrence']}"
    if notes and o["description"]:
        line += f"\n  notes: {o['description'][:300]}"
    return line


class CalendarEventsTool(Tool):
    name = "calendar_events"
    category = "calendar"
    max_per_turn = 4
    timeout_seconds = 15.0
    max_content_chars = 16_000
    description = (
        "The user's events between two days (own and shared calendars, invitations), with guests and answers. For "
        "what's on, when something is, whether they're free."
    )
    everyday = True
    words = (
        "calendar*|diary|agenda|appointment*|appt*|event|events|meeting*|dentist*|doctor*|reservation*|busy|free|available|what's on|whats on|"
        "anything on|coming up|happening|calendario|kalender|agenda|termin*|rendez-vous|cita|evento*|reunion*",
        "when's|when is|when are|when do|when does|what time + the|my|our|we|i|next",
        "am i|are we|do i have|do we have|have i got|what have + {day}|{time}",
        "{verb} + {day}|{time}",
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "start": {"type": "string", "description": "First day (default today)."},
            "end": {"type": "string", "description": "Last day (default a week later; with a query, four months)."},
            "query": {"type": "string", "description": "Only events whose title, place or notes contain this."},
        },
    }

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from sqlalchemy import select

        from app.calendars import core, recur
        from app.calendars.models import CalCalendar, CalMember

        tz_name = core.user_tz(ctx.user)
        tz = recur.zone(tz_name)
        today = datetime.now(tz).date()
        first = _date_of(ctx, args.get("start"), today)
        q = str(args.get("query") or "").strip().lower()
        # Looking for something by name: a week would hide the second one that
        # fits, and the model would take the first for the only one.
        last = _date_of(ctx, args.get("end"), first + timedelta(days=120 if q else 7))
        if last < first or (last - first).days > 370:
            raise ToolError("Pick a range of up to a year.")
        start = datetime.combine(first, datetime.min.time(), tz).astimezone(UTC)
        end = datetime.combine(last + timedelta(days=1), datetime.min.time(), tz).astimezone(UTC)
        await core.ensure_personal(ctx.db, ctx.user)
        events = await core.visible_events(ctx.db, ctx.user, start, end)
        occ = await core.occurrences_out(ctx.db, ctx.user, events, start, end)
        if q:
            occ = [o for o in occ if q in o["title"].lower() or q in o["location"].lower() or q in o["description"].lower()]
        cals = (
            await ctx.db.execute(
                select(CalCalendar).join(CalMember, CalMember.calendar_id == CalCalendar.id).where(CalMember.user_id == ctx.user.id)
            )
        ).scalars().all()
        cal_names = {str(c.id): ("own calendar" if c.personal else c.name) for c in cals}
        people = {uuid.UUID(a["user_id"]) for o in occ for a in o["attendees"]} | {uuid.UUID(o["created_by"]) for o in occ if o["created_by"]}
        users = await core.users_map(ctx.db, people)
        if ctx.turn is not None and any(o["description"] and o["created_by"] != str(ctx.user.id) for o in occ):
            ctx.turn["untrusted"] = True  # someone else's words
        head = (
            f"Today is {today:%A %Y-%m-%d}; times are in {tz_name}. "
            f"Calendars: " + ", ".join(cal_names.values()) + f".\nEvents {first} to {last}:"
        )
        from app.calendars import labels

        mine = await labels.mine(ctx.db, ctx.user)
        label_names = {str(lb.id): lb.name for lb in mine}
        if mine:
            head += f"\n(Your labels: {', '.join(lb.name for lb in mine)}.)"
        body = "\n".join(_fmt_occ(o, tz_name, users, cal_names, label_names) for o in occ[:150]) or "(nothing)"
        if len(occ) > 150:
            body += f"\n…and {len(occ) - 150} more — narrow the range."
        # The Talk screen shows them while the first one or two are said.
        talk = (ctx.turn or {}).get("talk") or {}
        rows = [_talk_row(o, tz, one_day=first == last) for o in occ[:50]] if talk and not talk.get("locked") else []
        return ToolResult(content=f"{head}\n{body}", meta={"rows": rows} if rows else {})


def _talk_row(o: dict, tz: Any, *, one_day: bool) -> dict[str, str]:
    if o["all_day"]:
        s, at = date.fromisoformat(o["start"][:10]), "all day"
    else:
        s = datetime.fromisoformat(o["start"].replace("Z", "+00:00")).astimezone(tz)
        at = f"{s:%H:%M}"
    return {"at": at, "title": o["title"] or "Untitled event", "day": "" if one_day else f"{s:%a} {s.day}"}


class CalendarFreeTimesTool(Tool):
    name = "calendar_free_times"
    category = "calendar"
    max_per_turn = 4
    timeout_seconds = 15.0
    max_content_chars = 8_000
    description = (
        "When the user and others on this Promptly are all free. It only knows when people are busy, never with what."
    )
    words = (
        "both free|all free|everyone free|everyone's free|we're free|time that works|times that work|suits everyone|suit everyone|find a time|find time|free time",
        "free|available + we|and i|with|everyone|us|both|all|together",
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "people": {"type": "array", "items": {"type": "string"}, "description": "The others, by name."},
            "start": {"type": "string", "description": "First day (default today)."},
            "end": {"type": "string", "description": "Last day (at most 14 days)."},
            "minutes": {"type": "integer", "description": "How long (default 60)."},
            "from_hour": {"type": "integer", "description": "Default 8."},
            "to_hour": {"type": "integer", "description": "Default 21."},
        },
        "required": ["people"],
    }

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from app.calendars import core, lookup, recur

        tz_name = core.user_tz(ctx.user)
        tz = recur.zone(tz_name)
        now = datetime.now(tz)
        first = _date_of(ctx, args.get("start"), now.date())
        last = _date_of(ctx, args.get("end"), first + timedelta(days=6))
        if last < first or (last - first).days > 13:
            raise ToolError("Pick a range of up to two weeks.")
        minutes = max(15, min(int(args.get("minutes") or 60), 24 * 60))
        lo, hi = int(args.get("from_hour") if args.get("from_hour") is not None else 8), int(args.get("to_hour") or 21)
        if not (0 <= lo < hi <= 24):
            raise ToolError("Hours must be 0-24, earliest before latest.")
        others = await _resolve_people(ctx, [str(x) for x in (args.get("people") or [])][:10])
        ids = [ctx.user.id, *others]
        start = datetime.combine(first, datetime.min.time(), tz).astimezone(UTC)
        end = datetime.combine(last + timedelta(days=1), datetime.min.time(), tz).astimezone(UTC)
        busy = await lookup.busy(ctx.db, ids, start, end)
        spans = sorted(
            (datetime.fromisoformat(a.replace("Z", "+00:00")), datetime.fromisoformat(b.replace("Z", "+00:00")))
            for ss in busy.values() for a, b in ss
        )
        need = timedelta(minutes=minutes)
        free: list[str] = []
        day = first
        while day <= last and len(free) < 40:
            w0 = datetime.combine(day, datetime.min.time(), tz) + timedelta(hours=lo)
            w1 = datetime.combine(day, datetime.min.time(), tz) + timedelta(hours=hi)
            cur = max(w0, now) if day == now.date() else w0
            # Round a "from now" start up to the next quarter hour.
            if cur.minute % 15 or cur.second:
                cur = cur.replace(second=0, microsecond=0) + timedelta(minutes=15 - cur.minute % 15)
            for s0, e0 in spans:
                s0, e0 = s0.astimezone(tz), e0.astimezone(tz)
                if e0 <= cur or s0 >= w1:
                    continue
                if s0 - cur >= need:
                    free.append(f"- {cur:%a %d %b} {cur:%H:%M}–{min(s0, w1):%H:%M}")
                cur = max(cur, e0)
            if w1 - cur >= need:
                free.append(f"- {cur:%a %d %b} {cur:%H:%M}–{w1:%H:%M}")
            day += timedelta(days=1)
        users = await core.users_map(ctx.db, set(ids))
        who = ", ".join(users.get(str(i), {}).get("username", "?") for i in ids)
        head = (
            f"Times are in {tz_name}. Free for {minutes} min or more, {lo:02d}:00–{hi:02d}:00, "
            f"{first} to {last}, for everyone of: {who} (all-day events don't count as busy):"
        )
        return ToolResult(content=head + "\n" + ("\n".join(free) or "(no time when everyone is free)"))


class CalendarAddEventTool(Tool):
    name = "calendar_add_event"
    category = "calendar"
    max_per_turn = 6
    timeout_seconds = 20.0
    description = (
        "Add an event, on their own or a shared calendar, inviting people if they say so (they're notified). Days and "
        "times are the user's own: '2027-01-14T15:00' or 'thursday 3pm'. Only what they asked for."
    )
    everyday = True
    brings = ("calendar_events",)
    words = (
        # Not every {verb}: moving or cancelling is calendar_change_event's.
        "add|put|book|booked|schedul*|plan|organi*|arrange|set up|make|create|block out|pencil in|anade|agrega|ajoute|trag|eintragen|aggiungi|adiciona|marca|we're having|i'm having|i have|we have|i've got|we've got|there's a|new|invit*|block + {day}|{time}|calendar|diary",
        "invite*|appointment*|appt*|meeting|event|dentist*|reservation + add|put|book|booked|schedul*|plan|organi*|arrange|set up|make|create|block out|pencil in|anade|agrega|ajoute|trag|eintragen|aggiungi|adiciona|marca|new",
        "calendario|kalender|termin|rendez-vous|cita|evento + {verb}|{day}|{time}",
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "title": {"type": "string"},
            "start": {"type": "string", "description": "Day and time; only a day for all day."},
            "end": {"type": "string", "description": "Default an hour later; for all day, the last day."},
            "all_day": {"type": "boolean"},
            "location": {"type": "string"},
            "description": {"type": "string"},
            "calendar": {"type": "string", "description": "A shared calendar's name (default their own)."},
            "guests": {"type": "array", "items": {"type": "string"}, "description": "People to invite, by name."},
            "repeat": _REPEAT_SCHEMA,
            "reminders": {"type": "array", "items": {"type": "integer"}, "description": "Minutes before."},
            "label": _LABEL_SCHEMA,
        },
        "required": ["title", "start"],
    }

    async def settle(self, ctx: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
        out = dict(args)
        at = _when_of(ctx, args.get("start"))
        if at.day is None:
            raise ToolError("Which day? Give `start` a day as well as the time.")
        # A day on its own is all day, unless an end time says otherwise.
        end = _when_of(ctx, args["end"]) if args.get("end") else None
        all_day = bool(args.get("all_day")) or (at.at is None and (end is None or end.at is None))
        if all_day:
            at.at = None
            out["all_day"] = True
        elif at.at is None:
            raise ToolError("What time does it start?")
        out["start"] = at.iso()
        if end is not None:
            end.day = end.day or at.day
            if all_day:
                end.at = None
            elif end.at is None:
                raise ToolError("What time does it end?")
            elif end.day == at.day and end.at <= at.at:
                end.day += timedelta(days=1)  # "9pm to 1am"
            out["end"] = end.iso()
        if args.get("guests"):
            out["guests"] = await _usernames(ctx, args["guests"])
        return out

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from fastapi import HTTPException

        from app.calendars import core, service

        args = await self.settle(ctx, args)
        _untrusted(ctx)
        label = await _label(ctx, args.get("label"))
        f = service.EventFields(
            title=str(args.get("title") or ""),
            start=str(args.get("start") or ""),
            end=(str(args["end"]) if args.get("end") else None),
            all_day=bool(args.get("all_day")),
            location=str(args.get("location") or ""),
            description=str(args.get("description") or ""),
            calendar_id=await _calendar_id(ctx, args.get("calendar")),
            guests=await _resolve_people(ctx, list(args.get("guests") or [])),
            repeat=_repeat(args.get("repeat")),
            repeat_set=True,
            reminders=args.get("reminders"),
        )
        try:
            ev = await service.create_event(ctx.db, ctx.user, f)
            if label:
                from app.calendars import labels

                await labels.set_on_event(ctx.db, ctx.user, ev.id, label.id)
            await ctx.db.commit()
        except HTTPException as e:
            raise ToolError(str(e.detail)) from e
        when = _when(ev, core.user_tz(ctx.user))
        guests = f" Invited: {', '.join(str(a) for a in args.get('guests') or [])}." if f.guests else ""
        return ToolResult(
            content=f"Added “{ev.title}” — {when}.{guests} (event_id {ev.id})",
            meta={
                "url": f"/calendar?event={ev.id}", "summary": f"Added {ev.title}", "event": str(ev.id),
                # Guests have been told already: that's not undone by a tap.
                **({} if f.guests else {"undo": {"event": str(ev.id)}}),
            },
        )


class CalendarChangeEventTool(Tool):
    name = "calendar_change_event"
    category = "calendar"
    max_per_turn = 6
    timeout_seconds = 20.0
    description = (
        "Move, edit or delete an event, invite or uninvite people, or answer an invitation. Name the event in `event` "
        "('dentist'): it's found for you, and if several fit you get the list to ask from. A new `start` can be only a "
        "day (keeps the time) or only a time. Only what they asked for."
    )
    brings = ("calendar_events",)
    words = (
        "mov*|resched*|shift|push*|postpone|delay|bring forward|chang*|cancel*|call off|delete|remove|drop|swap|rename|update|edit|can't make|cannot make|"
        "running late|instead|no longer + {day}|{time}|calendar|appointment*|appt*|meeting*|event*|dentist*|doctor*|dinner|lunch|party|booking|invit*|"
        "class|lesson*|practice|training|game|match|visit|trip to|call with",
        "invit*|uninvite|rsvp|accept|decline|say yes to|say no to|i'm going to|can't make it|cannot make it|cancel*|resched*",
        "cancela*|annule*|absagen|verschieb*|mueve|cambia|deplace*|sposta + {day}|cita|termin|rendez-vous|evento|reunion",
        "is|it's|its|now|at + instead|not|earlier|later|now + {time}|{day}",
    )

    async def own_words(self, db: Any, user: Any) -> list[str]:
        """What's in their calendar around now ("can you push the interview back")."""
        from app.calendars import core
        from app.chat.tools.select import telling

        now = datetime.now(UTC)
        return telling(e.title for e in await core.visible_events(db, user, now - timedelta(days=7), now + timedelta(days=90)))

    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "event": {"type": "string", "description": "What it's called."},
            "on": {"type": "string", "description": "The day it's on now, if that tells it apart."},
            "event_id": {"type": "string", "description": "Instead of `event`, when you have it."},
            "occurrence": {"type": "string", "description": "From calendar_events, for a repeating event."},
            "scope": {"type": "string", "enum": ["this", "following", "all"], "description": "Repeating events (default this)."},
            "action": {"type": "string", "enum": ["update", "delete", "answer"]},
            "answer": {"type": "string", "enum": ["going", "maybe", "declined"]},
            "title": {"type": "string"},
            "start": {"type": "string", "description": "New: 'thursday', '3pm', '2027-01-14T15:00'."},
            "end": {"type": "string"},
            "all_day": {"type": "boolean"},
            "location": {"type": "string"},
            "description": {"type": "string"},
            "add_guests": {"type": "array", "items": {"type": "string"}},
            "remove_guests": {"type": "array", "items": {"type": "string"}},
            "repeat": _REPEAT_SCHEMA,
            "stop_repeating": {"type": "boolean"},
            "label": {**_LABEL_SCHEMA, "description": _LABEL_SCHEMA["description"] + " 'none' takes it off."},
        },
        "required": ["action"],
    }

    async def settle(self, ctx: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
        """``event`` words → its id and occurrence; a bare day keeps the
        event's time, a bare time keeps its day; people → usernames."""
        from app.calendars import core, recur

        out = {k: v for k, v in args.items() if k not in ("event", "on")}
        tz = recur.zone(core.user_tz(ctx.user))
        found: dict[str, Any] | None = None
        if not args.get("event_id"):
            if not str(args.get("event") or "").strip():
                raise ToolError("Say which event: `event` with its name, or `event_id`.")
            found = await find_event(ctx, str(args["event"]), args.get("on"))
            moves = args.get("action") == "delete" or args.get("start") or args.get("end")
            if moves and not args.get("on") and _over(found, tz):
                raise ToolError(
                    "Nothing changed: there's none coming up, only one that has been. Ask the user if they mean it, or want a new one:\n"
                    + _fmt_occ(found, core.user_tz(ctx.user), {}, {}, notes=False)
                )
            out["event_id"] = found["event_id"]
            if found["repeat"] and not args.get("occurrence"):
                out["occurrence"] = found["occurrence"]
        for key in ("add_guests", "remove_guests"):
            if args.get(key):
                out[key] = await _usernames(ctx, args[key])
        if args.get("action", "update") != "update" or not (args.get("start") or args.get("end")):
            return out
        start = _when_of(ctx, args["start"]) if args.get("start") else None
        end = _when_of(ctx, args["end"]) if args.get("end") else None
        whole = args.get("all_day")
        if whole is not True and any(w is not None and (w.day is None or w.at is None) for w in (start, end)):
            was_s, was_e, was_all_day = await self._times(ctx, out, found, tz)
            all_day = was_all_day if whole is None else bool(whole)
            if start is not None:
                start.day = start.day or was_s.date()
                if start.at is None and not all_day:
                    if was_all_day:
                        raise ToolError("What time should it start?")
                    start.at = was_s.time()
                elif start.at is not None and all_day and whole is None:
                    out["all_day"] = False  # an all-day event that now has a time
            if end is not None:
                end.day = end.day or (start.day if start is not None else was_s.date())
                if end.at is None and not all_day:
                    end.at = was_e.time()
        for key, w in (("start", start), ("end", end)):
            if w is not None:
                if whole is True:
                    w.at = None
                    w.day = w.day or datetime.now(tz).date()
                out[key] = w.iso()
        return out

    async def _times(self, ctx: ToolContext, args: dict[str, Any], found: dict[str, Any] | None, tz: Any) -> tuple[datetime, datetime, bool]:
        """When the event (this occurrence of it) is now, in their time zone."""
        from fastapi import HTTPException

        from app.calendars import core, service

        try:
            ev, _m, _a = await core.load_event(ctx.db, uuid.UUID(str(args.get("event_id"))), ctx.user)
        except (ValueError, HTTPException) as e:
            raise ToolError("That event wasn't found. Use `event` with its name, or an id from calendar_events.") from e
        s, e = ev.start_at, ev.end_at
        occurrence = args.get("occurrence") or (found or {}).get("occurrence")
        if ev.repeat and occurrence and args.get("scope") != "all":
            try:
                s0 = service._occurrence(ev, occurrence)  # noqa: SLF001 — the same reading the change itself uses
            except HTTPException as ex:
                raise ToolError(str(ex.detail)) from ex
            s, e = s0, s0 + (e - s)
        if ev.all_day:
            return s, e, True
        return s.astimezone(tz), e.astimezone(tz), False

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from fastapi import HTTPException
        from sqlalchemy import select

        from app.calendars import core, service
        from app.calendars.models import CalAttendee

        args = await self.settle(ctx, args)
        _untrusted(ctx)
        try:
            eid = uuid.UUID(str(args.get("event_id")))
        except ValueError as e:
            raise ToolError("event_id isn't an id. Use `event` with its name, or an id from calendar_events.") from e
        action = args.get("action") or "update"
        occurrence = args.get("occurrence")
        try:
            ev, _m, _a = await core.load_event(ctx.db, eid, ctx.user)
            scope = (args.get("scope") or "this") if ev.repeat else "all"
            if action == "answer":
                await service.rsvp(ctx.db, ctx.user, eid, str(args.get("answer") or ""))
                await ctx.db.commit()
                return ToolResult(content=f"Answered “{args.get('answer')}” to {ev.title}.")
            if action == "delete":
                title = ev.title
                await service.delete_event(ctx.db, ctx.user, eid, scope=scope, occurrence=occurrence)
                await ctx.db.commit()
                return ToolResult(content=f"Deleted {title}" + ("" if scope == "all" else f" ({scope})") + ".", meta={"summary": f"Deleted {title}"})
            if action != "update":
                raise ToolError("action must be update, delete or answer.")
            has_label = isinstance(args.get("label"), str) and args["label"].strip() != ""
            label = None
            if has_label and args["label"].strip().lower() != "none":
                label = await _label(ctx, args["label"])
            changes = {k for k in _CHANGE_KEYS if args.get(k) not in (None, "", [])}
            if has_label and not changes:
                # Only your own label: anyone who can see the event can do this.
                from app.calendars import labels

                await labels.set_on_event(ctx.db, ctx.user, ev.id, label.id if label else None)
                await ctx.db.commit()
                return ToolResult(content=(f"Labelled “{ev.title}” {label.name}." if label else f"Took the label off “{ev.title}”."))
            if ev.all_day and args.get("all_day") is None and "T" in str(args.get("start") or ""):
                args["all_day"] = False  # it has a time now
            f = service.EventFields(
                title=args.get("title"), start=_in_zone(ctx, args.get("start")), end=_in_zone(ctx, args.get("end")),
                all_day=args.get("all_day"), location=args.get("location"), description=args.get("description"),
            )
            if args.get("stop_repeating"):
                f.repeat, f.repeat_set = None, True
            elif args.get("repeat"):
                f.repeat, f.repeat_set = _repeat(args.get("repeat")), True
            if args.get("add_guests") or args.get("remove_guests"):
                have = list((await ctx.db.execute(select(CalAttendee.user_id).where(CalAttendee.event_id == eid))).scalars())
                add = await _resolve_people(ctx, list(args.get("add_guests") or []))
                drop = set(await _resolve_people(ctx, list(args.get("remove_guests") or [])))
                f.guests = [g for g in [*have, *add] if g not in drop]
            ev = await service.update_event(ctx.db, ctx.user, eid, f, scope=scope, occurrence=occurrence)
            if has_label:
                from app.calendars import labels

                await labels.set_on_event(ctx.db, ctx.user, ev.id, label.id if label else None)
            await ctx.db.commit()
        except HTTPException as e:
            raise ToolError(str(e.detail)) from e
        came = [str(g) for g in args.get("add_guests") or []] if isinstance(args.get("add_guests"), list) else []
        invited = f" Invited: {', '.join(came)}." if came else ""
        return ToolResult(
            content=f"Updated “{ev.title}” — {_when(ev, core.user_tz(ctx.user))}.{invited} (event_id {ev.id})",
            meta={"url": f"/calendar?event={ev.id}", "summary": f"{'Moved' if args.get('start') else 'Updated'} {ev.title}"},
        )


def _in_zone(ctx: ToolContext, raw: Any) -> str | None:
    """A local time as an instant: an event keeps the time zone it was made
    in, and "3pm" is the person's own."""
    from app.calendars import core, recur

    text = str(raw or "")
    if "T" not in text:
        return text or None
    dt = datetime.fromisoformat(text)
    return (dt if dt.tzinfo else dt.replace(tzinfo=recur.zone(core.user_tz(ctx.user)))).isoformat()


def _when(ev, tz_name: str) -> str:  # noqa: ANN001
    from app.calendars.notify import when_text

    return when_text(ev.start_at, ev.end_at, ev.all_day, tz_name)
