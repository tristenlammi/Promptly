"""One assistant across the apps: the day/week at a glance, who someone is,
a search over the everyday apps, and Rooms.

* ``my_day`` — a date range across apps: events, tasks due (and overdue),
  bills due from Budget, planned workouts and meals, shifts, birthdays,
  trips under way or coming up, and (for today) habits left and unread rooms.
  Each app's file id comes back so ``use_item`` can dig in.
* ``find_person`` — someone by name or label ("Sam", "my wife"): their
  contact card, their account on this Promptly, events coming up with them
  and the rooms you share.
* ``search_apps`` — events, contacts, tasks, trips and recipes matching words.
* ``post_to_room`` — send a message as the user. Like ``use_item`` it
  refuses on a turn that read outside content. It writes; nothing here
  reads Rooms: no chat tool may load a room's messages (owner rule,
  ``tests/test_social_no_ai.py``).

Everything is the user's own view: their own app files, events they can
see, rooms they're in. Category ``apps`` rides on the Tools toggle for
everyone; ``rooms`` for people in a space or conversation.
"""
from __future__ import annotations

import logging
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any

from sqlalchemy import func, select

from app.chat.tools.base import Tool, ToolContext, ToolError, ToolResult

logger = logging.getLogger("promptly.tools.crossapp")

UTC = timezone.utc
_MAX_DAYS = 31


def _day(ctx: ToolContext, raw: Any, default: date) -> date:
    from app.chat.tools.calendar import _date_of

    return _date_of(ctx, raw, default)


def _md(raw: str | None) -> tuple[int, int] | None:
    """(month, day) of a contact date: ``YYYY-MM-DD`` or ``--MM-DD``."""
    s = str(raw or "")
    if len(s) < 5:
        return None
    try:
        m, d = int(s[-5:-3]), int(s[-2:])
    except ValueError:
        return None
    return (m, d) if 1 <= m <= 12 and 1 <= d <= 31 else None


# ================================================================== my_day


async def _primary(ctx: ToolContext, kind: str):  # noqa: ANN202
    from app.items import service

    try:
        found = await service.primary_file(ctx.db, ctx.user, kind)
        if found is not None:
            await service.upgrade(ctx.db, found[1])
        return found
    except Exception:  # noqa: BLE001 — one app mustn't sink the overview
        logger.exception("my_day: reading %s failed", kind)
        return None


class MyDayTool(Tool):
    name = "my_day"
    category = "apps"
    max_per_turn = 3
    timeout_seconds = 25.0
    max_content_chars = 14_000
    description = (
        "The user's day or days across all their apps at once: events, tasks due and overdue, bills, workouts, meals, "
        "shifts, birthdays, trips, habits left, and how they slept if it was recorded. For 'what's on tomorrow', 'what's my week like', 'am I busy Friday'."
    )
    core = True
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "start": {"type": "string", "description": "First day (default today)."},
            "end": {"type": "string", "description": "Last day (default the first; at most 31 days)."},
        },
    }

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from app.today import core as today_core

        tz = today_core.zone_of(ctx.user)
        now = datetime.now(UTC).astimezone(tz)
        today = now.date()
        first = _day(ctx, args.get("start"), today)
        last = _day(ctx, args.get("end"), first)
        if last < first or (last - first).days >= _MAX_DAYS:
            raise ToolError(f"Pick a range of up to {_MAX_DAYS} days.")
        days = [first + timedelta(days=i) for i in range((last - first).days + 1)]
        per_day: dict[date, list[tuple[str, str]]] = {d: [] for d in days}  # (sort key, line)
        notes: list[str] = []
        files: list[str] = []

        # What a Talk screen shows while the headline is said. Not on a locked phone.
        talk = (ctx.turn or {}).get("talk") or {}
        shown: list[tuple[date, str, str]] = []

        def put(d: date, key: str, line: str, show: str | None = None) -> None:
            if d in per_day:
                per_day[d].append((key, line))
                if show and talk and not talk.get("locked"):
                    shown.append((d, key, show))

        # ---- calendar
        try:
            from app.calendars import core as cal

            start = today_core.day_bounds(first, tz)[0]
            end = today_core.day_bounds(last, tz)[1]
            occ = await cal.occurrences_out(ctx.db, ctx.user, await cal.visible_events(ctx.db, ctx.user, start, end), start, end)
            for o in occ:
                if o.get("busy_only") or o.get("my_status") == "declined":
                    continue
                title = o.get("title") or "Untitled event"
                where = f" @ {o['location']}" if o.get("location") else ""
                if o["all_day"]:
                    s, e = date.fromisoformat(o["start"][:10]), date.fromisoformat(o["end"][:10])
                    d = max(s, first)
                    while d <= min(e, last):
                        put(d, "00:00", f"(all day) {title}{where} [event]", title)
                        d += timedelta(days=1)
                else:
                    s = datetime.fromisoformat(o["start"].replace("Z", "+00:00")).astimezone(tz)
                    e = datetime.fromisoformat(o["end"].replace("Z", "+00:00")).astimezone(tz)
                    put(s.date(), s.strftime("%H:%M"), f"{s:%H:%M}–{e:%H:%M} {title}{where} [event]", title)
        except Exception:  # noqa: BLE001
            logger.exception("my_day: calendar failed")
            notes.append("Calendar couldn't be read just now.")

        # ---- tasks
        found = await _primary(ctx, "tasks")
        if found:
            row, doc = found
            files.append(f"Tasks {row.id}")
            data = doc.data or {}
            overdue = 0
            for t in data.get("tasks", []):
                if t.get("done") or not t.get("due"):
                    continue
                try:
                    due = date.fromisoformat(t["due"][:10])
                except ValueError:
                    continue
                if due < today and first <= today <= last:
                    overdue += 1
                    if overdue <= 8:
                        put(today, "00:01", f"task OVERDUE (was due {due:%a %d %b}): {t.get('title')}")
                elif first <= due <= last:
                    at = t.get("time") or ""
                    put(due, at or "23:58", f"{at + ' ' if at else ''}task: {t.get('title')}" + (" (!)" if t.get("priority", 0) >= 2 else ""), t.get("title"))
            if overdue > 8:
                notes.append(f"{overdue} overdue tasks in all (8 shown).")

        # ---- habits (today only)
        if first <= today <= last:
            found = await _primary(ctx, "habits")
            if found:
                files.append(f"Habits {found[0].id}")
                try:
                    h = today_core.habits_section(found[0].id, found[1].data or {}, now)
                except Exception:  # noqa: BLE001
                    h = None
                if h:
                    left = [x["name"] for x in h["habits"] if not x["done"] and x["must"]]
                    put(today, "23:59", f"habits left today: {', '.join(left)}" if left else "habits: all done today")

        # ---- the nights before these days, where a watch recorded them
        found = await _primary(ctx, "health") if first <= today else None
        if found:
            try:
                from app.items.kinds.health import detail
                from app.items.kinds.health.science import fmt_value

                for d in days:
                    n = await detail.night_of(ctx.db, found[0].id, found[1].data or {}, d, now) if d <= today else None
                    if n:
                        put(d, "00:00", f"slept {fmt_value(found[1].data, 'sleep', n['h'])} the night before (recorded). {n['say']}")
            except Exception:  # noqa: BLE001
                logger.exception("my_day: the nights failed")

        # ---- workouts
        found = await _primary(ctx, "workout")
        if found:
            files.append(f"Workout {found[0].id}")
            for s in (found[1].data or {}).get("planned", []):
                if s.get("status") not in ("planned", "done"):
                    continue
                try:
                    d = date.fromisoformat(str(s.get("date"))[:10])
                except ValueError:
                    continue
                at = s.get("time") or ""
                put(d, at or "23:57", f"{at + ' ' if at else ''}workout: {s.get('name') or 'Workout'}" + (" (done)" if s.get("status") == "done" else ""))
            from app.items.kinds.workout import science as training

            for w in training.unplanned(found[1].data or {}, "0000", "9999"):  # a run, a class: nothing planned it
                d = date.fromisoformat(w["date"])
                at, short = training.began(w) or "", training.in_short(w, found[1].data)
                put(d, at or "23:57", f"{at + ' ' if at else ''}workout: {w.get('name') or 'Workout'} (done{', ' + short if short else ''})")

        # ---- meals
        found = await _primary(ctx, "mealplan")
        if found:
            files.append(f"Recipes and meal plan {found[0].id}")
            data = found[1].data or {}
            recipes = {r.get("id"): r for r in data.get("recipes", [])}
            for e in data.get("plan", []):
                try:
                    d = date.fromisoformat(str(e.get("date"))[:10])
                except ValueError:
                    continue
                r = recipes.get(e.get("recipe_id") or "")
                title = e.get("title") or (r.get("title") if r else "") or "Meal"
                slot = e.get("slot", "dinner")
                put(d, f"zz{today_core.SLOT_ORDER.get(slot, 9)}", f"{slot}: {title}")

        # ---- bills
        found = await _primary(ctx, "budget")
        if found:
            from app.items.kinds.budget import logic as B
            from app.items.kinds.budget.glance import bills_between
            from app.items.kinds.budget.money import free_to_spend

            files.append(f"Budget {found[0].id}")
            data = found[1].data or {}
            cur = (data.get("settings") or {}).get("currency", "AUD")
            total = 0
            for x in bills_between(data, first, last + timedelta(days=1), today):
                if x["paid"]:
                    continue
                total += x["cents"]
                put(x["day"], "zz8", f"bill due: {x['name']} {'~' if x['variable'] else ''}{B.fmt(x['cents'], cur)}")
            if first <= today <= last and free_to_spend(data, today)["ok"]:
                notes.append(f"Money: {free_to_spend(data, today)['say']}")
            if total:
                notes.append(f"Bills due in this range: {B.fmt(total, cur)} in all.")

        # ---- shifts
        if last >= today:
            try:
                from app.workspaces.router import _my_shifts

                for sh in await _my_shifts(ctx.db, ctx.user, days=(last - today).days + 1):
                    d = date.fromisoformat(sh.date)
                    span = f"{sh.start}–{sh.end}" if sh.start and sh.end else "shift"
                    put(d, sh.start or "00:02", f"{span} shift: {sh.roster_title} ({sh.workspace_title})", sh.roster_title)
            except Exception:  # noqa: BLE001
                logger.exception("my_day: shifts failed")

        # ---- birthdays and dates from Contacts
        for row, doc in await _contacts(ctx):
            from app.items.kinds.contacts.logic import display_name

            files.append(f"Contacts {row.id}")
            for c in (doc.data or {}).get("contacts", []):
                marks = [("birthday", c.get("birthday"))] + [(x.get("label") or "date", x.get("date")) for x in c.get("dates", [])]
                for label, raw in marks:
                    md = _md(raw)
                    if md is None:
                        continue
                    for d in days:
                        if (d.month, d.day) == md:
                            put(d, "zz0", f"{label}: {display_name(c)}", f"{display_name(c)}, {label}")

        # ---- trips
        found = await _primary(ctx, "trip")
        if found:
            files.append(f"Trips {found[0].id}")
            horizon = last + timedelta(days=60)
            for t in (found[1].data or {}).get("trips", []):
                s, e = t.get("start"), t.get("end") or t.get("start")
                if not s:
                    continue
                try:
                    sd, ed = date.fromisoformat(s[:10]), date.fromisoformat(e[:10])
                except ValueError:
                    continue
                if ed < first or sd > horizon:
                    continue
                when = "under way" if sd <= today <= ed else (f"in {(sd - today).days} days" if sd > today else "")
                notes.append(f"Trip: {t.get('title') or 'Trip'} {sd:%a %d %b}–{ed:%a %d %b} {when} (trip id {t.get('id')}).".replace("  ", " "))

        # ---- rooms (today only: counts, never text)
        if first <= today <= last:
            try:
                r = await today_core.rooms_unread(ctx.db, ctx.user, limit=5)
            except Exception:  # noqa: BLE001
                r = None
            if r and r.get("total"):
                names = ", ".join(f"{x['name']} ({x['unread']})" for x in r["rooms"])
                notes.append(f"Unread in Rooms: {r['total']} — {names}.")

        lines = [f"Today is {today:%A %Y-%m-%d}; times in {tz}. {first:%a %d %b} to {last:%a %d %b}:"]
        for d in days:
            items = sorted(per_day[d])
            lines.append(f"\n{d:%A %d %b}" + (" (today)" if d == today else ""))
            lines.extend([f"- {line}" for _k, line in items] or ["- nothing planned"])
        if notes:
            lines.append("")
            lines.extend(notes)
        lines.append("\nApp files (for use_item): " + (", ".join(dict.fromkeys(files)) if files else "none yet"))
        rows = [day_row(d, key, title, days) for d, key, title in sorted(shown)]
        return ToolResult(content="\n".join(lines), meta={"rows": rows} if rows else {})


# Sort keys in ``my_day`` that look like a time and aren't one.
_NOT_TIMES = ("00:01", "00:02", "23:57", "23:58", "23:59")


def day_row(d: date, key: str, title: str, days: list[date]) -> dict[str, str]:
    """A line for the Talk screen: ``at`` is "09:00", "all day" or "" (the phone
    shows it its own way), and ``day`` when it's about more than one."""
    timed = len(key) == 5 and key[2] == ":" and key not in _NOT_TIMES
    row = {"at": "all day" if key == "00:00" else key if timed else "", "title": title}
    return {**row, "day": f"{d:%a}"} if len(days) > 1 else row


async def _contacts(ctx: ToolContext):  # noqa: ANN202
    from app.items import service

    try:
        return await service.list_items(ctx.db, ctx.user, "contacts", limit=1, archives=False)
    except Exception:  # noqa: BLE001
        logger.exception("reading contacts failed")
        return []


# ================================================================== find_person


class FindPersonTool(Tool):
    name = "find_person"
    category = "apps"
    max_per_turn = 4
    timeout_seconds = 20.0
    max_content_chars = 8_000
    description = (
        "Look someone up by name, nickname or what they are to the user ('Sam', 'mum'): contact details, whether "
        "they're on this Promptly, birthday, what the user wrote about them, what's coming up with them. "
        "before_seeing: also the last calls, plans and emails with them ('I'm seeing Priya tonight')."
    )
    core = True
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "name": {"type": "string", "description": "A name, or the contact id of someone whose page is open."},
            "before_seeing": {"type": "boolean", "description": "Also what happened lately between them, to get ready for seeing them."},
        },
        "required": ["name"],
    }

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from app.auth.models import User
        from app.people.describe import about
        from app.people.directory import Person, complete, directory
        from app.people.router import _hits

        raw = str(args.get("name") or "").strip()
        needle = raw.lower().removeprefix("my ").lstrip("@").strip()
        if len(needle) < 2:
            raise ToolError("Give at least two letters of a name.")
        everyone = await directory(ctx.db, ctx.user)
        # The person whose page is open comes by contact id: never another Sam.
        people = [p for p in everyone if p.contact and p.contact.get("id") == raw]
        if people:
            p = await complete(ctx.db, ctx.user, people[0])
            return ToolResult(content="- " + " · ".join(await about(ctx.db, ctx.user, p, lately=bool(args.get("before_seeing")), turn=ctx.turn)))
        people = [p for p in everyone if _hits(p, needle)]
        people.sort(key=lambda p: (needle not in {(p.label or "").lower(), p.name.lower()}, p.user is None, p.name.lower()))
        seen = {p.user.id for p in people if p.user is not None}
        esc = needle.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        accounts = (
            await ctx.db.execute(
                select(User)
                .where(User.disabled.is_(False), User.id != ctx.user.id, User.username.ilike(f"%{esc}%", escape="\\"))
                .order_by(func.length(User.username))
                .limit(5)
            )
        ).scalars().all()
        people += [Person(user=u) for u in accounts if u.id not in seen]
        if not people:
            return ToolResult(content=f"No one called “{raw}” in the user's contacts, photos or on this Promptly.")
        detailed = len(people) <= 3
        out: list[str] = []
        for p in people[:8]:
            if detailed:
                p = await complete(ctx.db, ctx.user, p)
            out.append("- " + " · ".join(await about(ctx.db, ctx.user, p, detailed=detailed, lately=bool(args.get("before_seeing")), turn=ctx.turn)))
        more = f"\n…and {len(people) - 8} more — be more specific." if len(people) > 8 else ""
        return ToolResult(content="\n".join(out) + more)


# ================================================================== search_apps


class SearchAppsTool(Tool):
    name = "search_apps"
    category = "apps"
    max_per_turn = 4
    timeout_seconds = 20.0
    max_content_chars = 8_000
    description = (
        "Search events, contacts, tasks, trips and recipes by words, when you don't know which app has it."
    )
    core = True
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {"query": {"type": "string"}},
        "required": ["query"],
    }

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from app.items import service
        from app.today.router import search

        q = str(args.get("query") or "").strip()[:200]
        term = q.lower()
        if len(term) < 2:
            raise ToolError("Search for at least two letters.")
        # The user's own app files first; the shared everyday search (events,
        # contacts, tasks — what Ctrl+K shows) last, as it may end the
        # transaction on a soft failure.
        found: list[str] = []
        for row, doc in await service.list_items(ctx.db, ctx.user, "trip", limit=3, archives=False):
            for t in (doc.data or {}).get("trips", []):
                hay = [t.get("title") or ""] + [d.get("name") or "" for d in t.get("destinations", [])]
                if any(term in h.lower() for h in hay):
                    found.append(f"- trip: {t.get('title') or 'Trip'} {t.get('start') or ''}–{t.get('end') or ''} (Trips file {row.id}, trip {t.get('id')})")
        for row, doc in await service.list_items(ctx.db, ctx.user, "mealplan", limit=3, archives=False):
            hits = [
                r for r in (doc.data or {}).get("recipes", [])
                if term in (r.get("title") or "").lower() or any(term in str(x).lower() for x in r.get("tags", []))
            ]
            found += [f"- recipe: {r.get('title')} (Recipes file {row.id}, recipe {r.get('id')})" for r in hits[:6]]
        got = await search(q=q, limit=6, db=ctx.db, user=ctx.user)
        lines: list[str] = []
        for e in got.get("events", []):
            lines.append(f"- event: {e['title']} — {str(e['start'])[:16].replace('T', ' ')}" + (f" @ {e['location']}" if e.get("location") else "") + f" (event_id {e['event_id']})")
        for c in got.get("contacts", []):
            lines.append(f"- contact: {c['name']}" + (f" — {c['detail']}" if c.get("detail") else ""))
        for t in got.get("tasks", []):
            lines.append(f"- task: {t['title']}" + (" (done)" if t.get("done") else "") + (f" due {t['due']}" if t.get("due") else "") + f" [{t['list']}]")
        lines += found
        if not lines:
            return ToolResult(content=f"Nothing in events, contacts, tasks, trips or recipes matches “{q}”.")
        return ToolResult(content=f"Matches for “{q}”:\n" + "\n".join(lines))


# ================================================================== rooms


async def has_rooms(db, user_id: uuid.UUID) -> bool:  # noqa: ANN001
    from app.rooms.models import RoomMember, RoomSpaceMember

    if (await db.execute(select(RoomSpaceMember.space_id).where(RoomSpaceMember.user_id == user_id).limit(1))).first():
        return True
    return (await db.execute(select(RoomMember.room_id).where(RoomMember.user_id == user_id).limit(1))).first() is not None


async def _labelled_rooms(ctx: ToolContext) -> list[tuple[Any, Any]]:
    """Every chat the user is in, newest first: (room, what they call it)."""
    from app.rooms import names
    from app.rooms.core import visible_room_ids
    from app.rooms.models import Room

    ids = await visible_room_ids(ctx.db, ctx.user.id)
    if not ids:
        return []
    rooms = list((await ctx.db.execute(select(Room).where(Room.id.in_(ids)).order_by(Room.last_message_at.desc().nulls_last()))).scalars())
    called = await names.labels(ctx.db, ctx.user, rooms)
    return [(r, called[r.id]) for r in rooms]


async def _label(ctx: ToolContext, room: Any) -> str:
    from app.rooms import names

    return (await names.label(ctx.db, ctx.user, room)).name


async def _find_room(ctx: ToolContext, ref: str):  # noqa: ANN202
    from app.auth.models import User
    from app.rooms import core

    ref = ref.strip()
    try:
        rid = uuid.UUID(ref)
    except ValueError:
        rid = None
    if rid is not None:
        try:
            room, _sm = await core.load_room(ctx.db, rid, ctx.user)
        except Exception as e:  # noqa: BLE001 — a 404 for rooms you can't see
            raise ToolError("No chat with that id. Use its name, or somebody's name for a message to them.") from e
        return room
    want = " ".join(ref.lower().lstrip("#@").replace("/", " ").replace(",", " ").split())
    rooms = await _labelled_rooms(ctx)
    alone = {lab.people[0] for r, lab in rooms if r.space_id is None and lab.people}
    signin = dict((await ctx.db.execute(select(User.id, User.username).where(User.id.in_(alone)))).all()) if alone else {}

    def keys(room, lab) -> set[str]:  # noqa: ANN001
        k = {" ".join(lab.name.lower().replace(",", " ").split())}
        if lab.topic:
            t, g = lab.topic.lower(), (lab.group or "").lower()
            k |= {t, f"{t} in {g}"}
        elif lab.group:
            # What a group's own chat was called before it was one chat.
            k |= {f"{lab.group.lower()} general", "general"}
        elif lab.people:
            k.add(str(signin.get(lab.people[0], "")).lower())
        return k - {""}

    hits = [r for r, lab in rooms if want in keys(r, lab)]
    if len(hits) != 1:
        exact = [r for r, lab in rooms if not lab.topic and want == lab.name.lower()]
        hits = exact if len(exact) == 1 else hits
    if not hits:
        hits = [r for r, lab in rooms if want and want in lab.name.lower()]
    if len(hits) == 1:
        return hits[0]
    listed = "; ".join(lab.name for _r, lab in rooms[:15]) or "none"
    if not hits:
        raise ToolError(f"No chat matches “{ref}”. Chats: {listed}")
    raise ToolError(f"Several chats match “{ref}”. Say which by its full name. Chats: {listed}")


class PostToRoomTool(Tool):
    name = "post_to_room"
    category = "rooms"
    max_per_turn = 3
    timeout_seconds = 20.0
    description = (
        "Send a message as the user in a group chat of theirs ('Family'; a topic of it: 'Family, Holidays'). Everyone there sees it, and the "
        "user is asked first: only what they asked to say, in their words. For one person use tell_person. You can't read Rooms."
    )
    area = "messages"
    words = (
        "room|rooms|group chat|family chat|the chat|channel|#* + post|tell|message|send|say|ask|share|let|write",
        "tell everyone|tell everybody|let everyone|let everybody|tell the family|let the family|tell them all|post in|post to|announce",
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "room": {"type": "string", "description": "Its name."},
            "to": {"type": "string", "description": "Or one person, by name."},
            "message": {"type": "string"},
        },
        "required": ["message"],
    }

    async def settle(self, ctx: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
        """A person by name → their username; a room → its full name."""
        if not str(args.get("to") or "").strip():
            if not str(args.get("room") or "").strip():
                raise ToolError("Say which room, or who to message.")
            room = await _find_room(ctx, str(args["room"]))
            return {**args, "room": await _label(ctx, room)}
        from app.chat.tools import who

        return {**args, "to": (await who.account(ctx, args["to"])).username}

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from fastapi import HTTPException

        from app.rooms import router as rooms_router

        from app.chat.tools.base import guard_send

        body = str(args.get("message") or "").strip()
        if not body:
            raise ToolError("The message is empty.")
        guard_send(ctx)
        to = str(args.get("to") or "").strip().lstrip("@")
        ref = str(args.get("room") or "").strip()
        try:
            if to:
                from app.chat.tools import who

                other = await who.account(ctx, to)
                dm = await rooms_router.open_dm(rooms_router.DmIn(user_ids=[other.id]), db=ctx.db, user=ctx.user)
                room_id, label = uuid.UUID(dm["id"]), f"your DM with @{other.username}"
            elif ref:
                room = await _find_room(ctx, ref)
                room_id = room.id
                label = await _label(ctx, room)
            else:
                raise ToolError("Say which room, or who to message.")
            msg = await rooms_router.send(room_id, rooms_router.MessageIn(body=body[:8000]), db=ctx.db, user=ctx.user)
        except HTTPException as e:
            raise ToolError(str(e.detail)) from e
        return ToolResult(
            content=f"Sent in {label}.",
            meta={"url": f"/rooms/r/{room_id}", "room_id": str(room_id), "message_id": msg["id"]},
        )
