"""Puts the bell's list together, and keeps how far it has been read."""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlsplit

from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.notifications.models import BellMark, Notification, PushPreferences

from . import changed, live, settle

logger = logging.getLogger("promptly.bell")

#: Kept lines are looked through this far back.
MOST = 120
KEEP = timedelta(days=60)

#: Which app a kept line belongs to, by its kind.
APP = {
    "export_ready": "files", "import_done": "files", "shared_message": "chat", "task_complete": "automations", "mention": "workspaces", "assignment": "workspaces",
    "invite": "workspaces", "system_alert": "server", "calendar": "calendar", "mail": "mail", "passwords": "passwords", "form_response": "forms", "notes": "notes",
    "talk_followup": "chat", "maps": "maps", "projects": "projects", "item_reminder": "tasks", "booking": "chat",
}
#: What a button says here, where there's no room for more.
SAYS = {"task_snooze": "Later", "cal_snooze": "Later", "habit_snooze": "Later", "room_read": "Read"}


def _say(action: str) -> str:
    from app.notifications.actions import LABELS

    return SAYS.get(action) or LABELS[action]


def _kept(n: Notification, actor: User | None) -> live.Line:
    data = n.data or {}
    do = settle.buttons_of(n)
    app = data.get("app") or APP.get(n.category, "server")
    if "dose_taken" in do:
        app = "health"
    if "habit_done" in do or "habit_join" in do:
        app = "habits"
    kind = data.get("kind") or n.category
    # Something of one kind about one place is one line; what has buttons of
    # its own stays by itself.
    place = None if do else f"{n.category}:{n.thing or urlsplit(n.url or '').path or n.id}"
    rank = None
    if do:
        rank = 30 if {"cal_going", "ws_join", "habit_join"} & set(do) else 12
    elif n.category == "projects" and kind == "needs_you":
        rank = 20
    elif n.category == "system_alert":
        rank = 25
    return {
        "key": f"n:{n.id}", "app": app, "kind": kind, "title": n.title, "body": n.body, "url": n.url, "at": n.created_at, "read": n.read_at is not None,
        "actor": live._actor(actor), "do": list(do.items()), "place": place, "rank": rank if n.read_at is None or do else None, "tag": data.get("tag") or n.thing,
    }


def _when(at: Any) -> datetime:
    if isinstance(at, str):
        at = datetime.fromisoformat(at)
    return at or datetime.now(timezone.utc)


async def collect(db: AsyncSession, user: User) -> dict[str, Any]:
    """``{"lines": […], "unread": n}``, newest first."""
    prefs = await db.get(PushPreferences, user.id)
    since = datetime.now(timezone.utc) - KEEP
    rows = (
        await db.execute(
            select(Notification, User)
            .outerjoin(User, User.id == Notification.actor_user_id)
            .where(Notification.user_id == user.id, Notification.dealt_at.is_(None), Notification.created_at > since)
            .order_by(Notification.created_at.desc())
            .limit(MOST)
        )
    ).all()
    try:
        done = await settle.settled(db, user, [n for n, _ in rows])
    except Exception:  # noqa: BLE001 — better a line too many than no list
        logger.exception("the bell couldn't see what was dealt with")
        await db.rollback()
        await db.refresh(user)
        return await _plain(db, user)
    if done:
        await db.execute(update(Notification).where(Notification.id.in_(done)).values(dealt_at=func.now()))
    marks = dict((await db.execute(select(BellMark.key, BellMark.upto).where(BellMark.user_id == user.id))).all())
    all_: list[live.Line] = [_kept(n, a) for n, a in rows if n.id not in done]
    # The doses of today with a line of their own (and buttons) aren't said twice.
    doses = sum(1 for x in all_ if "dose_taken" in dict(x["do"]))
    for line in await live.lines(db, user, prefs):
        if line["kind"] == "med" and doses >= int(line.get("n") or 1):
            continue
        line["at"] = _when(line["at"])
        upto = marks.get(line["key"])
        line["read"] = bool(line.get("quiet")) or (upto is not None and upto >= line["at"])
        all_.append(line)
    gone = [n for n, _ in rows if n.id in done]
    await db.commit()
    if gone:
        await take_down(user.id, [t for n in gone if (t := (n.data or {}).get("tag") or n.thing)])
        await changed([user.id])
    return _out(all_)


async def _plain(db: AsyncSession, user: User) -> dict[str, Any]:
    q = select(Notification).where(Notification.user_id == user.id, Notification.dealt_at.is_(None)).order_by(Notification.created_at.desc()).limit(MOST)
    return _out([_kept(n, None) for n in (await db.execute(q)).scalars()])


def _out(all_: list[live.Line]) -> dict[str, Any]:
    all_.sort(key=lambda x: x["at"], reverse=True)
    shown: list[dict[str, Any]] = []
    by_place: dict[tuple[str, bool], dict[str, Any]] = {}
    for x in all_:
        # Read and unread don't mix: a line that's new stays new.
        place = (x["place"], x["read"]) if x.get("place") else None
        first = by_place.get(place) if place else None
        if first is not None:
            first["keys"].append(x["key"])
            first["count"] += int(x.get("count") or 1)
            first["also"].append(x["title"])
            if x.get("tag"):
                first["tags"].append(x["tag"])
            if x.get("all"):
                # Several things now: a button would only be for the newest.
                first["url"], first["buttons"] = x["all"], []
            continue
        line = {
            "id": x["key"], "keys": [x["key"]], "app": x["app"], "kind": x["kind"], "title": x["title"], "body": x["body"], "url": x["url"], "at": x["at"].isoformat(),
            "unread": not x["read"], "count": int(x.get("count") or 1), "also": [], "actor": x.get("actor"),
            "buttons": [{"do": a, "title": _say(a)} for a, _t in (x.get("do") or [])[:2]],
            "rank": x.get("rank"), "level": x.get("level"), "about": x.get("about"), "anchor": x.get("anchor"), "call": x.get("call"),
            "tags": [x["tag"]] if x.get("tag") else [], "quiet": bool(x.get("quiet")),
        }
        shown.append(line)
        if place:
            by_place[place] = line
    for line in shown:
        line["also"] = list(dict.fromkeys(t for t in line["also"] if t != line["title"]))[:3]
    return {"lines": shown, "unread": sum(1 for x in shown if x["unread"])}


# ------------------------------------------------------------------ reading


async def read(db: AsyncSession, user: User, keys: list[str] | None) -> list[dict[str, Any]]:
    """Mark these read (None: everything). Returns what puts it back."""
    now = datetime.now(timezone.utc)
    undo: list[dict[str, Any]] = []
    if keys is None:
        keys = [k for line in (await collect(db, user))["lines"] if line["unread"] for k in line["keys"]]
        q = update(Notification).where(Notification.user_id == user.id, Notification.read_at.is_(None), Notification.dealt_at.is_(None))
    else:
        q = update(Notification).where(Notification.user_id == user.id, Notification.read_at.is_(None), Notification.id.in_(_ids(keys)))
    tags: list[str] = []
    for n in (await db.execute(q.values(read_at=now).returning(Notification.id, Notification.thing, Notification.data))).all():
        undo.append({"key": f"n:{n.id}", "upto": None})
        if tag := (n.data or {}).get("tag") or n.thing:
            tags.append(tag)
    marks = [k for k in dict.fromkeys(keys) if not k.startswith("n:")]
    if marks:
        had = dict((await db.execute(select(BellMark.key, BellMark.upto).where(BellMark.user_id == user.id, BellMark.key.in_(marks)))).all())
        undo += [{"key": k, "upto": had[k].isoformat() if k in had else None} for k in marks]
        await _mark(db, user.id, {k: now for k in marks})
    await db.execute(delete(BellMark).where(BellMark.user_id == user.id, BellMark.upto < now - KEEP * 2))
    await db.commit()
    await take_down(user.id, [*tags, *(k for k in marks if k.startswith("room:") or k.startswith("call:"))])
    await changed([user.id])
    return undo


async def unread(db: AsyncSession, user: User, back: list[dict[str, Any]]) -> None:
    """Undo of :func:`read`."""
    ids = _ids([b["key"] for b in back])
    if ids:
        await db.execute(update(Notification).where(Notification.user_id == user.id, Notification.id.in_(ids)).values(read_at=None))
    live_ = {b["key"]: b.get("upto") for b in back if not b["key"].startswith("n:")}
    if live_:
        await db.execute(delete(BellMark).where(BellMark.user_id == user.id, BellMark.key.in_(list(live_))))
        await _mark(db, user.id, {k: _when(v) for k, v in live_.items() if v})
    await db.commit()
    await changed([user.id])


def _ids(keys: list[str]) -> list[uuid.UUID]:
    out = []
    for k in keys:
        if k.startswith("n:"):
            try:
                out.append(uuid.UUID(k[2:]))
            except ValueError:
                continue
    return out


async def _mark(db: AsyncSession, user_id: uuid.UUID, upto: dict[str, datetime]) -> None:
    if not upto:
        return
    q = insert(BellMark).values([{"user_id": user_id, "key": k[:120], "upto": v} for k, v in upto.items()])
    await db.execute(q.on_conflict_do_update(index_elements=["user_id", "key"], set_={"upto": q.excluded.upto}))


# ------------------------------------------------------------------ doing


async def do(db: AsyncSession, user: User, key: str, action: str) -> str:
    """One of a line's buttons. What it's for is looked up here: the page only
    says which line and which button. Raises ``ActionRefused``."""
    from app.notifications.actions import ActionRefused, perform, sign

    row = None
    if key.startswith("n:"):
        ids = _ids([key])
        row = await db.get(Notification, ids[0]) if ids else None
        if row is None or row.user_id != user.id:
            raise ActionRefused("gone")
        target = settle.buttons_of(row).get(action)
    else:
        prefs = await db.get(PushPreferences, user.id)
        line = next((x for x in await live.lines(db, user, prefs) if x["key"] == key), None)
        target = dict(line.get("do") or []).get(action) if line else None
    if target is None:
        raise ActionRefused("gone")
    said = await perform(db, sign(user, action, target, ttl_s=60))
    if row is not None:
        await db.execute(update(Notification).where(Notification.id == uuid.UUID(key[2:]), Notification.user_id == user.id).values(dealt_at=func.now()))
        await db.commit()
        await take_down(user.id, [t for t in ((row.data or {}).get("tag"), row.thing) if t])
    await live.forget_day(user.id)
    await changed([user.id])
    return said


# ------------------------------------------------------------------ on phones


async def take_down(user_id: uuid.UUID, tags: list[str]) -> None:
    """Read here: the same notifications come down on the person's phones (the
    Promptly app; open pages close their own)."""
    from app.background import spawn

    tags = list(dict.fromkeys(tags))[:20]
    if tags:
        spawn(_take_down(user_id, tags), name=f"bell-down-{user_id}")


async def _take_down(user_id: uuid.UUID, tags: list[str]) -> None:
    from app.database import SessionLocal
    from app.notifications import devices
    from app.notifications.dispatch import PushPayload, deliver
    from app.notifications.models import PushSubscription

    try:
        async with SessionLocal() as db:
            subs = (await db.execute(select(PushSubscription).where(PushSubscription.user_id == user_id, PushSubscription.enabled.is_(True)))).scalars().all()
            if not any(devices.takes_clears(s.user_agent) for s in subs):
                return
            for tag in tags:
                payload = PushPayload(title="", body="", tag=tag, category="bell_read", extra={"clear": True}, urgency="low")
                await deliver(db, user_id, payload, only=lambda s: devices.takes_clears(s.user_agent))
    except Exception:  # noqa: BLE001
        logger.debug("a notification could not be taken down", exc_info=True)
