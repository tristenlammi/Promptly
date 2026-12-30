"""What the bell takes straight from each app (see :mod:`app.bell`): one
``@source`` per app, each returning its lines as they are now.

A line is a dict: ``key`` (stable, what the read mark is kept under), ``app``,
``kind``, ``title``, ``body``, ``url``, ``at``, and maybe ``count`` (how many it
stands for), ``actor``, ``do`` (buttons, as [[action, target], …]), ``rank``
(needs the person: lower comes first on the board), ``level``, ``about`` (what
the brief on the board calls it), ``quiet`` (never counted as new), ``place``
(lines with the same one are one line) and ``tag`` (its push).
"""
from __future__ import annotations

import json
import logging
import uuid
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.notifications.dispatch import way_of
from app.notifications.models import PushPreferences

logger = logging.getLogger("promptly.bell")

Line = dict[str, Any]
Source = Callable[[AsyncSession, User], Awaitable[list[Line]]]
_SOURCES: list[tuple[str, str | None, Source]] = []

MOST_ROOMS = 20
MOST_MAIL = 30


def source(name: str, category: str | None = None) -> Callable[[Source], Source]:
    """``category``: the kind in Settings, Notifications that can turn it off."""

    def wrap(fn: Source) -> Source:
        _SOURCES.append((name, category, fn))
        return fn

    return wrap


async def lines(db: AsyncSession, user: User, prefs: PushPreferences | None) -> list[Line]:
    out: list[Line] = []
    for name, category, fn in _SOURCES:
        if category and prefs is not None and way_of(prefs, category) == "off":
            continue
        try:
            # A savepoint: one app's trouble costs its lines, not the list.
            async with db.begin_nested():
                out += await fn(db, user)
        except Exception:  # noqa: BLE001
            logger.exception("the bell couldn't read %s", name)
    return out


def _actor(u: User | None) -> dict[str, Any] | None:
    if u is None:
        return None
    return {"id": str(u.id), "username": u.username, "avatar_url": u.avatar_url, "avatar_color": u.avatar_color}


def _porch_actor(p: dict[str, Any] | None) -> dict[str, Any] | None:
    """Porch says the same in its own words."""
    if not p:
        return None
    return {"id": str(p.get("id") or ""), "username": p.get("username") or "Someone", "avatar_url": p.get("avatar_url"), "avatar_color": p.get("avatar_color") or p.get("color")}


# ------------------------------------------------------------------ Rooms


@source("rooms", "room_message")
async def rooms(db: AsyncSession, user: User) -> list[Line]:
    """One line per chat with something unread that you hear from (the rule of
    the Rooms badge, ``core.unread_rooms``): its last message, in the names
    this person knows people by. A topic says its group first."""
    from app.people import blocks
    from app.rooms import bridges, core, names, push
    from app.rooms.models import RoomAttachment, RoomMember, RoomMessage

    never = datetime.min.replace(tzinfo=timezone.utc)
    news = sorted(await core.unread_rooms(db, user.id, outside=True), key=lambda x: x[0].last_message_at or never, reverse=True)[:MOST_ROOMS]
    if not news:
        return []
    unread = {r.id: r for r, _level, _n in news}
    only = [r.id for r, level, _n in news if level == "mentions" and r.space_id is not None]
    you = RoomMessage.mentions.op("?|")(core._mention_keys(user.id))
    base = (
        select(
            RoomMessage.id,
            func.row_number().over(partition_by=RoomMessage.room_id, order_by=RoomMessage.seq.desc()).label("nth"),
            func.count().over(partition_by=RoomMessage.room_id).label("n"),
            func.bool_or(func.coalesce(you, False)).over(partition_by=RoomMessage.room_id).label("you"),
        )
        .outerjoin(RoomMember, (RoomMember.room_id == RoomMessage.room_id) & (RoomMember.user_id == user.id))
        .where(
            RoomMessage.room_id.in_(list(unread)),
            RoomMessage.seq > func.coalesce(RoomMember.last_read_seq, 0),
            # Not what was said before you came.
            RoomMessage.seq > func.coalesce(RoomMember.from_seq, 0),
            RoomMessage.deleted_at.is_(None),
            or_(RoomMessage.author_id.is_(None), RoomMessage.author_id.not_in({user.id, *await blocks.hidden_ids(db, user.id)})),
            or_(RoomMessage.room_id.not_in(only), you),
        )
        .subquery()
    )
    found = (
        await db.execute(select(RoomMessage, base.c.n, base.c.you, User).join(base, base.c.id == RoomMessage.id).outerjoin(User, User.id == RoomMessage.author_id).where(base.c.nth == 1))
    ).all()
    mimes: dict[uuid.UUID, list[str]] = {}
    q = select(RoomAttachment.message_id, RoomAttachment.mime).where(RoomAttachment.message_id.in_([m.id for m, *_ in found]), RoomAttachment.removed_at.is_(None))
    for mid, mime in (await db.execute(q)).all():
        mimes.setdefault(mid, []).append(mime)
    called = await names.labels(db, user, [unread[m.room_id] for m, *_ in found])
    by = {m.id: _who_added(m) or m.author_id for m, *_ in found}
    people = await names.of(db, user, [i for i in by.values() if i])
    # Those at another app, and which of those chats are groups.
    strangers, groups = await bridges.for_the_bell(db, [m for m, *_ in found])
    # "No reply needed" on the board: still unread here, but it needs nobody.
    settled = dict((await db.execute(select(RoomMember.room_id, RoomMember.no_reply_seq).where(RoomMember.user_id == user.id, RoomMember.room_id.in_([m.room_id for m, *_ in found])))).all())
    out = []
    for msg, n, mentioned, author in found:
        room = unread[msg.room_id]
        whose = by[msg.id]
        who = strangers.get(msg.outside_id) or "Someone" if msg.outside_id else "Promptly" if msg.kind == "promptly" else people[whose].full if whose in people else "Someone"
        said, ours = push.said(msg, mimes.get(msg.id, []))
        said = said or "sent something"
        if _who_added(msg):
            body = f"{who} added you"
        elif room.space_id is None and room.id not in groups:
            body = said[:1].upper() + said[1:] if ours else said
        else:
            body = f"{who} {said}" if ours else f"{who}: {said}"
        out.append({
            "key": f"room:{room.id}", "app": "rooms", "kind": "message", "title": called[room.id].name, "body": body, "url": f"/rooms/r/{room.id}", "at": msg.created_at,
            "count": int(n), "actor": _actor(author), "do": [["room_read", f"{room.id}|{msg.seq}"]], "rank": 50 if ((room.space_id is None and room.id not in groups) or mentioned) and msg.seq > settled.get(room.id, 0) else None,
        })
    return out


def _who_added(msg: Any) -> uuid.UUID | None:
    """A group's own line that's news for you: somebody put you in it."""
    who = (msg.meta or {}).get("who") if msg.kind == "system" else None
    return uuid.UUID(who["by"]) if who and who.get("act") == "added" else None


async def _people_in(db: AsyncSession, room: Any, user: User) -> str:
    from app.calls.ring import conversation_name

    return await conversation_name(db, room, user.id)


# ------------------------------------------------------------------ Calls


@source("calls", "call")
async def calls(db: AsyncSession, user: User) -> list[Line]:
    from app.calls import access, dm
    from app.calls.models import Call
    from app.calls.ring import missed_url
    from app.rooms import names
    from app.rooms.models import Room

    if not await access.voice_allowed(db, user):
        return []
    q = (
        select(Call, Room, User)
        .join(Room, Room.id == Call.room_id)
        .outerjoin(User, User.id == Call.started_by)
        .where(Call.id.in_(dm._missed_q(user.id)))
        .order_by(Call.started_at.desc())
        .limit(MOST_ROOMS)
    )
    out = []
    rows = (await db.execute(q)).all()
    people = await names.of(db, user, [c.id for _, _, c in rows if c])
    for call, room, caller in rows:
        who = people[caller.id].full if caller and caller.id in people else "Someone"
        what = "video call" if call.media == "video" else "call"
        group = room.space_id is not None
        out.append({
            "key": f"call:{call.id}", "app": "rooms", "kind": "missed_call", "title": who, "body": f"Missed {what}" + (f" in {await _people_in(db, room, user)}" if group else ""),
            "url": missed_url(call), "at": call.started_at, "actor": _actor(caller), "rank": 40, "place": f"calls:{room.id}",
            "call": {"room_id": str(room.id), "media": call.media or "audio"},
        })
    return out


# ------------------------------------------------------------------ Porch

_PORCH_SAYS = {"comment": "commented", "reply": "replied to you", "mention": "mentioned you", "reaction": "liked your {target}"}


@source("porch", "porch")
async def porch(db: AsyncSession, user: User) -> list[Line]:
    """Porch's own Activity (``porch.activity.collect``): what you haven't
    seen there, invites and tags that wait for your yes."""
    from app.porch import activity, deps
    from app.porch.models import PorchGroupMember, PorchProfile
    from app.porch.push import modes_of

    if not await deps.allowed(db, user):
        return []
    got = await activity.collect(db, user)
    modes = modes_of(await db.scalar(select(PorchProfile.push).where(PorchProfile.user_id == user.id)))
    out: list[Line] = []
    asked = dict((await db.execute(select(PorchGroupMember.group_id, PorchGroupMember.joined_at).where(PorchGroupMember.user_id == user.id, PorchGroupMember.status == "invited"))).all())
    for g in got["invites"]:
        by = g.get("invited_by") or {}
        out.append({
            "key": f"porch:invite:{g['id']}", "app": "porch", "kind": "invite", "title": g["name"], "body": f"{by.get('username') or 'Someone'} invited you to this group",
            "url": "/porch/groups", "at": asked.get(uuid.UUID(str(g["id"]))), "actor": _porch_actor(by), "rank": 30,
            "do": [["porch_join", str(g["id"])], ["porch_decline", str(g["id"])]],
        })
    for t in got["tag_requests"]:
        by = t.get("by") or {}
        out.append({
            "key": f"porch:tag:{t['id']}", "app": "porch", "kind": "tag", "title": f"{by.get('username') or 'Someone'} tagged you in a photo", "body": "Show it on the photo?",
            "url": "/porch/activity", "at": t["created_at"], "actor": _porch_actor(by), "rank": 60, "do": [["porch_tag_yes", str(t["id"])], ["porch_tag_no", str(t["id"])]],
        })
    for i in got["items"]:
        if not i["unseen"] or modes.get(i["kind"]) == "off":
            continue
        post = i.get("post")
        if i["kind"] == "removed":
            title, body = "An admin took something down", i.get("text") or ""
        else:
            names = [a.get("username") or "Someone" for a in i["actors"]]
            who = names[0] if len(names) == 1 else f"{names[0]} and {len(names) - 1 + i['others']} others" if i["others"] else " and ".join(names)
            title = f"{who} {_PORCH_SAYS.get(i['kind'], 'wrote').format(target=i.get('target') or 'post')}"
            body = i.get("text") or ""
        out.append({
            "key": f"porch:{i['id']}", "app": "porch", "kind": i["kind"], "title": title, "body": body, "url": f"/porch/p/{post['id']}" if post else "/porch/activity",
            "at": i["at"], "actor": _porch_actor(i["actors"][0]) if i["actors"] else None, "place": f"porch:{post['id']}" if post else None,
        })
    return out


# ------------------------------------------------------------------ Mail


@source("mail", "mail")
async def mail(db: AsyncSession, user: User) -> list[Line]:
    """Who waits for your answer, in all your mailboxes, and new email as each
    mailbox may tell you (Mail's settings): from people, or everything but
    newsletters and receipts. The same rules as Mail's own Inbox."""
    from app.mail import lists, names, sorting
    from app.mail.models import MailAccount

    accounts = (await db.execute(select(MailAccount.id, MailAccount.notify_about, MailAccount.email, MailAccount.name).where(MailAccount.user_id == user.id).order_by(MailAccount.position))).all()
    if not accounts:
        return []
    ids = [a.id for a in accounts]
    # With several mailboxes a line says which.
    box = names.short_names(accounts) if len(accounts) > 1 else {}
    folders = await lists.inbox_folders(db, ids)
    waits = set(await lists.waiting(db, ids, folders))
    rows = (await db.execute(text(
        "SELECT * FROM (SELECT DISTINCT ON (m.account_id, m.thread_key) m.account_id, m.thread_key, m.subject, m.from_name, m.from_addr, m.sent_at, m.seen, m.kind "
        "FROM mail_messages m WHERE m.folder_id = ANY(:folders) AND (NOT m.seen AND m.sent_at > now() - interval '14 days' OR m.thread_key = ANY(:waits)) "
        f"AND {lists.not_put_elsewhere('m')} ORDER BY m.account_id, m.thread_key, m.sent_at DESC) t "
        "WHERE t.thread_key = ANY(:waits) OR (NOT t.seen AND ((t.account_id = ANY(:people) AND coalesce(t.kind, 'person') = 'person') "
        "OR (t.account_id = ANY(:all) AND coalesce(t.kind, 'person') IN ('person', 'other')))) ORDER BY t.sent_at DESC LIMIT :most"
    ), {
        "folders": folders, "waits": [k for _, k in waits], "people": [a.id for a in accounts if a.notify_about == "people"], "all": [a.id for a in accounts if a.notify_about == "all"], "most": MOST_MAIL,
    })).all()
    out: list[Line] = []
    for r in rows:
        waiting = (r.account_id, r.thread_key) in waits
        target = f"{r.account_id}/{r.thread_key}"
        out.append({
            "key": f"mail:{r.account_id}:{r.thread_key}"[:120], "app": "mail", "kind": "waits" if waiting else "email", "title": r.from_name or r.from_addr,
            "body": ("Waits for your answer: " if waiting else "") + sorting.said(r.subject) + (f" ({box[r.account_id]})" if box else ""), "url": f"/mail?open={target}", "at": r.sent_at,
            # What waits is no news: it was new when it came.
            "quiet": bool(waiting and r.seen), "rank": 70 if waiting else None, "about": "mail" if waiting else None,
            "place": "mail:waits" if waiting else "mail:new", "all": "/mail", "tag": f"mail-{r.thread_key}", "do": [["mail_done", target], ["mail_later", target]],
        })
    return out


# ------------------------------------------------------------------ pages from your other devices


@source("pages", "sent_tab")
async def pages(db: AsyncSession, user: User) -> list[Line]:
    """Pages you sent that their device hasn't fetched yet. Which pages they
    are, this server can't read."""
    from app.browser_sync.models import BrowserSyncRecord
    from app.passwords.models import PwDevice

    q = (
        select(PwDevice.id, PwDevice.name, func.count(), func.max(BrowserSyncRecord.created_at))
        .join(BrowserSyncRecord, BrowserSyncRecord.device_id == PwDevice.id)
        .where(BrowserSyncRecord.user_id == user.id, BrowserSyncRecord.kind == "sent")
        .group_by(PwDevice.id, PwDevice.name)
    )
    return [
        {
            "key": f"pages:{did}", "app": "browser", "kind": "page", "title": "A page you sent" if n == 1 else f"{n} pages you sent",
            "body": f"Open Promptly's browser on {name} to see {'it' if n == 1 else 'them'}", "url": None, "at": at, "count": 1,
        }
        for did, name, n, at in (await db.execute(q)).all()
    ]


# ------------------------------------------------------------------ the day

_DAY_KEY = "bell:day:{}"
_DAY_S = 300
#: Told as their own lines, above.
_ELSEWHERE = {"message", "mail"}
_DAY_APP = {"leave": "maps", "arriving": "maps", "med": "health", "appointment": "health", "task": "tasks", "bill": "budget", "budget": "budget", "person": "contacts", "trip": "calendar", "automation": "automations"}


async def forget_day(user_id: uuid.UUID) -> None:
    from app.redis_client import redis

    try:
        await redis.delete(_DAY_KEY.format(user_id))
    except Exception:  # noqa: BLE001
        logger.debug("the bell's day could not be forgotten", exc_info=True)


async def remember_day(user_id: uuid.UUID, facts: list[dict]) -> None:
    """The board has just worked it out: no need to do so again."""
    from app.redis_client import redis

    try:
        await redis.set(_DAY_KEY.format(user_id), json.dumps(facts), ex=_DAY_S)
    except Exception:  # noqa: BLE001
        logger.debug("the bell's day could not be kept", exc_info=True)


async def _day(db: AsyncSession, user: User) -> list[dict]:
    from app.redis_client import redis
    from app.today import hub

    try:
        held = await redis.get(_DAY_KEY.format(user.id))
        if held:
            return json.loads(held)
    except Exception:  # noqa: BLE001
        logger.debug("the bell's day could not be read", exc_info=True)
    facts = await hub.attention(db, user)
    await remember_day(user.id, facts)
    return facts


@source("day")
async def day(db: AsyncSession, user: User) -> list[Line]:
    """What today asks for (``today.hub.build_attention``): when to leave, a
    dose, a bill. There all day until it's done, so never counted as new."""
    from app.today.core import zone_of

    now = datetime.now(timezone.utc)
    start = now.astimezone(zone_of(user)).replace(hour=0, minute=0, second=0, microsecond=0)
    out = []
    for i, f in enumerate(await _day(db, user)):
        if f["kind"] in _ELSEWHERE:
            continue
        out.append({
            "key": f"day:{f['kind']}:{f['title']}"[:120], "app": _DAY_APP.get(f["kind"], "today"), "kind": f["kind"], "title": f["title"], "body": f.get("detail") or "",
            # The first of them on top, below whatever came today.
            "url": f["url"], "at": max(start, now - timedelta(days=1)) + timedelta(seconds=30 - i), "rank": i, "level": f.get("level"), "about": f.get("key"),
            "anchor": f.get("anchor"), "quiet": True, "n": f.get("n"),
        })
    return out
