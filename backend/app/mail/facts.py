"""What matters in an email: a day, a bill, a phone number, a file. One tap puts it in
Calendar, Tasks, Contacts or Files, and another takes it back.

By rules, and only what's sure: a wrong offer costs more trust than a missing one. The
email is read as text and never followed. What Suggestions already found in the same
conversation is the same thing here (one row in ``suggestions``), so taking it in one
place takes it in the other.
"""
from __future__ import annotations

import copy
import re
import uuid
from datetime import date, datetime, timedelta
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.suggestions.models import Suggestion

from . import bookings, hints, sorting
from .models import MailMessage

MAX_FACTS = 6
MAX_FILES = 3
FURTHEST = timedelta(days=400)

_CLOCK = re.compile(r"\b(?:at|from|@)\s*(?:about |around )?(?:(\d{1,2})(?:[:.](\d{2}))?\s?([ap])\.?m\b\.?|([01]?\d|2[0-3]):([0-5]\d)\b)", re.IGNORECASE)
_NOT_AHEAD = re.compile(r"\b(last|was|were|since|until|before|cancel\w*|postpon\w*|instead of|can'?t|cannot|won'?t|no longer|not)\b", re.IGNORECASE)
_SOON = re.compile(rf"\b(?:on|this|coming)\s+(?P<day>{bookings._DAY})\b|\b(?P<tomorrow>tomorrow)\b", re.IGNORECASE)  # noqa: SLF001
_DUE = re.compile(r"\b(?:due(?: date)?(?: on| by)?|pay(?:ment is due)? by|payable by|payment due(?: on| by)?|will be (?:debited|charged) on|direct debit on)\b" + bookings._GAP, re.IGNORECASE)  # noqa: SLF001
_PHONE_LABEL = re.compile(r"\b(?:phone|mobile|mob|cell|tel|ph|call me(?: on| at)?|my (?:new )?number(?: is)?|ring me(?: on| at)?|text me(?: on| at)?|reach me(?: on| at)?)\b\.?[ \t]*[:.\-]?[ \t]*(?:is |on |at )?(\+?\(?\d[\d ()\-.]{6,18}\d)", re.IGNORECASE)
_PHONE_LINE = re.compile(r"^[ \t]*(?:[mpt][.:]?[ \t]+)?(\+?\(?\d[\d ()\-.]{6,18}\d)[ \t]*$", re.IGNORECASE | re.MULTILINE)


_SPAN = re.compile(r"\bfrom\s+(?=[A-Z\d])", re.IGNORECASE)
_TO = re.compile(r"\s*(?:to|until|till|through|[-–])\s*", re.IGNORECASE)
# Where the writer will be, not something for you to go to.
_THEIRS = re.compile(r"\b(i'?m|i am|i'?ll be|we'?re|we are|we'?ll be|(is|are|be) (away|closed|shut)|away|closed|on leave|out of (the )?office|annual leave)\b", re.IGNORECASE)
_WANTED = re.compile(
    r"\b(?:(?:can|could|would|will) you (?:please |also |just )?|please (?:also )?)(?P<what>(?:send|return|reply|answer|confirm|let|fill|sign|bring|pay|book|rsvp|drop|post|complete|choose|pick)\b[^.?!\n]{0,90}?)\s*,?\s+(?:by|before|no later than)\s+(?:the end of\s+)?",
    re.IGNORECASE,
)
_ME = re.compile(r"\b(me|us)\b", re.IGNORECASE)


def _digits(value: str) -> str:
    return re.sub(r"\D", "", value)


def same_phone(a: str, b: str) -> bool:
    """0412 345 678 and +61 412 345 678 are one number."""
    a, b = _digits(a), _digits(b)
    return bool(a and b) and (a == b or (min(len(a), len(b)) >= 8 and a[-8:] == b[-8:]))


def phone_in(body: str) -> str:
    """The one phone number in it that says it's one. Two of them, and we can't know whose."""
    words = "\n".join(line for line in (body or "")[:8000].splitlines() if not line.lstrip().startswith(">"))
    words = re.split(r"\nOn .{6,200} wrote:", words)[0]
    found: list[str] = []
    for m in [*_PHONE_LABEL.finditer(words), *_PHONE_LINE.finditer(words)]:
        number = " ".join(m.group(1).split()).strip(" .-")
        n = len(_digits(number))
        if 8 <= n <= 15 and (number.startswith(("+", "0", "(")) or n in (10, 11)) and not re.fullmatch(r"(19|20)\d{6}", _digits(number)):
            if not any(same_phone(number, x) for x in found):
                found.append(number)
    return found[0] if len(found) == 1 else ""


def _clock(m: re.Match[str]) -> str:
    if m.group(4):
        return f"{int(m.group(4)):02d}:{m.group(5)}"
    hour, minute = int(m.group(1)), int(m.group(2) or 0)
    if not 1 <= hour <= 12 or minute > 59:
        return ""
    return f"{hour % 12 + (12 if m.group(3).lower() == 'p' else 0):02d}:{minute:02d}"


def when_in(body: str, sent: date, today: date) -> tuple[date, str] | None:
    """The one day with a time to it ("Friday 8 January at 6:30 pm"). None when there
    are two, when it's past, or when the sentence says it isn't on."""
    found: set[tuple[date, str]] = set()
    for sentence in re.split(r"(?<=[!?])\s+|(?<=[a-z]{3}\.)\s+(?=[A-Z])|\n+", sorting.new_words(body)[: hints.LOOK_AT]):
        clock = _CLOCK.search(sentence)
        if not clock or _NOT_AHEAD.search(sentence):
            continue
        at = _clock(clock)
        days = {d for d in (bookings._resolve(m, sent) for m in bookings._DATE.finditer(sentence)) if d}  # noqa: SLF001
        if not days:
            for m in _SOON.finditer(sentence):
                days.add(sent + timedelta(days=1) if m.group("tomorrow") else sent + timedelta(days=((bookings._DAYS[m.group("day").lower()] - sent.weekday() - 1) % 7) + 1))  # noqa: SLF001
        if len(days) > 1 or not at:
            return None
        found |= {(d, at) for d in days}
    if len(found) != 1:
        return None
    day, at = found.pop()
    return (day, at) if today <= day <= today + FURTHEST else None


def span_in(body: str, sent: date, today: date) -> tuple[date, date] | None:
    """The one stretch of days in it ("from Monday 11 to Wednesday 13 January" says it whole)."""
    found: set[tuple[date, date]] = set()
    words = sorting.new_words(body)[: hints.LOOK_AT]
    for sentence in re.split(r"(?<=[.!?])\s+(?=[A-Z])|\n\s*\n", words):
        for start in _SPAN.finditer(sentence):
            first = bookings._DATE.match(sentence, start.end())  # noqa: SLF001
            between = _TO.match(sentence, first.end()) if first else None
            last = bookings._DATE.match(sentence, between.end()) if between else None  # noqa: SLF001
            if not first or not last:
                continue
            a, b = bookings._resolve(first, sent), bookings._resolve(last, sent)  # noqa: SLF001
            if a is None or b is None or _NOT_AHEAD.search(sentence) or _THEIRS.search(sentence):
                return None
            found.add((a, b))
    if len(found) != 1:
        return None
    a, b = found.pop()
    return (a, b) if today <= a < b <= a + timedelta(days=31) and b <= today + FURTHEST else None


def wanted_in(body: str, sender: str, sent: date, today: date) -> tuple[date, str] | None:
    """What they ask you to do by a day they name: "could you send the form back by Monday 4 January"."""
    words = " ".join(sorting.new_words(body)[: hints.LOOK_AT].split())
    found: list[tuple[date, str]] = []
    for m in _WANTED.finditer(words):
        by = bookings._DATE.match(words, m.end())  # noqa: SLF001
        day = bookings._resolve(by, sent) if by else None  # noqa: SLF001
        if day:
            found.append((day, m.group("what")))
    if len(found) != 1 or not today <= found[0][0] <= today + FURTHEST:
        return None
    day, what = found[0]
    first = "them" if "@" in sender or not sender.strip() else sender.split()[0]
    what = _ME.sub(first, what).strip(" ,;:")
    return day, what[:1].upper() + what[1:]


def bill_in(subject: str, body: str, sent: date, today: date) -> tuple[date, str] | None:
    """When it's due, and how much. Only when the email says the day itself."""
    words = (body or "")[: hints.LOOK_AT]
    if hints.suggest(subject, words) != "bill":
        return None
    due = bookings._date_after(_DUE, words, sent)  # noqa: SLF001
    if due is None or not today <= due <= today + FURTHEST:
        return None
    from .lists import _AMOUNT_AFTER

    amount = _AMOUNT_AFTER.search(words)
    return due, amount.group(1).replace(" ", "") if amount else ""


def _event_title(subject: str, sender: str) -> str:
    base = re.sub(r"^(\s*(re|fwd?|fw)\s*:\s*)+", "", subject or "", flags=re.IGNORECASE).strip(" ?!.")
    return (base if 2 < len(base) <= 80 else "") or f"With {sender}"


def _day_words(day: date, today: date) -> str:
    if day == today:
        return "today"
    if day == today + timedelta(days=1):
        return "tomorrow"
    # "Sun 10 Jan" said in December is the one coming.
    return f"{day:%a} {day.day} {day:%b}" + (f" {day.year}" if abs((day - today).days) > 300 else "")


def _span_words(start: date, end: date, today: date) -> str:
    if (start.year, start.month) == (end.year, end.month) and start > today + timedelta(days=1):
        return f"{start:%a} {start.day} to {_day_words(end, today)}"
    return f"{_day_words(start, today)} to {_day_words(end, today)}"


def _time_words(at: str) -> str:
    hour, minute = int(at[:2]), at[3:]
    return f"{hour % 12 or 12}{'' if minute == '00' else ':' + minute} {'pm' if hour >= 12 else 'am'}"


async def _tz_today(user: User) -> date:
    from app.items.service import zone_for

    return datetime.now(zone_for(user)).date()


async def _look(db: AsyncSession, user: User, account_id: uuid.UUID, key: str, messages: list[MailMessage]) -> list[dict[str, Any]]:
    """Everything sure, with what taking it needs in ``do``."""
    from app.items.service import zone_for

    from .lists import named

    zone, today = zone_for(user), await _tz_today(user)
    own = await sorting.own_addresses(db, user.id)
    theirs = [m for m in reversed(messages) if m.from_addr.lower() not in own]
    thread = f"mail:{account_id}:{key}:"
    rows = (await db.execute(select(Suggestion).where(Suggestion.user_id == user.id, Suggestion.key.startswith(thread, autoescape=True)))).scalars().all()
    out: list[dict[str, Any]] = []
    url = f"/mail?open={account_id}/{key}"

    def add(kind: str, day: date, title: str, words: str, details: dict[str, Any]) -> None:
        out.append({"key": f"{thread}{kind}:{day.isoformat()}", "kind": kind, "words": words, "do": {"title": title[:200], "day": day, "details": details | {"url": url}}})

    if theirs:
        m = theirs[0]
        sent, sender = m.sent_at.astimezone(zone).date(), m.from_name or m.from_addr
        # Found by Suggestions, or taken here before: that's the one.
        for s in rows:
            d = s.details or {}
            if s.kind in ("event", "task") and (s.state == "done" or (s.state == "new" and s.day >= today)):
                at = f" at {_time_words(d['time'])}" if d.get("time") else ""
                words = f"{s.title}, {_day_words(s.day, today)}{at}" if s.kind == "event" else f"{s.title}, by {_day_words(s.day, today)}"
                out.append({"key": s.key, "kind": s.kind, "words": words, "do": None})
        put_away = f"{account_id}/{key}" in bookings._dismissed(user)  # noqa: SLF001
        invited = any(x.invite for x in messages)
        if not any(f["kind"] == "event" for f in out) and not invited and m.kind != "news" and not put_away:
            stay = bookings.read(m.subject, m.body_text, m.from_name, sent, today)
            when = when_in(m.body_text, sent, today) if stay is None and m.kind == "person" else None
            if stay:
                start, end = date.fromisoformat(stay["start"]), date.fromisoformat(stay["end"])
                add("event", start, stay["title"], f"{stay['title']}, {_span_words(start, end, today) if end != start else _day_words(start, today)}", {"end": stay["end"], "place": stay["location"], "from": sender[:120]})
            elif when:
                day, at = when
                title = _event_title(m.subject, sender)
                add("event", day, title, f"{title}, {_day_words(day, today)} at {_time_words(at)}", {"end": day.isoformat(), "time": at, "from": sender[:120]})
            elif m.kind == "person" and (span := span_in(m.body_text, sent, today)):
                title = _event_title(m.subject, sender)
                add("event", span[0], title, f"{title}, {_span_words(*span, today)}", {"end": span[1].isoformat(), "from": sender[:120]})
        if not any(f["kind"] == "task" for f in out):
            bill = bill_in(m.subject, m.body_text, sent, today)
            if bill:
                due, amount = bill
                title = f"Pay {sender}"
                add("task", due, title, f"{title}{' ' + amount if amount else ''}, by {_day_words(due, today)}", {"end": due.isoformat(), "note": amount, "from": sender[:120]})
            elif m.kind == "person" and (wanted := wanted_in(m.body_text, m.from_name, sent, today)):
                day, title = wanted
                add("task", day, title, f"{title}, by {_day_words(day, today)}", {"end": day.isoformat(), "from": sender[:120]})
        if m.kind == "person" or m.kind is None:
            number = phone_in(m.body_text)
            done = next((s for s in rows if s.kind == "phone" and s.state == "done"), None)
            if number and (done or not await _has_phone(db, user, m.from_addr, number)):
                out.append({"key": f"{thread}phone:{_digits(number)[-12:]}", "kind": "phone", "words": f"{sender}, {number}", "do": {"addr": m.from_addr, "name": m.from_name, "phone": number}})
    files = named([(m.id, m.message_id, m.attachments) for m in theirs if m.attachments])
    for f in [f for f in files if not f["name"].lower().endswith(".ics")][:MAX_FILES]:
        out.append({"key": f"{thread}file:{f['message_id'][:8]}:{f['part']}", "kind": "file", "words": f["name"], "do": f})
    held = {s.key: s for s in rows}
    for fact in out:
        row = held.get(fact["key"])
        fact["done"], fact["id"] = bool(row and row.state == "done"), str(row.id) if row and row.state == "done" else None
        fact["url"] = _made_url(row) if fact["done"] else None
    return out[:MAX_FACTS]


def _made_url(s: Suggestion) -> str | None:
    made = s.made or {}
    if made.get("event_id"):
        return f"/calendar?event={made['event_id']}"
    if s.kind == "file" and made.get("file_id"):
        return f"/files/f/{made['file_id']}"
    if s.kind == "phone" and made.get("file_id"):
        return f"/apps/contacts/{made['file_id']}?c={made.get('contact_id')}"
    return f"/apps/tasks/{made['file_id']}" if made.get("file_id") else None


async def for_thread(db: AsyncSession, user: User, account_id: uuid.UUID, key: str, messages: list[MailMessage]) -> list[dict[str, Any]]:
    return [{k: f[k] for k in ("key", "kind", "words", "done", "id", "url")} for f in await _look(db, user, account_id, key, messages)]


# ---- taking one


async def _contact(db: AsyncSession, user: User, addr: str) -> Any:
    from app.people.directory import _emails, directory

    return next((p for p in await directory(db, user) if p.contact and addr.lower() in _emails(p.contact)), None)


async def _has_phone(db: AsyncSession, user: User, addr: str, number: str) -> bool:
    person = await _contact(db, user, addr)
    return person is not None and any(same_phone(x.get("value") or "", number) for x in person.contact.get("phones", []))


async def _contacts_action(db: AsyncSession, user: User, file_id: uuid.UUID | None, action: str, args: dict[str, Any]) -> tuple[str, Any]:
    from app.items import service
    from app.items.registry import get_spec

    if file_id is None:
        row, _ = await service.open_app(db, user, "contacts")
        file_id = row.id
    row, doc, _access = await service.load(db, user, file_id, need="edit", lock=True)
    spec = get_spec("contacts")
    data = copy.deepcopy(doc.data)
    outcome = await service.run_action(service.make_context(db, user, row.id, spec), spec, data, action, args)
    await service.save_data(db, user, row, doc, data, base_revision=None)
    return str(row.id), outcome


async def _hold(db: AsyncSession, user: User, account_id: uuid.UUID, fact: dict[str, Any], *, title: str, day: date, details: dict[str, Any], state: str = "new", made: dict[str, Any] | None = None) -> uuid.UUID:
    values = {"title": title[:200], "day": day, "details": details, "state": state, "made": made}
    return (await db.execute(
        insert(Suggestion).values(id=uuid.uuid4(), user_id=user.id, account_id=account_id, key=fact["key"][:200], kind=fact["kind"], **values)
        .on_conflict_do_update(constraint="uq_suggestions_user_key", set_=values).returning(Suggestion.id)
    )).scalar_one()


async def take(db: AsyncSession, user: User, account_id: uuid.UUID, key: str, messages: list[MailMessage], fact_key: str, save_file: Any) -> dict[str, Any]:
    """Found again here, never taken from what the page sends. ``save_file(message, part)``
    puts an attachment in Files."""
    from app.items.spec import ActionError
    from app.suggestions import service as suggestions

    fact = next((f for f in await _look(db, user, account_id, key, messages) if f["key"] == fact_key), None)
    if fact is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="That isn't in this email any more.")
    if fact["done"]:
        return {"id": fact["id"], "url": fact["url"]}
    do = fact["do"]
    if fact["kind"] in ("event", "task"):
        sid = await db.scalar(select(Suggestion.id).where(Suggestion.user_id == user.id, Suggestion.key == fact_key)) if do is None else await _hold(db, user, account_id, fact, title=do["title"], day=do["day"], details=do["details"])
        got = await suggestions.accept(db, user, sid)
        return {"id": str(sid), "url": got["url"]}
    today = await _tz_today(user)
    if fact["kind"] == "phone":
        person = await _contact(db, user, do["addr"])
        try:
            if person is not None:
                file_id, _ = await _contacts_action(db, user, person.file_id, "update_contact", {"contact_id": person.contact["id"], "add_phones": [{"label": "mobile", "value": do["phone"]}]})
                made = {"file_id": file_id, "contact_id": person.contact["id"], "phone": do["phone"]}
            else:
                file_id, outcome = await _contacts_action(db, user, None, "add_contacts", {"contacts": [{
                    "full_name": do["name"] or do["addr"].split("@")[0], "emails": [{"label": "home", "value": do["addr"]}], "phones": [{"label": "mobile", "value": do["phone"]}],
                }]})
                person = await _contact(db, user, do["addr"])
                made = {"file_id": file_id, "contact_id": person.contact["id"] if person else None, "phone": do["phone"], "new": True}
        except ActionError as e:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(e)) from None
    else:
        saved = await save_file(uuid.UUID(do["message_id"]), do["part"])
        made = {"file_id": str(saved.id)}
    sid = await _hold(db, user, account_id, fact, title=fact["words"], day=today, details={}, state="done", made=made)
    await db.commit()
    row = await db.get(Suggestion, sid, populate_existing=True)
    return {"id": str(sid), "url": _made_url(row)}


async def take_back(db: AsyncSession, user: User, fact_id: uuid.UUID) -> None:
    from app.items import service
    from app.items.spec import ActionError
    from app.suggestions import service as suggestions

    row = await db.scalar(select(Suggestion).where(Suggestion.id == fact_id, Suggestion.user_id == user.id))
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="That's already undone.")
    if row.kind in ("event", "task"):
        await suggestions.undo(db, user, fact_id)
        return
    made = row.made or {}
    if row.kind == "phone" and made.get("contact_id"):
        try:
            if made.get("new"):
                await _contacts_action(db, user, uuid.UUID(made["file_id"]), "delete_contact", {"contact_ids": [made["contact_id"]]})
            else:
                await _contacts_action(db, user, uuid.UUID(made["file_id"]), "update_contact", {"contact_id": made["contact_id"], "remove_values": [made["phone"]]})
        except (ActionError, service.ItemError, service.ItemNotFound):
            pass  # Gone from Contacts already.
    elif row.kind == "file" and made.get("file_id"):
        from app.files.router import trash_file

        try:
            await trash_file(uuid.UUID(made["file_id"]), db, user)
        except HTTPException:
            pass  # Gone from Files already.
        row = await db.get(Suggestion, fact_id, populate_existing=True)
    if row is not None:
        await db.delete(row)
    await db.commit()
