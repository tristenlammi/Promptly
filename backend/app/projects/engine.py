"""The Projects engine: one agent working through one prompt.

A prompt (a ``proj_turns`` row) is run by one asyncio task in this process
(one uvicorn worker, see CLAUDE.md). The task asks the model what to do,
does it on the owner's computer through the runner (``relay.start``), and
asks again, until the model answers with words instead of tool calls. Then
the engine itself runs the project's check and writes the summary.

Rules this file keeps:

* **Written down before it is done.** A model reply is a ``model`` step
  before any of its tool calls runs; a tool call is a ``tool`` step, with the
  id the runner will be asked under, before the runner is asked; its answer
  is a ``result`` step. So a run can be picked up from the database alone,
  and the same request id on a retry means the runner never does one thing
  twice.
* **Every step goes to the owner's open pages** (``events.publish``) after it
  is stored. The stream route replays from the database, so nothing here has
  to be heard live.
* **No model call without a hold** on the project's budget: a realistic
  estimate of the call, not its worst case (``spend.py``, on top of
  ``billing.budget.reserve_call``). When what is left of the budget is less
  than the estimate, the run pauses and asks (a gate) before the call. A call
  may run past its hold; it still finishes, and the overshoot is written on
  its step. A model with no price: refused in plain words.
* **Evidence is the engine's.** The check is run here, never by the model
  (``evidence.py``).
* **Nothing typed, read or printed goes to the log**: only ids and the kind
  of thing that went wrong.
* **What looks like a secret is hidden** (``scrub.py``) in everything a tool
  returns and in a command's live output, before it is stored, shown or
  handed to the model.
* **Reads go together, changes go in order.** The read-only tool calls of
  one model reply are asked of the computer side by side
  (``PARALLEL_READS`` at once); a write or a command waits for everything
  before it and runs alone.

Steps (``proj_steps.kind`` and what ``payload`` holds)::

    checkpoint    {id, tree, label, spent_before_micros?}     the folder was saved
    model         {text, reasoning?, calls:[{id,name,arguments}], finish,
                   usage:{input, output, hold_micros?, cost_micros?, over_hold_micros?}}
    tool          {call_id, name, args, op?}                  request_id = the runner request
    result        {call_id, name, ok, data | error+code, args?}   request_id as its tool step
    check         {command, attempt, index, of}               request_id = the runner request
    check_part    {command, attempt, index, of, exit, passed, timed_out, tail, tree}   request_id as its check step
    check_result  {command, commands, attempt, exit, passed, timed_out, tail, tree, parts, to_model?}
                  one per round: every check command in order, stopping at the first that fails
    note          {code, text, to_model?}                     words written by code
    put           {att, name, path, src, size}                a file the owner attached is being written into the folder; request_id = the runner request
                  (small plain text in one ``fs.write``, anything else in pieces with ``fs.put_*``; its progress is the live, unstored ``put`` event)
    put_done      {att, name, path, src, ok, error?, code?}   ...and how that went; request_id as its put step
    steer         {id, text, from?, attachments?, job?}       the owner typed this while the run was going (``from``: who else, see memory.PREFIXES)
    steer_read    {ids}                                       those messages are in the next model call
    steer_end     {ids, outcome, turn?}                       the run ended first: "new_prompt" | "not_read"
    gate          {gate_id, kind, ...}                        the run stopped to ask
    end           {status, summary}

How a run ends up: ``done`` (it got to the end; the summary's ``state`` says
whether the check passed), ``stopped`` (the owner pressed Stop), ``failed``
(with a plain reason), ``paused`` (``pause_reason``: ``budget``, ``computer``,
``computer_paused`` (Pause was pressed on the computer), ``limit``, ``stuck`` (going in circles), ``tools`` (the model isn't using its
tools), ``ceiling`` (the runaway guard), ``decision`` (waiting on the owner: it asked with ``ask_owner`` and has nothing
left that it may do; no model call is made until an answer comes, see ``asks.py``)), ``interrupted`` (the server
restarted under it).

There is no fixed number of steps. A run goes on until the work is done; what
stops it is the budget, Stop, and ``stuck.py``.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import logging
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError

from app.background import spawn

from . import asks, attach, checks, events, evidence, memory, preview, relay, scrub, spend, stuck, tools
from .models import ProjDecision, ProjGate, ProjProject, ProjRunner, ProjStep, ProjThread, ProjTurn, ProjWork

logger = logging.getLogger("promptly.projects.engine")

# Read-only tool calls of one model reply asked of the computer at once.
PARALLEL_READS = 8
# Seconds to wait before trying a busy provider again (so: four tries).
BACKOFF_S: tuple[float, ...] = (2.0, 6.0, 18.0)
MAX_RETRY_WAIT_S = 90.0
# Times a failing check is handed back to the agent to fix.
MAX_FIX_ROUNDS = 2
# Times a run the server restarted under is started again by itself.
MAX_AUTO_RESUMES = 2
CHECK_TIMEOUT_S = 900
CHECK_TAIL_CHARS = 6000
# How much of each check command's output the summary keeps (the deciding one keeps CHECK_TAIL_CHARS).
CHECK_PART_TAIL_CHARS = 1500
MAX_DECISIONS = 500
MAX_OPEN_WORK = 100
# How much of a running command's output a page that opens mid-run is shown.
LIVE_TAIL_CHARS = 20_000
UNFINISHED = ("running", "paused", "interrupted")

UNPRICED = (
    "This model has no price set, so the project's budget can't be kept. "
    "An admin can set its price under Admin > Model prices, or choose another model for this project."
)
NO_TOOLS = "This model can't use tools, so it can't work in a project. Choose another model."
NOT_ALLOWED = "That model isn't one you can use any more. Choose another model for this project."
NO_COMPUTER = "This project's computer was removed. Move the project to another of your computers (under the model and check settings, \"Move to another computer\"), then press Continue."
# How hard a model that thinks before it answers is asked to think, on every call a project makes. A project's work is
# many small steps, each checked by the next: left to itself one model spent minutes thinking before a single step, and
# another wrote a million characters of thinking in one job and never finished it. (A model with no such setting ignores it.)
THINKING = "low"
NO_CREDIT = "The account with the AI service is out of credit, or the spending limit on its key was reached. An admin needs to add credit or raise the limit with that provider."
BUSY_PROVIDER = "The AI service kept failing (it is overloaded, or its rate limit was reached). What was done so far is kept: press Continue to try again."


class _Stopped(Exception):
    pass


class _Pause(Exception):
    def __init__(self, reason: str, text: str, why: str | None = None) -> None:
        super().__init__(reason)
        self.reason, self.text, self.why = reason, text, why


class _Fail(Exception):
    """The run can't go on. The words are for the owner.

    ``detail``: the computer's own reason, word for word (an engine's error
    line). Shown under the plain sentence, behind "Details", after anything
    that looks like a secret has been hidden and it has been cut to size.
    ``sandbox``: it was the sandbox that could not start."""

    def __init__(self, text: str, *, detail: Any = None, sandbox: bool = False, code: str | None = None) -> None:
        super().__init__(text)
        self.detail = clean_detail(detail)
        self.sandbox = sandbox
        # A short word the page goes by to offer the right way out (``docker_unavailable``: "turn Docker off for this project").
        self.code = code


# How much of a computer's own reason is kept for the "Details" under a failure.
MAX_DETAIL_CHARS = 600


def clean_detail(raw: Any) -> str | None:
    """A runner's own words for why something failed, made safe to keep and
    show: secrets hidden first (``scrub``), then control characters out,
    then cut to size (a cut must never leave half a secret showing)."""
    if not isinstance(raw, str) or not raw.strip():
        return None
    hidden, _n = scrub.text(raw)
    lines = ["".join(ch for ch in line if ch == "\t" or ord(ch) >= 32).rstrip() for line in hidden.replace("\r", "\n").split("\n")]
    text = "\n".join(line for line in lines if line.strip()).strip()
    if len(text) > MAX_DETAIL_CHARS:
        text = text[:MAX_DETAIL_CHARS].rstrip() + "…"
    return text or None


class _Busy(_Fail):
    """The AI service kept failing after every retry (overloaded, rate limited).
    A subagent whose role has a fallback model is handed over to it."""


@dataclass
class Run:
    turn_id: uuid.UUID
    user_id: uuid.UUID
    project_id: uuid.UUID
    thread_id: uuid.UUID
    runner_id: uuid.UUID | None = None
    folder_id: str = ""
    sandbox: str | None = None
    stop: asyncio.Event = field(default_factory=asyncio.Event)
    task: asyncio.Task | None = None
    seq: int = 0
    steps: list[dict[str, Any]] = field(default_factory=list)
    # What a page that opens mid-run is told at once.
    live_request: str | None = None
    live_out: str = ""
    live_text: str = ""
    # path -> hash of the file as the agent last saw it.
    hashes: dict[str, str] = field(default_factory=dict)
    # Steps are stored one at a time, in order, whoever writes them (the run
    # itself, a message from the owner, tool calls done side by side).
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    # Set once the stored steps have been read (so ``seq`` is right).
    ready: asyncio.Event = field(default_factory=asyncio.Event)
    # Nothing more is written by this run: a message that arrives now is not its.
    closed: bool = False
    # ---- the crew (``crew.py``). All None/False for a project with no crew.
    # A subagent's run: its row and its job. None: the prompt's own run.
    agent_id: uuid.UUID | None = None
    job_id: uuid.UUID | None = None
    # "orchestrator", or a subagent's role. None: the lone agent.
    role: str | None = None
    # The tools this run may use. None: the lone agent's (all the folder tools).
    tool_names: tuple[str, ...] | None = None
    # The copy a builder works in. Its sandbox is ``sandbox``.
    copy_id: str | None = None
    # A head: a builder with members reporting to it. It has the crew's tools, for its own reports only.
    head: bool = False
    # Whether it holds one of its prompt's places to work (a head gives its up while it waits for its reports).
    has_slot: bool = False
    # Builds this run's system prompt from the rules file's text. None: the lone agent's.
    pinned: Any = None
    # ``stop`` was set because the prompt is pausing (not by Stop): the agent is left to be carried on.
    halting: bool = False
    stopped_by: str | None = None
    # ``stop`` was set to hand the job to this (provider id, model id).
    handing: tuple[uuid.UUID, str] | None = None
    # A reviewer's verdict, once it has given one.
    verdict: dict[str, Any] | None = None
    # Attached pictures made ready for a model, by attachment id (each is prepared once per run).
    pictures: dict[str, Any] = field(default_factory=dict)
    # "This project uses Docker": said on every ``sandbox.ensure``. The engine's version once its sandbox answered.
    docker: bool = False
    docker_version: str = ""


_runs: dict[uuid.UUID, Run] = {}


def reset() -> None:
    """Tests."""
    for run in list(_runs.values()):
        if run.task is not None:
            run.task.cancel()
    _runs.clear()
    from . import crew

    crew.reset()


def running(turn_id: uuid.UUID) -> bool:
    return turn_id in _runs


def project_running(project_id: uuid.UUID) -> bool:
    """Whether anything is going for this project in this process right now."""
    return any(r.project_id == project_id for r in _runs.values())


def live(turn_id: uuid.UUID) -> dict[str, Any] | None:
    """What is in flight for this prompt right now (for a page opening mid-run)."""
    run = _runs.get(turn_id)
    if run is None:
        return None
    return {"turn": str(turn_id), "request_id": run.live_request, "out": run.live_out, "text": run.live_text}


def route_of(project: Any) -> str:
    """How a provider with several hosts for one model should pick: "speed" (the fastest host; the default) or "price" (the cheapest). The owner's choice, per project."""
    return "price" if (getattr(project, "settings", None) or {}).get("prefer_price") else "speed"


async def wait(turn_id: uuid.UUID, seconds: float = 10.0) -> None:
    """Until this prompt's task has ended (tests)."""
    run = _runs.get(turn_id)
    if run is not None and run.task is not None:
        await asyncio.wait_for(asyncio.shield(run.task), timeout=seconds)


def _now() -> datetime:
    return datetime.now(timezone.utc)


# ------------------------------------------------------------------ what pages hear


def turn_out(t: ProjTurn) -> dict[str, Any]:
    return {
        "id": str(t.id),
        "thread_id": str(t.thread_id),
        "seq": t.seq,
        "prompt": t.prompt,
        "status": t.status,
        "pause_reason": t.pause_reason if t.status in ("paused", "interrupted") else None,
        "model": {"provider_id": str(t.provider_id), "model_id": t.model_id} if t.provider_id and t.model_id else None,
        "check_command": t.check_command,
        "check_commands": checks.of_turn(t.check_command),
        "has_checkpoint": bool(t.checkpoint),
        # What the owner attached to this prompt (chips on the message; put back in the box by a rewind).
        "attachments": t.attachments or [],
        "rewound": t.rewind_id is not None,
        "summary": t.summary,
        "created_at": t.created_at.isoformat() if t.created_at else None,
        "finished_at": t.finished_at.isoformat() if t.finished_at else None,
    }


def step_out(s: ProjStep) -> dict[str, Any]:
    return {
        "seq": s.seq,
        "kind": s.kind,
        "request_id": s.request_id,
        "payload": s.payload,
        "at": s.created_at.isoformat() if s.created_at else None,
    }


def _say(run: Run, ev: str, **data: Any) -> None:
    who = {"agent": str(run.agent_id)} if run.agent_id is not None else {}
    events.publish(run.user_id, {"type": "proj", "project": str(run.project_id), "thread": str(run.thread_id), "turn": str(run.turn_id), **who, "ev": ev, **data})


async def _step(run: Run, kind: str, payload: dict[str, Any], request_id: str | None = None, *, also: Any = None) -> dict[str, Any]:
    """Store a step, then tell the owner's pages. ``also(db)`` runs in the
    same transaction (a tool's own small write and its result, together)."""
    async with run.lock:
        return await _step_locked(run, kind, payload, request_id, also=also)


async def _step_locked(run: Run, kind: str, payload: dict[str, Any], request_id: str | None = None, *, also: Any = None) -> dict[str, Any]:
    from app.database import SessionLocal

    for attempt in (1, 2, 3):
        try:
            async with SessionLocal() as db:
                row = ProjStep(turn_id=run.turn_id, agent_id=run.agent_id, seq=run.seq + 1, kind=kind, request_id=request_id, payload=dict(payload))
                db.add(row)
                if also is not None:
                    await also(db)
                    # ``also`` may fill the payload in after writing rows of its own: what is stored is how it ends up.
                    row.payload = dict(payload)
                await db.commit()
                await db.refresh(row)
                out = step_out(row)
            break
        except IntegrityError:
            # That number was taken by a step written beside this run (a note sent to an
            # agent that was waiting its turn): read what is there, then write this one after it.
            if attempt == 3:
                raise
            await _resync(run)
    run.seq += 1
    run.steps.append({"kind": kind, "payload": payload, "request_id": request_id})
    _say(run, "step", step=out)
    return out


async def _resync(run: Run) -> None:
    """Steps stored for this run that it does not know of yet (written straight to the database)."""
    from app.database import SessionLocal

    async with SessionLocal() as db:
        mine = ProjStep.agent_id == run.agent_id if run.agent_id is not None else ProjStep.agent_id.is_(None)
        rows = (await db.execute(select(ProjStep).where(ProjStep.turn_id == run.turn_id, mine, ProjStep.seq > run.seq).order_by(ProjStep.seq))).scalars().all()
        for s in rows:
            run.steps.append({"kind": s.kind, "payload": s.payload, "request_id": s.request_id})
            run.seq = s.seq


async def _set_turn(run: Run, **values: Any) -> None:
    from app.database import SessionLocal

    async with SessionLocal() as db:
        row = await db.get(ProjTurn, run.turn_id)
        if row is None:
            return
        for k, v in values.items():
            setattr(row, k, v)
        await db.commit()
        await db.refresh(row)
        out = turn_out(row)
    _say(run, "turn", state=out)


async def _spent(project_id: uuid.UUID) -> int:
    from app.billing.budget import project_spent_micros
    from app.database import SessionLocal

    async with SessionLocal() as db:
        return await project_spent_micros(db, project_id)


async def _say_spend(run: Run) -> None:
    from app.database import SessionLocal

    async with SessionLocal() as db:
        from app.billing.budget import project_spent_micros

        project = await db.get(ProjProject, run.project_id)
        if project is None:
            return
        spent = await project_spent_micros(db, run.project_id)
        budget = project.budget_micros
    _say(run, "spend", spent_micros=spent, budget_micros=budget)


# ------------------------------------------------------------------ starting, stopping


def start(turn: ProjTurn, thread: ProjThread, *, resume: bool = False, why: str = "") -> bool:
    """Run this prompt in the background. False if it is already running."""
    if turn.id in _runs:
        return False
    run = Run(turn_id=turn.id, user_id=thread.user_id, project_id=thread.project_id, thread_id=thread.id)
    _runs[turn.id] = run
    run.task = spawn(_main(run, resume=resume, why=why), name=f"proj-turn-{turn.id}")
    if run.task is None:
        _runs.pop(turn.id, None)
        return False
    return True


def stop(turn_id: uuid.UUID) -> bool:
    """Ask a running prompt to stop now, mid-step if need be."""
    run = _runs.get(turn_id)
    if run is None:
        return False
    run.stop.set()
    return True


async def stop_project(project_id: uuid.UUID) -> None:
    """Stop whatever is running for a project and wait for it to end."""
    mine = [r for r in _runs.values() if r.project_id == project_id]
    for run in mine:
        run.stop.set()
    for run in mine:
        if run.task is not None:
            try:
                await asyncio.wait_for(asyncio.shield(run.task), timeout=15)
            except Exception:  # noqa: BLE001 - it is being deleted either way
                pass


async def shutdown(seconds: float = 10.0) -> None:
    """Server shutdown, bounded by about ``seconds`` per stage. Prompts and
    their agents are cancelled where they are (each is marked interrupted at
    the next start and carries on when its computer connects), the sweepers
    stop, preview sockets and the computers' lines are closed, and usage
    being written down in the background is waited for, so none of it is lost."""
    from app.billing import ledger

    from . import asks, crew, preview, relay

    for step in (asks.stop_sweeper, preview.stop_sweeper):
        try:
            await asyncio.wait_for(step(), timeout=seconds)
        except Exception:  # noqa: BLE001 - never block shutdown
            logger.exception("stopping a projects sweeper failed")
    tasks = [r.task for r in _runs.values() if r.task is not None and not r.task.done()] + crew.all_tasks()
    for task in tasks:
        task.cancel()
    if tasks:
        await asyncio.wait(tasks, timeout=seconds)
    # Every preview's key stops, and with it every socket of one.
    preview.forget_all()
    try:
        await asyncio.wait_for(relay.close_all(), timeout=seconds)
    except Exception:  # noqa: BLE001
        logger.exception("closing the computers' lines failed")
    try:
        await asyncio.wait_for(ledger.drain(), timeout=seconds)
    except Exception:  # noqa: BLE001
        logger.exception("usage still being written down at shutdown was not all saved")


async def recover_interrupted() -> int:
    """Server start: nothing can be running, so whatever says it is was cut
    off. Marked ``interrupted``; each carries on when its computer is next
    connected (:func:`runner_back`), at most ``MAX_AUTO_RESUMES`` times."""
    from app.database import SessionLocal

    from .models import ProjAgent

    async with SessionLocal() as db:
        res = await db.execute(update(ProjTurn).where(ProjTurn.status == "running").values(status="interrupted", pause_reason=None))
        # Its subagents were cut off with it. Each carries on from its own steps when the prompt does.
        await db.execute(update(ProjAgent).where(ProjAgent.state.in_(("waiting", "running", "paused"))).values(state="interrupted", now="Waiting to carry on"))
        await db.commit()
        return int(res.rowcount or 0)


def runner_back(runner_id: uuid.UUID, user_id: uuid.UUID) -> None:
    """A computer is connected again: carry on what was waiting for it."""
    spawn(wake(runner_id, user_id), name=f"proj-wake-{runner_id}")


async def wake(runner_id: uuid.UUID, user_id: uuid.UUID) -> None:
    """Carry on what was waiting for this computer (it has named its folders). Never raises."""
    from app.database import SessionLocal

    try:
        async with SessionLocal() as db:
            rows = (
                await db.execute(
                    select(ProjTurn, ProjThread)
                    .join(ProjThread, ProjThread.id == ProjTurn.thread_id)
                    .join(ProjProject, ProjProject.id == ProjThread.project_id)
                    .where(
                        ProjProject.runner_id == runner_id,
                        ProjProject.user_id == user_id,
                        ProjTurn.rewind_id.is_(None),
                        ((ProjTurn.status == "paused") & ProjTurn.pause_reason.in_(("computer", "computer_paused"))) | (ProjTurn.status == "interrupted"),
                    )
                    .order_by(ProjTurn.created_at)
                )
            ).all()
            todo: list[tuple[ProjTurn, ProjThread, str]] = []
            for turn, thread in rows:
                if turn.id in _runs:
                    continue
                if turn.status == "interrupted":
                    if turn.pause_reason == "resume_limit":
                        continue
                    if turn.resume_count >= MAX_AUTO_RESUMES:
                        # Said once; after that it waits for the owner.
                        turn.pause_reason = "resume_limit"
                        seq = (await db.scalar(select(func.max(ProjStep.seq)).where(ProjStep.turn_id == turn.id, ProjStep.agent_id.is_(None)))) or 0
                        db.add(
                            ProjStep(
                                turn_id=turn.id,
                                seq=seq + 1,
                                kind="note",
                                payload={"code": "resume_limit", "text": "The server restarted during this work more than twice, so it won't start again by itself. Press Continue to carry on."},
                            )
                        )
                        continue
                    turn.resume_count += 1
                    todo.append((turn, thread, "restart"))
                else:
                    todo.append((turn, thread, "computer"))
            await db.commit()
            for turn, thread, why in todo:
                start(turn, thread, resume=True, why=why)
    except Exception as e:  # noqa: BLE001
        logger.error("waking runs for runner %s failed: %s", runner_id, type(e).__name__)


# ------------------------------------------------------------------ one run


async def _main(run: Run, *, resume: bool, why: str) -> None:
    status, error = "failed", None
    failure: _Fail | None = None
    again = False
    try:
        from . import crew

        try:
            await _drive(run, resume=resume, why=why)
            status = "done"
        except _Stopped:
            status = "stopped"
        except _Pause as p:
            await crew.halt(run, stopped=False)
            if p.reason == "budget" and run.role == "orchestrator":
                await _budget_gate(run, None)
            await _step(run, "note", {"code": f"paused_{p.reason}", "text": p.text, **({"why": p.why} if p.why else {})})
            await _set_turn(run, status="paused", pause_reason=p.reason)
            if p.reason == "decision":
                # An answer that came while this was stopping is not left unread: from
                # here on a message is not this run's, and one already here starts it again.
                async with run.lock:
                    again = bool(_waiting(run))
                    run.closed = True
                if not again:
                    await asks.now_waiting(run)
            return
        except _Fail as f:
            error, failure = str(f), f
        except asyncio.CancelledError:
            # The server is going down. Left as it is; marked interrupted at the next start.
            raise
        except Exception as e:  # noqa: BLE001
            # Only what kind of error: its words can hold what was typed or read.
            logger.error("project turn %s failed: %s", run.turn_id, type(e).__name__)
            error = "Something went wrong on the server while working on this. What was done so far is kept: press Continue to try again."
        try:
            # Its agents end with it: stopped by Stop, left to be carried on otherwise.
            await crew.halt(run, stopped=status == "stopped")
            await _finish(run, status, error, failure)
        except Exception as e:  # noqa: BLE001
            logger.error("closing project turn %s failed: %s", run.turn_id, type(e).__name__)
    finally:
        run.closed = True
        run.ready.set()
        _runs.pop(run.turn_id, None)
        from . import crew

        crew.forget(run.turn_id)
        if again:
            spawn(resume_waiting(run.turn_id), name=f"proj-answered-{run.turn_id}")


async def _race(run: Run, coro: Any) -> Any:
    """``coro``'s result, unless Stop is pressed first."""
    if run.stop.is_set():
        if hasattr(coro, "close"):
            coro.close()
        raise _Stopped()
    task = asyncio.ensure_future(coro)
    stopper = asyncio.ensure_future(run.stop.wait())
    try:
        await asyncio.wait({task, stopper}, return_when=asyncio.FIRST_COMPLETED)
    except asyncio.CancelledError:
        task.cancel()
        raise
    finally:
        stopper.cancel()
    if task.done():
        return task.result()
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    raise _Stopped()


@dataclass
class _Ctx:
    turn: ProjTurn
    project: ProjProject
    user: Any
    provider: Any
    context_tokens: int | None
    prior: list[dict[str, Any]]
    # The most the model may write in one reply, and whether its catalog said so.
    out_limit: int = spend.DEFAULT_OUTPUT_TOKENS
    limit_known: bool = False
    # The model this run is on (a subagent's own; otherwise the prompt's).
    model_id: str = ""
    # Whether that model takes pictures (the catalog flag the chat uses).
    sees_images: bool = False
    # What the owner attached to the prompt (for a subagent: what the orchestrator passed on with its brief).
    attachments: list[dict[str, Any]] = field(default_factory=list)
    # Where the project folder is on the owner's computer, as a block of the system prompt. Information only.
    where: str = ""


async def _load(run: Run) -> _Ctx:
    from app.auth.models import User
    from app.database import SessionLocal
    from app.models_config.models import ModelProvider
    from app.models_config.provider import _known_context_window, _model_tool_support
    from app.models_config.router import list_available_models_for

    from . import access

    async with SessionLocal() as db:
        turn = await db.get(ProjTurn, run.turn_id)
        # First of all: where the stored steps end, so whatever is written
        # next (even "this can't start") gets the right number.
        steps = (await db.execute(select(ProjStep).where(ProjStep.turn_id == run.turn_id, ProjStep.agent_id.is_(None)).order_by(ProjStep.seq))).scalars().all()
        run.steps = [{"kind": s.kind, "payload": s.payload, "request_id": s.request_id} for s in steps]
        run.seq = steps[-1].seq if steps else 0
        run.ready.set()
        project = await db.get(ProjProject, run.project_id)
        user = await db.get(User, run.user_id)
        if turn is None or project is None or user is None:
            raise _Fail("This project was deleted.")
        if not await access.allowed(db, user):
            raise _Fail("Projects is not available for this account any more.")
        if project.runner_id is None:
            raise _Fail(NO_COMPUTER)
        if turn.provider_id is None or not turn.model_id:
            raise _Fail("No model is chosen for this project. Choose one and ask again.")
        # Checked every time a run starts: an admin may have narrowed the list since.
        found = None
        for m in await list_available_models_for(user, db):
            if m.provider_id == turn.provider_id and m.model_id == turn.model_id:
                found = m
                break
        if found is None or found.is_custom or found.needs_setup:
            raise _Fail(NOT_ALLOWED)
        provider = await db.get(ModelProvider, turn.provider_id)
        if provider is None:
            raise _Fail(NOT_ALLOWED)
        # Never rely on the model layer quietly dropping the tools.
        if _model_tool_support(provider, turn.model_id) is False:
            raise _Fail(NO_TOOLS)
        earlier = (
            await db.execute(
                select(ProjTurn)
                .where(ProjTurn.thread_id == turn.thread_id, ProjTurn.seq < turn.seq, ProjTurn.rewind_id.is_(None))
                .order_by(ProjTurn.seq.desc())
                .limit(12)
            )
        ).scalars().all()
        # What the owner added while each of those was running, and the agent read.
        said: dict[uuid.UUID, list[str]] = {}
        if earlier:
            rows = (
                await db.execute(
                    select(ProjStep)
                    .where(ProjStep.turn_id.in_([t.id for t in earlier]), ProjStep.agent_id.is_(None), ProjStep.kind.in_(("steer", "steer_read")))
                    .order_by(ProjStep.seq)
                )
            ).scalars().all()
            for tid in {r.turn_id for r in rows}:
                mine = [{"kind": r.kind, "payload": r.payload} for r in rows if r.turn_id == tid]
                said[tid] = [m["text"] for m in memory.steers(mine) if m["state"] == "read" and not m.get("from")]
        runner = await db.get(ProjRunner, project.runner_id)
        where = memory.where_block(project.folder_path, project.folder_label, runner.name if runner is not None else None)
        prior = [
            {
                "prompt": t.prompt,
                "attached": [attach.marker(a) for a in (t.attachments or [])],
                "added": said.get(t.id, []),
                "reply": tools.clip((t.summary or {}).get("words") or "", 2000),
                "outcome": evidence.outcome_line(t.summary, t.status),
            }
            for t in reversed(earlier)
        ]
        db.expunge_all()
    run.runner_id, run.folder_id = project.runner_id, project.folder_id
    run.docker = bool(project.uses_docker)
    window = found.context_window or _known_context_window(provider.type, turn.model_id)
    limit, known = spend.output_limit(provider, turn.model_id, window)
    return _Ctx(
        turn=turn, project=project, user=user, provider=provider, context_tokens=window, prior=prior, out_limit=limit, limit_known=known, model_id=turn.model_id,
        sees_images=sees_images(provider, turn.model_id), attachments=list(turn.attachments or []), where=where,
    )  # fmt: skip


def sees_images(provider: Any, model_id: str | None) -> bool:
    """Whether this model takes pictures: the catalog flag the chat itself goes by."""
    from app.chat.router import _model_supports_vision

    return bool(provider is not None and model_id and _model_supports_vision(provider, model_id))


# Agent ops that only look: safe to ask again, and to ask several at once.
READ_OPS = frozenset({"fs.read", "fs.read_many", "fs.list_tree", "fs.search"})
SANDBOX_BROKEN = "The sandbox on your computer couldn't start, so nothing was run. What was done so far is kept: press Continue to try again."
SANDBOX_FAILED = "The sandbox on your computer couldn't do that. What was done so far is kept: press Continue to try again."


# What a runner says when a Docker project's sandbox can't be had (the contract's section L), in the owner's words.
# The runner's own sentence goes under "Details". None of these is tried again by the server by itself.
DOCKER_FAILED: dict[str, str] = {
    "docker_unavailable": (
        "This computer isn't set up for Docker projects yet, so the project's sandbox wasn't started and nothing was run. "
        "Projects that don't use Docker still work there: turn off \"This project uses Docker\" in the project's settings, or set Docker up on that computer and press Continue."
    ),
    "docker_not_ready": (
        "Docker inside the project's sandbox didn't start in time, so the sandbox was taken away again and nothing was run. "
        "The project's files were not touched. Press Continue to try again."
    ),
    "docker_wall": (
        "The safety check for Docker sandboxes didn't pass on your computer, so no Docker sandbox was started and nothing was run. "
        "It is checked again each time: press Continue to try again."
    ),
    # The runner answered without saying anything about Docker: it does not know Docker projects.
    "docker_old": (
        "Promptly Desktop on that computer is too old for Docker projects, so nothing was run. "
        "Update Promptly Desktop there and press Continue, or turn off \"This project uses Docker\" in the project's settings."
    ),
}

# Not sent while a file is being put in the project's folder in pieces: the
# half-written file is an ordinary file there until the put ends, and a
# checkpoint (or a check, or a landing) taken then would take it in.
NOT_WHILE_PUTTING = frozenset({"cp.take", "check.run", "copy.land"})
# The most one piece of a put carries (the contract's 256 KB).
PUT_CHUNK_BYTES = 262_144
_put_gates: dict[uuid.UUID, asyncio.Lock] = {}


def put_gate(project_id: uuid.UUID) -> asyncio.Lock:
    """Held for the whole of one file's put, and by each request in ``NOT_WHILE_PUTTING``, per project."""
    gate = _put_gates.get(project_id)
    if gate is None:
        gate = _put_gates[project_id] = asyncio.Lock()
    return gate


def forget_project(project_id: uuid.UUID) -> None:
    """A project was deleted: what this process kept for it goes (a gate that
    is held right now stays until whoever holds it is done with it)."""
    gate = _put_gates.get(project_id)
    if gate is not None and not gate.locked():
        _put_gates.pop(project_id, None)


def _clean_words(text: Any) -> str:
    """A runner's reason put inside a sentence the owner reads: secrets hidden first, then one line, then cut."""
    hidden, _n = scrub.text(str(text or ""))
    return " ".join(hidden.split())[:300].rstrip(".")


async def _ask(
    run: Run,
    op: str,
    args: dict[str, Any] | None = None,
    *,
    request_id: str | None = None,
    timeout: float = 60.0,
    replay_only: bool = False,
    stream: bool = False,
    sandbox: bool = True,
    again: bool = False,
    durable: bool = True,
) -> tuple[bool, dict[str, Any]]:
    """One request to this project's computer, with what the computer says
    about its own state acted on. ``(ok, data-or-error)``.

    Besides an op's own errors (which go to the agent as its result) a runner
    may answer with one of these codes, and the run does the right thing:

    ``paused``        the owner pressed Pause on the computer: the run pauses
                      and carries on when the computer takes work again;
    ``halted``        the computer's safety stop is on: the run stops and
                      says the computer needs attention; never tried again by itself;
    ``engine``, ``failed``   the sandbox couldn't do it / the runner broke on
                      it: the run fails with the words given, and Continue is offered;
    ``no_sandbox``    the sandbox isn't this folder's: it is made ready once
                      more and the step asked again; a second time fails the run;
    ``sandbox_gone``  the sandbox went away: it is made ready once more, and
                      the step is asked again **only if it was a read**. A
                      command is never run a second time by itself: the agent
                      is told its outcome isn't known.

    ``again``: this id was asked before (a run picked up after a restart, a
    pause or Continue), so the runner answers it from its records. If what it
    said then was a refusal made without doing anything (``paused``,
    ``halted``, ``engine``, ``no_sandbox``), the step is asked afresh under a
    new id. If the runner broke on it (``failed``), a read is asked afresh;
    anything else is not done again: the agent is told its outcome isn't known."""
    ok, data = await _ask_once(run, op, args, request_id=request_id, timeout=timeout, replay_only=replay_only, stream=stream, sandbox=sandbox, durable=durable)
    code = None if ok else data.get("code")
    if again and (code in ("paused", "halted", "engine", "no_sandbox", *DOCKER_FAILED) or (code == "failed" and (op in READ_OPS or op == "sandbox.ensure"))):
        # (Starting the sandbox does nothing twice, so it is asked afresh like a read.)
        ok, data = await _ask_once(run, op, args, timeout=timeout, stream=stream, sandbox=sandbox, say_as=request_id)
        code = None if ok else data.get("code")
    elif again and code == "failed":
        return False, {
            "error": "Promptly Desktop ran into a problem while doing this. Whether it was done is not known, and it was NOT done again. Check how things stand before going on.",
            "code": "interrupted",
        }
    if code in ("no_sandbox", "sandbox_gone") and sandbox and op != "sandbox.ensure":
        await _ensure_sandbox(run)
        if code == "no_sandbox" or op in READ_OPS:
            ok, data = await _ask_once(run, op, args, timeout=timeout, stream=stream, sandbox=True, say_as=request_id)
            code = None if ok else data.get("code")
            if code in ("no_sandbox", "sandbox_gone"):
                raise _Fail("The sandbox on your computer keeps going away, so the work can't go on. Open Promptly Desktop on it to see why. What was done so far is kept: press Continue to try again.")
        elif op == "check.run":
            raise _Fail("The sandbox on your computer stopped while Promptly's check was running, so the check has no result. The sandbox was started again: press Continue to run the check again.")
        else:
            return False, {
                "error": "The sandbox stopped while this was running, and has been started again. Whether this finished is not known, and it was NOT run again. Check how things stand before going on.",
                "code": "sandbox_gone",
            }
    if code in DOCKER_FAILED:
        # A Docker project whose sandbox can't be had: one plain sentence, the computer's own reason under "Details".
        raise _Fail(DOCKER_FAILED[code], detail=data.get("error"), sandbox=op == "sandbox.ensure", code=code)
    if code == "paused":
        raise _Pause("computer_paused", relay.PAUSED_ON_PC)
    if code == "halted":
        raise _Fail(relay.HALTED_ON_PC)
    if code == "engine":
        # The engine's own reason goes with it, for the "Details" under the plain sentence.
        if op == "sandbox.ensure":
            raise _Fail(SANDBOX_BROKEN, detail=data.get("error"), sandbox=True)
        raise _Fail(SANDBOX_FAILED, detail=data.get("error"))
    if code == "failed":
        if op == "sandbox.ensure":
            # Any "no" to starting the sandbox reads the same way: one plain sentence, the reason under "Details".
            raise _Fail(SANDBOX_BROKEN, detail=data.get("error"), sandbox=True)
        raise _Fail(f"Promptly Desktop on your computer ran into a problem doing that: {_clean_words(data.get('error')) or 'no reason was given'}. What was done so far is kept: press Continue to try again.")
    return ok, data


async def _ensure_sandbox(run: Run) -> None:
    if run.copy_id is not None:
        # A copy's sandbox is made with the copy. If it is gone, so is the copy.
        raise _Fail("The copy this agent was working in is gone from your computer, so its work can't go on. Its job can be started again.")
    # Which kind of sandbox the project has is said every time: an absent field means "plain", and a
    # runner that hears "plain" for a Docker project makes its sandbox again and throws its images away.
    ok, got = await _ask(run, "sandbox.ensure", {"docker": bool(run.docker)}, timeout=300, sandbox=False)
    if not ok:
        raise _Fail(SANDBOX_BROKEN, detail=got.get("error"), sandbox=True)
    run.sandbox = got.get("sandbox") if isinstance(got.get("sandbox"), str) else None
    if run.docker:
        inner = got.get("docker")
        if not isinstance(inner, dict):
            # No word about Docker in the answer: a runner that does not know Docker projects made a plain sandbox.
            raise _Fail(DOCKER_FAILED["docker_old"], sandbox=True, code="docker_old")
        if inner.get("ready") is not True:
            raise _Fail(DOCKER_FAILED["docker_not_ready"], sandbox=True, code="docker_not_ready")
        run.docker_version = str(inner.get("version") or "")[:32]


async def _ask_once(
    run: Run,
    op: str,
    args: dict[str, Any] | None = None,
    *,
    request_id: str | None = None,
    timeout: float = 60.0,
    replay_only: bool = False,
    stream: bool = False,
    sandbox: bool = True,
    say_as: str | None = None,
    durable: bool = True,
) -> tuple[bool, dict[str, Any]]:
    """One request, as the runner answered it. ``say_as``: the id the pages
    know this step by, when it is being asked again under a new one.
    ``durable`` False: a piece of a put, which the runner does not keep (it
    is never asked about after a dropped line; the file is put again).

    Stop cancels it at the runner. A computer that is away (and stays away
    past the grace the line gives a long request) pauses the run.

    A checkpoint, a check in the folder and a landing wait for a put that is
    open in the project to end (``NOT_WHILE_PUTTING``)."""
    if op in NOT_WHILE_PUTTING and not (op == "check.run" and run.copy_id is not None):
        gate = put_gate(run.project_id)
        await _race(run, gate.acquire())
        try:
            return await _send_once(run, op, args, request_id=request_id, timeout=timeout, replay_only=replay_only, stream=stream, sandbox=sandbox, say_as=say_as, durable=durable)
        finally:
            gate.release()
    return await _send_once(run, op, args, request_id=request_id, timeout=timeout, replay_only=replay_only, stream=stream, sandbox=sandbox, say_as=say_as, durable=durable)


async def _send_once(
    run: Run,
    op: str,
    args: dict[str, Any] | None = None,
    *,
    request_id: str | None = None,
    timeout: float = 60.0,
    replay_only: bool = False,
    stream: bool = False,
    sandbox: bool = True,
    say_as: str | None = None,
    durable: bool = True,
) -> tuple[bool, dict[str, Any]]:
    away = _Pause("computer", "Your computer is away. This carries on by itself when it is connected again.")
    assert run.runner_id is not None
    if run.stop.is_set():
        raise _Stopped()
    try:
        call = await relay.start(
            run.runner_id,
            run.user_id,
            op,
            args or {},
            folder=run.folder_id,
            sandbox=run.sandbox if sandbox else None,
            durable=durable,
            call_id=request_id,
            replay_only=replay_only,
        )
    except relay.RunnerOffline as e:
        raise away from e
    except relay.RunnerSaidNo as e:
        return False, {"error": e.error, "code": e.code}
    except relay.NotYours as e:
        raise _Fail(NO_COMPUTER) from e
    except ValueError:
        return False, {"error": "That is too much to send to the computer in one go. Do it in smaller parts.", "code": "too_big"}

    pump: asyncio.Task | None = None
    if stream:
        shown = say_as or call.id
        run.live_request, run.live_out = shown, ""

        async def _pump() -> None:
            # Whole lines only, with what looks like a secret hidden before anyone sees it.
            clean, last = scrub.Stream(), "o"
            async for _seq, s, d in call.output():
                last, d = s, clean.feed(d)
                if d:
                    run.live_out = (run.live_out + d)[-LIVE_TAIL_CHARS:]
                    _say(run, "out", request_id=shown, s=s, d=d)
            d = clean.end()
            if d:
                run.live_out = (run.live_out + d)[-LIVE_TAIL_CHARS:]
                _say(run, "out", request_id=shown, s=last, d=d)

        pump = asyncio.ensure_future(_pump())
    try:
        try:
            # Hidden first, cut to size second: a cut must never leave half a secret showing.
            got, hidden = scrub.answer(op, await _race(run, call.result(timeout=timeout)))
            shaped = tools.shape_result(got)
            if hidden:
                shaped["masked"] = hidden
            return True, shaped
        except _Stopped:
            await call.cancel()
            try:
                await asyncio.wait_for(asyncio.shield(call.fut), timeout=10)
            except Exception:  # noqa: BLE001 - "cancelled" is the usual answer
                pass
            raise
        except relay.RunnerSaidNo as e:
            return False, {"error": e.error, "code": e.code}
        except relay.RunnerTimeout:
            return False, {"error": "It took too long and was stopped.", "code": "timeout"}
        except relay.RunnerOffline as e:
            raise away from e
    finally:
        if pump is not None:
            try:
                await asyncio.wait_for(pump, timeout=2)
            except Exception:  # noqa: BLE001
                pump.cancel()
            run.live_request, run.live_out = None, ""


async def _pinned(run: Run, ctx: _Ctx) -> str:
    from app.database import SessionLocal

    ok, got = await _ask(run, "fs.read", {"path": memory.RULES_FILE, "max_chars": memory.MAX_RULES_CHARS + 200}, timeout=30)
    rules = got.get("text") if ok and isinstance(got.get("text"), str) else None
    # The orchestrator (and the lone agent) see every open decision; a head sees its own.
    waiting = asks.block([a for a in await asks.open_for(run.project_id) if run.agent_id is None or a.job_id == run.job_id]) if run.agent_id is None or run.head else ""
    if run.pinned is not None:
        return await run.pinned(rules) + (f"\n\n{waiting}" if waiting else "")
    async with SessionLocal() as db:
        decisions = [
            (d.seq, d.text)
            for d in (
                await db.execute(select(ProjDecision).where(ProjDecision.project_id == run.project_id, ProjDecision.struck_at.is_(None)).order_by(ProjDecision.seq))
            ).scalars()
        ]
        work = [
            (w.seq, w.text)
            for w in (await db.execute(select(ProjWork).where(ProjWork.project_id == run.project_id, ProjWork.done_at.is_(None)).order_by(ProjWork.seq))).scalars()
        ]
    return memory.system_prompt(project_name=ctx.project.name, rules=rules, decisions=decisions, work=work, check_commands=checks.of_turn(ctx.turn.check_command), where=ctx.where, docker=run.docker) + (f"\n\n{waiting}" if waiting else "")


# ------------------------------------------------------------------ what the owner attached


def _attached(run: Run, ctx: _Ctx) -> list[tuple[str, list[dict[str, Any]]]]:
    """Every message of this run that came with attachments: ``("prompt" | a steer's id, the attachments)``."""
    out: list[tuple[str, list[dict[str, Any]]]] = [("prompt", ctx.attachments)] if ctx.attachments else []
    for s in run.steps:
        if s["kind"] == "steer" and s["payload"].get("attachments"):
            out.append((str(s["payload"].get("id")), list(s["payload"]["attachments"])))
    return out


async def _extras(run: Run, ctx: _Ctx) -> dict[str, tuple[str, list[dict[str, Any]]]]:
    """What the attachments add to each message, for the model this run is
    on: a document's text, a picture as a picture when the model sees them
    (and as "a picture you cannot see" when it doesn't)."""
    from app.database import SessionLocal

    listed = _attached(run, ctx)
    if not listed:
        return {}
    failed = {(s["payload"].get("src"), s["payload"].get("att")): str(s["payload"].get("error") or "it could not be written") for s in run.steps if s["kind"] == "put_done" and not s["payload"].get("ok")}
    async with SessionLocal() as db:
        rows = await attach.load(db, [i for _src, items in listed for i in items])
    out: dict[str, tuple[str, list[dict[str, Any]]]] = {}
    for src, items in listed:
        shown = [{**i, "put": None, "put_failed": failed[(src, i.get("id"))]} if (src, i.get("id")) in failed else i for i in items]
        out[src] = await attach.parts(shown, rows, sees_images=ctx.sees_images, can_pass_on=run.role == "orchestrator", cache=run.pictures)
    return out


async def _put_files(run: Run, ctx: _Ctx) -> None:
    """"Put this in the project": each attachment the owner asked to be put
    in the folder is written there after this prompt's checkpoint, so a
    rewind takes it away again: small plain text with the runner's ordinary
    ``fs.write``, anything else in pieces (:func:`_put_bytes`). Written down
    before it is asked (``put``) and after (``put_done``), under one request
    id, so it is done once however often the run is picked up."""
    from app.database import SessionLocal

    if run.agent_id is not None:
        return
    done = {(s["payload"].get("src"), s["payload"].get("att")) for s in run.steps if s["kind"] == "put_done"}
    asked = {(s["payload"].get("src"), s["payload"].get("att")): s["request_id"] for s in run.steps if s["kind"] == "put"}
    for src, items in _attached(run, ctx):
        for item in items:
            key = (src, item.get("id"))
            if not item.get("put") or key in done:
                continue
            base = {"att": item.get("id"), "name": item.get("name"), "path": item["put"], "src": src, "size": item.get("size")}
            rid, again = asked.get(key), key in asked
            if rid is None:
                rid = uuid.uuid4().hex
                await _step(run, "put", base, rid)
            async with SessionLocal() as db:
                row = (await attach.load(db, [item])).get(str(item.get("id")))
            try:
                if row is None:
                    raise attach.Refused("The attachment is no longer kept.")
                how, body = await asyncio.to_thread(attach.put_body, row)
            except (attach.Refused, OSError, ValueError) as e:
                await _step(run, "put_done", {**base, "ok": False, "error": e.text if isinstance(e, attach.Refused) else "The attachment could not be read on the server.", "code": "unreadable"}, rid)
                continue
            if how == "text":
                ok, data = await _ask(run, "fs.write", {"path": item["put"], "text": body}, request_id=rid, timeout=60, again=again)
            else:
                try:
                    ok, data = await _put_bytes(run, base, body, rid, again)  # type: ignore[arg-type]
                except _Stopped:
                    await _step(run, "put_done", {**base, "ok": False, "error": "Stopped before it was put in the project. Nothing of it is in the folder.", "code": "cancelled"}, rid)
                    raise
            if ok:
                run.hashes.pop(str(item["put"]), None)
                await _step(run, "put_done", {**base, "ok": True, "created": data.get("created") is True}, rid)
            else:
                await _step(run, "put_done", {**base, "ok": False, "error": (str(data.get("error") or "") if how != "text" else _clean_words(data.get("error"))) or "Your computer couldn't write it.", "code": data.get("code")}, rid)


# What the owner is told when a put did not go through, by the runner's code.
_PUT_WORDS = {
    "too_large": "That file is too big to put in the project (the most is 20 MB). It is still attached for the AI.",
    "bad_hash": "The file didn't arrive on your computer whole, so it was not put in the project. Send it again.",
    "wrong_size": "The file didn't arrive on your computer whole, so it was not put in the project. Send it again.",
    "no_put": "Your computer let go of the file before it had all arrived (its sandbox was started again, or it waited too long), so it was not put in the project. Send it again.",
    "busy": "Your computer is taking other files into this project right now. Send it again in a moment.",
    "protected": "That place in the project can't be written to (the project's .git folder, or a file something has open).",
    "outside": "That isn't a place inside the project folder.",
    "not_found": "There is a folder at that path already, so a file can't be put there.",
}


async def _abort_put(run: Run, put_id: str) -> None:
    """Give a put up, so its half-written file is removed before anything
    else (a checkpoint) is asked. Asked even after Stop. If it can't be
    asked (the computer went away), the computer lets the put go by itself
    after a minute; only the kind of trouble is logged."""
    if run.runner_id is None:
        return
    try:
        call = await relay.start(run.runner_id, run.user_id, "fs.put_abort", {"put": put_id}, folder=run.folder_id, sandbox=run.sandbox, durable=True)
        await call.result(timeout=20)
    except Exception as e:  # noqa: BLE001
        logger.warning("giving up a put for project %s failed: %s", run.project_id, type(e).__name__)


async def _put_bytes(run: Run, base: dict[str, Any], raw: bytes, rid: str, again: bool) -> tuple[bool, dict[str, Any]]:
    """One file into the project folder in pieces: ``fs.put_begin`` (size and
    SHA-256 promised), ``fs.put_chunk`` one after another, ``fs.put_end``
    (the runner renames it into place only when both match).

    * The project's put gate is held from start to end, so no checkpoint,
      check or landing is asked while the half-written file is in the folder.
    * Pieces are not kept by the runner and are not sent ``durable``: a
      dropped line pauses the run, and when it is picked up the file is put
      again from the start (``again``: whatever the first try left open is
      given up first).
    * Stop, or anything else that ends this early, gives the put up
      (``fs.put_abort``) before the error goes on.
    * A runner that does not know the op (``unknown_op``): remembered
      (``relay.no_puts``), and the owner is told to update Promptly Desktop."""
    path = str(base["path"])
    args = {"path": path, "size": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}
    gate = put_gate(run.project_id)
    await _race(run, gate.acquire())
    put_id: str | None = None
    try:
        if again:
            # What the first try opened (its answer is in the runner's records under the same id) is given up; then afresh.
            ok, got = await _ask(run, "fs.put_begin", args, request_id=rid, timeout=60, again=True)
            if ok and isinstance(got.get("put"), str):
                await _abort_put(run, got["put"])
            if ok or got.get("code") not in ("unknown_op", "too_large", "outside", "protected", "not_found", "refused"):
                ok, got = await _ask(run, "fs.put_begin", args, timeout=60)
        else:
            ok, got = await _ask(run, "fs.put_begin", args, request_id=rid, timeout=60)
        if not ok or not isinstance(got.get("put"), str):
            code = got.get("code") if not ok else "failed"
            if code == "unknown_op":
                relay.no_puts(run.runner_id)
                return False, {"error": attach.OLD_DESKTOP, "code": "old_runner"}
            return False, {"error": _PUT_WORDS.get(str(code)) or _clean_words(got.get("error")) or "Your computer couldn't take the file.", "code": code}
        put_id = got["put"][:64]
        size = got.get("chunk_bytes")
        chunk = max(1024, min(PUT_CHUNK_BYTES, size)) if isinstance(size, int) and not isinstance(size, bool) else PUT_CHUNK_BYTES
        sent, seq = 0, 1
        while sent < len(raw):
            piece = raw[sent : sent + chunk]
            ok, got = await _ask(run, "fs.put_chunk", {"put": put_id, "seq": seq, "data": base64.b64encode(piece).decode("ascii")}, timeout=60, durable=False)
            if not ok:
                code = got.get("code")
                if code in ("no_put", "wrong_size"):
                    put_id = None  # the runner has let it go already
                else:
                    await _abort_put(run, put_id)
                    put_id = None
                return False, {"error": _PUT_WORDS.get(str(code)) or _clean_words(got.get("error")) or "Your computer couldn't take the file.", "code": code}
            sent, seq = sent + len(piece), seq + 1
            # How far it has got, for the owner's page. Not stored: a page that opens later sees the step and its end.
            _say(run, "put", att=base.get("att"), src=base.get("src"), sent=sent, size=len(raw))
        ok, got = await _ask(run, "fs.put_end", {"put": put_id}, timeout=120)
        if not ok and got.get("code") not in ("bad_hash", "wrong_size", "no_put", "protected", "not_found"):
            await _abort_put(run, put_id)  # its fate is not known: nothing is left open
        put_id = None
        if not ok:
            code = got.get("code")
            return False, {"error": _PUT_WORDS.get(str(code)) or _clean_words(got.get("error")) or "Your computer couldn't take the file.", "code": code}
        return True, got
    except BaseException:
        if put_id is not None:
            await asyncio.shield(_abort_put(run, put_id))
        raise
    finally:
        gate.release()


async def _budget_gate(run: Run, e: Any) -> None:
    from app.database import SessionLocal

    if run.agent_id is not None:
        return  # a subagent met the budget: the prompt itself pauses and asks, once
    async with SessionLocal() as db:
        gate = (
            await db.execute(select(ProjGate).where(ProjGate.turn_id == run.turn_id, ProjGate.kind == "budget", ProjGate.status == "pending"))
        ).scalars().first()
        if gate is None:
            if e is None:
                from app.billing.budget import project_spent_micros

                project = await db.get(ProjProject, run.project_id)
                payload = {"budget_micros": project.budget_micros if project else 0, "spent_micros": await project_spent_micros(db, run.project_id), "held_micros": 0, "needed_micros": None}
            else:
                payload = {"budget_micros": e.limit, "spent_micros": e.used, "held_micros": e.held, "needed_micros": e.needed}
            gate = ProjGate(user_id=run.user_id, project_id=run.project_id, turn_id=run.turn_id, kind="budget", payload=payload)
            db.add(gate)
            await db.commit()
            await db.refresh(gate)
            made = True
        else:
            made = False
        gid, payload = str(gate.id), dict(gate.payload)
    if made:
        await _step(run, "gate", {"gate_id": gid, "kind": "budget", **payload})


async def _model_call(run: Run, ctx: _Ctx, system: str, messages: list[dict[str, Any]]) -> dict[str, Any]:
    """One reply from the model, with a hold on the budget around it."""
    from app.billing import budget
    from app.models_config.provider import (
        FinishEvent,
        ProviderError,
        ReasoningDelta,
        TextDelta,
        ToolCallDelta,
        UsageEvent,
        _approx_tokens,
        _prompt_chars,
        model_router,
    )

    schema = tools.schemas(run.tool_names)
    wire = memory.for_wire(messages)
    # Words by their length; each picture as the chat counts one (its bytes say nothing about its tokens).
    pictures = sum(1 for m in wire if isinstance(m.get("content"), list) for part in m["content"] if isinstance(part, dict) and part.get("type") == "image_url")
    estimate = _approx_tokens(_prompt_chars(wire, system, schema)) + attach.IMAGE_TOKENS * pictures

    async def _once(hold_id: uuid.UUID | None) -> dict[str, Any]:
        text: list[str] = []
        reasoning: list[str] = []
        calls: dict[int, dict[str, str]] = {}
        finish: str | None = None
        usage: dict[str, Any] = {}
        unsent = ""
        run.live_text = ""
        async for ev in model_router.stream_chat_events(
            provider=ctx.provider,
            model_id=ctx.model_id,
            messages=wire,
            system=system,
            temperature=0.2,
            max_tokens=ctx.out_limit,
            tools=schema or None,
            include_usage=True,
            route_by=route_of(ctx.project),
            reasoning_effort=THINKING,
            source="project",
            bill_to=run.user_id,
            project_id=run.project_id,
            reservation_id=hold_id,
        ):
            if isinstance(ev, TextDelta):
                text.append(ev.text)
                unsent += ev.text
                run.live_text += ev.text
                if len(unsent) >= 60:
                    _say(run, "delta", text=unsent)
                    unsent = ""
            elif isinstance(ev, ReasoningDelta):
                reasoning.append(ev.text)
            elif isinstance(ev, ToolCallDelta):
                slot = calls.setdefault(ev.index, {"id": "", "name": "", "arguments": ""})
                if ev.id:
                    slot["id"] = ev.id
                if ev.name:
                    slot["name"] = ev.name
                if ev.arguments:
                    slot["arguments"] += ev.arguments
            elif isinstance(ev, UsageEvent):
                usage = {"input": ev.prompt_tokens or 0, "output": ev.completion_tokens or 0}
            elif isinstance(ev, FinishEvent):
                finish = ev.reason
        if unsent:
            _say(run, "delta", text=unsent)
        made = []
        for _i, c in sorted(calls.items()):
            if not c["name"]:
                continue
            made.append({"id": c["id"] or f"call_{uuid.uuid4().hex[:12]}", "name": c["name"], "arguments": c["arguments"] or "{}"})
        out: dict[str, Any] = {"text": "".join(text), "calls": made, "finish": finish, "usage": usage}
        if reasoning:
            out["reasoning"] = "".join(reasoning)
        return out

    tries = len(BACKOFF_S) + 1
    for attempt in range(tries):
        try:
            # Held: what this call will probably cost. Refused here, before
            # anything is sent, when the budget has less than that left.
            hold = await spend.reserve(
                user=ctx.user,
                provider=ctx.provider,
                model_id=ctx.model_id,
                input_tokens=estimate,
                out_limit=ctx.out_limit,
                project_id=run.project_id,
                budget_micros=await _budget_now(run),
            )
        except budget.BudgetExceeded as e:
            if e.reason == "unpriced":
                raise _Fail(UNPRICED) from e
            if e.reason == "project_dollars":
                await _budget_gate(run, e)
                raise _Pause("budget", "The project's budget is used up. Raise it to carry on, or stop here.") from e
            raise _Pause("limit", f"{e.message} Press Continue once the limit has reset.") from e
        try:
            reply = await _race(run, _once(hold.id))
            # What it really cost against what was held for it. Running past
            # the hold is allowed (the call is finished and recorded in full);
            # it is written down, and it can only ever be this one call's.
            cost = await spend.call_cost(ctx.provider, ctx.model_id, int(reply["usage"].get("input") or 0), int(reply["usage"].get("output") or 0))
            reply["usage"]["hold_micros"] = hold.amount_micros
            if cost is not None:
                reply["usage"]["cost_micros"] = cost
                if cost > hold.amount_micros:
                    reply["usage"]["over_hold_micros"] = cost - hold.amount_micros
            return reply
        except ProviderError as e:
            code = e.status_code
            if code in (400, 422) and not ctx.limit_known and ctx.out_limit > spend.FALLBACK_OUTPUT_TOKENS and attempt < tries - 1:
                # Its catalog doesn't say how much it may write and it refused
                # our guess: once more with the smaller allowance.
                ctx.out_limit = spend.FALLBACK_OUTPUT_TOKENS
                continue
            if code in (401, 403):
                raise _Fail("The AI service refused the key for this model. An admin needs to check that provider's settings.") from e
            if code == 402:
                # Out of credit, or the key's spending limit: trying again changes nothing, and it is not "busy".
                raise _Fail(NO_CREDIT) from e
            if code in (400, 404, 422):
                raise _Fail("The AI service didn't accept the request for this model. Try another model, or ask an admin to check it.") from e
            if attempt == tries - 1:
                raise _Busy(BUSY_PROVIDER) from e
            pause = min(MAX_RETRY_WAIT_S, max(BACKOFF_S[attempt], float(e.retry_after or 0)))
            await _step(
                run,
                "note",
                {"code": "retry", "text": f"The AI service is busy. Trying again in {int(round(pause))} seconds (try {attempt + 2} of {tries}).", "status": code},
            )
            await _race(run, asyncio.sleep(pause))
        finally:
            run.live_text = ""
            await asyncio.shield(budget.release(hold))
    raise _Busy(BUSY_PROVIDER)


async def _budget_now(run: Run) -> int:
    from app.database import SessionLocal

    async with SessionLocal() as db:
        return int(await db.scalar(select(ProjProject.budget_micros).where(ProjProject.id == run.project_id)) or 0)


def _note_hashes(run: Run, name: str, args: dict[str, Any], ok: bool, data: dict[str, Any]) -> None:
    if not ok:
        return
    if name in ("read_file", "write_file", "edit_file") and isinstance(data.get("hash"), str):
        whole = name != "read_file" or not args.get("start_line")
        if whole:
            run.hashes[str(args.get("path"))] = data["hash"]
    elif name == "read_files":
        for f in data.get("files") or []:
            if isinstance(f, dict) and f.get("ok") and isinstance(f.get("hash"), str):
                run.hashes[str(f.get("path"))] = f["hash"]
    elif name == "run_command":
        run.hashes.clear()  # a command may have changed anything


async def _record_decision(run: Run, text: str, done: dict[str, Any]) -> Any:
    async def _write(db: Any) -> None:
        last = (await db.scalar(select(func.max(ProjDecision.seq)).where(ProjDecision.project_id == run.project_id))) or 0
        if last >= MAX_DECISIONS:
            done.update(ok=False, error="The decisions log is full.", code="full")
            return
        db.add(ProjDecision(user_id=run.user_id, project_id=run.project_id, seq=last + 1, text=" ".join(text.split())[:400]))
        done.update(ok=True, data={"recorded": last + 1})

    return _write


async def _set_work(run: Run, args: dict[str, Any], done: dict[str, Any]) -> Any:
    async def _write(db: Any) -> None:
        rows = (await db.execute(select(ProjWork).where(ProjWork.project_id == run.project_id).order_by(ProjWork.seq))).scalars().all()
        for n in args.get("done") or []:
            for w in rows:
                if w.seq == n and w.done_at is None:
                    w.done_at = _now()
        still = [w for w in rows if w.done_at is None]
        last = rows[-1].seq if rows else 0
        for text in args.get("add") or []:
            if len(still) >= MAX_OPEN_WORK:
                break
            last += 1
            w = ProjWork(user_id=run.user_id, project_id=run.project_id, seq=last, text=" ".join(text.split())[:300])
            db.add(w)
            still.append(w)
        done.update(ok=True, data={"still_to_do": [{"n": w.seq, "text": w.text} for w in still]})

    return _write


async def _announce(run: Run, call: dict[str, Any]) -> str:
    """Write a tool call down, under the id the computer will be asked with. That id."""
    parsed = tools.parse(call["name"], call.get("arguments") or "{}", run.tool_names)
    rid = uuid.uuid4().hex
    shown = tools._clip_deep(parsed.args, 4000)
    await _step(run, "tool", {"call_id": call["id"], "name": call["name"][:60], "args": shown, "op": parsed.tool.op if parsed.tool else None}, rid)
    return rid


def _only_reads(call: dict[str, Any]) -> bool:
    tool = tools.TOOLS.get(call.get("name") or "")
    return tool is not None and tool.op in READ_OPS


async def _do_calls(run: Run, calls: list[dict[str, Any]]) -> None:
    """A model reply's tool calls. Reads that sit next to each other are asked
    of the computer together; a write, a command or a note to the lists runs
    alone, after everything before it has been answered."""
    at = 0
    while at < len(calls):
        batch = [calls[at]]
        if _only_reads(calls[at]):
            while at + len(batch) < len(calls) and len(batch) < PARALLEL_READS and _only_reads(calls[at + len(batch)]):
                batch.append(calls[at + len(batch)])
        at += len(batch)
        if len(batch) == 1:
            await _do_call(run, batch[0])
            continue
        # All written down first, in the model's order; then asked together.
        ids = [await _announce(run, c) for c in batch]
        ended = await asyncio.gather(*(_do_call(run, c, request_id=rid) for c, rid in zip(batch, ids)), return_exceptions=True)
        for kind in (_Stopped, _Pause, _Fail, BaseException):
            for e in ended:
                if isinstance(e, kind):
                    raise e


async def _do_call(run: Run, call: dict[str, Any], *, request_id: str | None = None, replay: bool = False) -> None:
    """One tool call of the model's: written down, done, its answer written down."""
    parsed = tools.parse(call["name"], call.get("arguments") or "{}", run.tool_names)
    tool = parsed.tool
    rid = request_id or await _announce(run, call)
    base: dict[str, Any] = {"call_id": call["id"], "name": call["name"][:60]}
    if parsed.error or tool is None:
        await _step(run, "result", {**base, "ok": False, "error": parsed.error or "Unknown tool.", "code": parsed.code}, rid)
        return
    if tool.name == "run_command":
        base["args"] = {"command": str(parsed.args.get("command", ""))[:300]}
    if tool.name in ("ask_owner", "propose_crew"):
        # The questions (or the proposed team) and the step that says they were asked are one transaction.
        said: dict[str, Any] = {}
        made: list[dict[str, Any]] = []
        if tool.name == "propose_crew":
            from . import propose

            ask = propose.writer(run, parsed.args, said, made)
        else:
            ask = asks.writer(run, parsed.args, said, made)
        asked: dict[str, Any] = dict(base)

        async def _asked(db: Any) -> None:
            await ask(db)
            asked.update(said)

        await _step(run, "result", asked, rid, also=_asked)
        await asks.opened(run, made)
        return
    if tool.name == "read_attachment":
        # The owner's own file, read again by its id: this project's only, and for a subagent only what its job was handed.
        only: set[str] | None = None
        if run.agent_id is not None:
            only = await _handed(run)
        answer = await attach.read_for_tool(run.user_id, run.project_id, parsed.args.get("id"), only=only)
        if answer.get("ok"):
            answer["data"] = tools.shape_result(answer["data"])
        await _step(run, "result", {**base, **answer}, rid)
        return
    if tool.name == "preview_services":
        await _step(run, "result", {**base, **(await _services(run, str(parsed.args.get("dir") or "")))}, rid)
        return
    if tool.op is None and tool.name not in ("record_decision", "set_open_work"):
        # The crew's own tools (start_jobs, wait, ...): done on the server by ``crew.py``.
        from . import crew

        try:
            answer = await crew.do_tool(run, tool.name, parsed.args)
        except _Stopped:
            await _step(run, "result", {**base, "ok": False, "error": "Stopped by the owner.", "code": "cancelled"}, rid)
            raise
        await _step(run, "result", {**base, **answer}, rid)
        return
    if tool.op is None:
        done: dict[str, Any] = {}
        write = await (_record_decision(run, parsed.args["text"], done) if tool.name == "record_decision" else _set_work(run, parsed.args, done))
        # The list's row and the step that says so are one transaction: never one without the other.
        payload: dict[str, Any] = dict(base)

        async def _both(db: Any) -> None:
            await write(db)
            payload.update(done)

        await _step(run, "result", payload, rid, also=_both)
        return

    if tool.changes and run.agent_id is None:
        # With no crew: while a decision stops the work, nothing is changed, whatever is asked for.
        # An orchestrator changes nothing itself; the one thing it starts (a preview) waits for a decision that blocks everything.
        waiting = await asks.open_for(run.project_id)
        held = asks.lone_held(waiting) if run.role is None else next((a for a in waiting if a.blocks_all), None)
        if held is not None:
            why = f"Not done: the owner has not answered decision {held.seq} ({held.title!r}) yet, and nothing may be changed until then. The work waits here; the answer is given to you as a message."
            await _step(run, "result", {**base, "ok": False, "error": why, "code": "blocked"}, rid)
            return
    args = tool.op_args(parsed.args)
    preview_made: dict[str, Any] | None = None
    if tool.name in preview.TOOL_NAMES:
        # The preview's address is made here and goes to the computer only, never to the model.
        args, preview_made = preview.before_tool(run, tool.name, args)
    if tool.name in ("write_file", "edit_file"):
        seen = run.hashes.get(str(parsed.args.get("path")))
        if seen:
            args["if_hash"] = seen
    stream = tool.name == "run_command"
    timeout = float(args.get("timeout_s", 0)) + 30.0 if stream else tool.timeout_s
    try:
        ok, data = await _ask(run, tool.op, args, request_id=rid, timeout=timeout, stream=stream, replay_only=replay and stream, again=replay)
    except _Stopped:
        why = "The work was paused before this finished. Whether it was done is not known: check before going on." if run.halting or run.handing else "Stopped by the owner."
        await _step(run, "result", {**base, "ok": False, "error": why, "code": "cancelled"}, rid)
        raise
    if not ok and replay and data.get("code") == "unknown":
        data = {
            "error": "This command was running when the work was interrupted. Whether it finished is not known. Check the state of things before going on.",
            "code": "interrupted",
        }
    if tool.name in preview.TOOL_NAMES:
        ok, data = preview.after_tool(run, tool.name, preview_made, ok, data, replay=replay)
    _note_hashes(run, tool.name, parsed.args, ok, data)
    if ok and tool.name == "run_command" and not run.docker:
        # docker isn't there because this is not a Docker project: said plainly, and only the owner can switch it.
        hint = tools.docker_hint(str(parsed.args.get("command") or ""), data, can_ask=run.agent_id is None)
        if hint:
            data = {**data, "note": hint}
    if ok and tool.name == "run_command":
        hang = tools.hang_hint(data, parsed.args.get("timeout_s"))
        if hang:
            data = {**data, "note": hang}
    await _step(run, "result", {**base, "ok": True, "data": data} if ok else {**base, "ok": False, **data}, rid)


async def _services(run: Run, folder: str) -> dict[str, Any]:
    """``preview_services``: the compose services of the project's own sandbox
    (``preview.services``: about the folder's sandbox only, never kept by the
    runner, starts nothing). A step's ``{"ok", "data"}`` or ``{"ok": False, ...}``."""
    from .router import _SERVICE_DIR, clean_services

    if not run.docker:
        return {"ok": True, "data": {"docker": False, "compose": False, "services": [], "note": "This project is not a Docker project, so it has no services to list. Only the owner can make it one (in the project's settings)."}}
    if run.copy_id is not None:
        return {"ok": False, "error": "Services can only be listed for the project's own sandbox, not for a copy's. Use docker compose ps in a command to see what is running in your copy.", "code": "no_sandbox"}
    if not _SERVICE_DIR.match(folder) or any(part in ("..", ".") or part.startswith("-") for part in folder.split("/") if part) or folder.startswith("/"):
        return {"ok": False, "error": "That isn't a folder inside the project.", "code": "outside"}
    ok, got = await _ask(run, "preview.services", {"dir": folder} if folder else {}, timeout=40, sandbox=False, durable=False)
    if not ok:
        if got.get("code") == "unknown_op":
            return {"ok": False, "error": "Promptly Desktop on the owner's computer is too old to list services. Use docker compose ps in a command instead.", "code": "unknown_op"}
        return {"ok": False, "error": _clean_words(got.get("error")) or "The computer couldn't list the services.", "code": got.get("code")}
    return {"ok": True, "data": clean_services(got)}


async def _handed(run: Run) -> set[str]:
    """The attachment ids a subagent was handed: with its job's brief, or with a note since."""
    from app.database import SessionLocal

    from .models import ProjJob

    ids = {str(a.get("id")) for s in run.steps if s["kind"] == "steer" for a in (s["payload"].get("attachments") or []) if isinstance(a, dict)}
    if run.job_id is not None:
        async with SessionLocal() as db:
            job = await db.get(ProjJob, run.job_id)
            ids |= {str(a.get("id")) for a in ((job.attachments if job is not None else None) or []) if isinstance(a, dict)}
    return ids


async def _run_check(run: Run, commands: list[str], attempt: int) -> dict[str, Any]:
    """One round of the project's checks: each command in order, stopping at
    the first that doesn't pass. The round passed only if every one did."""
    parts: list[dict[str, Any]] = []
    for i, command in enumerate(commands):
        rid = uuid.uuid4().hex
        where = {"command": command, "attempt": attempt, "index": i + 1, "of": len(commands)}
        await _step(run, "check", where, rid)
        ok, data = await _ask(run, "check.run", {"command": command, "timeout_s": CHECK_TIMEOUT_S, "tail_chars": CHECK_TAIL_CHARS}, request_id=rid, timeout=CHECK_TIMEOUT_S + 30, stream=True)
        code = data.get("exit") if ok else None
        part = {
            **where,
            "exit": code if isinstance(code, int) else None,
            "passed": bool(ok and code == 0 and not data.get("timed_out")),
            "timed_out": bool(ok and data.get("timed_out")),
            "tail": tools.clip(data.get("tail") if ok else data.get("error"), CHECK_TAIL_CHARS),
            "tree": data.get("tree") if ok and isinstance(data.get("tree"), str) else None,
        }
        if ok and data.get("masked"):
            part["masked"] = data["masked"]
        await _step(run, "check_part", part, rid)
        parts.append(part)
        if not part["passed"]:
            break
    last = parts[-1]
    listed = [
        {"command": p["command"], "ran": True, "passed": p["passed"], "exit": p["exit"], "timed_out": p["timed_out"], "tree": p["tree"], "tail": tools.clip(p["tail"], CHECK_PART_TAIL_CHARS)}
        for p in parts
    ] + [{"command": c, "ran": False} for c in commands[len(parts) :]]
    return {
        # The one that decided it: the first that didn't pass, or the last of them all.
        "command": last["command"],
        "commands": commands,
        "attempt": attempt,
        "exit": last["exit"],
        "passed": len(parts) == len(commands) and all(p["passed"] for p in parts),
        "timed_out": last["timed_out"],
        "tail": last["tail"],
        "tree": last["tree"],
        "parts": listed,
    }


async def _drive(run: Run, *, resume: bool, why: str) -> None:
    ctx = await _load(run)
    from . import crew

    # With a crew the prompt's own agent is the orchestrator: it looks and delegates.
    with_crew = await crew.adopt(run, ctx)
    await _set_turn(run, status="running", pause_reason=None)
    if resume:
        said = {
            "restart": "The server restarted while this was being worked on. Carrying on from the last finished step.",
            "computer": "Your computer is connected again. Carrying on.",
            "budget": "The budget was raised. Carrying on.",
            "message": "You sent a message. Carrying on.",
            "decision": "You answered. Carrying on.",
        }.get(why, "Carrying on.")
        await _step(run, "note", {"code": f"resumed_{why or 'owner'}", "text": said})

    await _ensure_sandbox(run)

    if not ctx.turn.checkpoint:
        ok, got = await _ask(run, "cp.take", {"label": f"Before prompt {ctx.turn.seq}"}, timeout=180, sandbox=False)
        if not ok or not isinstance(got.get("id"), str):
            raise _Fail("Your computer couldn't save the folder as it is now, so nothing was started: without that, the work couldn't be undone.")
        ctx.turn.checkpoint = got["id"][:64]
        await _set_turn(run, checkpoint=ctx.turn.checkpoint)
        await _step(run, "checkpoint", {"id": ctx.turn.checkpoint, "tree": got.get("tree"), "label": "before", "spent_before_micros": await _spent(run.project_id)})

    await _answer_unanswered(run)
    await _put_files(run, ctx)

    if with_crew:
        # Agents that were working when the prompt last stopped going (a
        # restart, a pause, the budget) carry on from their own step logs.
        await crew.carry_on(run)

    steps_this_go = 0
    while True:
        what = _next(run)
        if what == "end":
            return  # the last word on the check was already written down
        if what == "model":
            if run.stop.is_set():
                raise _Stopped()
            if with_crew:
                crew.raise_if_paused(run)
            elif not _waiting(run):
                # With no crew: a decision that stops the work pauses it here, before anything is spent.
                open_now = await asks.open_for(run.project_id)
                if asks.lone_held(open_now) is not None:
                    raise _Pause("decision", asks.waiting_words(open_now))
            # No fixed number of steps. It stops for going in circles, or at
            # the runaway guard. (Not when the owner has just said something:
            # that is new, and the agent reads it first.)
            if not _waiting(run):
                found = stuck.look(run.steps, model=str(ctx.model_id))
                if found is not None:
                    raise _Pause(found.reason, found.text, found.why)
                if steps_this_go >= stuck.RUNAWAY_MODEL_CALLS:
                    raise _Pause("ceiling", stuck.RUNAWAY)
            system = await _pinned(run, ctx)
            # What the owner typed since the last call goes in now: before a
            # model call, never in the middle of a tool call. A file sent with it
            # to be put in the project is written first.
            await _put_files(run, ctx)
            fresh = _waiting(run)
            if fresh:
                await _step(run, "steer_read", {"ids": fresh})
            msgs = memory.compact(
                memory.history(ctx.prior, ctx.turn.prompt, run.steps, await _extras(run, ctx)),
                memory.history_budget_chars(ctx.context_tokens, len(system), ctx.out_limit),
            )
            reply = await _model_call(run, ctx, system, msgs)
            steps_this_go += 1
            await _step(run, "model", reply)
            await _say_spend(run)
            await _do_calls(run, reply["calls"])
            # No tool call, and not an ending either (cut off, empty, or a tool call written as text): say so and ask again.
            said = stuck.nudge(reply, list(tools.TOOLS), did_anything=any(s["kind"] == "result" for s in run.steps))
            if said is not None:
                await _step(run, "note", said)
            continue
        # The model has said it is finished.
        if run.role == "orchestrator":
            # Not while its jobs are still going: wait for them, and tell it how they ended.
            from . import crew

            if await crew.settle(run):
                continue
        if run.agent_id is None:
            # Nothing is closed over a question the owner has not answered: the prompt waits, and spends nothing.
            open_now = await asks.open_for(run.project_id)
            if open_now:
                raise _Pause("decision", asks.waiting_words(open_now))
        # Now the engine checks.
        command = checks.of_turn(ctx.turn.check_command)
        if not command:
            return
        if await _checked(run, command) is None:
            continue
        return


async def _checked(run: Run, command: list[str]) -> dict[str, Any] | None:
    """The check, run by the engine: once, once more straight away if it
    failed (a flaky check shouldn't cost a fix round), and then handed back
    to the agent to fix, at most ``MAX_FIX_ROUNDS`` times. The last word on
    it, or None when it went back to the agent."""
    result = await _run_check(run, command, 1)
    if not result["passed"]:
        await _step(run, "check_result", result, None)
        again = await _run_check(run, command, 2)
        rounds = sum(1 for s in run.steps if s["kind"] == "check_result" and s["payload"].get("to_model"))
        if not again["passed"] and rounds < MAX_FIX_ROUNDS:
            again["to_model"] = True
            await _step(run, "check_result", again, None)
            return None
        result = again
    await _step(run, "check_result", result, None)
    return result


async def _answer_unanswered(run: Run) -> None:
    """A tool call written down but never answered (the server stopped, or
    the computer went away): asked again under the same id, so it is done once."""
    answered = {s["payload"].get("call_id") for s in run.steps if s["kind"] == "result"}
    waiting = {s["payload"].get("call_id"): s["request_id"] for s in run.steps if s["kind"] == "tool"}
    for s in list(run.steps):
        if s["kind"] != "model":
            continue
        for call in s["payload"].get("calls") or []:
            if call["id"] not in answered:
                await _do_call(run, call, request_id=waiting.get(call["id"]), replay=True)


def _next(run: Run) -> str:
    """What the run does now, from what is stored: ``model`` (the agent's
    move), ``check`` (it has said it is finished) or ``end``."""
    if _waiting(run):
        return "model"  # the owner said something more: the agent reads it before anything else
    for s in reversed(run.steps):
        kind, p = s["kind"], s["payload"]
        if kind == "note" and p.get("to_model"):
            return "model"  # it was told its reply did nothing
        if kind == "model":
            return "model" if p.get("calls") else "check"
        if kind == "check_result":
            if p.get("to_model"):
                return "model"  # a failed check was handed back
            # A first failed run with no re-run yet is checked again.
            return "end" if p.get("passed") or p.get("attempt") == 2 else "check"
    return "model"


async def _finish(run: Run, status: str, error: str | None, failure: _Fail | None = None) -> None:
    """Close the prompt: the closing checkpoint, what changed, and the summary
    code builds from the steps. ``failure``: what stopped it, when something did."""
    from app.database import SessionLocal

    async with SessionLocal() as db:
        turn = await db.get(ProjTurn, run.turn_id)
        if turn is None:
            return
        checkpoint, command, model = turn.checkpoint, turn.check_command, turn.model_id
    files: list[dict[str, Any]] | None = None
    tree = after = None
    run.stop = asyncio.Event()  # the closing questions are short and always asked
    if checkpoint and run.runner_id is not None:
        try:
            ok, got = await _ask(run, "cp.take", {"label": "After the work"}, timeout=120, sandbox=False)
            if ok and isinstance(got.get("id"), str):
                after, tree = got["id"][:64], got.get("tree")
                ok, diff = await _ask(run, "cp.diff", {"from": checkpoint, "to": after, "max_files": 500}, timeout=120, sandbox=False)
                if ok and isinstance(diff.get("files"), list):
                    files = [
                        {"path": str(f.get("path"))[:400], "change": f.get("change") if f.get("change") in ("added", "modified", "deleted") else "modified", "added": f.get("added"), "removed": f.get("removed")}
                        for f in diff["files"][:500]
                        if isinstance(f, dict)
                    ]
        except (_Pause, _Stopped, _Fail):
            pass  # the computer went away: the summary says what changed isn't known
    before = next((s["payload"].get("spent_before_micros") for s in run.steps if s["kind"] == "checkpoint"), None)
    cost = (await _spent(run.project_id)) - before if isinstance(before, int) else None
    from . import crew

    # With a crew: each job's record, written by code, and what each model used.
    jobs = await crew.close(run, status)
    summary = evidence.summarise(
        jobs=jobs,
        by_model=await crew.by_model(run.turn_id) if jobs is not None else None,
        status=status,
        check_command=command,
        steps=run.steps,
        files=files,
        final_tree=tree if isinstance(tree, str) else None,
        checkpoint_after=after,
        cost_micros=cost,
        model=model,
        error=error,
        error_detail=failure.detail if failure is not None else None,
        error_code=failure.code if failure is not None else None,
        # No "before" was ever saved, so no step of this prompt touched the folder:
        # nothing changed, and the page says so instead of "what changed isn't known".
        not_started=None if checkpoint else ("sandbox" if failure is not None and failure.sandbox else "work"),
    )
    if status == "stopped":
        await asks.cancel_for_turn(run)
    await _step(run, "end", {"status": status, "state": summary["state"]})
    await _set_turn(run, status=status, pause_reason=None, summary=summary, finished_at=_now())
    await _say_spend(run)
    await _close(run, status)


async def _close(run: Run, status: str) -> None:
    """The run is over. A message the owner sent that no model call got to
    read: after a run that finished, it is asked as the next prompt; after
    Stop, it is marked as not read. (After a failure it waits: Continue
    picks it up.) From here on a new message is not this run's."""
    from app.database import SessionLocal

    async with run.lock:
        left = _waiting(run)
        try:
            inform = [m["id"] for m in memory.steers(run.steps) if m["id"] in left and m.get("from") in memory.INFORM_ONLY]
            if inform:
                # The owner's word to one agent, of which the orchestrator was to be told: the agent had it; nothing is asked anew.
                left = [i for i in left if i not in inform]
                await _step_locked(run, "steer_end", {"ids": inform, "outcome": "not_read"})
            if left and status == "done":
                text = "\n\n".join(m["text"] for m in memory.steers(run.steps) if m["id"] in left)
                files = [a for s in run.steps if s["kind"] == "steer" and s["payload"].get("id") in left for a in (s["payload"].get("attachments") or [])]
                made: tuple[ProjTurn, ProjThread] | None = None
                async with SessionLocal() as db:
                    thread = await db.get(ProjThread, run.thread_id)
                    project = await db.get(ProjProject, run.project_id)
                    if thread is not None and project is not None:
                        turn = await new_turn_row(db, project, thread, text, attachments=files[: attach.MAX_PER_MESSAGE])
                        if turn is not None:
                            await db.commit()
                            await db.refresh(turn)
                            await db.refresh(thread)
                            db.expunge_all()
                            made = (turn, thread)
                if made is None:
                    await _step_locked(run, "steer_end", {"ids": left, "outcome": "not_read"})
                else:
                    await _step_locked(run, "steer_end", {"ids": left, "outcome": "new_prompt", "turn": str(made[0].id)})
                    events.publish(run.user_id, {"type": "proj", "project": str(run.project_id), "thread": str(run.thread_id), "turn": str(made[0].id), "ev": "turn", "state": turn_out(made[0])})
                    start(*made)
            elif left and status == "stopped":
                await _step_locked(run, "steer_end", {"ids": left, "outcome": "not_read"})
        finally:
            run.closed = True


# ------------------------------------------------------------------ a message while it works

MAX_TURNS_PER_THREAD = 500
# Messages one prompt will take while it runs.
MAX_STEERS_PER_TURN = 100
MAX_STEER_CHARS = 20_000


def _waiting(run: Run) -> list[str]:
    """Ids of the owner's messages no model call has been given yet."""
    return [m["id"] for m in memory.steers(run.steps) if m["state"] == "waiting"]


async def new_turn_row(db: Any, project: ProjProject, thread: ProjThread, prompt: str, check: str | None = None, *, attachments: list[dict[str, Any]] | None = None) -> ProjTurn | None:
    """A new prompt in ``thread``, added to ``db`` (the caller commits).
    ``check`` None: the project's own check. None back: the conversation is full."""
    last = await db.scalar(select(func.max(ProjTurn.seq)).where(ProjTurn.thread_id == thread.id)) or 0
    if last >= MAX_TURNS_PER_THREAD:
        return None
    wanted = checks.of_project(project.settings) if check is None else checks.clean(check)
    turn = ProjTurn(
        thread_id=thread.id,
        seq=last + 1,
        prompt=prompt,
        status="running",
        provider_id=project.orchestrator_provider_id,
        model_id=project.orchestrator_model_id,
        check_command="\n".join(wanted) or None,
        attachments=list(attachments or []),
    )
    db.add(turn)
    if not thread.title:
        thread.title = " ".join(prompt.split())[:80]
    return turn


class TooMany(Exception):
    """This prompt has been sent as many messages as it will take."""


async def resume_waiting(turn_id: uuid.UUID) -> bool:
    """A decision this prompt was waiting on was answered (the answer is
    stored as a message already): if it is paused for that, carry it on.
    False: it is going (and reads the answer before its next model call),
    it isn't waiting, or its computer is away (then it carries on when the
    computer is back)."""
    from app.database import SessionLocal

    run = _runs.get(turn_id)
    if run is not None:
        if not run.closed:
            return False
        if run.task is not None:
            try:
                await asyncio.wait_for(asyncio.shield(run.task), timeout=30)
            except Exception:  # noqa: BLE001 - however it ended, look at how things stand now
                pass
    async with SessionLocal() as db:
        turn = await db.get(ProjTurn, turn_id)
        thread = await db.get(ProjThread, turn.thread_id) if turn is not None else None
        project = await db.get(ProjProject, thread.project_id) if thread is not None else None
        if turn is None or thread is None or project is None or turn.id in _runs:
            return False
        if turn.status != "paused" or turn.pause_reason != "decision" or turn.rewind_id is not None:
            return False
        away = project.runner_id is None or not relay.online(project.runner_id)
        if away:
            turn.pause_reason = "computer"
        else:
            turn.status, turn.finished_at = "running", None
        await db.commit()
        await db.refresh(turn)
        await db.refresh(thread)
        out = turn_out(turn)
        db.expunge_all()
    events.publish(thread.user_id, {"type": "proj", "project": str(thread.project_id), "thread": str(thread.id), "turn": str(turn.id), "ev": "turn", "state": out})
    if away:
        return False
    return start(turn, thread, resume=True, why="decision")


async def add_message(turn_id: uuid.UUID, user_id: uuid.UUID, text: str, *, extra: dict[str, Any] | None = None) -> dict[str, Any] | None:
    """The owner typed something while this prompt is unfinished. It is
    stored at once (and shown), and the agent is given it before its next
    model call. ``None``: the prompt has ended, so this is not its to take
    (the caller asks it as a new prompt)."""
    from app.database import SessionLocal

    payload = {**(extra or {}), "id": uuid.uuid4().hex[:16], "text": text[:MAX_STEER_CHARS]}
    for _ in range(4):
        run = _runs.get(turn_id)
        if run is not None:
            await run.ready.wait()
            async with run.lock:
                if not run.closed:
                    if sum(1 for s in run.steps if s["kind"] == "steer") >= MAX_STEERS_PER_TURN:
                        raise TooMany()
                    out = await _step_locked(run, "steer", payload)
                    from . import crew

                    crew.poke(turn_id)
                    return out
        # Nothing is running for it (paused, cut off by a restart, or just ended).
        async with SessionLocal() as db:
            turn = await db.get(ProjTurn, turn_id)
            thread = await db.get(ProjThread, turn.thread_id) if turn is not None else None
            if turn is None or thread is None or thread.user_id != user_id or turn.status not in UNFINISHED or turn.rewind_id is not None:
                return None
            other = _runs.get(turn_id)
            if other is not None and not other.closed:
                continue  # it started again meanwhile: go through the run
            have = await db.scalar(select(func.count()).select_from(ProjStep).where(ProjStep.turn_id == turn_id, ProjStep.agent_id.is_(None), ProjStep.kind == "steer")) or 0
            if have >= MAX_STEERS_PER_TURN:
                raise TooMany()
            seq = (await db.scalar(select(func.max(ProjStep.seq)).where(ProjStep.turn_id == turn_id, ProjStep.agent_id.is_(None)))) or 0
            row = ProjStep(turn_id=turn_id, seq=seq + 1, kind="steer", payload=payload)
            db.add(row)
            try:
                await db.commit()
            except IntegrityError:
                await db.rollback()
                continue  # another step took that number: once more
            await db.refresh(row)
            out = step_out(row)
            project_id, thread_id = thread.project_id, thread.id
        events.publish(user_id, {"type": "proj", "project": str(project_id), "thread": str(thread_id), "turn": str(turn_id), "ev": "step", "step": out})
        return out
    return None


__all__ = [
    "MAX_TURNS_PER_THREAD",
    "TooMany",
    "UNFINISHED",
    "add_message",
    "forget_project",
    "new_turn_row",
    "shutdown",
    "wake",
    "live",
    "recover_interrupted",
    "resume_waiting",
    "runner_back",
    "running",
    "sees_images",
    "start",
    "step_out",
    "stop",
    "stop_project",
    "turn_out",
    "wait",
]
