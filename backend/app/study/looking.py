"""A course or a homework sheet open beside the Ask panel. Only its name and
where they are is told; questions and answers stay in Study, and a course
somebody gave them isn't even named (its words are somebody else's)."""
from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.looking import Look, as_uuid, one_line, thing


@thing("study")
async def study(db: AsyncSession, user: User, id: str) -> Look | None:
    from app.study import base

    s = await base.get_subject(db, user, as_uuid(id))
    if s.kind == "sheet":
        left = sum(1 for q in (s.sheet or {}).get("questions") or [] if not q.get("done"))
        return Look(
            f"their homework in Study (subject id {s.id}), {left} questions still to do. It's theirs to do: never give the answer to one, "
            "help them think, or send them to Study, which gives hints and shows the way after two real goes",
            tools=("my_study",),
        )
    if s.shared_from:
        return Look(f"a course in Study somebody gave them, subject id {s.id}. my_study says what's in it", tools=("my_study",))
    rows = await base.concepts_of(db, s.id)
    done = sum(1 for c in rows if c.state in ("mastered", "known"))
    return Look(f"their course in Study “{one_line(s.title)}”, subject id {s.id}, {done} of {len(rows)} steps learned", tools=("my_study",))
