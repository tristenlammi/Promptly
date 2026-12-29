"""The course itself: making it, planning on, changing it, and what it's
taught from.

**Making one** takes a title and two taps. One short call plans the first
chapter in steps and the rest as headings; the first small lesson is written
straight after, while they look at the plan. Pages from the web come later, in
the background: they help the lessons after the first.

**Planning on.** A chapter that is only a heading (a unit with no concepts) is
planned when they get near it, knowing how the last ones went. If that can't
be done, the chapter becomes one step named after itself, so a course never
stops for want of a model.

**Changing it.** "More blues, less theory": the model proposes adding, taking
out or moving steps; the rules here decide. What was learned can't be touched,
nothing is deleted, and the plan as it was is kept for Undo.
"""
from __future__ import annotations

import asyncio
import logging
import re
import uuid
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.study import ai, base, material, rules, service, sources, steps, writing
from app.study import prompts as P
from app.study.models import StudyConcept, StudyPiece, StudySource, StudyStep, StudySubject, StudyUnit
from app.study.base import StudyError
from app.study.steps import StepInvalid

logger = logging.getLogger("promptly.study")

FIRST = (2, 6)
MORE = (2, 7)
MAX_LATER = 7
MAX_CONCEPTS = 120
MAX_CHANGES = 8
MAX_LIKES = 8
_DONE = ("mastered", "known")


# ------------------------------------------------------------------ checking


def _code_lang(raw: dict[str, Any]) -> str | None:
    v = steps._s(raw.get("programming_language"), 16).lower()
    v = {"js": "javascript"}.get(v, v)
    return v if v in steps.CODE_LANGS else None


def _step(raw: Any, *, pages: material.Pages, lang: str | None, taken: set[str]) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise StepInvalid("a step is an object")
    title = steps._need(raw.get("title"), "step title", 200)
    key = rules.norm_key(title) or title.lower()
    if key in taken:
        raise StepInvalid(f"the step “{title}” is there twice")
    taken.add(key)
    tool = raw.get("tool") if raw.get("tool") in rules.TOOLS else ""
    if tool == "code" and not lang:
        tool = ""
    at = pages.of([n for n in raw.get("from") if isinstance(n, int) and not isinstance(n, bool)]) if isinstance(raw.get("from"), list) else []
    return {
        "title": title, "summary": steps._s(raw.get("idea"), 600), "nature": raw.get("nature") if raw.get("nature") in rules.NATURES else "principle",
        "tool": tool, "pages": [{"n": c["n"], "page": c["page"]} for c in at],
    }


def check_start(raw: Any, *, level: str, pages: material.Pages) -> dict[str, Any]:
    """The first plan. Raises :class:`StepInvalid`."""
    if not isinstance(raw, dict):
        raise StepInvalid("not an object")
    if raw.get("suitable") is False and level != "adult":
        return {"unsuitable": steps._s(raw.get("why_not"), 300) or "This isn't suitable for the age Study is set to."}
    first = raw.get("first")
    if not isinstance(first, dict) or not isinstance(first.get("steps"), list):
        raise StepInvalid("first: a title and steps")
    lang = _code_lang(raw)
    taken: set[str] = set()
    rows, wrong = [], []
    for s in first["steps"][: FIRST[1]]:
        try:
            rows.append(_step(s, pages=pages, lang=lang, taken=taken))
        except StepInvalid as e:
            wrong.append(str(e))
    if len(rows) < FIRST[0]:
        raise StepInvalid("; ".join(wrong) or f"first: at least {FIRST[0]} steps")
    later = []
    for u in raw.get("later") if isinstance(raw.get("later"), list) else []:
        t = steps._s(u.get("title") if isinstance(u, dict) else u, 200)
        if t and rules.norm_key(t) not in {rules.norm_key(x["title"]) for x in later}:
            later.append({"title": t, "summary": steps._s(u.get("about"), 400) if isinstance(u, dict) else ""})
    return {
        "title": steps._s(raw.get("title"), 200), "summary": steps._s(raw.get("by_the_end"), 400), "code_lang": lang,
        "first": {"title": steps._s(first.get("title"), 200) or "First steps", "steps": rows}, "later": later[:MAX_LATER],
    }


def check_more(raw: Any, *, pages: material.Pages, lang: str | None, taken: set[str]) -> list[dict[str, Any]]:
    got = raw.get("steps") if isinstance(raw, dict) else None
    if not isinstance(got, list):
        raise StepInvalid("steps")
    rows, wrong, seen = [], [], set(taken)
    for s in got[: MORE[1]]:
        try:
            rows.append(_step(s, pages=pages, lang=lang, taken=seen))
        except StepInvalid as e:
            wrong.append(str(e))
    if len(rows) < MORE[0]:
        raise StepInvalid("; ".join(wrong) or f"at least {MORE[0]} steps")
    return rows


# -------------------------------------------------------------------- making


async def create(db: AsyncSession, user: User, data: dict[str, Any]) -> StudySubject:
    """A new course, not planned yet."""
    n = (await db.execute(select(func.count(StudySubject.id)).where(StudySubject.user_id == user.id))).scalar_one()
    if n >= service.MAX_SUBJECTS:
        raise StudyError("too_many", "You have a lot of subjects. Delete one you've finished with first.", 409)
    files = await sources.own_files(db, user, data.get("file_ids") or [])
    notes = await sources.own_notes(db, user, data.get("note_ids") or [])
    if len(files) != len(set(data.get("file_ids") or [])) or len(notes) != len(set(data.get("note_ids") or [])):
        raise StudyError("bad_attachment", "One of the attached files or notes can't be used (only your own can).", 400)
    s = StudySubject(
        user_id=user.id, title=data["title"].strip()[:200], goal=(data.get("goal") or "").strip(), prior=(data.get("prior") or "").strip(),
        depth=data.get("depth") or "solid", level=data["level"], use_web=bool(data.get("use_web", True)),
        attached={"file_ids": [str(f.id) for f in files], "note_ids": [str(x.id) for x in notes], "links": list(data.get("links") or [])[:5], **({"about": data["about"][:6000]} if data.get("about") else {})},
        status="building", build_stage="queued", build_progress=0, kind="course",
    )
    db.add(s)
    await db.commit()
    await db.refresh(s)
    return s


def _ids(attached: dict[str, Any], key: str) -> list[uuid.UUID]:
    out = []
    for x in attached.get(key) or []:
        try:
            out.append(uuid.UUID(str(x)))
        except ValueError:
            pass
    return out


async def read_all(db: AsyncSession, user: User, attached: dict[str, Any]) -> list[material.Read]:
    """The learner's own things, read whole."""
    got = [await material.read_file(db, user, f) for f in await sources.own_files(db, user, _ids(attached, "file_ids"))]
    got += [await material.read_note(n) for n in await sources.own_notes(db, user, _ids(attached, "note_ids"))]
    links = [u for u in attached.get("links") or [] if isinstance(u, str)]
    if links:
        await db.commit()
        got += await asyncio.gather(*(material.read_link(u) for u in links))
    about = attached.get("about")
    if isinstance(about, str) and about.strip():
        got.append(material.Read("note", "What you were talking about", pieces=material.cut(about)))
    return got


async def build(subject_id: uuid.UUID) -> None:
    """Read what they gave, plan, and have the first lesson written. Runs in
    the background; how far it is stands on the row."""
    from app.database import SessionLocal

    async with SessionLocal() as db:
        subject = await db.get(StudySubject, subject_id)
        if subject is None or subject.status != "building":
            return
        user = await db.get(User, subject.user_id)

        async def stage(name: str, pct: int) -> None:
            subject.build_stage, subject.build_progress, subject.updated_at = name, pct, base.now()
            await db.commit()

        try:
            teacher = await base.teacher(db, user)
            if any((subject.attached or {}).get(k) for k in ("file_ids", "note_ids", "links", "about")):
                await stage("sources", 10)
                await material.keep(db, subject, await read_all(db, user, subject.attached))
            await stage("plan", 40)
            pages = await material.contents(db, subject)
            prompt, system = P.start_prompt(subject, pages.text), P.system_for(subject.level)
            level = subject.level
            await db.commit()
            plan = await base.ask(teacher, "plan", system=system, prompt=prompt, max_tokens=2600, check=lambda r: check_start(r, level=level, pages=pages))
            if "unsuitable" in plan:
                raise StudyError("unsuitable", plan["unsuitable"], 422)
            unit = StudyUnit(subject_id=subject.id, position=0, title=plan["first"]["title"])
            db.add(unit)
            await db.flush()
            await _add_steps(db, subject, unit, plan["first"]["steps"], after=0.0)
            for i, u in enumerate(plan["later"], start=1):
                db.add(StudyUnit(subject_id=subject.id, position=i, title=u["title"], summary=u["summary"]))
            subject.summary, subject.code_lang = plan["summary"], plan["code_lang"]
            if plan["title"] and len(subject.title) > 40:
                subject.title = plan["title"]
            subject.status = "active"
            await stage("first", 90)
            first = await db.scalar(select(StudyConcept.id).where(StudyConcept.subject_id == subject.id).order_by(StudyConcept.position).limit(1))
            user_id, web = user.id, subject.use_web and not await db.scalar(select(StudyPiece.id).where(StudyPiece.subject_id == subject.id).limit(1))
        except StudyError as e:
            await db.rollback()
            await _fail(db, subject_id, e.message)
            return
        except Exception:  # noqa: BLE001 — the row must say it failed
            logger.exception("study: building a subject failed")
            await db.rollback()
            await _fail(db, subject_id, "Something went wrong while making this course. Try again.")
            return
    # The plan stands: from here on nothing can take it away again.
    await asyncio.gather(_first_lesson(subject_id, first, user_id), _web(subject_id, user_id) if web else asyncio.sleep(0))


async def _first_lesson(subject_id: uuid.UUID, concept_id: uuid.UUID, user_id: uuid.UUID) -> None:
    from app.database import SessionLocal

    try:
        await asyncio.wait({writing.pack_job(concept_id, user_id)})
    finally:
        async with SessionLocal() as db:
            s = await db.get(StudySubject, subject_id)
            if s is not None and s.build_stage == "first":
                s.build_stage, s.build_progress = "done", 100
                await db.commit()


async def _web(subject_id: uuid.UUID, user_id: uuid.UUID) -> None:
    """Pages from the web for the lessons after the first."""
    from app.database import SessionLocal

    try:
        async with SessionLocal() as db:
            subject, user = await db.get(StudySubject, subject_id), await db.get(User, user_id)
            got = await material.read_web(db, user, subject)
            if got:
                await material.keep(db, subject, got)
                await db.commit()
    except Exception:  # noqa: BLE001 — the course does without
        logger.info("study: no web pages for a course", exc_info=True)


async def _fail(db: AsyncSession, subject_id: uuid.UUID, message: str) -> None:
    from sqlalchemy import delete

    subject = await db.get(StudySubject, subject_id)
    if subject is None:
        return
    for model in (StudyConcept, StudyUnit, StudySource):
        await db.execute(delete(model).where(model.subject_id == subject_id))
    subject.status, subject.build_stage, subject.build_error, subject.updated_at = "failed", "failed", message, base.now()
    await db.commit()


async def _add_steps(db: AsyncSession, subject: StudySubject, unit: StudyUnit, rows: list[dict[str, Any]], *, after: float) -> list[StudyConcept]:
    """New steps at the end of a chapter, each building on the one before it."""
    out: list[StudyConcept] = []
    for i, r in enumerate(rows, start=1):
        c = StudyConcept(
            subject_id=subject.id, unit_id=unit.id, position=after + i, title=r["title"], summary=r["summary"], objectives=[], nature=r["nature"],
            prereqs=[str(out[-1].id)] if out else [], source_ns=sorted({p["n"] for p in r["pages"]}), pages=r["pages"], tool=r["tool"],
        )
        db.add(c)
        await db.flush()
        out.append(c)
    return out


# --------------------------------------------------------------- planning on


async def next_chapter(db: AsyncSession, subject: StudySubject, concepts: list[StudyConcept]) -> StudyUnit | None:
    """The next chapter that is still only a heading, if there is one."""
    have = {c.unit_id for c in concepts}
    every = {x for x in (await db.execute(select(StudyConcept.unit_id).where(StudyConcept.subject_id == subject.id).distinct())).scalars()}
    # A chapter whose steps were all taken out by the learner isn't a heading.
    return next((u for u in await base.units_of(db, subject.id) if u.id not in have and u.id not in every), None)


def wants_more(concepts: list[StudyConcept]) -> bool:
    """Two steps or fewer to go: time to plan the next chapter."""
    return sum(1 for c in concepts if c.state not in _DONE) <= 2


_more_jobs: dict[uuid.UUID, asyncio.Task[Any]] = {}


def more_job(subject_id: uuid.UUID, user_id: uuid.UUID) -> asyncio.Task[Any]:
    """The next chapter being planned: once, however many ask."""
    from app.background import spawn

    job = _more_jobs.get(subject_id)
    if job is None or job.done():
        job = spawn(plan_more(subject_id, user_id, near=True), name=f"study-more-{subject_id}")
        _more_jobs[subject_id] = job
        job.add_done_callback(lambda t: _more_jobs.pop(subject_id, None) if _more_jobs.get(subject_id) is t else None)
    return job


async def plan_more(subject_id: uuid.UUID, user_id: uuid.UUID, *, near: bool = False) -> bool:
    """Plan the next chapter in steps, knowing how the last ones went.
    ``near``: only if they are still near the end of what is planned (two may
    have asked, and the first one was answered)."""
    from app.database import SessionLocal

    async with SessionLocal() as db:
        subject, user = await db.get(StudySubject, subject_id), await db.get(User, user_id)
        if subject is None or user is None or subject.trashed_at is not None:
            return False
        concepts = await base.concepts_of(db, subject_id)
        unit = await next_chapter(db, subject, concepts)
        if unit is None or len(concepts) >= MAX_CONCEPTS or (near and not wants_more(concepts)):
            return False
        unit_id = unit.id
        about = StudyConcept(title=unit.title, summary=unit.summary, objectives=[], pages=[])
        pages = await material.pages_for(db, subject, about, want=8, most=4000)
        done = [c.title for c in concepts if c.state in _DONE]
        tricky = [c.title for c in concepts if c.state not in _DONE and c.evidence_count or c.steps_done >= 7][:4]
        prompt = P.more_prompt(subject, unit.title, unit.summary, done[-25:], tricky, pages.text)
        system, lang, taken = P.system_for(subject.level), subject.code_lang, {rules.norm_key(c.title) for c in concepts}
        rows: list[dict[str, Any]]
        try:
            teacher = await base.teacher(db, user)
            await db.commit()
            rows = await ai.ask_json(teacher, "more", system=system, prompt=prompt, max_tokens=1800, tries=2, check=lambda r: check_more(r, pages=pages, lang=lang, taken=taken))
        except (StudyError, ai.ModelFailed):
            rows = [{"title": unit.title, "summary": unit.summary, "nature": "principle", "tool": "", "pages": []}]
        await db.rollback()
        unit = await db.scalar(select(StudyUnit).where(StudyUnit.id == unit_id).with_for_update())
        if unit is None or await db.scalar(select(StudyConcept.id).where(StudyConcept.unit_id == unit_id).limit(1)):
            return False  # deleted, or planned meanwhile
        subject = await db.get(StudySubject, subject_id, populate_existing=True)
        last = float(await db.scalar(select(func.max(StudyConcept.position)).where(StudyConcept.subject_id == subject_id)) or 0.0)
        await _add_steps(db, subject, unit, rows, after=last)
        await db.commit()
        return True


# ------------------------------------------------------------- changing it


def _listing(units: list[StudyUnit], concepts: list[StudyConcept]) -> tuple[str, dict[str, StudyConcept]]:
    """The plan as the model is shown it, with a short key per step."""
    keys: dict[str, StudyConcept] = {}
    lines = []
    for u in units:
        lines.append(f"Chapter: {P.data(u.title, 200)}")
        mine = [c for c in concepts if c.unit_id == u.id]
        for c in mine:
            k = f"s{len(keys) + 1}"
            keys[k] = c
            state = "learned" if c.state in _DONE else "started" if c.steps_done else "to come"
            lines.append(f"  {k}: {P.data(c.title, 200)} ({state})")
        if not mine:
            lines.append(f"  (not planned in steps yet){': ' + P.data(u.summary, 200) if u.summary else ''}")
    return "\n".join(lines), keys


def check_change(raw: Any, keys: dict[str, StudyConcept]) -> dict[str, Any]:
    """What the model wants changed, keeping only what is allowed."""
    if not isinstance(raw, dict) or not isinstance(raw.get("changes"), list):
        raise StepInvalid("changes")
    taken = {rules.norm_key(c.title) for c in keys.values()}
    out, refused = [], 0
    for ch in raw["changes"][:MAX_CHANGES]:
        if not isinstance(ch, dict):
            continue
        after = ch.get("after")
        if after is not None and after not in keys:
            after = None if ("add" in ch or "move" in ch) else after
        if isinstance(ch.get("add"), dict):
            try:
                row = _step(ch["add"], pages=material.Pages(), lang=None, taken=taken)
            except StepInvalid:
                refused += 1
                continue
            out.append({"add": row, "after": after})
        elif ch.get("remove") in keys or ch.get("move") in keys:
            what = "remove" if ch.get("remove") in keys else "move"
            if keys[ch[what]].state in _DONE:
                refused += 1  # what's learned stays where it is
                continue
            if what == "move" and after == ch["move"]:
                continue
            out.append({what: ch[what], "after": after})
    say = steps._s(raw.get("say"), 400)
    if not out and not say:
        raise StepInvalid("no changes and nothing said about it")
    return {"changes": out, "say": say, "remember": steps._s(raw.get("remember"), 120), "refused": refused}


async def change(db: AsyncSession, user: User, subject: StudySubject, wish: str) -> dict[str, Any]:
    """Change the plan the way they asked. ``{"say", "changed"}``."""
    wish = wish.strip()
    if subject.kind != "course" or subject.status not in ("active", "complete"):
        raise StudyError("not_ready", "This plan can't be changed yet.", 409)
    units, concepts = await base.units_of(db, subject.id), await base.concepts_of(db, subject.id)
    listing, keys = _listing(units, concepts)
    prompt, system = P.change_prompt(subject, listing, wish), P.system_for(subject.level)
    teacher, subject_id = await base.teacher(db, user), subject.id
    await db.commit()
    got = await base.ask(teacher, "change", system=system, prompt=prompt, max_tokens=1600, check=lambda r: check_change(r, keys))
    subject = (await db.execute(select(StudySubject).where(StudySubject.id == subject_id).with_for_update().execution_options(populate_existing=True))).scalar_one()
    concepts = await base.concepts_of(db, subject_id)
    now = {c.id: c for c in concepts}
    before = [{"id": str(c.id), "position": c.position, "unit_id": str(c.unit_id), "prereqs": list(c.prereqs or [])} for c in concepts]
    order = list(concepts)
    added: list[StudyConcept] = []

    def where(after: str | None) -> int:
        """Just behind that step; for the start, behind what is learned."""
        c = now.get(keys[after].id) if after else None
        if c is not None and c in order:
            return order.index(c) + 1
        return max((i + 1 for i, x in enumerate(order) if x.state in _DONE), default=0)

    changed = 0
    for ch in got["changes"]:
        if "add" in ch:
            if len(order) >= MAX_CONCEPTS:
                continue
            at = where(ch["after"])
            home = order[at - 1].unit_id if at else order[0].unit_id if order else units[0].id
            r = ch["add"]
            c = StudyConcept(id=uuid.uuid4(), subject_id=subject_id, unit_id=home, position=0.0, title=r["title"], summary=r["summary"], objectives=[], nature=r["nature"], prereqs=[], source_ns=[], pages=[], tool="", reason="You asked for this.")
            db.add(c)
            order.insert(at, c)
            added.append(c)
        else:
            key = ch.get("remove") or ch.get("move")
            c = now.get(keys[key].id)
            if c is None or c not in order or c.state in _DONE:
                continue
            order.remove(c)
            if "remove" in ch:
                c.hidden = True
            else:
                at = where(ch["after"])
                order.insert(at, c)
                if at:
                    c.unit_id = order[at - 1].unit_id
        changed += 1
    if changed:
        for i, c in enumerate(order, start=1):
            c.position = float(i)
        place = {str(c.id): i for i, c in enumerate(order)}
        for i, c in enumerate(order):
            # A step can't wait for one that now comes after it, or is gone.
            c.prereqs = [p for p in c.prereqs or [] if place.get(p, 10**6) < i]
        subject.plan_undo = {"wish": wish[:300], "say": got["say"], "before": before, "added": [str(c.id) for c in added], "at": base.now().isoformat(), "likes": list(subject.likes or [])}
    keepsake = got["remember"] or (wish[:120] if changed else "")
    if keepsake:
        subject.likes = ([x for x in subject.likes or [] if x.lower() != keepsake.lower()] + [keepsake])[-MAX_LIKES:]
    subject.updated_at = base.now()
    if changed:
        await db.flush()
        await service._maybe_complete(db, subject, await base.concepts_of(db, subject_id))
    await db.commit()
    say = got["say"] if changed or not got["changes"] else "I left the plan as it is: what you've learned stays where it is."
    return {"say": say, "changed": changed > 0}


async def undo_change(db: AsyncSession, subject: StudySubject) -> bool:
    """The plan as it was before the last change they asked for."""
    u = subject.plan_undo
    if not u:
        raise StudyError("nothing_to_undo", "There's nothing to undo.", 409)
    rows = {str(c.id): c for c in (await db.execute(select(StudyConcept).where(StudyConcept.subject_id == subject.id))).scalars()}
    for b in u["before"]:
        c = rows.get(b["id"])
        if c is not None:
            c.position, c.unit_id, c.prereqs, c.hidden = b["position"], uuid.UUID(b["unit_id"]), b["prereqs"], False
    worked_on = {str(x) for x in (await db.execute(select(StudyStep.concept_id).where(StudyStep.subject_id == subject.id).distinct())).scalars()}
    top = max((b["position"] for b in u["before"]), default=0.0)
    for i, cid in enumerate(u["added"], start=1):
        c = rows.get(cid)
        if c is None:
            continue
        if cid in worked_on:
            c.position = top + i  # begun already: it stays, at the end
        else:
            await db.delete(c)
    subject.plan_undo, subject.likes = None, list(u.get("likes") or [])
    subject.updated_at = base.now()
    await db.commit()
    return True


# ------------------------------------------------------- what it's taught from


def clean_link(url: str) -> str:
    u = (url or "").strip()
    if not re.match(r"^https?://", u, re.I):
        u = "https://" + u
    if len(u) > 2000 or not re.match(r"^https?://[^\s/]+\.[^\s]+$", u, re.I):
        raise StudyError("bad_link", "That doesn't look like a link.", 422)
    return u


async def add_material(db: AsyncSession, user: User, subject: StudySubject, *, file_ids: list[uuid.UUID], note_ids: list[uuid.UUID], links: list[str]) -> list[StudySource]:
    """Read something more, now. What it can't read comes back too, saying so."""
    want = len(file_ids) + len(note_ids) + len(links)
    if not want:
        raise StudyError("nothing", "Pick something to add.", 422)
    have = int(await db.scalar(select(func.count(StudySource.id)).where(StudySource.subject_id == subject.id)) or 0)
    if want > material.MAX_ADD or have + want > material.MAX_SOURCES:
        raise StudyError("too_many", "That's a lot at once. Add a few, or take something out first.", 409)
    files, notes = await sources.own_files(db, user, file_ids), await sources.own_notes(db, user, note_ids)
    if len(files) != len(set(file_ids)) or len(notes) != len(set(note_ids)):
        raise StudyError("bad_attachment", "One of these can't be used (only your own files and notes can).", 400)
    urls = [clean_link(u) for u in links]
    subject_id = subject.id
    got = await read_all(db, user, {"file_ids": [f.id for f in files], "note_ids": [n.id for n in notes], "links": urls})
    subject = (await db.execute(select(StudySubject).where(StudySubject.id == subject_id).with_for_update())).scalar_one()
    rows = await material.keep(db, subject, got)
    if any(r.state == "read" for r in rows):
        # What hasn't been started yet is written again, from the new pages.
        for c in await base.concepts_of(db, subject_id):
            if c.steps_done == 0 and c.pack is not None and not await db.scalar(select(StudyStep.id).where(StudyStep.concept_id == c.id).limit(1)):
                c.pack = None
    subject.updated_at = base.now()
    await db.commit()
    return rows


__all__ = ["add_material", "build", "change", "check_change", "check_more", "check_start", "create", "more_job", "next_chapter", "plan_more", "undo_change", "wants_more"]
