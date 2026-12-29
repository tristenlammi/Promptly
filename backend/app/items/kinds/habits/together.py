"""One habit, done by a few people ("Family walk").

Each person has a habit of their own, in their own file, that carries the
circle's id. What passes between them is only that somebody did it on a day
(``circles.py``): saving your habits writes your own days, and reading gives

* who has done it today,
* the days everyone in it did, and how many of the last 30 those were.

Who missed a day is never said, not even by leaving a name out of an old one.
Nobody sees another's habit, its numbers, notes or any other habit; admins see
none of it, and no AI reads it.

The id in a person's file proves nothing (it's their file): what counts is the
member row, made by an invite and a yes.
"""
from __future__ import annotations

import copy
import logging
import uuid
from datetime import date, datetime, timedelta
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

from . import engine as E
from .circles import HabitCircle, HabitCircleDay, HabitCircleMember

logger = logging.getLogger("promptly.items.habits.together")

WINDOW = timedelta(days=45)
MAX_PEOPLE = 12
# Asking and saying yes are for who lives here (``people/home.py``). Somebody
# already in one who no longer does stays, until they or its owner stop it.
FOR_HOME = "Doing a habit together is for the people who live here."


class Refused(Exception):
    """Said to the person as it is."""


def _uid(v: Any) -> uuid.UUID | None:
    try:
        return uuid.UUID(str(v))
    except ValueError:
        return None


def _today(user: User, data: dict | None = None) -> date:
    from app.items.service import zone_for

    return E.logical_today(datetime.now(zone_for(user)), int(((data or {}).get("settings") or {}).get("day_ends_at") or 0))


async def _member(db: AsyncSession, circle_id: uuid.UUID, user_id: uuid.UUID) -> HabitCircleMember | None:
    return await db.get(HabitCircleMember, (circle_id, user_id))


# ------------------------------------------------------------------ my days


async def after_save(db: AsyncSession, row: Any, data: dict) -> None:
    """Habits was saved: the days I did a habit we do together, and whether I
    still have it. Only days since I joined, and only what changed."""
    try:
        async with db.begin_nested():
            await _publish(db, row.user_id, data)
    except Exception:  # noqa: BLE001 — never costs them the save
        logger.exception("sharing a habit's day failed")


async def _publish(db: AsyncSession, user_id: uuid.UUID, data: dict) -> None:
    from app.people.home import at_home

    rows = (
        await db.execute(select(HabitCircleMember).where(HabitCircleMember.user_id == user_id, HabitCircleMember.status.in_(("joined", "left"))))
    ).scalars().all()
    if not rows:
        return
    mine = {cid: h for h in E.active(data) if (cid := _uid(h.get("circle_id") or ""))}
    owner = await db.get(User, user_id)
    if owner is None:
        return
    today = _today(owner, data)
    for m in rows:
        h = mine.get(m.circle_id)
        if h is None:
            m.status = "left"  # stopped or deleted; an undo brings it back
            continue
        if m.status == "left":
            if not await at_home(db, owner):
                continue  # they stopped it, and coming back is for who lives here
            m.status = "joined"
        since = max(m.since or today, today - WINDOW)
        logs = E.logs_by_day(h)
        done = {d for d, log in logs.items() if since <= d <= today and E.is_met(E.config_on(h, d), log, d, today)}
        have = set(
            (
                await db.execute(
                    select(HabitCircleDay.day).where(HabitCircleDay.circle_id == m.circle_id, HabitCircleDay.user_id == user_id, HabitCircleDay.day >= since)
                )
            ).scalars()
        )
        for d in done - have:
            db.add(HabitCircleDay(circle_id=m.circle_id, user_id=user_id, day=d))
        if gone := have - done:
            await db.execute(
                delete(HabitCircleDay).where(HabitCircleDay.circle_id == m.circle_id, HabitCircleDay.user_id == user_id, HabitCircleDay.day.in_(gone))
            )
    await db.flush()


# ------------------------------------------------------------------ what we see


async def state(db: AsyncSession, user: User, today: date) -> dict[str, Any]:
    """``{circles: [...], invites: [...]}`` for this person."""
    from app.people.home import at_home
    from app.porch.core import users_map

    rows = (
        await db.execute(
            select(HabitCircle, HabitCircleMember)
            .join(HabitCircleMember, HabitCircleMember.circle_id == HabitCircle.id)
            .where(HabitCircleMember.user_id == user.id, HabitCircleMember.status.in_(("joined", "invited")))
            .order_by(HabitCircle.created_at)
        )
    ).all()
    # Moved out before answering: nothing to say yes to any more.
    if any(m.status == "invited" for _, m in rows) and not await at_home(db, user):
        rows = [r for r in rows if r[1].status != "invited"]
    if not rows:
        return {"circles": [], "invites": []}
    ids = [c.id for c, _ in rows]
    members = (
        await db.execute(
            select(HabitCircleMember)
            .where(HabitCircleMember.circle_id.in_(ids), HabitCircleMember.status.in_(("joined", "invited")))
            .order_by(HabitCircleMember.created_at, HabitCircleMember.user_id)
        )
    ).scalars().all()
    people = await users_map(db, [m.user_id for m in members] + [m.invited_by for _, m in rows])
    days = (
        await db.execute(select(HabitCircleDay).where(HabitCircleDay.circle_id.in_(ids), HabitCircleDay.day > today - WINDOW, HabitCircleDay.day <= today))
    ).scalars().all()
    did: dict[uuid.UUID, dict[date, set[uuid.UUID]]] = {}
    for d in days:
        did.setdefault(d.circle_id, {}).setdefault(d.day, set()).add(d.user_id)
    circles, invites = [], []
    for circle, me in rows:
        if me.status == "invited":
            invites.append({"id": str(circle.id), "name": circle.name, "from": people.get(str(me.invited_by)), "with": sum(1 for m in members if m.circle_id == circle.id and m.status == "joined")})
            continue
        ours = sorted((m for m in members if m.circle_id == circle.id), key=lambda m: m.user_id != user.id)
        in_it = [m for m in ours if m.status == "joined"]
        by_day = did.get(circle.id, {})
        everyone = []
        for d in sorted(by_day):
            then = {m.user_id for m in in_it if m.since is None or m.since <= d}
            if len(then) > 1 and then <= by_day[d]:
                everyone.append(d)
        circles.append(
            {
                "id": str(circle.id),
                "name": circle.name,
                "mine": circle.created_by == user.id,
                "people": [
                    {**(people.get(str(m.user_id)) or {"id": str(m.user_id), "name": "Someone"}), "joined": m.status == "joined", "you": m.user_id == user.id,
                     "today": m.user_id in by_day.get(today, set())}
                    for m in ours
                ],
                "everyone": [d.isoformat() for d in everyone],
                "everyone_30": sum(1 for d in everyone if d > today - timedelta(days=30)),
            }
        )
    return {"circles": circles, "invites": invites}


# ------------------------------------------------------------------ inviting


async def invite(db: AsyncSession, user: User, data: dict, habit_id: str, people: list[uuid.UUID]) -> str:
    """Ask people to do one habit with me. Puts the circle's id on my habit (in
    place; the caller saves). Returns the circle's id. They choose; until they
    do, nothing of theirs or mine is shared."""
    from app.notifications.actions import buttons
    from app.notifications.dispatch import notify_user
    from app.people.blocks import either
    from app.people.home import at_home, home_ids
    from app.porch.core import display_name

    h = next((h for h in E.active(data) if h["id"] == habit_id), None)
    if h is None:
        raise Refused("That habit isn't there any more.")
    if not await at_home(db, user):
        raise Refused(FOR_HOME)
    home = await home_ids(db)
    asked = [u for u in (await db.execute(select(User).where(User.id.in_(people), User.disabled.is_(False), User.id != user.id))).scalars()]
    asked = [u for u in asked if u.id in home and not await either(db, user.id, u.id)]
    if not asked:
        raise Refused("Choose someone who lives here to do it with.")
    cid = _uid(h.get("circle_id") or "")
    me = await _member(db, cid, user.id) if cid else None
    if me is None or me.status not in ("joined", "left"):
        circle = HabitCircle(name=h["name"], created_by=user.id)
        db.add(circle)
        await db.flush()
        cid = circle.id
        db.add(HabitCircleMember(circle_id=cid, user_id=user.id, status="joined", since=_today(user, data)))
        h["circle_id"] = str(cid)
        await db.flush()
    n = (await db.execute(select(func.count()).select_from(HabitCircleMember).where(HabitCircleMember.circle_id == cid, HabitCircleMember.status.in_(("joined", "invited"))))).scalar_one()
    if n + len(asked) > MAX_PEOPLE:
        raise Refused(f"One habit can have {MAX_PEOPLE} people.")
    for u in asked:
        m = await _member(db, cid, u.id)
        if m is not None and m.status in ("joined", "invited"):
            continue
        if m is None:
            db.add(HabitCircleMember(circle_id=cid, user_id=u.id, status="invited", invited_by=user.id))
        else:
            m.status, m.invited_by, m.since = "invited", user.id, None
        await notify_user(
            user_id=u.id, category="invite", title=h["name"], body=f"{display_name(user)} asks if you'd like to do this habit together",
            url="/apps/habits", tag=f"habit-circle:{cid}", actor_user_id=user.id,
            extra=buttons(u, ("habit_join", str(cid)), ("habit_decline", str(cid))),
        )
    await db.flush()
    return str(cid)


async def join(db: AsyncSession, user: User, circle_id: uuid.UUID, like: str | None = None) -> str:
    """Yes to an invite: a habit of my own that belongs to the circle, or
    (``like``) one I already have. Returns its id."""
    from app.items import service
    from app.people.home import at_home

    m = await _member(db, circle_id, user.id)
    circle = await db.get(HabitCircle, circle_id)
    if m is None or circle is None or m.status not in ("invited", "joined"):
        raise Refused("That invite isn't there any more.")
    if m.status == "invited" and not await at_home(db, user):
        raise Refused(FOR_HOME)
    row, _made = await service.open_app(db, user, "habits")
    row, doc, _access = await service.load(db, user, row.id, need="edit", lock=True)
    data = copy.deepcopy(doc.data)
    mine = next((h for h in E.active(data) if h.get("circle_id") == str(circle_id)), None)
    if mine is None:
        mine = next((h for h in E.active(data) if h["id"] == like and not h.get("circle_id")), None)
        if mine is None:
            spec = service.get_spec("habits")
            out = await service.run_action(service.make_context(db, user, row.id, spec), spec, data, "create_habit", {"name": circle.name})
            mine = next(h for h in data["habits"] if h["id"] == out.result["id"])
        mine["circle_id"] = str(circle_id)
    m.status, m.since = "joined", m.since or _today(user, data)
    data["settings"]["onboarded"] = True
    await db.flush()
    await service.save_data(db, user, row, doc, data, base_revision=None)
    return mine["id"]


async def decline(db: AsyncSession, user: User, circle_id: uuid.UUID) -> None:
    m = await _member(db, circle_id, user.id)
    if m is not None and m.status == "invited":
        await db.delete(m)
        await db.flush()


async def leave(db: AsyncSession, user: User, circle_id: uuid.UUID, who: uuid.UUID | None = None) -> None:
    """Stop doing it together (my habit stays mine), or, for the one who
    started it, take somebody off. Their days go with them."""
    target = who or user.id
    m = await _member(db, circle_id, target)
    circle = await db.get(HabitCircle, circle_id)
    if m is None or circle is None:
        return
    if target != user.id and circle.created_by != user.id:
        raise Refused("Only the person who started it can do that.")
    m.status = "removed"
    await db.execute(delete(HabitCircleDay).where(HabitCircleDay.circle_id == circle_id, HabitCircleDay.user_id == target))
    await db.flush()


__all__ = ["Refused", "after_save", "decline", "invite", "join", "leave", "state"]
