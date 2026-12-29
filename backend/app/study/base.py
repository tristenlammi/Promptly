"""What every part of Study starts from: the error a learner is told, the
teacher, and loading a person's own rows."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.study import ai, rules
from app.study.models import StudyConcept, StudySource, StudySubject, StudyUnit

DONE = ("mastered", "known")
# Not 502: a proxy in front of Promptly (Cloudflare) swaps a 502's body for its
# own error page, and the learner then reads that instead of these words.
MODEL_FAILED = 503


class StudyError(Exception):
    """Something the learner is told. ``status`` is the HTTP status."""

    def __init__(self, code: str, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


def now() -> datetime:
    return datetime.now(timezone.utc)


def zone(user: User) -> Any:
    from app.items.service import zone_for

    return zone_for(user)


async def teacher(db: AsyncSession, user: User, job: str = "write") -> ai.Teacher:
    try:
        return await ai.resolve(db, user, job)
    except ai.NoModel:
        raise StudyError("no_model", "No AI model is set up for Study yet. An admin can pick one in Settings, This Promptly, Models.", 409) from None


async def ask(t: ai.Teacher, task: str, **kw: Any) -> Any:
    try:
        return await ai.ask_json(t, task, **kw)
    except ai.ModelFailed as e:
        raise StudyError("model_failed", f"The teacher couldn't answer just now. {e} Try again.", MODEL_FAILED) from e


async def get_subject(db: AsyncSession, user: User, subject_id: uuid.UUID, *, trashed: bool = False) -> StudySubject:
    s = await db.get(StudySubject, subject_id)
    if s is None or s.user_id != user.id or (s.trashed_at is not None) != trashed:
        raise StudyError("not_found", "Subject not found.", 404)
    return s


async def units_of(db: AsyncSession, subject_id: uuid.UUID) -> list[StudyUnit]:
    return list((await db.execute(select(StudyUnit).where(StudyUnit.subject_id == subject_id).order_by(StudyUnit.position))).scalars())


async def concepts_of(db: AsyncSession, subject_id: uuid.UUID) -> list[StudyConcept]:
    """The steps of the course, in order. One the learner took out isn't among them."""
    q = select(StudyConcept).where(StudyConcept.subject_id == subject_id, StudyConcept.hidden.is_(False)).order_by(StudyConcept.position)
    return list((await db.execute(q)).scalars())


async def sources_of(db: AsyncSession, subject_id: uuid.UUID) -> list[StudySource]:
    return list((await db.execute(select(StudySource).where(StudySource.subject_id == subject_id).order_by(StudySource.n))).scalars())


async def lock_concept(db: AsyncSession, concept_id: uuid.UUID) -> StudyConcept:
    q = select(StudyConcept).where(StudyConcept.id == concept_id).with_for_update().execution_options(populate_existing=True)
    return (await db.execute(q)).scalar_one()


def state_of(c: StudyConcept) -> rules.ConceptState:
    return rules.ConceptState(
        id=str(c.id), position=c.position, mastery=c.mastery, state=c.state, nature=c.nature,
        prereqs=tuple(c.prereqs or ()), evidence_count=c.evidence_count, production_ok=c.production_ok,
        origin=c.origin, last_seen=c.last_seen_at.timestamp() if c.last_seen_at else 0.0, tool=c.tool or "",
    )
