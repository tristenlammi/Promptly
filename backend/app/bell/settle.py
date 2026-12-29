"""Has what a kept line is about been dealt with in its own app? Asked each time
the list is read, a few questions for all lines together."""
from __future__ import annotations

import uuid
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.notifications.models import Notification


def _uuid(s: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(s)
    except ValueError:
        return None


def buttons_of(n: Notification) -> dict[str, str]:
    """``{action: target}``."""
    return {str(a): str(t) for a, t in (n.data or {}).get("do") or []}


def _over(n: Notification, now: datetime) -> bool:
    raw = (n.data or {}).get("until")
    if not raw:
        return False
    try:
        return datetime.fromisoformat(raw) <= now
    except ValueError:
        return False


async def settled(db: AsyncSession, user: User, rows: list[Notification]) -> set[uuid.UUID]:
    """The ids of those that no longer ask for anything."""
    now = datetime.now(timezone.utc)
    out = {n.id for n in rows if _over(n, now)}
    left = [n for n in rows if n.id not in out]
    want: dict[str, list[tuple[Notification, str]]] = defaultdict(list)
    for n in left:
        do = buttons_of(n)
        for action in ("task_done", "habit_done", "dose_taken", "cal_going", "ws_join", "habit_join"):
            if action in do:
                want[action].append((n, do[action]))
    if want["task_done"] or want["habit_done"]:
        out |= await _items(db, want["task_done"], want["habit_done"])
    if want["dose_taken"]:
        out |= await _doses(db, want["dose_taken"])
    if want["cal_going"]:
        out |= await _events(db, user, want["cal_going"])
    if want["ws_join"]:
        from app.chat.models import WorkspaceShare

        q = select(WorkspaceShare.workspace_id).where(WorkspaceShare.invitee_user_id == user.id, WorkspaceShare.status == "pending")
        open_ = {str(i) for i in (await db.execute(q)).scalars()}
        out |= {n.id for n, t in want["ws_join"] if t not in open_}
    if want["habit_join"]:
        from app.items.kinds.habits.circles import HabitCircleMember

        q = select(HabitCircleMember.circle_id).where(HabitCircleMember.user_id == user.id, HabitCircleMember.status == "invited")
        open_ = {str(i) for i in (await db.execute(q)).scalars()}
        out |= {n.id for n, t in want["habit_join"] if t not in open_}
    return out


async def _items(db: AsyncSession, tasks: list[tuple[Notification, str]], habits: list[tuple[Notification, str]]) -> set[uuid.UUID]:
    from app.items.kinds.habits.reminders import still_wanted
    from app.items.models import ItemDocument

    ids = {i for _, t in (*tasks, *habits) if (i := _uuid(t.split("|")[0]))}
    docs: dict[str, Any] = {str(d.file_id): d.data or {} for d in (await db.execute(select(ItemDocument).where(ItemDocument.file_id.in_(ids)))).scalars()}
    out = set()
    for n, target in tasks:
        fid, _, tid = target.partition("|")
        task = next((t for t in docs.get(fid, {}).get("tasks") or [] if str(t.get("id")) == tid), None)
        if task is None or task.get("done"):
            out.add(n.id)
    for n, target in habits:
        fid, hid, day = (target.split("|") + ["", ""])[:3]
        try:
            open_ = fid in docs and still_wanted(docs[fid], hid, day)
        except (ValueError, KeyError, TypeError):
            open_ = False
        if not open_:
            out.add(n.id)
    return out


async def _doses(db: AsyncSession, rows: list[tuple[Notification, str]]) -> set[uuid.UUID]:
    """Marked in Health, not on the plan any more, or from before yesterday."""
    from app.items.kinds.health.reminders import still_wanted
    from app.items.models import ItemDocument

    ids = {i for _, t in rows if (i := _uuid(t.split("|")[0]))}
    docs: dict[str, Any] = {str(d.file_id): d.data or {} for d in (await db.execute(select(ItemDocument).where(ItemDocument.file_id.in_(ids)))).scalars()}
    out = set()
    for n, target in rows:
        fid, mid, day, slot = (target.split("|") + ["", "", ""])[:4]
        try:
            open_ = fid in docs and still_wanted(docs[fid], mid, day, slot)
        except (ValueError, KeyError, TypeError):
            open_ = False
        if not open_:
            out.add(n.id)
    return out


async def _events(db: AsyncSession, user: User, rows: list[tuple[Notification, str]]) -> set[uuid.UUID]:
    from app.calendars.models import CalAttendee

    ids = [i for _, t in rows if (i := _uuid(t))]
    q = select(CalAttendee.event_id).where(CalAttendee.user_id == user.id, CalAttendee.event_id.in_(ids), CalAttendee.status == "invited", CalAttendee.hidden.is_(False))
    waiting = {str(i) for i in (await db.execute(q)).scalars()}
    return {n.id for n, t in rows if t not in waiting}
