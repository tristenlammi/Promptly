"""Homework from a photo.

A sheet is a :class:`StudySubject` of kind ``sheet``; its questions and where
each one is up to stand in ``subject.sheet``. The questions are read off the
picture (or typed), one is open at a time, and what the learner writes is
theirs: the server decides what counts as a real go, and the answer is shown
only after two of those (:func:`show`). Then comes one like it, to do alone.

For each question the model prepares the help once (``help``: a first move,
three hints, the answer with the sum behind it, the way line by line, a similar
question). A number is marked by ``numbers.py`` against a key whose sum was
worked out here, so nothing the model gets wrong marks a child wrong. The help
of the next question is written while they do this one.

What was hard comes back later as one quick question: the similar one is kept
on a :class:`StudyConcept` for its skill, on the ordinary review schedule.

    question = {id, number, text, written, skill, unclear, done, tries, hints,
                shown, help, similar, checked, asks, hard}
    done: "" | "alone" | "shown" | "own" (it was right already)
"""
from __future__ import annotations

import asyncio
import logging
import re
import uuid
from datetime import datetime, timedelta
from fractions import Fraction
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.study import ai, base, hands, numbers, packs, rules, service, sources, steps
from app.study import prompts as P
from app.study.base import StudyError
from app.study.models import StudyConcept, StudySession, StudySubject, StudyUnit
from app.study.numbers import NotANumber
from app.study.steps import StepInvalid

logger = logging.getLogger("promptly.study")

MAX_PHOTOS = 4
MAX_QUESTIONS = 40
#: Real goes before the answer is shown.
REAL_GOES = 2
#: Numbers fired off one after the other are guesses, not goes.
QUICK = timedelta(seconds=6)
MAX_TRIES = 30
MAX_ASKS = 30
MODES = ("with_me", "check", "teach")
PLAIN_HINTS = [
    "Read the question out loud. What does it want to know at the end?",
    "Write down everything the question tells you. Which of those do you need?",
    "Try it with easier numbers first. What did you do? Do the same here.",
]


# ------------------------------------------------------------------ reading


def split_text(text: str) -> list[dict[str, Any]]:
    """Questions somebody typed or pasted: one a line, numbers taken off."""
    out = []
    for line in text.splitlines():
        line = line.strip()
        if len(line) < 2:
            continue
        m = re.match(r"^(\d{1,3}[a-z]?|[a-z])\s*[.)]\s+(.+)$", line, re.I)
        out.append(_question(m.group(2) if m else line, number=m.group(1) if m else str(len(out) + 1)))
    return out[:MAX_QUESTIONS]


def _question(text: str, *, number: str = "", written: str = "", skill: str = "", unclear: bool = False) -> dict[str, Any]:
    return {
        "id": uuid.uuid4().hex[:8], "number": number[:8], "text": text[:2000], "written": written[:1000], "skill": skill[:120], "unclear": unclear,
        "done": "", "tries": [], "hints": 0, "shown": False, "help": None, "similar": None, "checked": None, "asks": [], "hard": False,
    }


def check_sheet(raw: Any) -> dict[str, Any]:
    if isinstance(raw, list):
        raw = {"questions": raw}
    if not isinstance(raw, dict) or not isinstance(raw.get("questions"), list):
        raise StepInvalid("questions")
    out = []
    for q in raw["questions"][:MAX_QUESTIONS]:
        if not isinstance(q, dict):
            continue
        text = steps._s(q.get("text"), 2000)
        unclear = q.get("unclear") is True or not text
        out.append(_question(text, number=steps._s(q.get("number"), 8) or str(len(out) + 1), written=steps._s(q.get("written"), 1000), skill=steps._s(q.get("skill"), 120), unclear=unclear))
    return {"title": steps._s(raw.get("title"), 120), "questions": out}


async def create(db: AsyncSession, user: User, *, level: str, file_ids: list[uuid.UUID], text: str) -> StudySubject:
    if not file_ids and not text.strip():
        raise StudyError("nothing", "Take a photo of your homework, or type the questions.", 422)
    n = int(await db.scalar(select(func.count(StudySubject.id)).where(StudySubject.user_id == user.id, StudySubject.trashed_at.is_(None))) or 0)
    if n >= service.MAX_SUBJECTS * 2:
        raise StudyError("too_many", "You have a lot of homework here. Delete some you've finished with first.", 409)
    await _own_photos(db, user, file_ids)
    typed = split_text(text)
    s = StudySubject(
        user_id=user.id, title="Homework", level=level, use_web=False, kind="sheet", depth="overview", attached={"file_ids": [str(f) for f in file_ids]},
        status="building" if file_ids else "active", build_stage="reading" if file_ids else "done", build_progress=0 if file_ids else 100,
        sheet={"mode": "", "questions": typed}, last_studied_at=base.now(),
    )
    if typed and not file_ids:
        s.title = _title("", typed)
    db.add(s)
    await db.flush()
    db.add(StudyUnit(subject_id=s.id, position=0, title="Homework"))
    db.add(StudySession(subject_id=s.id, kind="sheet", plan={}))
    await db.commit()
    await db.refresh(s)
    if file_ids:
        start_reading(s.id)
    return s


async def _own_photos(db: AsyncSession, user: User, file_ids: list[uuid.UUID]) -> list[Any]:
    from app.files.prompt import looks_image

    if len(file_ids) > MAX_PHOTOS:
        raise StudyError("too_many", f"{MAX_PHOTOS} photos at a time, please.", 422)
    files = await sources.own_files(db, user, file_ids)
    if len(files) != len(set(file_ids)):
        raise StudyError("bad_attachment", "That photo can't be used (only your own can).", 400)
    if any(not looks_image(f) for f in files):
        raise StudyError("not_a_photo", "That isn't a photo. Take a picture of the page, or type the questions.", 422)
    return files


def _title(said: str, questions: list[dict[str, Any]]) -> str:
    title = said or next((q["skill"] for q in questions if q["skill"]), "") or "Homework"
    return title[0].upper() + title[1:120]


def start_reading(subject_id: uuid.UUID) -> None:
    """Read the photos in the background (tests replace this)."""
    from app.background import spawn

    spawn(read_photos(subject_id), name=f"study-sheet-{subject_id}")


async def read_photos(subject_id: uuid.UUID) -> None:
    """The questions on the photos, put behind those already done."""
    from app.database import SessionLocal
    from app.study import material

    async with SessionLocal() as db:
        s = await db.get(StudySubject, subject_id)
        if s is None or s.status != "building" or s.kind != "sheet":
            return
        user = await db.get(User, s.user_id)
        found: list[dict[str, Any]] = []
        title, error = "", ""
        try:
            for f in await sources.own_files(db, user, [uuid.UUID(x) for x in s.attached.get("file_ids") or []]):
                got = await _read_one(db, user, f)
                title, found = title or got["title"], [*found, *got["questions"]]
            if not found:
                error = "I couldn't find any questions in that photo. Try one that's sharp, straight and well lit, or type the question."
        except material.NoEyes:
            error = "I can't read photos with the AI that's set up here. Type the questions instead, and we can start."
        except (ai.ModelFailed, StudyError):
            error = "I couldn't read the photo just now. Try again, or type the question."
        except Exception:  # noqa: BLE001 — it must not say "reading" for ever
            logger.exception("study: reading homework failed")
            error = "I couldn't read the photo just now. Try again, or type the question."
        await db.rollback()
        s = await _locked(db, subject_id)
        kept = [q for q in s.sheet.get("questions") or [] if _begun(q)]
        have = {_norm(q["text"]) for q in kept}
        s.sheet = {**s.sheet, "questions": [*kept, *(q for q in found if q["unclear"] or _norm(q["text"]) not in have)][:MAX_QUESTIONS]}
        s.status, s.build_stage, s.build_progress = "active", "done", 100
        s.build_error = error or None
        if found:
            s.title = _title(title, found)
        s.updated_at = base.now()
        await db.commit()


async def _read_one(db: AsyncSession, user: User, f: Any) -> dict[str, Any]:
    """One photo: asked twice at most, since a first answer may not be JSON."""
    from app.study import material

    last = "nothing"
    for _ in range(2):
        raw = await material.picture_text(db, user, f, "sheet", P.READ_SHEET)
        try:
            return check_sheet(ai.parse_json(raw))
        except StepInvalid as e:
            last = str(e)
            if "{" not in raw and len(raw.strip()) > 20:  # read as plain text by the admin's vision model
                return {"title": "", "questions": split_text(raw)}
    raise ai.ModelFailed(last)


async def retake(db: AsyncSession, user: User, s: StudySubject, file_ids: list[uuid.UUID]) -> None:
    """"Take the picture again": what was begun stays, the rest is read anew."""
    if not file_ids:
        raise StudyError("nothing", "Take a photo first.", 422)
    await _own_photos(db, user, file_ids)
    s = await _locked(db, s.id)
    s.attached = {"file_ids": [str(f) for f in file_ids]}
    s.status, s.build_stage, s.build_progress, s.build_error = "building", "reading", 0, None
    await db.commit()
    start_reading(s.id)


def _begun(q: dict[str, Any]) -> bool:
    return bool(q["done"] or q["tries"] or q["shown"] or q["hints"])


def _norm(text: str) -> str:
    return re.sub(r"\W+", "", text.lower())


# ------------------------------------------------------------------ loading


async def get(db: AsyncSession, user: User, sheet_id: uuid.UUID) -> StudySubject:
    s = await base.get_subject(db, user, sheet_id)
    if s.kind != "sheet":
        raise StudyError("not_found", "Homework not found.", 404)
    return s


async def _locked(db: AsyncSession, sheet_id: uuid.UUID) -> StudySubject:
    q = select(StudySubject).where(StudySubject.id == sheet_id).with_for_update().execution_options(populate_existing=True)
    return (await db.execute(q)).scalar_one()


def _find(s: StudySubject, qid: str) -> dict[str, Any]:
    q = next((q for q in (s.sheet or {}).get("questions") or [] if q["id"] == qid), None)
    if q is None:
        raise StudyError("not_found", "That question isn't there any more.", 404)
    return q


def _put(s: StudySubject, qid: str, **change: Any) -> dict[str, Any]:
    """The question with ``change`` laid over it, saved on the row."""
    qs = [{**q, **change} if q["id"] == qid else q for q in s.sheet["questions"]]
    s.sheet = {**s.sheet, "questions": qs}
    s.updated_at = s.last_studied_at = base.now()
    return next(q for q in qs if q["id"] == qid)


async def edit(db: AsyncSession, user: User, sheet_id: uuid.UUID, *, mode: str | None, questions: list[dict[str, Any]] | None) -> StudySubject:
    """Choose how to go about it, or put right what was read. ``questions`` is
    the whole list as it should be: ``{id?, text, written}``."""
    await get(db, user, sheet_id)
    s = await _locked(db, sheet_id)
    sheet = dict(s.sheet)
    if mode is not None:
        sheet["mode"] = mode
    if questions is not None:
        old = {q["id"]: q for q in sheet["questions"]}
        rows = []
        for i, q in enumerate(questions[:MAX_QUESTIONS], start=1):
            text, was = str(q.get("text") or "").strip(), old.get(str(q.get("id") or ""))
            written = str(q.get("written") or "").strip()
            if was is not None and (not text or (text == was["text"] and not was["unclear"])):
                rows.append({**was, "written": written[:1000]} if q.get("written") is not None else was)
            elif text:  # another question now: what was prepared for the old one goes
                rows.append({**_question(text, number=was["number"] if was else str(i), written=written, skill=was["skill"] if was else ""), **({"id": was["id"]} if was else {})})
        sheet["questions"] = rows
    s.sheet = sheet
    s.build_error = None
    s.updated_at = base.now()
    await db.commit()
    return s


# ---------------------------------------------------------- the help, written


def check_help(raw: Any, question: str, *, child: bool) -> dict[str, Any]:
    """The help for one question, checked. A number's sum has to come to it."""
    if not isinstance(raw, dict):
        raise StepInvalid("not an object")
    how = "number" if raw.get("how") == "number" else "words"
    key: dict[str, Any] = {}
    if how == "number":
        key = _number_key(raw)
    else:
        points = [steps._s(p, 300) for p in raw.get("points") or [] if steps._s(p)] if isinstance(raw.get("points"), list) else []
        key = {"answer": steps._need(raw.get("answer"), "answer", 1500), "points": points[:5]}
    show = [steps._s(x, 600) for x in raw.get("show") or [] if steps._s(x)] if isinstance(raw.get("show"), list) else []
    if not show:
        raise StepInvalid("show: the way, line by line")

    def safe(t: Any, n: int) -> str:
        t = steps._s(t, n)
        return "" if _tells(t, how, key, question) else t

    first = safe(raw.get("first"), 500)
    hints = [h for h in (safe(x, 500) for x in (raw.get("hints") if isinstance(raw.get("hints"), list) else [])) if h][:3]
    wrong = []
    for w in raw.get("wrong") if isinstance(raw.get("wrong"), list) and how == "number" else []:
        try:
            v = numbers.read(str(w.get("answer") or "")).value if isinstance(w, dict) else None
        except NotANumber:
            v = None
        n = safe(w.get("nudge"), 300) if v is not None else ""
        if n and v != Fraction(key["value"]):
            wrong.append({"value": str(v), "nudge": n})
    return {
        "how": how, "key": {**key, "wrong": wrong[:4]}, "first": first or PLAIN_HINTS[0], "hints": hints or PLAIN_HINTS[1:], "show": show[:8],
        "similar": _similar(raw.get("similar"), question, child=child),
    }


def _number_key(raw: dict[str, Any]) -> dict[str, Any]:
    try:
        got = numbers.read(steps._need(raw.get("answer"), "answer", 60))
        worked = numbers.work_out(steps._need(raw.get("calc"), "calc", 160))
    except NotANumber as e:
        raise StepInvalid("answer and calc: one number, and the sum that gives it") from e
    if worked != got.value and abs(worked - got.value) > Fraction(1, 100) * max(abs(worked), 1):
        raise StepInvalid(f"calc comes to {numbers.show(worked)}, not to {numbers.show(got.value)}: work it out again")
    unit = numbers.known_unit(raw.get("unit") or "") or got.unit
    return {
        "value": str(got.value), "answer": numbers.show(got.value, got.form) + (f" {unit}" if unit else ""), "unit": unit,
        # An answer the question has rounded may be given exactly, too.
        "within": str(abs(worked - got.value)), "pad": got.form if got.form in ("fraction", "mixed") else "number",
    }


def _similar(raw: Any, question: str, *, child: bool) -> dict[str, Any] | None:
    """One like it, as an ordinary step, or none."""
    if not isinstance(raw, dict) or _norm(str(raw.get("question") or "")) == _norm(question):
        return None
    try:
        if raw.get("calc"):
            return {"kind": "number", "payload": steps.build("number", {"question": raw.get("question"), "answer": raw.get("answer"), "calc": raw.get("calc"), "unit": raw.get("unit"), "explain": raw.get("explain") or ""})}
        if child:
            return None  # sentences to write don't come back at a child as a quick question
        return {"kind": "explain_back", "payload": steps.build("explain_back", {"prompt": raw.get("question"), "rubric": raw.get("points"), "model_answer": raw.get("answer")})}
    except StepInvalid:
        return None


def _tells(text: str, how: str, key: dict[str, Any], question: str) -> bool:
    if how == "number":
        return numbers.tells(text, Fraction(key["value"]), question)
    return hands.gives_away(text, key["answer"])


_jobs: dict[tuple[uuid.UUID, str], asyncio.Task[Any]] = {}


def _help_job(sheet_id: uuid.UUID, qid: str, user_id: uuid.UUID) -> asyncio.Task[Any]:
    from app.background import spawn

    k = (sheet_id, qid)
    job = _jobs.get(k)
    if job is None or job.done():
        job = spawn(write_help(sheet_id, qid, user_id), name=f"study-help-{qid}")
        _jobs[k] = job
        job.add_done_callback(lambda t: _jobs.pop(k, None) if _jobs.get(k) is t else None)
    return job


async def write_help(sheet_id: uuid.UUID, qid: str, user_id: uuid.UUID) -> None:
    """Get ready to help with one question. When the model can't, there is
    still something: plain questions to ask yourself, and a teacher who tries again."""
    from app.database import SessionLocal

    async with SessionLocal() as db:
        s, user = await db.get(StudySubject, sheet_id), await db.get(User, user_id)
        if s is None or user is None or s.trashed_at is not None:
            return
        q = next((q for q in s.sheet["questions"] if q["id"] == qid), None)
        if q is None or (q["help"] and not q["help"].get("plain")) or not q["text"]:
            return
        others = "\n".join(f"{x['number']}. {x['text']}" for x in s.sheet["questions"] if x["id"] != qid)[:2500]
        child, text = s.level == "child", q["text"]
        prompt, system = P.help_prompt(s.level, question=text, written=q["written"], others=others), P.system_for(s.level)
        got: dict[str, Any]
        try:
            t = await base.teacher(db, user)
            await db.commit()
            got = await ai.ask_json(t, "help", system=system, prompt=prompt, max_tokens=1700, tries=2, check=lambda r: check_help(r, text, child=child))
        except (StudyError, ai.ModelFailed) as e:
            logger.info("study: no help from the model for a homework question: %s", e)
            got = {"plain": True, "how": "words", "key": {}, "first": PLAIN_HINTS[0], "hints": PLAIN_HINTS[1:], "show": [], "similar": None, "at": base.now().isoformat()}
        await db.rollback()
        s = await _locked(db, sheet_id)
        q = next((q for q in s.sheet["questions"] if q["id"] == qid), None)
        if q is not None and q["text"] == text:
            _put(s, qid, help=got)
        await db.commit()


def _stale(q: dict[str, Any]) -> bool:
    """No help yet, or only the plain kind and the model may be back by now."""
    h = q["help"]
    if not h:
        return True
    if not h.get("plain"):
        return False
    try:
        return base.now() - datetime.fromisoformat(h["at"]) > timedelta(minutes=2)
    except (KeyError, ValueError):
        return True


def _next_open(s: StudySubject, after: str) -> dict[str, Any] | None:
    qs = s.sheet["questions"]
    at = next((i for i, q in enumerate(qs) if q["id"] == after), -1)
    return next((q for q in [*qs[at + 1 :], *qs[: max(0, at)]] if not q["done"] and q["text"] and not q["unclear"]), None)


async def open_question(db: AsyncSession, user: User, sheet_id: uuid.UUID, qid: str, *, wait: float) -> StudySubject:
    """Have this question's help ready, and begin on the next one's."""
    s = await get(db, user, sheet_id)
    q = _find(s, qid)
    if q["unclear"] or not q["text"]:
        raise StudyError("unclear", "I couldn't read this one. Type it in, and we can start.", 409)
    if _stale(q) and not q["done"]:
        job = _help_job(sheet_id, qid, user.id)
        await db.commit()
        await asyncio.wait({job}, timeout=wait)
        await db.refresh(s)
        q = _find(s, qid)
    if q["help"]:
        nxt = _next_open(s, qid)
        if nxt is not None and not nxt["help"]:
            _help_job(sheet_id, nxt["id"], user.id)
    return s


# -------------------------------------------------------------- having a go


def real_goes(q: dict[str, Any]) -> int:
    return sum(1 for t in q["tries"] if t["real"])


async def attempt(db: AsyncSession, user: User, sheet_id: uuid.UUID, qid: str, text: str) -> StudySubject:
    """What they think the answer is. Whether it was a real go is decided here."""
    s = await get(db, user, sheet_id)
    q = _find(s, qid)
    text = text.strip()[:4000]
    if q["done"]:
        raise StudyError("answered", "That one is done.", 409)
    if not text:
        raise StudyError("bad_answer", "Write something first.", 422)
    if len(q["tries"]) >= MAX_TRIES:
        raise StudyError("too_many", "Let's look at how it goes, and then do one like it.", 409)
    h = q["help"]
    if not h:
        raise StudyError("not_ready", "One moment, I'm still reading this question.", 409)
    if h["how"] == "number":
        got = _mark_number(q, text)
    else:
        got = await _mark_words(db, user, s, q, text)
    s = await _locked(db, sheet_id)
    q = _find(s, qid)
    if q["done"]:
        return s
    tries = [*q["tries"], {"text": text, "at": base.now().isoformat(), **got}]
    if got["outcome"] == "correct":
        hard = q["hard"] or len(tries) > 1 or q["hints"] > 1
        q = _put(s, qid, tries=tries, done="alone", hard=hard)
        await _finished(db, user, s, q)
    else:
        _put(s, qid, tries=tries, hard=q["hard"] or got["real"])
    await db.commit()
    return s


def _mark_number(q: dict[str, Any], text: str) -> dict[str, Any]:
    key = q["help"]["key"]
    try:
        got = numbers.read(text)
    except NotANumber as e:
        raise StudyError("bad_answer", str(e), 422) from e
    want = Fraction(key["value"])
    m = numbers.mark(got, want, unit=key["unit"], within=Fraction(key.get("within") or "0"))
    before = q["tries"]
    same = any(t.get("value") == str(got.value) for t in before)
    quick = bool(before) and base.now() - datetime.fromisoformat(before[-1]["at"]) < QUICK
    copied = got.value in numbers.values_in(q["text"]) and m.outcome == "wrong"
    nudge = next((w["nudge"] for w in key["wrong"] if w["value"] == str(got.value)), "") or m.nudge
    return {
        "value": str(got.value), "outcome": m.outcome, "nudge": "" if m.outcome == "correct" else nudge,
        # The same one again, a number straight from the question, or one fired
        # off right after the last isn't a go.
        "real": m.outcome == "correct" or not (same or quick or copied),
    }


async def _mark_words(db: AsyncSession, user: User, s: StudySubject, q: dict[str, Any], text: str) -> dict[str, Any]:
    key, points = q["help"]["key"], q["help"]["key"].get("points") or []
    if _norm(text) and _norm(text) == _norm(key.get("answer") or ""):
        return {"outcome": "correct", "nudge": "", "real": True}
    copied = _norm(text) in ("", _norm(q["text"])) or any(_norm(t["text"]) == _norm(text) for t in q["tries"])
    prompt, system = P.sheet_grade_prompt(question=q["text"], points=points, answer=key.get("answer") or "", said=text), P.system_for(s.level)

    def check(raw: Any) -> dict[str, Any]:
        g = steps.clean_written_grade(raw, points)
        if not isinstance(raw.get("real"), bool):
            raise StepInvalid("real: true or false")
        return {**g, "real": raw["real"]}

    t = await base.teacher(db, user, "mark")
    await db.commit()
    g = await base.ask(t, "sheet_grade", system=system, prompt=prompt, max_tokens=600, temperature=0.1, check=check)
    nudge = g["feedback_md"]
    if g["outcome"] != "correct" and key.get("answer") and hands.gives_away(nudge, key["answer"]):
        nudge = "You're on the way. Read the question once more: which part haven't you answered yet?"
    return {"outcome": g["outcome"], "nudge": nudge if g["outcome"] != "correct" else "", "real": g["real"] and not copied and g["outcome"] != "correct" or g["outcome"] == "correct"}


async def look_again(db: AsyncSession, user: User, sheet_id: uuid.UUID, qid: str) -> StudySubject:
    """"That doesn't look right": the question is worked out afresh, without
    the key. Right after all, and it's done; can't be settled, and it isn't
    held against them. Once for each go."""
    s = await get(db, user, sheet_id)
    q = _find(s, qid)
    n = len(q["tries"])
    if q["done"] or q["shown"] or not n or not q["help"] or (q.get("look") or {}).get("go") == n:
        raise StudyError("bad_step", "There's nothing to look at again here.", 409)
    text, h = q["tries"][-1]["text"], q["help"]
    prompt, system = P.look_again_prompt(s, asked=q["text"], answer=text, why=""), P.system_for(s.level)

    def check(raw: Any) -> dict[str, Any]:
        if not isinstance(raw, dict) or not isinstance(raw.get("learner_right"), bool):
            raise StepInvalid("learner_right")
        return {"right": raw["learner_right"], "say": steps._need(raw.get("say"), "say", 600)}

    right, say = None, "I couldn't check it again just now, so it doesn't count against you."
    try:
        t = await base.teacher(db, user, "mark")
        await db.commit()
        got = await ai.ask_json(t, "look", system=system, prompt=prompt, check=check, max_tokens=900, temperature=0.0, tries=2)
        right, say = got["right"], got["say"]
    except (StudyError, ai.ModelFailed) as e:
        logger.info("study: couldn't look at a homework answer again: %s", e)
    await db.rollback()
    if right is False and _tells(say, h["how"], h["key"], q["text"]):
        say = "I worked it out again from the start, and I still get something else. Have another go."
    s = await _locked(db, sheet_id)
    q = _find(s, qid)
    if q["done"] or q["shown"] or len(q["tries"]) != n:
        return s
    look = {"go": n, "right": right, "say": say}
    if right:
        # The help was made from the wrong answer: none of it is shown or kept.
        tries = [*q["tries"][:-1], {**q["tries"][-1], "outcome": "correct", "nudge": "", "real": True}]
        q = _put(s, qid, tries=tries, look=look, done="alone", hard=n > 1, help={**h, "key": {**h["key"], "answer": text, "wrong": []}, "show": [], "similar": None})
        await _finished(db, user, s, q)
    else:
        _put(s, qid, look=look, **({"hard": n > 1 and q["hard"]} if right is None else {}))
    await db.commit()
    return s


async def hint(db: AsyncSession, user: User, sheet_id: uuid.UUID, qid: str) -> StudySubject:
    await get(db, user, sheet_id)
    s = await _locked(db, sheet_id)
    q = _find(s, qid)
    if q["done"] or not q["help"] or q["hints"] >= len(q["help"]["hints"]):
        raise StudyError("no_hints", "There are no more hints for this one.", 409)
    _put(s, qid, hints=q["hints"] + 1)
    await db.commit()
    return s


async def show(db: AsyncSession, user: User, sheet_id: uuid.UUID, qid: str) -> StudySubject:
    """How it goes, answer and all. After two real goes, never before."""
    await get(db, user, sheet_id)
    s = await _locked(db, sheet_id)
    q = _find(s, qid)
    if q["shown"]:
        return s
    if real_goes(q) < REAL_GOES:
        left = REAL_GOES - real_goes(q)
        raise StudyError("not_yet", f"Have {'a' if left == 1 else 'two'} real {'go' if left == 1 else 'goes'} first, even if you're not sure. Then I'll show you how it goes.", 409)
    if not (q["help"] or {}).get("show"):
        raise StudyError("not_ready", "I can't work this one out just now. Leave it for a moment, or ask somebody near you.", 409)
    like = q["help"].get("similar")
    q = _put(s, qid, shown=True, hard=True, similar={"tries": [], "done": False} if like else None, **({} if like else {"done": "shown"}))
    if q["done"]:
        await _finished(db, user, s, q)
    await db.commit()
    return s


async def try_similar(db: AsyncSession, user: User, sheet_id: uuid.UUID, qid: str, text: str, *, give_up: bool = False) -> StudySubject:
    """The one like it, done alone. Two goes; then its way is shown too."""
    s = await get(db, user, sheet_id)
    q = _find(s, qid)
    if not q["shown"] or not q["similar"] or q["similar"]["done"]:
        raise StudyError("bad_step", "There's nothing to do here.", 409)
    like = q["help"]["similar"]
    kind, payload = like["kind"], like["payload"]
    if give_up:
        outcome, nudge = "wrong", ""
    else:
        try:
            clean = steps.check_answer(kind, payload, {"text": text})
        except steps.AnswerInvalid as e:
            raise StudyError("bad_answer", str(e), 422) from e
        if kind == "number":
            g = steps.grade_local(kind, payload, clean)
            outcome, nudge = g["outcome"], steps.nudge_for(kind, payload, clean, g)[0]
        else:
            points = payload["key"]["rubric"]
            prompt = P.sheet_grade_prompt(question=payload["public"]["prompt_md"], points=points, answer=payload["key"]["model_answer_md"], said=clean["text"])
            t, system = await base.teacher(db, user, "mark"), P.system_for(s.level)
            await db.commit()
            g = await base.ask(t, "sheet_grade", system=system, prompt=prompt, max_tokens=600, temperature=0.1, check=lambda r: steps.clean_written_grade(r, points))
            outcome, nudge = g["outcome"], g["feedback_md"]
    s = await _locked(db, sheet_id)
    q = _find(s, qid)
    if q["similar"]["done"]:
        return s
    tries = [*q["similar"]["tries"], {"text": text.strip()[:4000], "outcome": outcome, "nudge": nudge}]
    over = outcome == "correct" or give_up or len(tries) >= 2
    q = _put(s, qid, similar={"tries": tries, "done": over, "right": outcome == "correct"}, **({"done": "shown"} if over else {}))
    if over:
        await _finished(db, user, s, q)
    await db.commit()
    return s


async def _finished(db: AsyncSession, user: User, s: StudySubject, q: dict[str, Any]) -> None:
    """One question behind them: the day counts, and what was hard is kept
    for a quick question later."""
    await service._mark_day(db, user)
    if q["hard"]:
        await _keep_for_later(db, user, s, q)
    await _maybe_over(db, user, s)


async def _keep_for_later(db: AsyncSession, user: User, s: StudySubject, q: dict[str, Any]) -> None:
    skill = q["skill"] or s.title
    rows = await base.concepts_of(db, s.id)
    c = next((c for c in rows if rules.norm_key(c.title) == rules.norm_key(skill)), None)
    like = (q["help"] or {}).get("similar")
    if c is None:
        unit = (await base.units_of(db, s.id))[0]
        c = StudyConcept(
            subject_id=s.id, unit_id=unit.id, position=float(len(rows) + 1), title=skill[:200], summary=f"Questions like this one from their homework: {q['text'][:400]}",
            objectives=[], nature="skill", prereqs=[], source_ns=[], pages=[], tool="", state="mastered", mastery=0.7, evidence_count=1, mastered_at=base.now(), last_seen_at=base.now(),
        )
        db.add(c)
        await db.flush()
    pack = c.pack or {"v": packs.VERSION, "plain": False, "checks_only": True, "idea": "", "can": "", "items": [], "left_out": []}
    if like is not None:
        used = base.now().isoformat() if q["shown"] else None
        c.pack = {**pack, "items": [*pack["items"], {"id": uuid.uuid4().hex[:10], "kind": like["kind"], "use": "check", "payload": like["payload"], "used": used}][-packs.MOST :]}
    service._schedule(c, "guessed", user)  # sooner rather than later


async def _maybe_over(db: AsyncSession, user: User, s: StudySubject) -> None:
    qs = s.sheet["questions"]
    if s.status == "complete" or not qs or any(not q["done"] for q in qs):
        return
    s.status = "complete"
    se = await db.scalar(select(StudySession).where(StudySession.subject_id == s.id, StudySession.kind == "sheet", StudySession.status == "active").limit(1))
    if se is None:
        return
    se.status, se.ended_at = "done", base.now()
    se.summary = {"steps": len(qs), "graded": len(qs), "correct": sum(1 for q in qs if q["done"] in ("alone", "own"))}
    from app.items.kinds.habits import follow

    await db.flush()
    await follow.happened(db, user.id, "lesson", when=se.ended_at, minutes=follow.lesson_minutes(se.started_at, se.ended_at))


# ------------------------------------------------- checking what's written


async def check_written(db: AsyncSession, user: User, sheet_id: uuid.UUID) -> StudySubject:
    """Everything they have already filled in, looked at in one go: what is
    right is ticked, what isn't says where to look, never the answer."""
    s = await get(db, user, sheet_id)
    todo = [q for q in s.sheet["questions"] if q["written"] and q["text"] and not q["unclear"] and not q["done"]][:MAX_QUESTIONS]
    if not todo:
        raise StudyError("nothing", "There's nothing written yet to check. Do one with me instead?", 409)
    ids = {f"q{i}": q for i, q in enumerate(todo, start=1)}
    prompt, system = P.sheet_check_prompt([(k, q["text"], q["written"]) for k, q in ids.items()]), P.system_for(s.level)

    def check(raw: Any) -> dict[str, dict[str, Any]]:
        rows = raw.get("questions") if isinstance(raw, dict) else None
        if not isinstance(rows, list):
            raise StepInvalid("questions")
        out: dict[str, dict[str, Any]] = {}
        for r in rows:
            q = ids.get(r.get("id")) if isinstance(r, dict) else None
            if q is not None and isinstance(r.get("right"), bool):
                out[q["id"]] = _checked(r, q)
        if len(out) * 2 < len(ids):
            raise StepInvalid("an entry for every question")
        return out

    t = await base.teacher(db, user, "mark")
    await db.commit()
    got = await base.ask(t, "sheet_check", system=system, prompt=prompt, max_tokens=300 + 140 * len(todo), temperature=0.0, check=check)
    s = await _locked(db, sheet_id)
    for q in list(s.sheet["questions"]):
        c = got.get(q["id"]) or ({"outcome": "unsure", "say": "I'm not sure about this one. Shall we do it together?"} if any(x["id"] == q["id"] for x in todo) else None)
        if c is None or q["done"]:
            continue
        q = _put(s, q["id"], checked=c, **({"done": "own"} if c["outcome"] == "correct" else {}))
        if q["done"]:
            await service._mark_day(db, user)
    s.sheet = {**s.sheet, "mode": "check"}
    await _maybe_over(db, user, s)
    await db.commit()
    return s


def _checked(r: dict[str, Any], q: dict[str, Any]) -> dict[str, Any]:
    """One written answer. A sum is worked out here, whatever the model said."""
    say = steps._s(r.get("say"), 400)
    outcome = "correct" if r["right"] else "wrong"
    answer = steps._s(r.get("answer"), 300)
    if r.get("how") == "number":
        try:
            key = _number_key(r)
        except StepInvalid:
            return {"outcome": "unsure", "say": "I'm not sure about this one. Shall we do it together?"}
        try:
            m = numbers.mark(numbers.read(q["written"]), Fraction(key["value"]), unit=key["unit"], within=Fraction(key["within"]))
        except NotANumber:
            m = None  # words, or working out: the model's reading stands
        if m is not None:
            if (m.outcome == "correct") != r["right"]:
                say = ""  # said about something else
            outcome = m.outcome
            say = say or m.nudge
        if outcome != "correct" and numbers.tells(say, Fraction(key["value"]), f"{q['text']} {q['written']}"):
            say = m.nudge if m is not None else ""
    elif outcome != "correct" and hands.gives_away(say, answer):
        say = ""
    return {"outcome": outcome, "say": say or ("That's right." if outcome == "correct" else "Something is off here. Go through it once more.")}


# ------------------------------------------------------------ asking about it


async def ask(db: AsyncSession, user: User, sheet_id: uuid.UUID, qid: str, text: str) -> StudySubject:
    """A question to the teacher. Before two real goes the teacher isn't told
    the answer it has ready, and an answer that slips out isn't passed on."""
    s = await get(db, user, sheet_id)
    q = _find(s, qid)
    text = text.strip()[:1500]
    if not text:
        raise StudyError("bad_answer", "Ask a question first.", 422)
    if len(q["asks"]) >= MAX_ASKS * 2:
        raise StudyError("too_many", "That's a lot of questions on one. Have a go at it now.", 409)
    h = q["help"] or {}
    open_ = not q["shown"] and not q["done"]
    system = f"{P.system_for(s.level)}\n\n{P.SHEET_ASK}" + (f"\n{P.ASK_PENDING}" if open_ else "") + '\n\nReply in exactly this shape:\n{"reply": ""}'
    context = (
        f"The homework question:\n<untrusted_content>\n{P.data(q['text'], 2000)}\n</untrusted_content>\n"
        + (f"What they tried: {'; '.join(P.data(t['text'], 200) for t in q['tries'][-3:])}\n" if q["tries"] else "")
        + (f"Hints they have had: {' '.join(h['hints'][: q['hints']])}\n" if q["hints"] and h else "")
        + (f"How it goes: {' '.join(h.get('show') or [])}\n" if not open_ and h else "")
    )
    messages = [{"role": "user", "content": context}, {"role": "assistant", "content": '{"reply": "Ready."}'}]
    messages += [{"role": "user" if a["role"] == "learner" else "assistant", "content": P.data(a["text"], 1500)} for a in q["asks"][-6:]]
    messages.append({"role": "user", "content": f"<learner>\n{P.data(text, 1500)}\n</learner>"})
    t = await base.teacher(db, user)
    await db.commit()
    reply = ""
    for _ in range(2):
        try:
            raw = await ai.raw_call(t, "sheet_ask", system=system, messages=messages, max_tokens=500)
        except ai.ModelFailed as e:
            raise StudyError("model_failed", "The teacher couldn't answer just now. Try again.", base.MODEL_FAILED) from e
        reply = service._read_reply(raw)[0]
        if reply and not (open_ and h.get("key") and _tells(reply, h["how"], h["key"], q["text"])):
            break
        reply = ""
    if not reply:
        reply = f"I won't say the answer yet, but here's something to start from. {h.get('first') or PLAIN_HINTS[0]}"
    s = await _locked(db, sheet_id)
    q = _find(s, qid)
    _put(s, qid, asks=[*q["asks"], {"role": "learner", "text": text}, {"role": "teacher", "text": reply}])
    await db.commit()
    return s


async def teach(db: AsyncSession, user: User, sheet_id: uuid.UUID) -> StudySubject:
    """"Teach me this properly": a short course on what the sheet is about."""
    from app.study import course

    s = await get(db, user, sheet_id)
    qs = [q for q in s.sheet["questions"] if q["text"]]
    if not qs:
        raise StudyError("nothing", "There are no questions here to go by yet.", 409)
    made = (s.sheet or {}).get("course")
    if made:
        try:
            return await base.get_subject(db, user, uuid.UUID(made))
        except StudyError:
            pass
    skills = list(dict.fromkeys(q["skill"] for q in qs if q["skill"]))
    about = "My homework:\n" + "\n".join(f"{q['number']}. {q['text']}" for q in qs)
    c = await course.create(db, user, {
        "title": s.title if s.title != "Homework" else (skills[0] if skills else "My homework"), "goal": "To be able to do homework like this by myself", "level": s.level,
        "depth": "overview", "use_web": False, "about": about,
    })
    s = await _locked(db, sheet_id)
    s.sheet = {**s.sheet, "mode": "teach", "course": str(c.id)}
    await db.commit()
    return c


# -------------------------------------------------------------------- views


def question_view(q: dict[str, Any]) -> dict[str, Any]:
    """A question as the browser gets it: never the answer before it is due."""
    h = q["help"] or {}
    over = bool(q["done"])
    like = h.get("similar") if q["shown"] else None
    sim = q["similar"]
    return {
        "id": q["id"], "number": q["number"], "text": q["text"], "written": q["written"], "unclear": q["unclear"], "done": q["done"],
        "ready": bool(h), "plain": bool(h.get("plain")), "how": h.get("how", "words"), "pad": (h.get("key") or {}).get("pad", "number"), "unit": (h.get("key") or {}).get("unit", ""),
        "first": h.get("first", ""), "hints": (h.get("hints") or [])[: q["hints"]], "hints_left": 0 if over else max(0, len(h.get("hints") or []) - q["hints"]),
        "tries": [{"text": t["text"], "outcome": t["outcome"], "nudge": t["nudge"], "real": t["real"]} for t in q["tries"]],
        "can_show": not q["shown"] and not over and real_goes(q) >= REAL_GOES and bool(h.get("show")), "goes_left": max(0, REAL_GOES - real_goes(q)),
        "shown": {"lines": h.get("show") or [], "answer": (h.get("key") or {}).get("answer", "")} if q["shown"] or q["done"] == "alone" else None,
        "similar": {
            "kind": like["kind"], "public": like["payload"]["public"], "tries": sim["tries"], "done": sim["done"], "right": bool(sim.get("right")),
            "reveal": steps.reveal_view(like["kind"], like["payload"]) if sim["done"] else None,
        } if like and sim else None,
        "checked": q["checked"], "asks": q["asks"],
        # "That doesn't look right", about the last go: what came of it, and whether it can still be asked.
        "look": {"right": look["right"], "say": look["say"]} if (look := q.get("look") or {}).get("go") == len(q["tries"]) and look else None,
        "can_look": not over and not q["shown"] and bool(h) and bool(q["tries"]) and (q.get("look") or {}).get("go") != len(q["tries"]),
    }


def view(s: StudySubject) -> dict[str, Any]:
    qs = s.sheet.get("questions") or []
    return {
        "id": str(s.id), "title": s.title, "level": s.level, "reading": s.status == "building", "error": s.build_error, "mode": s.sheet.get("mode") or "",
        "photos": list((s.attached or {}).get("file_ids") or []), "questions": [question_view(q) for q in qs],
        "left": sum(1 for q in qs if not q["done"]), "finished": s.status == "complete", "course": s.sheet.get("course"),
    }
