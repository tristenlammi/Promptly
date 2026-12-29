"""Which notes are on a person's board, and which are put away.

The board is what you are using now. A note is on it when

* it is pinned ("kept at hand") or your shopping list, or
* something happened to it in the last :data:`DAYS` days: it was changed (by
  anyone on it), you put it on the board, or its reminder is nearly due,

and you haven't put it away since. Everything else is put away: it lies in
the drawers, one for each of your labels and one for the rest. Nobody has to
do anything for that, nothing is moved or marked when it happens, and one
change brings a note back. Archived notes are on neither.

The app works the same rule out for itself (``frontend/src/notes/board.ts``),
so a note moves at once, also without a connection.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

from . import access
from .models import Note, NoteUserState

DAYS = 14
FRESH = timedelta(days=DAYS)
REMINDER_AHEAD = timedelta(days=1)
PREVIEW = 3  # titles shown on a drawer


async def due_ids(db: AsyncSession, user: User, now: datetime) -> dict[uuid.UUID, datetime]:
    """Notes whose reminder (yours) is due within a day or was already, and
    since when that puts them on the board."""
    from .reminders import live_for

    out: dict[uuid.UUID, datetime] = {}
    for nid, r in (await live_for(db, user)).items():
        if r.get("at"):
            since = datetime.fromisoformat(r["at"]) - REMINDER_AHEAD
            if since <= now:
                out[nid] = since
    return out


async def on_board(db: AsyncSession, user: User) -> Any:
    """The SQL condition (``Note`` outer joined to your ``NoteUserState``)."""
    st = NoteUserState
    now = datetime.now(timezone.utc)
    touched = func.greatest(Note.updated_at, func.coalesce(st.board_at, Note.updated_at))
    cond = [
        func.coalesce(st.pinned, False),
        func.coalesce(st.shopping, False),
        and_(touched > now - FRESH, or_(st.away_at.is_(None), st.away_at < touched)),
    ]
    due = await due_ids(db, user, now)
    if due:
        rows = await db.execute(select(st.note_id, st.away_at).where(st.user_id == user.id, st.note_id.in_(list(due)), st.away_at.is_not(None)))
        away = {n for n, at in rows.all() if at >= due[n]}
        cond.append(Note.id.in_([n for n in due if n not in away]))
    return or_(*cond)


def month_of(user: User) -> Any:
    from app.today.core import zone_of

    return func.to_char(func.timezone(str(zone_of(user)), Note.updated_at), "YYYY-MM")


async def drawers(db: AsyncSession, user: User) -> dict[str, Any]:
    """Your drawers: a label each, with how many put-away notes are in it and
    the names of the newest, and ``rest`` for those without a label. Labels
    on none of them aren't shown."""
    from sqlalchemy import String, cast

    from app.tags.models import Tag, TagAssignment

    from .service import display_title

    st = NoteUserState
    away = (
        select(Note.id)
        .outerjoin(st, and_(st.note_id == Note.id, st.user_id == user.id))
        .where(access.visible_predicate(user.id), st.archived_at.is_(None), ~(await on_board(db, user)))
    ).subquery()
    mine = and_(TagAssignment.user_id == user.id, TagAssignment.entity_kind == "note", TagAssignment.entity_id == cast(Note.id, String))
    rn = func.row_number().over(partition_by=TagAssignment.tag_id, order_by=Note.updated_at.desc()).label("rn")
    n = func.count().over(partition_by=TagAssignment.tag_id).label("n")
    ranked = (
        select(Note.id.label("note_id"), TagAssignment.tag_id, rn, n).join(away, away.c.id == Note.id).outerjoin(TagAssignment, mine)
    ).subquery()
    rows = (
        await db.execute(
            select(Tag, ranked.c.n, Note)
            .select_from(ranked)
            .join(Note, Note.id == ranked.c.note_id)
            .outerjoin(Tag, Tag.id == ranked.c.tag_id)
            .where(ranked.c.rn <= PREVIEW)
            .order_by(ranked.c.rn)
        )
    ).all()
    out: dict[Any, dict[str, Any]] = {}
    for tag, count, note in rows:
        d = out.setdefault(tag.id if tag else None, {
            "id": str(tag.id) if tag else None, "name": tag.name if tag else "", "color": tag.color if tag else None, "count": count, "titles": [],
        })
        d["titles"].append(display_title(note))
    rest = out.pop(None, None)
    return {"drawers": sorted(out.values(), key=lambda d: d["name"].casefold()), "rest": rest}


__all__ = ["DAYS", "due_ids", "drawers", "month_of", "on_board"]
