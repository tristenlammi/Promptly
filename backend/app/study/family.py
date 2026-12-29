"""Letting somebody at home see how it goes: one line a week, and only if the
learner turns it on.

``study_watchers`` holds who may see it. The learner alone adds and takes
away; the other person has nothing to press. The line is worked out here
without any AI, from the names of what was learned and what is still tricky.
Never an answer, a mark, a day missed or a comparison. The learner sees the
very same line (:func:`line_of` makes both), and it stops the moment they
switch it off, or either of the two no longer lives here (``people/home.py``).
Nobody else sees anything of it, admins included.
"""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.people.home import home_ids
from app.study import base
from app.study.base import StudyError
from app.study.models import StudyConcept, StudyDay, StudyMisconception, StudySubject, StudyWatcher

logger = logging.getLogger("promptly.study")

MOST = 5
#: When the week's line goes out: Sunday, on the clock of who gets it.
TELL_AT = 18


def _monday(user: User, now: datetime) -> datetime:
    local = now.astimezone(base.zone(user))
    return (local - timedelta(days=local.weekday())).replace(hour=0, minute=0, second=0, microsecond=0)


def _called(user: User) -> str:
    return str((user.settings or {}).get("display_name") or user.username).strip()


def _names(rows: list[str], most: int = 3) -> str:
    rows = list(dict.fromkeys(rows))
    shown = [r[:70] for r in rows[:most]]
    more = len(rows) - len(shown)
    if more > 0:
        shown.append("one more thing" if more == 1 else f"{more} more things")
    return shown[0] if len(shown) == 1 else f"{', '.join(shown[:-1])} and {shown[-1]}"


async def line_of(db: AsyncSession, learner: User, now: datetime | None = None) -> str:
    """This week in one line, or "" when there is nothing to tell."""
    now = now or datetime.now(timezone.utc)
    since = _monday(learner, now)
    live = (StudySubject.user_id == learner.id, StudySubject.trashed_at.is_(None))
    seen = list(
        (
            await db.execute(
                select(StudyConcept, StudySubject.kind)
                .join(StudySubject, StudySubject.id == StudyConcept.subject_id)
                .where(*live, StudyConcept.hidden.is_(False), StudyConcept.last_seen_at >= since)
                .order_by(StudyConcept.last_seen_at)
            )
        ).all()
    )
    learned = [c.title for c, kind in seen if kind == "course" and c.state == "mastered" and c.mastered_at and c.mastered_at >= since]
    mixed = set(
        (
            await db.execute(
                select(StudyMisconception.concept_id)
                .join(StudySubject, StudySubject.id == StudyMisconception.subject_id)
                .where(*live, StudyMisconception.resolved.is_(False), StudyMisconception.last_seen_at >= since)
            )
        ).scalars()
    )
    # From homework only what was hard is kept at all.
    tricky = [c.title for c, kind in seen if kind == "sheet" or c.id in mixed or (c.state not in ("mastered", "known") and c.evidence_count >= 3)]
    tricky = [t for t in tricky if t not in learned]
    parts = []
    if learned:
        parts.append(f"Learned: {_names(learned)}.")
    if tricky:
        parts.append(f"Still tricky: {_names(tricky, 2)}.")
    if not parts:
        day = since.date()
        if (await db.execute(select(StudyDay.day).where(StudyDay.user_id == learner.id, StudyDay.day >= day).limit(1))).first() is None:
            return ""
        going = await db.scalar(
            select(StudySubject.title).where(*live, StudySubject.last_studied_at >= since).order_by(StudySubject.last_studied_at.desc()).limit(1)
        )
        return f"Working on {going[:80]}." if going else ""
    return " ".join(parts)


async def _people(db: AsyncSession, ids: set[uuid.UUID]) -> list[dict[str, str]]:
    if not ids:
        return []
    rows = (await db.execute(select(User).where(User.id.in_(ids)).order_by(User.username))).scalars()
    return [{"id": str(u.id), "name": _called(u)} for u in rows]


async def view(db: AsyncSession, user: User) -> dict[str, Any]:
    """Both sides for one person: whom they let see it, and whose they see."""
    from app.people import blocks

    home = await home_ids(db)
    out: dict[str, Any] = {"can": [], "shared_with": [], "line": "", "from": []}
    if user.id not in home:
        return out
    away = await blocks.hidden_ids(db, user.id)
    near = home - away - {user.id}
    out["can"] = await _people(db, near)
    mine = set((await db.execute(select(StudyWatcher.viewer_id).where(StudyWatcher.user_id == user.id))).scalars())
    out["shared_with"] = [str(i) for i in mine & near]
    out["line"] = await line_of(db, user)
    theirs = set((await db.execute(select(StudyWatcher.user_id).where(StudyWatcher.viewer_id == user.id))).scalars()) & near
    for u in (await db.execute(select(User).where(User.id.in_(theirs)).order_by(User.username))).scalars() if theirs else []:
        out["from"].append({"id": str(u.id), "name": _called(u), "line": await line_of(db, u)})
    return out


async def share_with(db: AsyncSession, user: User, viewer_ids: list[uuid.UUID]) -> None:
    """The people who may see the line from now on; anyone not named no longer does."""
    from app.people import blocks

    want = set(viewer_ids) - {user.id}
    if len(want) > MOST:
        raise StudyError("too_many", f"{MOST} people at most.", 422)
    if want:
        home = await home_ids(db)
        if user.id not in home or not want <= home - await blocks.hidden_ids(db, user.id):
            raise StudyError("not_home", "This is only for people who live here.", 403)
    have = set((await db.execute(select(StudyWatcher.viewer_id).where(StudyWatcher.user_id == user.id))).scalars())
    if have - want:
        await db.execute(delete(StudyWatcher).where(StudyWatcher.user_id == user.id, StudyWatcher.viewer_id.in_(have - want)))
    for v in want - have:
        db.add(StudyWatcher(user_id=user.id, viewer_id=v))
    await db.commit()


async def tell_week(db: AsyncSession, now: datetime | None = None) -> int:
    """Sunday evening: the line, once, to everyone who may see it. A week with
    nothing in it says nothing. Returns how many went out."""
    from app.notifications import dispatch
    from app.people import blocks

    now = now or datetime.now(timezone.utc)
    home = await home_ids(db)
    sent = 0
    for w in list((await db.execute(select(StudyWatcher))).scalars()):
        learner, viewer = await db.get(User, w.user_id), await db.get(User, w.viewer_id)
        if learner is None or viewer is None or not {learner.id, viewer.id} <= home:
            continue
        local = now.astimezone(base.zone(viewer))
        week = _monday(viewer, now).date().isoformat()
        if local.weekday() != 6 or local.hour < TELL_AT or w.told_week == week:
            continue
        try:
            if await blocks.either(db, learner.id, viewer.id):
                continue
            line = await line_of(db, learner, now)
            got = await db.execute(
                update(StudyWatcher)
                .where(StudyWatcher.user_id == learner.id, StudyWatcher.viewer_id == viewer.id, StudyWatcher.told_week.is_distinct_from(week))
                .values(told_week=week)
                .execution_options(synchronize_session=False)
            )
            await db.commit()
            if not got.rowcount or not line:
                continue
            await dispatch.notify_user(
                user_id=viewer.id, category="item_reminder", title=f"{_called(learner)}'s week in Study", body=line, url="/study", tag=f"study-week:{learner.id}:{week}", extra={"app": "study"},
            )
            sent += 1
        except Exception:  # noqa: BLE001 — one of them mustn't stop the rest
            logger.exception("study: telling the week failed")
            await db.rollback()
    return sent
