"""What would actually be done, said back before it's done (WP-T3).

A change waits for a yes, and the question is built **from the arguments the
tool would run with**, never from the model's wording: a model talked into
something by an email can't make "delete everything" sound like "add milk".
Where the arguments point at something (an email, an event, an item file),
the question names it from the database, the way it really is.

Moved here from ``maps/assistant.py`` (``_question`` and friends), which the
phone's ``/api/assistant`` still uses.
"""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from app.auth.models import User


def text(value: Any, limit: int = 80) -> str:
    return " ".join(str(value).split())[:limit]


def spoken_time(value: Any) -> str:
    """"2026-11-05T09:00" -> "Thursday 5 November at 9 AM"."""
    raw = str(value)[:80]
    try:
        at = datetime.fromisoformat(raw)
    except ValueError:
        return raw
    day = f"{at:%A} {at.day} {at:%B}"
    if "T" not in raw:
        return day
    clock = f"{at.hour % 12 or 12}" + (f":{at.minute:02d}" if at.minute else "")
    return f"{day} at {clock} {'AM' if at.hour < 12 else 'PM'}"


def spoken_length(seconds: int) -> str:
    hours, rest = divmod(seconds, 3600)
    minutes, secs = divmod(rest, 60)
    parts = [f"{n} {word}{'' if n == 1 else 's'}" for n, word in ((hours, "hour"), (minutes, "minute"), (secs, "second")) if n]
    return " and ".join(parts)


def clock_words(action: dict[str, Any]) -> str:
    """A timer or alarm, out loud: "a timer for 10 minutes called pasta"."""
    called = f" called {action['label']}" if action.get("label") else ""
    if action["type"] == "set_timer":
        return f"a timer for {spoken_length(action['seconds'])}{called}"
    hour, minute = action["hour"], action["minute"]
    at = f"{hour % 12 or 12}" + (f":{minute:02d}" if minute else "")
    every = ""
    if action.get("days"):
        from app.talk.clock import repeat_words

        every = f" {repeat_words(action['days'])}"
    return f"an alarm for {at} {'AM' if hour < 12 else 'PM'}{every}{called}"


def words(value: Any) -> list[str]:
    """The values in a request, out loud: no brackets, ids or yes/no flags."""
    if isinstance(value, dict):
        return [w for v in value.values() for w in words(v)]
    if isinstance(value, list):
        return [w for v in value for w in words(v)]
    if isinstance(value, bool) or value is None:
        return []
    return [str(value)[:80]]


_ANSWERS = {"going": "you're going to", "maybe": "you might go to", "declined": "you can't make"}


def _event_changes(args: dict[str, Any]) -> list[str]:
    parts: list[str] = []
    if args.get("title"):
        parts.append(f"call it {text(args['title'])}")
    if args.get("start"):
        parts.append(f"move it to {spoken_time(args['start'])}")
    if args.get("end"):
        parts.append(f"end it {spoken_time(args['end'])}")
    if args.get("all_day") is not None and "all_day" in args:
        parts.append("make it all day" if args["all_day"] else "give it a time")
    if args.get("location"):
        parts.append(f"set the place to {text(args['location'])}")
    if args.get("description"):
        parts.append("change its notes")
    if args.get("add_guests"):
        parts.append("invite " + ", ".join(text(g) for g in args["add_guests"]))
    if args.get("remove_guests"):
        parts.append("uninvite " + ", ".join(text(g) for g in args["remove_guests"]))
    if args.get("stop_repeating"):
        parts.append("stop it repeating")
    elif args.get("repeat"):
        parts.append("make it repeat")
    return parts


def question(name: str, args: dict[str, Any], *, called: str | None = None) -> str:
    """The read-back for ``name`` run with ``args``. ``called`` names the thing
    the arguments point at, when the caller looked it up."""
    if name == "calendar_add_event":
        guests = args.get("guests") or []
        invite = f", inviting {', '.join(text(g) for g in guests)}" if isinstance(guests, list) and guests else ""
        return f"Add {text(args.get('title'))} to your calendar for {spoken_time(args.get('start'))}{invite}?"
    if name == "calendar_change_event":
        which = called or "that event"
        if args.get("action") == "answer":
            return f"Tell them {_ANSWERS.get(str(args.get('answer')), 'your answer to')} {which}?"
        if args.get("action") == "delete":
            return f"Delete {which}?"
        parts = _event_changes(args)
        return f"Change {which}: {', '.join(parts)[:200]}?" if parts else f"Change {which}?"
    if name == "mail_reply":
        return f"Reply to {text(args.get('to'))}, saying: {str(args.get('text'))[:300]}. Send it?"
    if name == "remember":
        return f"Save to your memory: {text(args.get('content'), 200)}?"
    if name == "set_alarm":
        return f"Set {clock_words({'type': 'set_alarm', **args})}?"
    if name == "add_to_note":
        return f"Add {listed(note_texts(args))} to {called or 'that note'}?"
    if name == "create_note":
        return _new_note(args)
    if name == "use_item":
        values = args.get("args") if isinstance(args.get("args"), dict) else {}
        action = text(args.get("action") or "do that").replace("_", " ")
        where = f" in {called}" if called else ""
        return f"Should I {action}{where}: {', '.join(words(values))[:160]}?"
    values = args.get("args") if isinstance(args.get("args"), dict) else {}
    action = text(args.get("action") or "do that").replace("_", " ")
    return f"Should I {action}: {', '.join(words(values))[:160]}?"


def listed(things: list[str], most: int = 6) -> str:
    """"eggs and oat milk"; "eggs, milk, bread and 3 more"."""
    things = [text(t, 60) for t in things if str(t).strip()]
    if not things:
        return "nothing"
    if len(things) > most:
        return ", ".join(things[: most - 1]) + f" and {len(things) - most + 1} more"
    return things[0] if len(things) == 1 else ", ".join(things[:-1]) + " and " + things[-1]


def note_texts(args: dict[str, Any]) -> list[str]:
    """What ``add_to_note`` would add, as the tool reads its arguments."""
    from app.chat.tools.notes import _texts

    return _texts(args)


def _new_note(args: dict[str, Any]) -> str:
    title = text(args.get("title") or "", 80)
    items = [str(x) for x in args.get("items") or [] if str(x).strip()] if isinstance(args.get("items"), list) else []
    if items:
        return f"Make a list called {title} with {listed(items)}?" if title else f"Make a list with {listed(items)}?"
    if title:
        return f"Make a note called {title}?"
    return f"Make a note saying: {text(args.get('text') or '', 120)}?"


async def note_called(db, user: User, args: dict[str, Any]) -> tuple[str | None, str | None]:  # noqa: ANN001
    """Which note ``add_to_note`` would change, named the way the person
    knows it ("your Shopping note"), or why it can't. Looks only at notes
    they can open; "shopping list" with no such note is one that is made."""
    from app.chat.tools.base import ToolContext, ToolError
    from app.chat.tools.notes import _resolve
    from app.notes import shopping
    from app.notes.service import display_title

    ref = str(args.get("note") or "").strip()
    if not note_texts(args):
        return None, "there's nothing to add"
    if shopping.means_shopping(ref) and await shopping.find_note(db, user) is None:
        return "a new shopping list in Notes", None
    ctx = ToolContext(db=db, user=user, conversation_id=uuid.uuid4(), user_message_id=uuid.uuid4(), turn={})
    try:
        note = await _resolve(ctx, ref)
    except ToolError as e:
        return None, str(e)
    return f"your {text(display_title(note), 60)} note", None


async def cant_use(db, user: User, args: dict[str, Any]) -> tuple[str | None, str | None]:  # noqa: ANN001
    """Don't ask them to agree to something that can't work. Returns
    ``(problem, the file's name)``."""
    from app.chat.tools.base import ToolContext, ToolError
    from app.chat.tools.items import _find
    from app.items.registry import get_spec

    ctx = ToolContext(db=db, user=user, conversation_id=uuid.uuid4(), user_message_id=uuid.uuid4(), turn={})
    try:
        row, doc, access = await _find(ctx, args)
    except ToolError as e:
        return str(e), None
    spec = get_spec(doc.kind)
    action = spec.action(str(args.get("action") or "")) if spec else None
    if action is None or not (action.chat or action.writes or action.elsewhere):
        return "That file has no such action. Check read_item.", None
    if action.writes and access != "edit":
        return "They can only read that file.", None
    from app.items import service

    return None, service.title_of(row)


async def reply_to_whom(db, user: User, args: dict[str, Any]) -> tuple[dict[str, Any], str | None]:  # noqa: ANN001
    """Who a reply really goes to, from the email itself."""
    from app.chat.tools.mail import reply_address
    from app.mail.models import MailAccount, MailMessage

    try:
        row = await db.get(MailMessage, uuid.UUID(str(args.get("message_id"))))
    except ValueError:
        row = None
    account = await db.get(MailAccount, row.account_id) if row is not None else None
    if row is None or account is None or account.user_id != user.id:
        return args, "that email wasn't found"
    return {"message_id": str(row.id), "text": str(args.get("text") or "")[:4000], "to": row.from_name or reply_address(row)}, None


async def event_called(db, user: User, args: dict[str, Any]) -> tuple[str | None, str | None]:  # noqa: ANN001
    from fastapi import HTTPException

    from app.calendars import core

    try:
        eid = uuid.UUID(str(args.get("event_id")))
        ev, _member, _attendee = await core.load_event(db, eid, user)
    except (ValueError, HTTPException):
        return None, "that event wasn't found"
    return ev.title, None


async def _addressee(db, user: User, args: dict[str, Any]) -> tuple[str, bool, str | None]:  # noqa: ANN001
    """Who a Rooms message really goes to: ``(their name or the room's, whether
    it's a person, problem)``."""
    from sqlalchemy import func, or_, select

    to = str(args.get("to") or "").strip().lstrip("@")
    if to:
        n = to.lower()
        rows = (
            await db.execute(
                select(User).where(User.disabled.is_(False), or_(func.lower(User.username) == n, func.lower(User.email) == n))
            )
        ).scalars().all()
        if len(rows) != 1 or rows[0].id == user.id:
            return "", True, f"there's no one called {to[:60]} on this Promptly. Use find_person for their username"
        other = rows[0]
        return str((other.settings or {}).get("display_name") or other.username).strip()[:60], True, None
    room = " ".join(str(args.get("room") or "").split())[:60]
    return room, False, None if room else "say which room, or who to message"


async def _message(db, user: User, args: dict[str, Any]) -> tuple[str, str | None]:  # noqa: ANN001
    """A Rooms message, said back whole: "Message Sam on Promptly: '...' Send it?"."""
    text = " ".join(str(args.get("message") or "").split())[:400]
    called, person, problem = await _addressee(db, user, args)
    if problem:
        return "", problem
    return (f"Message {called} on Promptly" if person else f"Post in {called}") + f": “{text}” Send it?", None


def tasks_question(args: dict[str, Any], names: list[str]) -> str:
    """What ``my_tasks`` would change: "Remind you to ring the plumber on
    Tuesday 5 January at 9 AM?". ``names`` are the tasks' real titles."""
    do = args.get("do")
    due = str(args.get("due") or "").strip()
    when = f" for {spoken_time(due)}" if due and due.lower() not in _NO_DATE else ""
    again = f", repeating {text(args['repeat'], 40)}" if args.get("repeat") and str(args["repeat"]).lower() not in _NO_DATE else ""
    if do == "add":
        put = f" to {text(args['list'], 40)}" if args.get("list") else " to your tasks"
        note = f", note: {text(args['notes'], 120)}" if args.get("notes") else ""
        return f"Add {listed(names)}{put}{when}{again}{note}?"
    which = listed(names) if names else "all your overdue tasks"
    if do == "done":
        return f"Mark {which} as done?"
    if do == "reopen":
        return f"Put {which} back on your list?"
    parts = []
    if when:
        parts.append(f"move it to {spoken_time(due)}" if len(names) == 1 else f"move them to {spoken_time(due)}")
    elif due:
        parts.append("take its date off")
    if args.get("title"):
        parts.append(f"call it {text(args['title'])}")
    if args.get("list"):
        parts.append(f"put it in {text(args['list'], 40)}")
    if args.get("repeat"):
        parts.append("make it repeat " + text(args["repeat"], 40) if again else "stop it repeating")
    if args.get("notes"):
        parts.append(f"note: {text(args['notes'], 120)}")
    return f"Change {which}: {', '.join(parts)}?"


_NO_DATE = {"none", "never", "no date", "clear", "null"}


async def _tasks(db, user: User, args: dict[str, Any]) -> tuple[str, str | None]:  # noqa: ANN001
    from app.chat.tools.base import ToolContext
    from app.chat.tools.tasks import titles

    names = [str(t) for t in args.get("tasks") or []]
    if args.get("do") != "add" and names:
        ctx = ToolContext(db=db, user=user, conversation_id=uuid.uuid4(), user_message_id=uuid.uuid4(), turn={})
        names = await titles(ctx, names)
        if not names:
            return "", "that task wasn't found"
    return tasks_question(args, names), None


async def _tell(db, user: User, args: dict[str, Any]) -> tuple[str, str | None]:  # noqa: ANN001
    """Only someone on this Promptly can be told by voice."""
    from app.chat.tools import who
    from app.chat.tools.base import ToolContext, ToolError

    ctx = ToolContext(db=db, user=user, conversation_id=uuid.uuid4(), user_message_id=uuid.uuid4(), turn={})
    try:
        person = await who.one(ctx, args.get("who"))
    except ToolError as e:
        return "", str(e)
    if person.user is None:
        return "", f"{person.name} isn't on this Promptly, so they can't be messaged here"
    return await _message(db, user, {"to": person.user.username, "message": args.get("message")})


async def read_back(db, user: User, name: str, args: dict[str, Any]) -> tuple[str, str | None]:  # noqa: ANN001
    """``(question, problem)``. A problem means don't ask: it can't be done,
    and the model is told why instead."""
    if name == "post_to_room":
        return await _message(db, user, args)
    if name == "tell_person":
        return await _tell(db, user, args)
    if name == "my_tasks":
        return await _tasks(db, user, args)
    if name == "my_habits":
        from app.chat.tools.habits import question as about_habits

        return about_habits(args), None
    if name == "my_money":
        from app.chat.tools.money import question as about_money

        return about_money(args), None
    if name == "add_to_note":
        # Notes phase 2 (N2.4): named from the real note, or why it can't.
        called, problem = await note_called(db, user, args)
        return question(name, args, called=called), problem
    if name == "create_note":
        return question(name, args), None
    if name == "tick_note_items":
        from app.chat.holds import question as hold_question

        return hold_question(name, args), None
    if name == "mail_reply":
        shown, problem = await reply_to_whom(db, user, args)
        return question(name, shown), problem
    if name == "use_item":
        problem, called = await cant_use(db, user, args)
        return question(name, args, called=called), problem
    if name == "calendar_change_event":
        called, problem = await event_called(db, user, args)
        return question(name, args, called=called), problem
    return question(name, args), None


async def card(db, user: User, name: str, args: dict[str, Any]) -> dict[str, str] | None:  # noqa: ANN001
    """The same question for the screen, when it's about words that will be sent:
    who they go to, every word (:func:`read_back` shortens a long one to say
    it), and a short question to put above them. None: the question will do."""
    if name == "tell_person":
        from app.chat.tools import who
        from app.chat.tools.base import ToolContext, ToolError

        ctx = ToolContext(db=db, user=user, conversation_id=uuid.uuid4(), user_message_id=uuid.uuid4(), turn={})
        try:
            person = await who.one(ctx, args.get("who"))
        except ToolError:
            return None
        if person.user is None:
            return None
        args, name = {"to": person.user.username, "message": args.get("message")}, "post_to_room"
    if name == "post_to_room":
        called, person_, problem = await _addressee(db, user, args)
        words_, short = str(args.get("message") or ""), f"Send {called} this?" if person_ else f"Post this in {called}?"
    elif name == "mail_reply":
        shown, problem = await reply_to_whom(db, user, args)
        called, words_ = text(shown.get("to")), str(shown.get("text") or "")
        short = f"Send {called} this reply?"
    else:
        return None
    if problem or not words_.strip():
        return None
    return {"to": called, "text": words_.strip()[:4000], "short": short}


# What it says once a yes has run it.
_DONE = {
    "calendar_add_event": "Added.",
    "calendar_change_event": "Done.",
    "mail_reply": "Sent.",
    "fetch_url": "Here's the page.",
    "remember": "Saved.",
    "use_item": "Done.",
    "save_recipe": "Saved to Recipes.",
    # Held on a chat turn that read outside content (chat/holds.py).
    "post_to_room": "Sent.",
    "tell_person": "Sent.",
    "my_tasks": "Done.",
    "my_habits": "Done.",
    "my_money": "Added.",
    "create_note": "Saved.",
    "add_to_note": "Added.",
    "tick_note_items": "Done.",
    "change_note": "Done.",
    "remind_about_note": "Set.",
    "share_note": "Shared.",
    "draft_form": "Made the draft form. It's in Forms for you to check and send.",
    "timeline_day": "Here's what your timeline shows.",
    "timeline_visits": "Here's what your timeline shows.",
}


def done_line(name: str, *, ok: bool, error: str | None = None, said: str | None = None) -> str:
    """The spoken outcome of an approved change."""
    if not ok:
        reason = (error or "").strip().rstrip(".")
        return f"That didn't work: {reason[:160]}." if reason else "That didn't work."
    if said:
        return said
    return _DONE.get(name, "Done.")


DECLINED = "Okay, I'll leave it."
