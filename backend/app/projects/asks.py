"""Decisions the owner is asked for (``proj_asks``, migration 0493).

The prompt's own agent (the orchestrator of a crew, or the lone agent of a
project with no crew) may put a question to the owner with ``ask_owner``:
a title, the question, two to four options with what each leads to, the one
it recommends, and what waits for the answer. A subagent cannot: it reports
to the orchestrator.

What this file keeps, by code and not by anything an agent says:

* **A question is a row.** It is ``open`` until the owner answers it (or the
  project's "go with the recommended option after N minutes" setting does),
  and at most ``MAX_OPEN`` are open in one project. Over that the tool tells
  the agent to wait for answers.
* **Blocked work is not started.** With a crew: while a decision that blocks
  everything is open, ``start_jobs`` starts nothing; while any decision is
  open, every job must say which decisions it waits for (``waits_for``, an
  empty list when none) and one that waits for an open decision is refused,
  by name. With no crew: unless every open decision blocks only part of the
  work **and** the agent said what it keeps doing meanwhile, the run pauses
  at once and every tool that changes anything is refused.
* **Nothing is spent waiting.** When the agent has nothing left that it may
  do (it says it is finished, or it waits with no job going) the prompt
  pauses with ``pause_reason`` ``decision``: no model call is made until an
  answer comes.
* **An answer goes to the agent as a message** (a ``steer`` step marked
  ``from: decision``), is written into the project's decisions log so later
  prompts know it, and a prompt that was waiting carries on by itself. An
  answer can be changed afterwards: that tells the agent and the log; it
  undoes no work.

Titles, questions and option texts are an agent's words: shown to the owner
as such, with anything that looks like a secret hidden first.
"""
from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import func, select

from app.background import spawn

from . import events, scrub
from .models import ProjAsk, ProjDecision, ProjProject, ProjThread, ProjTurn

logger = logging.getLogger("promptly.projects.asks")

# Decisions open at once in one project.
MAX_OPEN = 6
# The most minutes the "go with the recommended option" setting takes (a week).
MAX_DEFAULT_MINUTES = 7 * 24 * 60
MAX_OWN_WORDS = 2000
SWEEP_SECONDS = 15.0
DECISIONS_LOG_MAX = 500

ONLY_LEAD = "Only the orchestrator, or a member with a team of its own, can ask the owner. Say what you need decided in your closing words, and the one who gave you this job will ask."


class Refused(Exception):
    """An answer that can't be taken. ``status`` is the HTTP status for it."""

    def __init__(self, status: int, text: str) -> None:
        super().__init__(text)
        self.status, self.text = status, text


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _clean(text: Any, limit: int) -> str:
    return " ".join(scrub.text(str(text or ""))[0].split())[:limit]


def ask_out(a: ProjAsk) -> dict[str, Any]:
    return {
        "id": str(a.id),
        "n": a.seq,
        "turn_id": str(a.turn_id),
        "title": a.title,
        "question": a.question,
        "options": a.options or [],
        "recommended": a.recommended,
        "allow_other": a.allow_other,
        "blocks": {"everything": a.blocks_all, "work": a.blocks},
        # Asked by a head for its own part of the work (its job), not by the orchestrator.
        "job_id": str(a.job_id) if a.job_id else None,
        # A team the orchestrator proposed (propose.py): its members and a rough cost. None: an ordinary question.
        "proposal": a.proposal,
        "meanwhile": a.meanwhile,
        "status": a.status,
        "answer": {k: v for k, v in (a.answer or {}).items() if k != "log"} if a.answer else None,
        "auto_at": a.auto_at.isoformat() if a.auto_at else None,
        "created_at": a.created_at.isoformat() if a.created_at else None,
        "answered_at": a.answered_at.isoformat() if a.answered_at else None,
    }


def default_minutes(settings: dict[str, Any] | None) -> int | None:
    """The project's "go with the recommended option after N minutes". None: off (the default)."""
    n = (settings or {}).get("decision_default_minutes")
    return n if isinstance(n, int) and not isinstance(n, bool) and 0 < n <= MAX_DEFAULT_MINUTES else None


async def open_in(db: Any, project_id: uuid.UUID) -> list[ProjAsk]:
    return list((await db.execute(select(ProjAsk).where(ProjAsk.project_id == project_id, ProjAsk.status == "open").order_by(ProjAsk.seq))).scalars().all())


async def open_for(project_id: uuid.UUID) -> list[ProjAsk]:
    from app.database import SessionLocal

    async with SessionLocal() as db:
        rows = await open_in(db, project_id)
        db.expunge_all()
        return rows


def scoped(rows: list[ProjAsk], job_id: uuid.UUID | None) -> list[ProjAsk]:
    """The open decisions that hold work handed out by one desk: the
    orchestrator's own (``job_id`` None), or a head's own plus any of the
    orchestrator's that blocks everything."""
    if job_id is None:
        return [a for a in rows if a.job_id is None]
    return [a for a in rows if a.job_id == job_id or (a.job_id is None and a.blocks_all)]


def _name(a: ProjAsk) -> str:
    return f"decision {a.seq} ({a.title!r})"


def lone_held(rows: list[ProjAsk]) -> ProjAsk | None:
    """For an agent with no crew: the open decision that stops it going on
    at all. None: every open one blocks only part of the work and the agent
    said what it does meanwhile (or none is open)."""
    return next((a for a in rows if a.blocks_all or not a.meanwhile.strip()), None)


def waiting_words(rows: list[ProjAsk]) -> str:
    """What a prompt that is waiting on the owner says it waits for."""
    names = "; ".join(f"{a.seq}. {a.title}" for a in rows[:MAX_OPEN])
    if len(rows) == 1:
        return f"Waiting on you: nothing more can be done until you answer this decision: {names}. Nothing is being spent while it waits."
    return f"Waiting on you: nothing more can be done until you answer these {len(rows)} decisions: {names}. Nothing is being spent while it waits."


def block(rows: list[ProjAsk]) -> str:
    """The pinned block an agent is shown while decisions are open."""
    if not rows:
        return ""
    lines = [f"{a.seq}. {a.title} · waiting for it: {'everything' if a.blocks_all else a.blocks or 'not said'}" for a in rows]
    return (
        "## Decisions waiting for the owner (kept by Promptly; only the owner's answer closes one)\n"
        + "\n".join(lines)
        + "\nDo not guess an answer and do not start work that waits for one. Each answer is given to you as a message when it comes."
    )


# ------------------------------------------------------------------ asking


def writer(run: Any, args: dict[str, Any], done: dict[str, Any], made: list[dict[str, Any]]) -> Any:
    """``ask_owner``, as one write in the transaction that stores its result
    step: the rows and the step that says so, or neither. ``done`` is the
    step's answer; ``made`` gets what the pages are told."""

    async def _write(db: Any) -> None:
        head = bool(getattr(run, "head", False))
        if not head and (run.agent_id is not None or run.role not in (None, "orchestrator")):
            done.update(ok=False, error=ONLY_LEAD, code="bad_call")
            return
        project = await db.get(ProjProject, run.project_id)
        if project is None:
            done.update(ok=False, error="This project was deleted.", code="gone")
            return
        questions = args.get("questions") or []
        have = await open_in(db, run.project_id)
        if len(have) + len(questions) > MAX_OPEN:
            room = max(0, MAX_OPEN - len(have))
            done.update(
                ok=False,
                error=(
                    f"{len(have)} decisions are already waiting for the owner and at most {MAX_OPEN} can be open at once"
                    + (f" (there is room for {room} more)" if room else "")
                    + ". Wait for answers before asking more: go on with work that depends on none of them, or give your closing words."
                ),
                code="full",
            )
            return
        for q in questions:
            if q.get("recommended") is not None and int(q["recommended"]) > len(q["options"]):
                done.update(ok=False, error=f"recommended must be the number of one of the options ({q['title'][:60]!r} has {len(q['options'])}).", code="bad_call")
                return
        last = (await db.scalar(select(func.max(ProjAsk.seq)).where(ProjAsk.project_id == run.project_id))) or 0
        minutes = default_minutes(project.settings)
        meanwhile = _clean(args.get("meanwhile"), 300)
        rows: list[ProjAsk] = []
        for q in questions:
            last += 1
            said = _clean(q.get("blocks"), 300)
            # A head's question holds its own part of the work, never everyone's.
            everything = not head and said.strip(" .\"'").lower() in ("everything", "all", "all work", "everything else")
            rec = int(q["recommended"]) - 1 if q.get("recommended") is not None else None
            row = ProjAsk(
                user_id=run.user_id,
                project_id=run.project_id,
                turn_id=run.turn_id,
                seq=last,
                title=_clean(q["title"], 120),
                question=scrub.text(str(q["question"]))[0].strip()[:600],
                options=[{"label": _clean(o["label"], 80), "leads_to": _clean(o["leads_to"], 200)} for o in q["options"]],
                recommended=rec,
                allow_other=q.get("allow_other") is not False,
                blocks_all=everything,
                blocks="" if everything else said,
                job_id=run.job_id if head else None,
                meanwhile=meanwhile,
                status="open",
                auto_at=_now() + timedelta(minutes=minutes) if minutes and rec is not None else None,
            )
            db.add(row)
            rows.append(row)
        await db.flush()
        for row in rows:
            await db.refresh(row)
            made.append(ask_out(row))
        lone = run.role is None
        if head:
            nxt = (
                "The owner has been asked. This holds your own part of the work only. Go on with what depends on none of these: every job in start_jobs must say waits_for "
                "(an empty list when it depends on none). Each answer is given to you as a message; do not guess one. With nothing left to do, call wait: it returns when the answer comes, and costs nothing meanwhile."
            )
            done.update(ok=True, data={"asked": [{"decision": m["n"], "id": m["id"], "title": m["title"], "waiting_for_it": m["blocks"]["work"] or "your part of the work"} for m in made], "next": nxt})
            return
        if lone and lone_held([*have, *rows]) is not None:
            nxt = "The owner has been asked. The work pauses here until they answer; nothing may be changed until then. Each answer is given to you as a message."
        elif lone:
            nxt = f"The owner has been asked. Go on only with what you said depends on none of these answers ({meanwhile}). Each answer is given to you as a message; do not guess one."
        else:
            nxt = (
                "The owner has been asked. Go on with work that depends on none of these: while a decision is open every job in start_jobs must say waits_for "
                "(an empty list when it depends on none), and a job that waits for an open decision is not started. Jobs already going are not stopped by this: "
                "stop the ones that must not go on. Each answer is given to you as a message; do not guess one. With nothing left to do, call wait or give your closing words: the work then waits for the owner and costs nothing."
            )
        done.update(ok=True, data={"asked": [{"decision": m["n"], "id": m["id"], "title": m["title"], "waiting_for_it": "everything" if m["blocks"]["everything"] else m["blocks"]["work"]} for m in made], "next": nxt})

    return _write


def job_refusal(open_rows: list[ProjAsk], spec: dict[str, Any]) -> str | None:
    """Why this job of a ``start_jobs`` call may not be started now. None: it may."""
    if not open_rows:
        return None
    everything = next((a for a in open_rows if a.blocks_all), None)
    if everything is not None:
        return f"Not started: {_name(everything)} blocks everything and the owner has not answered it yet."
    waits = spec.get("waits_for")
    if waits is None:
        listed = ", ".join(_name(a) for a in open_rows)
        return f"Not started: decisions are waiting for the owner ({listed}), so every job must say which of them it waits for. Give waits_for: their numbers, or an empty list when this job depends on none."
    held = [a for a in open_rows if a.seq in {int(n) for n in waits}]
    if held:
        return "Not started: it waits for " + ", ".join(_name(a) for a in held) + ", which the owner has not answered yet. Start it once the answer comes."
    return None


def tell(user_id: uuid.UUID, project_id: uuid.UUID, thread_id: uuid.UUID | None, outs: list[dict[str, Any]]) -> None:
    for out in outs:
        events.publish(user_id, {"type": "proj", "project": str(project_id), "thread": str(thread_id) if thread_id else None, "turn": out["turn_id"], "ev": "ask", "ask": out})


async def _push(user_id: uuid.UUID, project_id: uuid.UUID, thread_id: uuid.UUID | None, title: str, body: str) -> None:
    """One notification to the owner's devices, through the app's own path. Never raises."""
    try:
        from app.notifications.dispatch import notify_user

        url = f"/projects/p/{project_id}" + (f"/{thread_id}" if thread_id else "")
        await notify_user(user_id=user_id, category="task_complete", title=title[:120], body=body[:300], url=url, tag=f"proj-decide-{project_id}")
    except Exception as e:  # noqa: BLE001 - a notification must never break the work
        logger.error("project decision notification failed: %s", type(e).__name__)


async def _project_name(project_id: uuid.UUID) -> str:
    from app.database import SessionLocal

    async with SessionLocal() as db:
        return str(await db.scalar(select(ProjProject.name).where(ProjProject.id == project_id)) or "Your project")


async def opened(run: Any, outs: list[dict[str, Any]]) -> None:
    """Decisions were just asked: the pages hear, and the owner's devices are told."""
    if not outs:
        return
    tell(run.user_id, run.project_id, run.thread_id, outs)
    name = await _project_name(run.project_id)
    title = f"{name}: a decision is waiting for you" if len(outs) == 1 else f"{name}: {len(outs)} decisions are waiting for you"
    await _push(run.user_id, run.project_id, run.thread_id, title, "; ".join(o["title"] for o in outs))


async def now_waiting(run: Any) -> None:
    """The prompt has stopped to wait on the owner: their devices are told."""
    rows = await open_for(run.project_id)
    if not rows:
        return
    name = await _project_name(run.project_id)
    await _push(run.user_id, run.project_id, run.thread_id, f"{name} is waiting on you", "Nothing more can be done until you answer: " + "; ".join(a.title for a in rows))


async def cancel(db: Any, *, turn_ids: list[uuid.UUID]) -> list[dict[str, Any]]:
    """The work these were asked for was stopped or taken back: nobody waits
    for them any more. The caller commits, then tells the pages."""
    if not turn_ids:
        return []
    rows = (await db.execute(select(ProjAsk).where(ProjAsk.turn_id.in_(turn_ids), ProjAsk.status == "open"))).scalars().all()
    for a in rows:
        a.status, a.auto_at = "cancelled", None
    await db.flush()
    return [ask_out(a) for a in rows]


async def cancel_for_job(job_id: uuid.UUID) -> None:
    """A head's job has ended: nobody waits for what it asked any more."""
    from app.database import SessionLocal

    async with SessionLocal() as db:
        rows = (await db.execute(select(ProjAsk).where(ProjAsk.job_id == job_id, ProjAsk.status == "open"))).scalars().all()
        if not rows:
            return
        for a in rows:
            a.status, a.auto_at = "cancelled", None
        await db.flush()
        outs = [ask_out(a) for a in rows]
        user_id, project_id, turn_id = rows[0].user_id, rows[0].project_id, rows[0].turn_id
        turn = await db.get(ProjTurn, turn_id)
        thread_id = turn.thread_id if turn is not None else None
        await db.commit()
    tell(user_id, project_id, thread_id, outs)


async def cancel_for_turn(run: Any) -> None:
    from app.database import SessionLocal

    async with SessionLocal() as db:
        outs = await cancel(db, turn_ids=[run.turn_id])
        await db.commit()
    tell(run.user_id, run.project_id, run.thread_id, outs)


# ------------------------------------------------------------------ answering


def _log_line(a: ProjAsk, text: str, by: str, minutes: int | None) -> str:
    if by == "default":
        return f"{a.title}: {text} (chosen for the owner: no answer in {minutes} minutes, so the recommended option was taken)"[:400]
    return f"{a.title}: {text} (the owner's decision)"[:400]


def _told(a: ProjAsk, text: str, leads_to: str | None, by: str, minutes: int | None, before: str | None) -> str:
    head = f"Decision {a.seq}, {a.title!r}: "
    after = f" It leads to: {leads_to}" if leads_to else ""
    if by == "default":
        return head + f"the owner did not answer in {minutes} minutes, so the option you recommended was taken, as the owner set this project up to do: \"{text}\".{after} The owner may still change it."
    if before is not None:
        return head + f"the owner CHANGED the answer. It was \"{before}\"; it is now \"{text}\".{after} Promptly undoes nothing that was done on the old answer: say what has to be redone, and do it."
    if leads_to is None:
        return head + f"the owner answered in their own words: \"{text}\""
    return head + f"the owner chose \"{text}\".{after}"


async def answer(project_id: uuid.UUID, user_id: uuid.UUID, picks: list[dict[str, Any]], *, by: str = "owner") -> list[dict[str, Any]]:
    """Take the owner's answers (one or several together): each row is
    answered, written into the decisions log, the agent is given one message
    with all of them, and a prompt that was waiting carries on. ``by``
    ``default``: the project's timeout chose the recommended option.

    An answered decision may be answered again (the owner changed their
    mind): the log line is replaced and the agent is told; no work is undone."""
    from app.database import SessionLocal

    from . import crewrules, engine

    by_turn: dict[uuid.UUID, list[str]] = {}
    # A head's own questions: (its job, the turn) -> what it is told.
    by_job: dict[tuple[uuid.UUID, uuid.UUID], list[str]] = {}
    outs: list[dict[str, Any]] = []
    async with SessionLocal() as db:
        project = await db.get(ProjProject, project_id)
        if project is None or project.user_id != user_id:
            raise Refused(404, "Not found.")
        rows: list[tuple[ProjAsk, dict[str, Any]]] = []
        for pick in picks:
            try:
                ask_id = uuid.UUID(str(pick.get("id")))
            except ValueError as e:
                raise Refused(404, "Not found.") from e
            row = await db.get(ProjAsk, ask_id)
            if row is None or row.project_id != project_id or row.user_id != user_id:
                raise Refused(404, "Not found.")
            if row.status == "cancelled":
                raise Refused(409, "That question is no longer waiting: the work it was asked for was stopped.")
            if by == "default" and row.status != "open":
                continue
            rows.append((row, pick))
        minutes = default_minutes(project.settings)
        for row, pick in rows:
            option = pick.get("option")
            own = " ".join(str(pick.get("text") or "").split())[:MAX_OWN_WORDS]
            if isinstance(option, int) and not isinstance(option, bool):
                if not 0 <= option < len(row.options or []):
                    raise Refused(422, "Choose one of the options.")
                text, leads_to = str(row.options[option]["label"]), str(row.options[option].get("leads_to") or "")
            elif own:
                if not row.allow_other:
                    raise Refused(422, "Choose one of the options for this one.")
                option, text, leads_to = None, own, None
            else:
                raise Refused(422, "Choose an option, or say what you want instead.")
            before = row.answer if row.status == "answered" else None
            if before is not None and before.get("option") == option and before.get("text") == text and before.get("by") == by:
                continue  # the same answer again: nothing to tell anyone
            if row.proposal and option == 0 and by == "owner":
                # "Use this team": the owner's own save of the proposed crew, checked like any save.
                # (A proposal by itself saves nothing; a refusal here leaves the question open.)
                await _use_team(db, project, row)
            # The decisions log: later prompts are shown it. A changed answer replaces its line.
            if before is not None and before.get("log"):
                old = await db.get(ProjDecision, uuid.UUID(before["log"]))
                if old is not None and old.struck_at is None:
                    old.struck_at = _now()
            last = (await db.scalar(select(func.max(ProjDecision.seq)).where(ProjDecision.project_id == project_id))) or 0
            log_id = None
            if last < DECISIONS_LOG_MAX:
                line = ProjDecision(user_id=user_id, project_id=project_id, seq=last + 1, text=_log_line(row, text, by, minutes))
                db.add(line)
                await db.flush()
                log_id = str(line.id)
            row.status, row.answered_at, row.auto_at = "answered", _now(), None
            row.answer = {"option": option, "text": text, "by": by, **({"changed": True} if before is not None else {}), **({"minutes": minutes} if by == "default" else {}), **({"log": log_id} if log_id else {})}
            told = _told(row, text, leads_to, by, minutes, str(before.get("text")) if before is not None else None)
            if row.job_id is not None:
                by_job.setdefault((row.job_id, row.turn_id), []).append(told)
            else:
                by_turn.setdefault(row.turn_id, []).append(told)
            await db.flush()
            outs.append(ask_out(row))
        await db.commit()
        still = await open_in(db, project_id)
        lone = crewrules.pick(await crewrules.members(db, project_id), "orchestrator") is None
        threads: dict[uuid.UUID, uuid.UUID | None] = {}
        for turn_id in by_turn:
            turn = await db.get(ProjTurn, turn_id)
            threads[turn_id] = turn.thread_id if turn is not None else None
        # The work that is going now, if the one that asked has ended.
        going = (
            await db.execute(
                select(ProjTurn.id)
                .join(ProjThread, ProjThread.id == ProjTurn.thread_id)
                .where(ProjThread.project_id == project_id, ProjTurn.status.in_(engine.UNFINISHED), ProjTurn.rewind_id.is_(None))
                .limit(1)
            )
        ).scalars().first()
    for out in outs:
        tell(user_id, project_id, threads.get(uuid.UUID(out["turn_id"])), [out])
    for (job_id, turn_id), lines in by_job.items():
        # To the head that asked, as a message it reads before its next step. If its job has
        # ended meanwhile, the orchestrator hears the answer instead.
        from . import crew

        ok, _said = await crew.tell(job_id, "\n".join(lines), by="decision")
        if not ok:
            by_turn.setdefault(turn_id, []).extend(lines)
        else:
            await engine.resume_waiting(turn_id)
    for turn_id, lines in by_turn.items():
        text = "\n".join(lines)
        extra = {"from": "decision", "by": by}
        target = turn_id
        try:
            step = await engine.add_message(turn_id, user_id, text, extra=extra)
            if step is None and going is not None and going != turn_id:
                target = going
                step = await engine.add_message(going, user_id, text, extra=extra)
        except engine.TooMany:
            step = None  # it is in the decisions log either way
        if step is None:
            continue
        # A lone agent that still may not go on stays waiting (and spends nothing) until the rest is answered.
        if lone and lone_held(still) is not None:
            continue
        await engine.resume_waiting(target)
    return outs


async def _use_team(db: Any, project: ProjProject, row: ProjAsk) -> None:
    from fastapi import HTTPException

    from app.auth.models import User

    from . import crew_router

    user = await db.get(User, project.user_id)
    try:
        members = [
            crew_router.Member(**{k: m.get(k) for k in ("role", "provider_id", "model_id", "key", "parent") if m.get(k) is not None}, good_at=m.get("good_at") or "", prompt=m.get("prompt") or "",
                               # The member's own name. (A team proposed before members had names kept the model's name there: it is given one instead.)
                               name=(m.get("name") or "") if "model_name" in m else "")
            for m in (row.proposal or {}).get("members") or []
        ]
        await crew_router.save_crew(db, user, project, members)
    except HTTPException as e:
        raise Refused(e.status_code, str(e.detail)) from e
    except ValueError as e:
        raise Refused(422, "That team can't be used as it is. Choose \"Change it\" to set it up yourself.") from e


# ------------------------------------------------------------------ "go with the recommended option"


async def sweep() -> int:
    """Decisions whose time is up take their recommended option. How many did."""
    from app.database import SessionLocal

    async with SessionLocal() as db:
        due = (await db.execute(select(ProjAsk).where(ProjAsk.status == "open", ProjAsk.auto_at.is_not(None), ProjAsk.auto_at <= _now()).order_by(ProjAsk.seq))).scalars().all()
        todo: dict[tuple[uuid.UUID, uuid.UUID], list[dict[str, Any]]] = {}
        for a in due:
            if a.recommended is not None:
                todo.setdefault((a.project_id, a.user_id), []).append({"id": str(a.id), "option": a.recommended})
    n = 0
    for (project_id, user_id), picks in todo.items():
        try:
            n += len(await answer(project_id, user_id, picks, by="default"))
        except Refused:
            continue
    return n


_sweeper: asyncio.Task | None = None


async def _sweep_forever() -> None:
    while True:
        await asyncio.sleep(SWEEP_SECONDS)
        try:
            await sweep()
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001
            logger.error("project decisions sweep failed: %s", type(e).__name__)


def start_sweeper() -> None:
    """Server start. In this process, because the runs it wakes live here."""
    global _sweeper
    if _sweeper is None or _sweeper.done():
        _sweeper = spawn(_sweep_forever(), name="proj-decisions-sweep")


async def stop_sweeper() -> None:
    """Server shutdown."""
    global _sweeper
    task, _sweeper = _sweeper, None
    if task is not None and not task.done():
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


__all__ = ["MAX_OPEN", "Refused", "answer", "ask_out", "block", "cancel", "default_minutes", "job_refusal", "lone_held", "open_for", "open_in", "start_sweeper", "stop_sweeper", "sweep", "waiting_words", "writer"]
