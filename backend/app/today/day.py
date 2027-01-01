"""The brief for one person, now: gathers what ``brief.py`` needs from what
Today already read, asks a model to say it if they turned that on (``say.py``),
and does what its one button promises.

Who says it. Off by default. With ``user.settings["brief"] = {provider_id,
model_id, mail}`` one small call a day is made, beside the page and never in
front of it: Today shows its own sentences until the model's are there and have
been checked, and goes on showing them if they never come. They stay for the
day. Each sentence is kept only while every line it says still holds; when one
doesn't, the rules say that part. Another call is made only when something that
matters came up since (:data:`RENEWS`), and never more than :data:`MOST_CALLS`.

Who gets a button. A task, a birthday, a place to be: the person's own things.
An email gives one only when it comes from somebody in their Contacts, and then
only "Reply". Nothing written by somebody else is ever an instruction here.
"""
from __future__ import annotations

import asyncio
import copy
import hashlib
import logging
import re
import uuid
from datetime import date, datetime, time, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import HTTPException, status
from sqlalchemy import select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

from . import brief, say
from .core import _primary, item_url, occurrences_between, trouble, zone_of
from .models import TodayBrief

logger = logging.getLogger("promptly.today.brief")

UTC = timezone.utc
SETTING, OFFER_CLOSED = "brief", "brief_offer_closed"
MOST_CALLS = 3
APART = timedelta(hours=1)
TIMEOUT_S = 45.0
RENEWS = frozenset({"clash", "tight", "double", "trip"})
# After "Not now" there's no other button for a while.
QUIET = timedelta(hours=3)
KEPT_DAYS = 90
# How many people "Waiting for you" names; the tile shows three.
MOST_WAITING = 50

ONLINE = re.compile(r"https?:|\b(zoom|teams|meet|webex|skype|discord|online|virtual|remote|phone|call|video)\b", re.IGNORECASE)
_PRESENT = re.compile(r"\b(gift|present|something for|buy|order|birthday|card|flowers|voucher|cake)\b", re.IGNORECASE)
_NAME = re.compile(r"^[^\W\d_][^\W\d_.'’-]*(?: [^\W\d_][^\W\d_.'’-]*\.?){0,3}$")

# The parts whose trouble the brief owns up to, in words.
READS = {"events": "your calendar", "tasks": "your tasks", "budget": "your budget", "contacts": "your contacts", "people": "your contacts", "mail": "your mail", "trip": "your trips"}
GAP_IN = {"events": "events", "trip": "events", "tasks": "tasks", "budget": "bills", "contacts": "birthdays", "people": "birthdays", "mail": "mail"}


# ------------------------------------------------------------------- gather


def _local(iso: str, tz: ZoneInfo) -> datetime | None:
    try:
        at = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
    except ValueError:
        return None
    return (at if at.tzinfo else at.replace(tzinfo=UTC)).astimezone(tz)


def twelve_hours(user: User, tz: ZoneInfo) -> bool:
    """Their time format (Account -> Units & time). On "auto": most of Europe
    says 15:00, the rest of the places English is spoken says 3."""
    set_ = (user.settings or {}).get("clock")
    if set_ in ("12h", "24h"):
        return set_ == "12h"
    return not str(tz).startswith("Europe/") or str(tz) in ("Europe/London", "Europe/Dublin")


async def _events(db: AsyncSession, user: User, now: datetime, tz: ZoneInfo) -> tuple[list[dict], list[dict]]:
    """Today's events, and who else is down for two of them at once."""
    today = now.date()
    me = str(user.id)
    rows, shared = [], {}
    seen = await occurrences_between(db, user, today, today, tz)
    if seen:
        from app.calendars.models import CalMember

        ids = {uuid.UUID(o["calendar_id"]) for o, _, _ in seen}
        members = (await db.execute(select(CalMember.calendar_id, CalMember.user_id).where(CalMember.calendar_id.in_(ids)))).all()
        for cid, uid in members:
            shared.setdefault(str(cid), set()).add(str(uid))
    for o, first, last in seen:
        going = {a["user_id"] for a in o.get("attendees") or [] if a["status"] != "declined"}
        whole = bool(o.get("all_day"))
        start, end = (today, today) if whole else (_local(o["start"], tz), _local(o["end"], tz))
        if start is None or end is None:
            continue
        location = str(o.get("location") or "").strip()
        rows.append({
            "id": o["id"], "title": o["title"] or "Untitled event", "start": start, "end": end, "all_day": whole, "continues": first < today,
            "last_day": last if last > today else None, "url": f"/calendar?event={o['event_id']}", "location": location,
            "outing": bool(location) and not ONLINE.search(location),
            # On a shared calendar others' things show too. Yours: you're going, or
            # you made it and it isn't for somebody else.
            "mine": me in going or (not going and (o.get("created_by") == me or len(shared.get(o["calendar_id"], ())) <= 1)),
            "going": going,
        })
    double = []
    timed = sorted((e for e in rows if not e["all_day"] and not e["continues"]), key=lambda e: e["start"])
    for i, a in enumerate(timed):
        for b in timed[i + 1:]:
            both = (a["going"] & b["going"]) - {me}
            if both and b["start"] < a["end"] and b["end"] > now and a["title"].casefold() != b["title"].casefold():
                double += [{"user_id": u, "a": a, "b": b} for u in sorted(both)]
    if double:
        from .core import first_name

        ids = {uuid.UUID(x["user_id"]) for x in double}
        names = {str(u.id): first_name(u) for u in (await db.execute(select(User).where(User.id.in_(ids)))).scalars()}
        double = [{**x, "who": names[x["user_id"]]} for x in double if names.get(x["user_id"])]
    return rows, double


def _shifts(sec: dict[str, Any], today: date, tz: ZoneInfo) -> list[dict]:
    out = []
    for i, s in enumerate((sec.get("work") or {}).get("shifts") or []):
        if not s.get("start") or not s.get("end"):
            continue
        try:
            a, b = (datetime.combine(today, time.fromisoformat(s[k]), tzinfo=tz) for k in ("start", "end"))
        except ValueError:
            continue
        name = " ".join(w for w in str(s.get("roster") or "").split() if w.lower() not in ("roster", "shift", "shifts"))
        out.append({"id": f"shift{i}", "title": f"{name} shift".strip().capitalize() if not name else f"{name} shift", "start": a, "end": b if b > a else b + timedelta(days=1),
                    "url": s.get("url"), "mine": True})
    return out


async def _tight(db: AsyncSession, user: User, events: list[dict], now: datetime) -> list[dict]:
    """The next two places too far apart for the time between them. Only when
    the map is there, which it is if Today could say when to leave."""
    from app.maps.today import _cached_trip, origin

    ahead = sorted((e for e in events if e.get("outing") and e.get("mine") and e["end"] > now), key=lambda e: e["start"])
    out: list[dict] = []
    for a, b in list(zip(ahead, ahead[1:]))[:2]:
        gap = b["start"] - a["end"]
        if not timedelta(0) <= gap <= timedelta(minutes=90) or a["location"].casefold() == b["location"].casefold():
            continue
        start = await origin(db, user, now)
        there = await _cached_trip(db, user, start, a["location"], False) if start else None
        on = await _cached_trip(db, user, {"lat": there["lat"], "lon": there["lon"], "name": there["name"]}, b["location"], False) if there else None
        if on and timedelta(minutes=on["minutes"]) > gap and on["minutes"] >= 5:
            out.append({"a": a, "b": b, "minutes": on["minutes"]})
    return out


def _close(c: dict) -> bool:
    """Somebody you'd want to have a present for."""
    return bool(c.get("favorite") or c.get("cadence_days") or any(str(t).lower() in ("family", "friend", "friends", "close") for t in c.get("tags") or []))


async def _people(db: AsyncSession, user: User, out: dict, today: date) -> tuple[list[dict], dict[str, str]]:
    """Birthdays of the coming week, with whether something was arranged, and
    the email addresses of everyone you know."""
    from app.items.kinds.contacts import logic as L
    from app.suggestions import service as suggestions

    found = await _primary(db, user, "contacts", out)
    if not found:
        return [], {}
    data = found[1].data or {}
    by_id = {c["id"]: c for c in data.get("contacts", [])}
    known = {}
    for c in by_id.values():
        for e in c.get("emails") or []:
            if e.get("value"):
                known[str(e["value"]).strip().lower()] = L.display_name(c)
    dates = [x for x in L.upcoming_dates(data, today, 7) if x["kind"] in ("birthday", "anniversary")]
    if not dates:
        return [], known
    base = item_url("contacts", found[0].id)
    tasks = await _primary(db, user, "tasks", out)
    lately = (today - timedelta(days=60)).isoformat()
    words = [f"{t.get('title') or ''} {t.get('notes') or ''}".casefold() for t in ((tasks[1].data or {}).get("tasks") or [] if tasks else [])
             if not t.get("done") or (t.get("done_at") or "") >= lately]
    answered = await suggestions.answered(db, user)
    rows = []
    for x in dates:
        c = by_id.get(x["contact_id"]) or {}
        names = {n.casefold() for n in (c.get("first"), c.get("nickname"), x["name"]) if n and len(n) > 1}
        arranged = (
            any(_PRESENT.search(w) and any(re.search(rf"\b{re.escape(n)}\b", w) for n in names) for w in words)
            or any(g.get("done") or (g.get("added") or "") >= lately for g in c.get("gifts") or [])
            or suggestions.birthday_key(x["contact_id"], int(x["date"][:4])) in answered
        )
        rows.append({"kind": x["kind"], "name": x["name"], "in_days": x["in_days"], "contact_id": x["contact_id"], "close": _close(c), "sorted": arranged,
                     "url": f"{base}?c={x['contact_id']}"})
    return rows, known


ASKED_AFTER, ASKED_WITHIN = timedelta(hours=20), timedelta(days=14)
_QUOTED = re.compile(r"^\s*(>|on .{5,120} wrote:|-{2,} ?(original message|forwarded)|from: )", re.IGNORECASE)


def asks(body: str) -> bool:
    """Whether an email asks something in its own words, not in what it quotes."""
    for row in (body or "")[:4000].splitlines():
        if _QUOTED.match(row):
            return False
        # A question mark inside an address isn't a question.
        if "?" in re.sub(r"\S*(?:://|www\.)\S*", "", row):
            return True
    return False


async def _waiting(db: AsyncSession, user: User, sec: dict[str, Any], known: dict[str, str], now: datetime, tz: ZoneInfo) -> list[dict]:
    """Who is waiting for an answer: what Mail's sorting found, if it's on, and
    otherwise somebody you know who asked something a day or more ago. Only
    ever who and since when, never what the email says."""
    m = sec.get("mail")
    if m is None and not known:
        return []
    out = []
    if (user.settings or {}).get("mail_triage"):
        for x in (m or {}).get("items") or []:
            at = _local(x.get("at") or "", tz)
            addr = str(x.get("addr") or "").lower()
            if at is None:
                continue
            name = known.get(addr) or str(x.get("from") or "")
            if addr not in known and not _NAME.match(name):
                continue  # a sender that reads like a sentence says nothing here
            out.append({"key": f"{x['url']}:{int(at.timestamp())}", "name": name, "known": addr in known, "since": at, "url": x["url"]})
        return out
    if not known:
        return []
    from app.mail.lists import not_put_elsewhere
    from app.mail.router import _my_account_ids

    accounts = await _my_account_ids(db, user)
    if not accounts:
        return []
    rows = (await db.execute(text(
        "SELECT m.account_id, m.thread_key, m.from_addr, m.sent_at, left(m.body_text, 4000) AS body FROM ("
        "  SELECT DISTINCT ON (account_id, thread_key) * FROM mail_messages WHERE account_id = ANY(:accounts) ORDER BY account_id, thread_key, sent_at DESC"
        f") m JOIN mail_folders f ON f.id = m.folder_id WHERE f.role = 'inbox' AND NOT m.answered AND m.unsubscribe = '' AND m.invite IS NULL AND m.needs_reply IS DISTINCT FROM false AND {not_put_elsewhere('m')} "
        "AND lower(m.from_addr) = ANY(:known) AND m.sent_at BETWEEN :since AND :before AND EXISTS ("
        "  SELECT 1 FROM mail_accounts a, jsonb_array_elements(m.to_addrs) t WHERE a.id = m.account_id AND lower(t->>'addr') = lower(a.email)) "
        "ORDER BY m.sent_at DESC LIMIT 30"
    ), {"accounts": accounts, "known": list(known), "since": now - ASKED_WITHIN, "before": now - ASKED_AFTER})).all()
    for r in rows:
        if asks(r.body):
            url = f"/mail?open={r.account_id}/{r.thread_key}"
            out.append({"key": f"{url}:{int(r.sent_at.timestamp())}", "name": known[r.from_addr.lower()], "known": True, "asked": True,
                        "since": r.sent_at.astimezone(tz), "url": url})
    return out


def _coming(out: dict[str, Any], tz: ZoneInfo) -> list[dict]:
    rows = []
    for c in out.get("coming") or []:
        # Appointments here are Health's: not the brief's business.
        if c["kind"] not in ("event", "shift", "trip"):
            continue
        d = date.fromisoformat(c["date"])
        at = datetime.combine(d, time.fromisoformat(c["time"]), tzinfo=tz) if c.get("time") else None
        title = c["title"].removesuffix(" starts") if c["kind"] == "trip" else c["title"].replace("Shift · ", "", 1) + " shift" if c["kind"] == "shift" else c["title"]
        rows.append({"date": d, "at": at, "kind": c["kind"], "title": title, "url": c["url"]})
    return rows


async def gather(db: AsyncSession, user: User, out: dict[str, Any]) -> dict[str, Any]:
    """What ``brief.facts`` reads, from what Today made (``core.build``, and
    ``hub.extend`` where it ran) and a few looks of its own. Each may fail alone."""
    from .weather import forecast, hours

    tz = zone_of(user)
    now = datetime.fromisoformat(out["now"]).astimezone(tz)
    today = now.date()
    sec = out["sections"]
    raw: dict[str, Any] = {"now": now, "h12": twelve_hours(user, tz), "calendar": "events" in sec, "events": [], "coming": _coming(out, tz)}

    try:
        raw["events"], raw["double"] = await _events(db, user, now, tz) if "events" in sec else ([], [])
    except Exception:  # noqa: BLE001
        await trouble(db, user, out, "events")
    raw["events"] += _shifts(sec, today, tz)
    raw["calendar"] = raw["calendar"] or bool(raw["events"])

    nxt = (sec.get("maps") or {}).get("next")
    by = _local(nxt["leave_by"], tz) if nxt else None
    if nxt and by:
        raw["leave"] = {"title": nxt["title"], "by": by, "minutes": nxt["minutes"], "url": nxt["url"]}
        try:
            raw["tight"] = await _tight(db, user, raw["events"], now)
        except HTTPException:
            pass  # the map went away
        except Exception:  # noqa: BLE001
            await trouble(db, user, out, "tight")

    raw["tasks"] = sec.get("tasks")
    work = sec.get("work") or {}
    if work.get("due_count"):
        due = [c for c in work.get("cards") or [] if c.get("due") and c["due"] <= today.isoformat()]
        raw["cards"] = {"count": work["due_count"], "title": due[0]["title"] if due else "", "url": due[0]["url"] if due else "/workspaces"}
    b = sec.get("budget") or {}
    raw["money"] = b if b.get("ok") else None
    raw["bills"] = [{**x, "date": date.fromisoformat(x["date"]), "url": b.get("url")} for x in b.get("bills") or [] if x.get("kind") == "bill"]

    known: dict[str, str] = {}
    try:
        raw["people"], known = await _people(db, user, out, today)
    except Exception:  # noqa: BLE001
        await trouble(db, user, out, "people")
    try:
        raw["waiting"] = await _waiting(db, user, sec, known, now, tz)
    except Exception:  # noqa: BLE001
        await trouble(db, user, out, "mail")

    t = sec.get("trip")
    if t:
        departs = []
        for m in t.get("departs") or []:
            at = _local(m["at"], tz)
            if at:
                departs.append({"title": m["title"], "at": at, "clock": time.fromisoformat(m["time"])})
        raw["trip"] = {**t, "departs": departs}
    try:
        data = await forecast(db, user, wait=False)
        raw["weather"] = hours(data, now) if data else None
    except Exception:  # noqa: BLE001
        await trouble(db, user, out, "weather")
    session = next((s for s in (sec.get("workout") or {}).get("sessions") or [] if s.get("status") == "planned"), None)
    if session:
        raw["workout"] = {"name": session["name"], "url": sec["workout"]["url"]}
    try:
        raw["sleep"] = await _slept(db, user, out, now)
    except Exception:  # noqa: BLE001
        await trouble(db, user, out, "health")
    raw["failed"] = set(out.get("failed") or ())
    return raw


async def _slept(db: AsyncSession, user: User, out: dict[str, Any], now: datetime) -> dict[str, Any] | None:
    """The night, if anything recorded it. What the page in Health says, short."""
    if not 4 <= now.hour < 18:
        return None
    from app.items.kinds.health import detail, nights, phones

    from .core import _primary, item_url

    found = await _primary(db, user, "health", out)
    if not found or not (found[1].data or {}).get("sources"):
        return None  # no watch: what they type about their night, they know
    row, doc = found
    n = await detail.night_of(db, row.id, doc.data, now.date(), now)
    if n is None:
        # It may still be on the phone: the next look at Today has it then.
        await phones.ask(user.id)
        return None
    use = n["usual"]
    diff = n["h"] - use["h"] if use else None
    return {
        "level": n["level"], "why": n["why"], "long": nights.long(n["h"]), "than": nights._than(diff) or None,
        "awake": nights.said(n["phases"]["awake"]) if n["phases"] and n["phases"]["awake"] >= 20 else None,
        "url": item_url("health", row.id) + "?look=sleep",
    }


# --------------------------------------------------------------- who says it


def choice(user: User) -> dict[str, Any] | None:
    """The model they picked to word it, when they turned that on."""
    got = (user.settings or {}).get(SETTING)
    return got if isinstance(got, dict) and got.get("provider_id") and got.get("model_id") else None


def offer(user: User) -> dict[str, str] | None:
    """Somebody who already has a model at work on their mail or suggestions can
    have it word the brief with one tap. Asked once."""
    s = user.settings or {}
    if choice(user) or s.get(OFFER_CLOSED):
        return None
    for key in ("suggestions", "mail_triage"):
        got = s.get(key)
        if isinstance(got, dict) and got.get("provider_id") and got.get("model_id"):
            return {"provider_id": str(got["provider_id"]), "model_id": str(got["model_id"])}
    return None


def sig(f: brief.Fact) -> str:
    return hashlib.sha256(f.text.encode()).hexdigest()[:16]


def for_model(chosen: list[brief.Fact], picked: dict[str, Any]) -> list[brief.Fact]:
    """The lines the model gets. Who's waiting comes out of their mail, so only
    when they said yes to that too."""
    return [f for f in chosen if not f.local and (f.kind != "waiting" or picked.get("mail"))]


def _by(picked: dict[str, Any]) -> str:
    return f"{picked['provider_id']}/{picked['model_id']}" + ("+mail" if picked.get("mail") else "")


def merge(chosen: list[brief.Fact], said: dict[str, Any] | None) -> tuple[list[dict[str, Any]], bool]:
    """The lines to show: the model's sentences as far as all they say still
    holds, the rules' own for the rest. And whether any of it is the model's."""
    now = {f.key: f for f in chosen}
    items = []
    for x in (said or {}).get("items") or []:
        if all(k in now and sig(now[k]) == s for k, s in x["facts"]):
            items.append(x)
    held = {k for x in items for k, _ in x["facts"]}

    def own(f: brief.Fact) -> dict[str, Any]:
        return {"facts": [f.key], "section": f.section, "parts": [[t, u] for t, u in f.parts]}

    out, placed = [], False
    for f in chosen:
        if f.key not in held:
            out.append(own(f))
        elif not placed:
            # Its sentences stay together, in the order it chose.
            out += [{"facts": [k for k, _ in x["facts"]], "section": now[x["facts"][0][0]].section, "parts": x["parts"]} for x in items]
            placed = True
    return out, bool(items)


_writing: dict[uuid.UUID, asyncio.Task] = {}


def _due(row: TodayBrief | None, picked: dict[str, Any], lines: list[brief.Fact], now: datetime) -> bool:
    """Whether to ask the model (again)."""
    if len(lines) < 2:
        return False  # nothing to put together
    if row is None or row.asked == 0:
        return True
    if row.asked >= MOST_CALLS:
        return False
    if (row.said or {}).get("by") != _by(picked):
        return True  # another model since
    if row.asked_at and now - row.asked_at < APART:
        return False
    told = {k for k, _ in (row.said or {}).get("given") or []}
    return any(f.kind in RENEWS and f.weight >= 80 and f.key not in told for f in lines)


async def _row(db: AsyncSession, user_id: uuid.UUID, today: date) -> TodayBrief | None:
    row = await db.get(TodayBrief, user_id, populate_existing=True)
    if row is not None and row.day < today:
        # A new day. In one statement, so two pages opened at once start it once.
        # (Never back to an old one: changing the clock to and fro asks no extra calls.)
        old = (today - timedelta(days=KEPT_DAYS)).isoformat()
        kept = {k: d for k, d in (row.put_away or {}).items() if str(d) >= old}
        await db.execute(
            update(TodayBrief).where(TodayBrief.user_id == user_id, TodayBrief.day < today)
            .values(day=today, said=None, asked=0, offered={}, put_away=kept).execution_options(synchronize_session=False)
        )
        await db.commit()
        row = await db.get(TodayBrief, user_id, populate_existing=True)
    return row


async def _claim(db: AsyncSession, user_id: uuid.UUID, today: date) -> bool:
    """One more call today, counted before it's made. False: that was the last."""
    await db.execute(insert(TodayBrief).values(user_id=user_id, day=today).on_conflict_do_nothing())
    got = await db.execute(
        update(TodayBrief).where(TodayBrief.user_id == user_id, TodayBrief.day >= today, TodayBrief.asked < MOST_CALLS)
        .values(asked=TodayBrief.asked + 1, asked_at=datetime.now(UTC)).returning(TodayBrief.asked).execution_options(synchronize_session=False)
    )
    ok = got.first() is not None
    await db.commit()
    return ok


async def write(user_id: uuid.UUID, picked: dict[str, Any], lines: list[brief.Fact], today: date) -> None:
    """Ask, check and keep. Whatever goes wrong, Today has its own words."""
    from app.database import SessionLocal
    from app.files.editor_ai import complete, resolve_model
    from app.models_config.provider import ChatMessage

    kept: dict[str, Any] = {"by": _by(picked), "items": None, "given": [[f.key, sig(f)] for f in lines]}
    try:
        async with SessionLocal() as db:
            user = await db.get(User, user_id)
            if user is None or not await _claim(db, user_id, today):
                return
            provider, model_id = await resolve_model(db, user, uuid.UUID(str(picked["provider_id"])), picked["model_id"])
            await db.commit()
        # No session is held while the model thinks.
        answer = await complete(
            provider, model_id, source="brief", system=say.SYSTEM, messages=[ChatMessage(role="user", content=say.question(lines))],
            max_tokens=700, temperature=0.2, timeout=TIMEOUT_S, user=user,
        )
        signs = {f.key: sig(f) for f in lines}
        kept["items"] = [{"facts": [[k, signs[k]] for k in x["facts"]], "parts": x["parts"]} for x in say.read(answer, lines)]
    except say.Off as e:
        kept["off"] = str(e)
        logger.info("the model's brief wasn't used: %s", e)
    except Exception as e:  # noqa: BLE001
        kept["off"] = "no answer"
        logger.info("no brief from the model: %s %s", type(e).__name__, getattr(e, "status_code", ""))
    async with SessionLocal() as db:
        await db.execute(update(TodayBrief).where(TodayBrief.user_id == user_id, TodayBrief.day == today).values(said=kept).execution_options(synchronize_session=False))
        await db.commit()


def start(user_id: uuid.UUID, picked: dict[str, Any], lines: list[brief.Fact], today: date) -> None:
    if user_id in _writing:
        return
    task = asyncio.create_task(write(user_id, picked, lines, today), name="today_brief")
    _writing[user_id] = task
    task.add_done_callback(lambda _t: _writing.pop(user_id, None))


# --------------------------------------------------------------- on the page


async def in_chats(db: AsyncSession, user: User, out: dict[str, Any]) -> list[dict]:
    """The people waiting in Rooms and in chats of other apps, in the shape of
    ``_waiting``. Kept apart from it, since "Read me my day" doesn't get them:
    what that says is kept in a conversation a model reads."""
    if "chats" not in out:
        from app.rooms import waiting

        tz = zone_of(user)
        try:
            out["chats"] = [{**w, "since": w["since"].astimezone(tz), "known": True, "chat": True} for w in await waiting.people(db, user, datetime.fromisoformat(out["now"]))]
        except Exception:  # noqa: BLE001
            out["chats"] = []
            await trouble(db, user, out, "waiting")
    return out["chats"]


async def who_waits(db: AsyncSession, user: User, out: dict[str, Any], raw: dict[str, Any] | None) -> dict[str, Any] | None:
    """"Waiting for you" on the board: Mail's and the chats' in one list, the
    longest first, one line for each person. Who, where and since when; never
    what they wrote. ``raw``: what the brief gathered, if it was asked for."""
    if raw is None:
        tz, now, known = zone_of(user), datetime.fromisoformat(out["now"]), {}
        try:
            _dates, known = await _people(db, user, out, now.astimezone(tz).date())
            mail = await _waiting(db, user, out["sections"], known, now, tz)
        except Exception:  # noqa: BLE001
            mail = []
            await trouble(db, user, out, "mail")
    else:
        mail = [w for w in raw.get("waiting") or [] if not w.get("chat")]
    rows = [{**w, "key": f"mail:{w['url'].partition('open=')[2]}", "app": "mail", "app_name": "Mail"} for w in mail] + await in_chats(db, user, out)
    rows.sort(key=lambda w: w["since"])
    seen: set[str] = set()
    people = []
    for w in rows:
        # The same person by email and in a chat, by the name you have for them.
        name = " ".join(str(w["name"]).split())[:60]
        if not name or (w.get("known") and name.casefold() in seen):
            continue
        if w.get("known"):
            seen.add(name.casefold())
        people.append({**{k: w.get(k) for k in ("key", "app", "app_name", "url", "avatar_url", "color", "where")}, "name": name, "since": w["since"].isoformat()})
    return {"people": people[:MOST_WAITING], "total": len(people)} if people else None


async def no_reply(db: AsyncSession, user: User, key: str) -> list[dict[str, Any]]:
    """"No reply needed", for one line of "Waiting for you". What it changed in
    the mailbox comes back, for Undo."""
    what, _, which = key.partition(":")
    if what == "room":
        from app.rooms import waiting

        await waiting.no_reply(db, user, _uuid(which))
        await db.commit()
        return []
    account_id, thread = await _thread(db, user, what, which)
    from app.mail.router import _act_on

    was = (await db.execute(text("SELECT id, needs_reply, waiting, owed FROM mail_messages WHERE account_id = :a AND thread_key = :k"), {"a": account_id, "k": thread})).all()
    await _act_on(db, account_id, [thread], "no_reply")
    await db.commit()
    return [{"id": str(r.id), "needs_reply": r.needs_reply, "waiting": r.waiting, "owed": r.owed} for r in was]


async def reply_after_all(db: AsyncSession, user: User, key: str, was: list[dict[str, Any]]) -> None:
    what, _, which = key.partition(":")
    if what == "room":
        from app.rooms import waiting

        await waiting.no_reply(db, user, _uuid(which), needed=True)
    else:
        account_id, thread = await _thread(db, user, what, which)
        for r in was:
            await db.execute(text("UPDATE mail_messages SET needs_reply = :n, waiting = :w, owed = :o WHERE id = :i AND account_id = :a AND thread_key = :k"),
                             {"n": r["needs_reply"], "w": r["waiting"], "o": r["owed"], "i": r["id"], "a": account_id, "k": thread})
    await db.commit()


def _uuid(value: str) -> uuid.UUID:
    try:
        return uuid.UUID(value)
    except ValueError:
        raise HTTPException(status_code=404, detail="That isn't here any more") from None


async def _thread(db: AsyncSession, user: User, what: str, which: str) -> tuple[uuid.UUID, str]:
    from app.mail.router import _my_account_ids

    account, _, thread = which.partition("/")
    account_id = _uuid(account) if what == "mail" else None
    if account_id is None or not thread or account_id not in await _my_account_ids(db, user):
        raise HTTPException(status_code=404, detail="That isn't here any more")
    return account_id, thread


async def for_today(
    db: AsyncSession, user: User, out: dict[str, Any], *, may_ask: bool = True, button: bool = True, asked: bool = False,
    leave_out: frozenset[str] | set[str] = frozenset(),
) -> dict[str, Any] | None:
    """The brief as Today shows it, or None when there's nothing to go by (a
    new account). ``may_ask``: a model may be asked for next time, if they have
    one. ``button``: it's for a page that can show one. ``asked``: read out because
    they asked. ``leave_out``: parts of "Read me my day" not wanted."""
    raw = out["raw"] = await gather(db, user, out)
    if not asked:
        raw["waiting"] = (raw.get("waiting") or []) + await in_chats(db, user, out)
    now: datetime = raw["now"]
    today = now.date()
    found = [f for f in brief.facts(raw, asked=asked) if f.section not in leave_out]
    chosen = brief.choose(found)
    gaps = list(dict.fromkeys(READS[k] for k in out.get("failed") or [] if k in READS and GAP_IN[k] not in leave_out))
    if not chosen and not gaps:
        return None
    row = await _row(db, user.id, today)
    picked = choice(user)
    lines, by_model = merge(chosen, row.said if row is not None and picked and (row.said or {}).get("by") == _by(picked) else None)
    if picked and may_ask:
        mine = for_model(chosen, picked)
        if user.id not in _writing and _due(row, picked, mine, datetime.now(UTC)):
            start(user.id, picked, mine, today)

    quiet = bool(row is not None and row.quiet_until and row.quiet_until > now)
    act = brief.act_on(chosen, (row.put_away or {}) if row is not None else {}, quiet=quiet) if button else None
    shown = None
    if act:
        fact, action = act
        shown = {"key": action["key"], "kind": action["kind"], "label": action["label"], "url": action.get("url"), "fact": fact.key}
        # What the button does is kept here: a tap says which, never what.
        if row is None:
            await db.execute(insert(TodayBrief).values(user_id=user.id, day=today).on_conflict_do_nothing())
            row = await _row(db, user.id, today)
        if row is not None and (row.offered or {}).get("now") != action:
            row.offered = {**(row.offered or {}), "now": action}
    await db.commit()
    return {
        "lines": lines,
        "text": " ".join("".join(t for t, _ in x["parts"]) for x in lines),
        "covers": sorted({c for f in chosen for c in f.covers}),
        "action": shown,
        "by": "model" if by_model else "rules",
        "model": (picked or {}).get("model_id"),
        "pending": user.id in _writing,
        "offer": None if shown else offer(user),
        "gaps": gaps,
        # Something there was no room for: read aloud, "That's it." would be untrue.
        "more": len(chosen) < len(found),
        # Not "Nothing on today." and the like, nor how they slept: that can wait until they look.
        "worth_a_push": any(f.kind != "sleep" and f.day in ("today", "past") and f.groups[0].words[0] != "nothing" for f in chosen),
    }


def said_already(out: dict[str, Any]) -> None:
    """Marks what the brief says, so the rows below it can leave it out."""
    covers = set((out.get("brief") or {}).get("covers") or ())
    for a in out.get("attention") or []:
        a["said"] = a.get("key") in covers
    bills = {c.removeprefix("bill:") for c in covers if c.startswith("bill:")}
    from app.mail.bookings import _alike

    for s in (out.get("suggestions") or {}).get("items") or []:
        s["said"] = bool(s.get("key")) and s["key"] in covers or (s["kind"] == "task" and any(_alike(s["title"], b) for b in bills))


# --------------------------------------------------------------- the one button


def _gone() -> HTTPException:
    return HTTPException(status.HTTP_409_CONFLICT, detail="That has changed in the meantime.")


async def _locked(db: AsyncSession, user: User) -> TodayBrief:
    row = await db.scalar(select(TodayBrief).where(TodayBrief.user_id == user.id).with_for_update())
    if row is None:
        raise _gone()
    return row


async def _tasks(db: AsyncSession, user: User, file_id: str, change: Any) -> Any:
    """Change tasks through the app's own actions."""
    from app.items import service
    from app.items.registry import get_spec

    row, doc, _access = await service.load(db, user, uuid.UUID(file_id), need="edit", lock=True)
    spec, data = get_spec("tasks"), copy.deepcopy(doc.data)
    ctx = service.make_context(db, user, row.id, spec)

    async def due(task_id: str, day: str) -> None:
        await service.run_action(ctx, spec, data, "update_task", {"task": task_id, "due": day})

    got = await change(data, due)
    await service.save_data(db, user, row, doc, data, base_revision=None)
    return got


async def act(db: AsyncSession, user: User, key: str) -> dict[str, Any]:
    """Do what the button on show promised. ``{"done", "undo"}``."""
    row = await _locked(db, user)
    action = (row.offered or {}).get("now") or {}
    if action.get("key") != key or action.get("kind") not in ("move", "remind"):
        raise _gone()
    today = datetime.now(zone_of(user)).date()
    if action["kind"] == "move":
        ids, to = list(action["tasks"]), str(action["to"])

        async def move(data: dict, due: Any) -> list[list[str]]:
            before = [[t["id"], t["due"]] for t in data.get("tasks", []) if t["id"] in ids and not t.get("done") and t.get("due") and t["due"] < to]
            for task_id, _ in before:
                await due(task_id, to)
            return before

        before = await _tasks(db, user, action["file_id"], move)
        if not before:
            raise _gone()
        undo: dict[str, Any] = {"kind": "move", "file_id": action["file_id"], "tasks": before}
        done = "Moved to tomorrow." if to == (today + timedelta(days=1)).isoformat() else "Moved."
    else:
        from app.suggestions import service as suggestions

        got = await suggestions.remind_of_birthday(db, user, action["contact_id"], today)
        row = await _locked(db, user)
        undo, done = {"kind": "remind", "id": got["id"]}, "Added to Tasks."
    token = uuid.uuid4().hex
    row.offered = {"undo": {**undo, "token": token}}
    await db.commit()
    return {"done": done, "undo": token}


async def undo(db: AsyncSession, user: User, token: str) -> None:
    row = await _locked(db, user)
    was = (row.offered or {}).get("undo") or {}
    if was.get("token") != token:
        raise _gone()
    if was["kind"] == "move":
        async def back(data: dict, due: Any) -> None:
            there = {t["id"] for t in data.get("tasks", [])}
            for task_id, day in was["tasks"]:
                if task_id in there:
                    await due(task_id, day)

        await _tasks(db, user, was["file_id"], back)
    else:
        from app.suggestions import service as suggestions

        await suggestions.undo(db, user, uuid.UUID(was["id"]))
        row = await _locked(db, user)
    row.offered = {k: v for k, v in (row.offered or {}).items() if k != "undo"}
    await db.commit()


async def not_now(db: AsyncSession, user: User, key: str) -> None:
    """Never this one again, and nothing else for a while."""
    row = await _locked(db, user)
    if ((row.offered or {}).get("now") or {}).get("key") != key:
        raise _gone()
    now = datetime.now(UTC)
    row.put_away = {**(row.put_away or {}), key: now.date().isoformat()}
    row.quiet_until = now + QUIET
    row.offered = {k: v for k, v in (row.offered or {}).items() if k != "now"}
    await db.commit()


# ----------------------------------------------------------------- settings


def settings_of(user: User) -> dict[str, Any]:
    got = choice(user)
    return {"model": {"provider_id": got["provider_id"], "model_id": got["model_id"]} if got else None, "mail": bool((got or {}).get("mail"))}


async def set_model(db: AsyncSession, user: User, provider_id: uuid.UUID | None, model_id: str | None, mail: bool) -> dict[str, Any]:
    """A model turns it on; none turns it off, and forgets what one said."""
    from app.files.editor_ai import resolve_model

    settings = dict(user.settings or {})
    if provider_id and model_id:
        await resolve_model(db, user, provider_id, model_id)
        settings[SETTING] = {"provider_id": str(provider_id), "model_id": model_id, "mail": bool(mail)}
    else:
        settings.pop(SETTING, None)
        settings[OFFER_CLOSED] = True
        await db.execute(update(TodayBrief).where(TodayBrief.user_id == user.id).values(said=None).execution_options(synchronize_session=False))
    user.settings = settings
    await db.commit()
    return settings_of(user)


async def close_offer(db: AsyncSession, user: User) -> None:
    user.settings = {**(user.settings or {}), OFFER_CLOSED: True}
    await db.commit()
