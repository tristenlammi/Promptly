"""What the model writes in the background: the small lesson on a concept, more
questions when it runs out, and an explanation that starts from what the
learner wrote.

One job per concept, however many ask for it, in this process's memory (the
single uvicorn worker guarantees there is one). A job never fails loudly: when
the model can't be reached or keeps writing nonsense, the concept gets the
simple lesson of :func:`packs.plain`, which a real one replaces when it can.
"""
from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import datetime, timedelta
from typing import Any, Coroutine

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.study import ai, hands, material, packs, rules
from app.study import prompts as P
from app.study.base import DONE, StudyError, concepts_of, now, teacher
from app.study.models import StudyConcept, StudyPiece, StudyStep, StudySubject
from app.study.steps import StepInvalid

logger = logging.getLogger("promptly.study")

#: A learner who has waited this long is given the simple lesson meanwhile.
PATIENCE = timedelta(seconds=40)
#: A simple lesson is tried again as a real one after this long.
TRY_AGAIN = timedelta(minutes=5)
PACK_ROOM = 5200
SPARES_ROOM = 2200


class _Job:
    __slots__ = ("task", "since")

    def __init__(self, task: asyncio.Task[Any], since: datetime) -> None:
        self.task, self.since = task, since


_jobs: dict[tuple[str, uuid.UUID], _Job] = {}


def _once(what: str, cid: uuid.UUID, work: Any) -> _Job:
    from app.background import spawn

    job = _jobs.get((what, cid))
    if job is None or job.task.done():
        coro: Coroutine[Any, Any, Any] = work()
        job = _Job(spawn(coro, name=f"study-{what}-{cid}"), now())
        _jobs[(what, cid)] = job
        job.task.add_done_callback(lambda t: _jobs.pop((what, cid), None) if _jobs.get((what, cid)) is not None and _jobs[(what, cid)].task is t else None)
    return job


def lesson_job(concept_id: uuid.UUID, user_id: uuid.UUID) -> _Job:
    """The small lesson on this concept, being written."""
    return _once("pack", concept_id, lambda: write_lesson(concept_id, user_id))


def pack_job(concept_id: uuid.UUID, user_id: uuid.UUID) -> asyncio.Task[Any]:
    return lesson_job(concept_id, user_id).task


def spares_job(concept_id: uuid.UUID, user_id: uuid.UUID) -> _Job:
    return _once("spares", concept_id, lambda: write_spares(concept_id, user_id))


def needs_lesson(c: StudyConcept, *, told: bool) -> bool:
    """Whether a lesson has to be written before ``c`` can be taught."""
    items = (c.pack or {}).get("items") or []
    if c.pack is None or c.pack.get("checks_only"):
        return True
    if c.pack.get("plain"):
        at = _moment(c.pack.get("at"))
        return at is None or now() - at > TRY_AGAIN
    return not told and not any(i["use"] in ("explain", "way") and not i.get("used") for i in items)


def _moment(v: Any) -> datetime | None:
    try:
        return datetime.fromisoformat(str(v))
    except ValueError:
        return None


# ------------------------------------------------------------- what is asked


async def _recent_kinds(db: AsyncSession, subject_id: uuid.UUID) -> list[str]:
    q = select(StudyStep.kind).where(StudyStep.subject_id == subject_id, StudyStep.kind != "explain").order_by(StudyStep.created_at.desc()).limit(rules.RECENT * 2)
    return list((await db.execute(q)).scalars())[::-1]


def _figure(tool: str, lang: str | None) -> tuple[str, list[str]]:
    """Extra shapes for a concept that suits something to handle."""
    if tool in rules.FIGURE_TOOLS:
        return (
            'For exactly one of the checks use this kind instead: {"kind": "explore", …}, a figure they set to reach a goal:\n' + P.explore_shape(tool)
            + '\nThe explanation may also carry "figure" (then leave "diagram" null), of the same shape.'
        ), ["explore"]
    if tool == "code" and lang:
        return (
            f'For two of the checks use this kind instead: {{"kind": "write_code", …}}, a few lines of {lang} the app runs and checks:\n' + P.CODE_SHAPE
        ), ["write_code"]
    return "", []


def _cite(items: list[dict[str, Any]], pages: material.Pages) -> list[dict[str, Any]]:
    """The model's numbers turned into the places they stand for."""
    for i in items:
        pub = i["payload"]["public"]
        places = pages.of(pub.get("sources") or [])
        pub["cites"] = places
        pub["sources"] = sorted({c["n"] for c in places})
    return items


# ------------------------------------------------------------- the lesson


async def write_lesson(concept_id: uuid.UUID, user_id: uuid.UUID) -> None:
    from app.database import SessionLocal

    async with SessionLocal() as db:
        c, user = await db.get(StudyConcept, concept_id), await db.get(User, user_id)
        subject = await db.get(StudySubject, c.subject_id) if c is not None else None
        if c is None or user is None or subject is None:
            return
        try:
            await material.fill_in(db, user, subject)
        except Exception:  # noqa: BLE001 — the lesson does without
            logger.info("study: couldn't read older material", exc_info=True)
            await db.rollback()
        pages = await material.pages_for(db, subject, c)
        concepts = await concepts_of(db, subject.id)
        by_id = {str(x.id): x for x in concepts}
        known = [by_id[p].title for p in c.prereqs or [] if p in by_id] or [x.title for x in concepts if x.state in DONE][-3:]
        child = subject.level == "child"
        tool, lang = c.tool or "", subject.code_lang or ""
        figure, more = _figure(tool, lang)
        kinds = packs.kinds_for(c.nature, child=child, recent=await _recent_kinds(db, subject.id), title=f"{subject.title} {c.title} {c.summary}")
        was = ""
        if c.pack is not None and not c.pack.get("plain") and not c.pack.get("checks_only"):
            was = "They learned this once and it has slipped. Come at it freshly, not from the beginning."
        elif c.origin == "gap" and c.reason:
            was = f"This step was put in because something more basic was missing: {P.data(c.reason, 300)}"
        title, idea, objectives = c.title, c.summary, list(c.objectives or [])
        prompt = P.pack_prompt(
            subject, title=title, idea=idea + (f" They should be able to: {'; '.join(objectives)}." if objectives else ""), known=known, pages=pages.text,
            kinds=kinds, words=P.WORDS.get(subject.level, 130), was=was, figure=figure,
        )
        system = P.system_for(subject.level)
        quote = await _quote(db, subject, pages)
        pack: dict[str, Any] | None = None
        try:
            t = await teacher(db, user)
            await db.commit()
            pack = await ai.ask_json(
                t, "pack", system=system, prompt=prompt, max_tokens=PACK_ROOM, tries=2, cut_ok=True,
                check=lambda r: packs.check_pack(r, valid=pages.valid, tool=tool, lang=lang, child=child, extra=more),
            )
            pack["items"] = _cite(pack["items"], pages)
            if pack["left_out"]:
                logger.info("study: a lesson lost %d parts: %s", len(pack["left_out"]), "; ".join(pack["left_out"]))
        except (StudyError, ai.ModelFailed) as e:
            logger.info("study: no lesson from the model, a simple one instead: %s", e)
        except Exception:  # noqa: BLE001 — the learner must have something
            logger.exception("study: writing a lesson failed")
        await db.rollback()
        c = await db.scalar(select(StudyConcept).where(StudyConcept.id == concept_id).with_for_update())
        if c is None:
            return
        if pack is None:
            make_do(c, pages, quote)
        else:
            old = [i for i in (c.pack or {}).get("items") or [] if (c.pack or {}).get("checks_only")]
            c.pack = {**pack, "at": now().isoformat(), "items": [*pack["items"], *old][: packs.MOST]}
            if pack["idea"] and not c.summary:
                c.summary = pack["idea"]
            if pack["can"]:
                c.can = pack["can"]
        await db.commit()


async def _quote(db: AsyncSession, subject: StudySubject, pages: material.Pages) -> str:
    """A passage of the learner's own material, for a lesson without a model."""
    first = next((c for c in pages.cites.values() if c["kind"] != "web"), None)
    if first is None:
        return ""
    from app.study.models import StudySource

    q = (
        select(StudyPiece.text).join(StudySource, StudySource.id == StudyPiece.source_id)
        .where(StudyPiece.subject_id == subject.id, StudySource.n == first["n"], StudyPiece.page.is_(None) if first["page"] is None else StudyPiece.page == first["page"])
        .order_by(StudyPiece.position).limit(1)
    )
    return (await db.scalar(q)) or ""


def make_do(c: StudyConcept, pages: material.Pages | None = None, quote: str = "") -> None:
    """Something to teach ``c`` with when nothing new could be written."""
    if c.pack is None or c.pack.get("checks_only"):
        keep_plain(c, pages, quote)
    elif c.pack.get("plain"):
        c.pack = {**c.pack, "at": now().isoformat()}
    else:  # its own explanations again
        c.pack = {**c.pack, "items": [{**i, "used": None} if i["use"] in ("explain", "way") else i for i in c.pack["items"]]}


def keep_plain(c: StudyConcept, pages: material.Pages | None = None, quote: str = "") -> None:
    """Give ``c`` the lesson that needs no model."""
    cites = [x for x in pages.cites.values() if x["kind"] != "web"][:1] if pages and quote else []
    c.pack = {**packs.plain(c.title, c.summary, list(c.objectives or []), cites, quote), "at": now().isoformat()}


# ------------------------------------------------------------- more questions


async def write_spares(concept_id: uuid.UUID, user_id: uuid.UUID) -> None:
    """More questions on a concept, for the lesson or for later reviews."""
    from app.database import SessionLocal

    async with SessionLocal() as db:
        c, user = await db.get(StudyConcept, concept_id), await db.get(User, user_id)
        subject = await db.get(StudySubject, c.subject_id) if c is not None else None
        if c is None or user is None or subject is None:
            return
        child = subject.level == "child"
        try:
            await material.fill_in(db, user, subject)
        except Exception:  # noqa: BLE001
            await db.rollback()
        pages = await material.pages_for(db, subject, c, want=2, most=1800)
        seen = packs.asked(c.pack)[-12:]
        if not seen:  # from before lessons were kept: what was asked is on the steps
            q = select(StudyStep.payload).where(StudyStep.concept_id == c.id, StudyStep.kind != "explain").order_by(StudyStep.created_at.desc()).limit(6)
            seen = [g for g in (packs.gist(p)[:160] for p in (await db.execute(q)).scalars()) if g]
        kinds = packs.kinds_for(c.nature, child=child, recent=await _recent_kinds(db, subject.id), title=f"{subject.title} {c.title} {c.summary}")
        prompt = P.spares_prompt(subject, title=c.title, idea=c.summary, asked=seen or ["(nothing yet)"], pages=pages.text, kinds=kinds)
        system = P.system_for(subject.level)
        try:
            t = await teacher(db, user)
            await db.commit()
            more = await ai.ask_json(t, "spares", system=system, prompt=prompt, max_tokens=SPARES_ROOM, tries=2, cut_ok=True, check=lambda r: packs.check_spares(r, valid=pages.valid, seen=seen))
        except (StudyError, ai.ModelFailed):
            return
        except Exception:  # noqa: BLE001
            logger.exception("study: writing questions failed")
            return
        await db.rollback()
        c = await db.scalar(select(StudyConcept).where(StudyConcept.id == concept_id).with_for_update())
        if c is None:
            return
        base = c.pack or {"v": packs.VERSION, "plain": False, "checks_only": True, "idea": c.summary, "can": "", "items": [], "left_out": []}
        c.pack = {**packs.with_spares(base, _cite(more, pages)), "at": base.get("at") or now().isoformat()}
        await db.commit()


# ------------------------------------------------- starting from what they wrote


async def explain_again(db: AsyncSession, user: User, st: StudyStep, subject: StudySubject, concept: StudyConcept, said: list[str], right: str) -> str:
    """Two or three sentences that start from a wrong answer nobody foresaw.
    "" when there is nothing better than the explanations already written."""
    prompt = P.again_prompt(
        subject, title=concept.title, idea=concept.summary, question=packs.gist(st.payload)[:800], answers=said, right=right,
        words=P.WORDS.get(subject.level, 130),
    )
    system = P.system_for(subject.level)

    def check(raw: Any) -> str:
        body = str(raw.get("body") or "").strip() if isinstance(raw, dict) else ""
        if len(body) < 20:
            raise StepInvalid("body")
        return body[:1800]

    try:
        t = await teacher(db, user)
        await db.commit()
        return await ai.ask_json(t, "again", system=system, prompt=prompt, check=check, max_tokens=500, tries=1)
    except (StudyError, ai.ModelFailed):
        return ""


def foreseen(kind: str, payload: dict[str, Any], answer: dict[str, Any]) -> bool:
    """Whether the wrong answer is one the lesson already has words for."""
    if kind in ("number", "bars", "number_line"):
        return bool(hands.foresaw(kind, payload, answer))
    return kind not in ("explain_back", "scenario")


__all__ = ["PATIENCE", "explain_again", "foreseen", "keep_plain", "lesson_job", "make_do", "needs_lesson", "pack_job", "spares_job", "write_lesson", "write_spares"]
