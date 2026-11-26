"""Working in a project: prompts, the live stream of what the agent does,
Stop, the budget question, what changed, and rewind (``/api/projects``).

Same rules as ``router.py``: every route carries the one Projects dependency
and every prompt, thread and project is looked up **by owner** (404 for
anyone else, another admin included). Nothing here is reachable from an
admin route. Prompts, steps and output are never logged.

The stream (``GET /threads/{id}/events``) first says how things stand, then
replays every stored step after ``?after=`` from the database, then follows
live. A page that reconnects therefore misses nothing, and a step that was
dropped on the way (a slow page) is noticed by its number and read back.
"""
from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import AsyncGenerator
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.database import get_db

from . import asks, attach, checks, engine, events, memory, relay, scrub
from .access import NOT_FOUND, require_projects_user
from .models import ProjAsk, ProjDecision, ProjGate, ProjProject, ProjRewind, ProjRunner, ProjStep, ProjThread, ProjTurn, ProjWork
from .router import MAX_BUDGET_MICROS, ModelChoice, _check_model, _spent, _uuid, my_project

router = APIRouter(dependencies=[Depends(require_projects_user)])

PING_SECONDS = 20.0
MAX_PROMPT_CHARS = 20_000
MAX_CHECK_CHARS = 2_000
AWAY = "Your computer isn't connected right now. Open Promptly Desktop on it and try again."
# What a rewind does not put back. Shown wherever a rewind is offered.
REWIND_LIMITS = [
    "Anything that was pushed, published or sent somewhere else.",
    "Databases and anything else outside the project folder.",
    "Files the project ignores that a command changed (installed packages, build output).",
    "Changes you made yourself in the folder after that point are taken back too.",
]


async def my_thread(db: AsyncSession, user: User, thread_id: str) -> ProjThread:
    row = await db.get(ProjThread, _uuid(thread_id))
    if row is None or row.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    return row


async def my_turn(db: AsyncSession, user: User, turn_id: str) -> tuple[ProjTurn, ProjThread]:
    turn = await db.get(ProjTurn, _uuid(turn_id))
    thread = await db.get(ProjThread, turn.thread_id) if turn is not None else None
    if turn is None or thread is None or thread.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    return turn, thread


async def _unfinished(db: AsyncSession, project_id: uuid.UUID) -> ProjTurn | None:
    return (
        await db.execute(
            select(ProjTurn)
            .join(ProjThread, ProjThread.id == ProjTurn.thread_id)
            .where(ProjThread.project_id == project_id, ProjTurn.status.in_(engine.UNFINISHED), ProjTurn.rewind_id.is_(None))
            .limit(1)
        )
    ).scalars().first()


async def _ask(project: ProjProject, user: User, op: str, args: dict[str, Any], *, timeout: float = 30.0) -> dict[str, Any]:
    """One question to the project's computer, for a page (not for a run)."""
    if project.runner_id is None or not relay.online(project.runner_id):
        raise HTTPException(status.HTTP_409_CONFLICT, AWAY)
    try:
        if op in engine.NOT_WHILE_PUTTING:
            # Never while a file is being put in the folder in pieces: its half-written file would be saved with the rest.
            async with engine.put_gate(project.id):
                got = await relay.request(project.runner_id, user.id, op, args, folder=project.folder_id, timeout=timeout)
        else:
            got = await relay.request(project.runner_id, user.id, op, args, folder=project.folder_id, timeout=timeout)
    except relay.RunnerSaidNo as e:
        if e.code in ("paused", "halted"):
            raise HTTPException(status.HTTP_409_CONFLICT, relay.PAUSED_ON_PC if e.code == "paused" else relay.HALTED_ON_PC) from e
        raise HTTPException(status.HTTP_404_NOT_FOUND if e.code in ("not_found", "outside", "no_checkpoint") else status.HTTP_409_CONFLICT, e.error) from e
    except (relay.RunnerOffline, relay.RunnerTimeout) as e:
        raise HTTPException(status.HTTP_409_CONFLICT, AWAY) from e
    except relay.NotYours as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND) from e
    # What looks like a secret is hidden here too: nothing of the kind goes from the computer to a page.
    got, hidden = scrub.answer(op, got)
    out = got if isinstance(got, dict) else {}
    if hidden:
        out["masked"] = hidden
    return out


# ------------------------------------------------------------------ the owner's view of the folder


@router.get("/{project_id}/tree")
async def project_tree(
    project_id: str,
    path: str = Query(default="", max_length=400),
    depth: int = Query(default=2, ge=1, le=6),
    user: User = Depends(require_projects_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """The folder's files, asked of the computer now. Read-only."""
    project = await my_project(db, user, project_id)
    # Nothing of the database is held while the computer is asked.
    await db.close()
    got = await _ask(project, user, "view.tree", {"path": path, "depth": depth, "max_entries": 2000})
    entries = [
        {"path": str(e.get("path"))[:400], "dir": e.get("dir") is True, "size": e.get("size") if isinstance(e.get("size"), int) else None}
        for e in (got.get("entries") if isinstance(got.get("entries"), list) else [])[:2000]
        if isinstance(e, dict)
    ]
    return {"path": path, "entries": entries, "truncated": got.get("truncated") is True}


@router.get("/{project_id}/file")
async def project_file(
    project_id: str, path: str = Query(min_length=1, max_length=400), user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """One file's text, asked of the computer now. Read-only, cut to size there."""
    project = await my_project(db, user, project_id)
    await db.close()
    got = await _ask(project, user, "view.file", {"path": path, "max_chars": 200_000})
    return {"path": path, "text": str(got.get("text") or "")[:200_000], "lines": got.get("lines"), "truncated": got.get("truncated") is True, "masked": int(got.get("masked") or 0)}


@router.get("/{project_id}/check-suggestions")
async def check_suggestions(project_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Check commands this folder looks set up for, for a project that has
    none: found by code in a few well-known files at the top of the folder
    (``checks.suggest``), never by a model. Nothing is set by asking: the
    owner picks one and it is saved as the project's check."""
    project = await my_project(db, user, project_id)
    if checks.of_project(project.settings) or (project.settings or {}).get("no_check_suggestions"):
        return {"suggestions": []}
    await db.close()
    got = await _ask(project, user, "view.tree", {"path": "", "depth": 1, "max_entries": 2000})
    names = {
        str(e.get("path")) + ("/" if e.get("dir") is True else "")
        for e in (got.get("entries") if isinstance(got.get("entries"), list) else [])[:2000]
        if isinstance(e, dict) and "/" not in str(e.get("path"))
    }
    texts: dict[str, str] = {}
    for name in checks.READ:
        if name in names:
            try:
                texts[name] = str((await _ask(project, user, "view.file", {"path": name, "max_chars": checks.READ_CHARS})).get("text") or "")
            except HTTPException:
                continue  # unreadable: as if it weren't there
    return {"suggestions": checks.suggest(names, texts)}


# ------------------------------------------------------------------ memory: decisions and what is still to do


@router.get("/{project_id}/memory")
async def project_memory(project_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    project = await my_project(db, user, project_id)
    decisions = (await db.execute(select(ProjDecision).where(ProjDecision.project_id == project.id).order_by(ProjDecision.seq.desc()).limit(500))).scalars().all()
    work = (await db.execute(select(ProjWork).where(ProjWork.project_id == project.id).order_by(ProjWork.seq).limit(500))).scalars().all()
    return {
        "rules_file": "PROMPTLY.md",
        "decisions": [{"id": str(d.id), "n": d.seq, "text": d.text, "struck": d.struck_at is not None, "at": d.created_at.isoformat()} for d in decisions],
        "work": [{"id": str(w.id), "n": w.seq, "text": w.text, "done": w.done_at is not None} for w in work],
    }


class Strike(BaseModel):
    struck: bool


@router.patch("/{project_id}/decisions/{decision_id}")
async def strike_decision(
    project_id: str, decision_id: str, body: Strike, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """Strike a decision (the agent is no longer shown it), or put it back."""
    project = await my_project(db, user, project_id)
    row = await db.get(ProjDecision, _uuid(decision_id))
    if row is None or row.project_id != project.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    row.struck_at = datetime.now(timezone.utc) if body.struck else None
    await db.commit()
    return {"id": str(row.id), "n": row.seq, "text": row.text, "struck": body.struck}


# ------------------------------------------------------------------ prompts


class Attached(BaseModel):
    id: uuid.UUID
    # "Put this in the project": where in the folder (the page shows it and the owner confirms it). None: not put.
    put_path: str | None = Field(default=None, max_length=400)
    # A picture for a model that can't see: "send it anyway", or "let a crew member that sees look at it".
    unseen_ok: bool = False
    hand: bool = False


def _wanted(items: list[Attached]) -> list[dict[str, Any]]:
    return [{"id": str(a.id), "put_path": a.put_path, "unseen_ok": a.unseen_ok, "hand": a.hand} for a in items]


async def _sees(db: AsyncSession, provider_id: uuid.UUID | None, model_id: str | None) -> bool:
    from app.models_config.models import ModelProvider

    provider = await db.get(ModelProvider, provider_id) if provider_id is not None else None
    return engine.sees_images(provider, model_id)


class NewTurn(BaseModel):
    prompt: str = Field(min_length=1, max_length=MAX_PROMPT_CHARS)
    attachments: list[Attached] = Field(default_factory=list, max_length=attach.MAX_PER_MESSAGE)
    model: ModelChoice | None = None
    # Absent: the project's own check command. An empty string: no check for this prompt.
    check_command: str | None = Field(default=None, max_length=MAX_CHECK_CHARS)


@router.post("/threads/{thread_id}/turns", status_code=status.HTTP_202_ACCEPTED)
async def new_turn(thread_id: str, body: NewTurn, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Ask for something. The work starts at once and carries on by itself;
    watch it on the thread's stream.

    While this conversation is still working on the last prompt, what is
    sent here is not a new prompt: it is a message to the agent (``steered``
    is true in the answer). It is kept and shown at once, and the agent is
    given it before its next model call. It takes no new saved point: rewind
    stays one per prompt. If the work ends before the agent reads it, it is
    asked as the next prompt."""
    thread = await my_thread(db, user, thread_id)
    project = await db.get(ProjProject, thread.project_id)
    if project is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    prompt = body.prompt.strip()
    if not prompt:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Say what you want done.")
    # One thing at a time per project: there is one folder.
    for _ in range(3):
        busy = await _unfinished(db, project.id)
        if busy is None:
            break
        if busy.thread_id != thread.id:
            raise HTTPException(status.HTTP_409_CONFLICT, "This project is working on something in another conversation. Let it finish, or stop it first.")
        try:
            files = await attach.take(db, user_id=user.id, project_id=project.id, wanted=_wanted(body.attachments), sees_images=await _sees(db, busy.provider_id, busy.model_id), binary_puts=relay.puts(project.runner_id)) if body.attachments else []
        except attach.Refused as e:
            raise HTTPException(e.status, NOT_FOUND if e.status == 404 else e.text) from e
        try:
            step = await engine.add_message(busy.id, user.id, prompt, extra={"attachments": files} if files else None)
        except engine.TooMany as e:
            raise HTTPException(status.HTTP_409_CONFLICT, "That is a lot of messages for one piece of work. Let it finish, or stop it and ask again.") from e
        if step is not None:
            await db.refresh(busy)
            # Paused for going in circles: being told what to try is the owner's "carry on".
            # Waiting on a decision: a message is read too (the decisions stay open until they are answered).
            if busy.status == "paused" and busy.pause_reason in ("stuck", "ceiling", "decision") and relay.online(project.runner_id) and not engine.running(busy.id):
                _adopt_model(busy, project)
                busy.status, busy.finished_at = "running", None
                await db.commit()
                await db.refresh(busy)
                engine.start(busy, thread, resume=True, why="message")
            return {"steered": True, "turn": engine.turn_out(busy), "step": step}
        # It ended while this was on its way: ask it as a new prompt.
        db.expire_all()
        project = await db.get(ProjProject, thread.project_id)
        thread = await my_thread(db, user, thread_id)
    else:
        raise HTTPException(status.HTTP_409_CONFLICT, "This project is still working on the last thing you asked. Try again in a moment.")
    if project.runner_id is None:
        raise HTTPException(status.HTTP_409_CONFLICT, engine.NO_COMPUTER)
    if not relay.online(project.runner_id):
        raise HTTPException(status.HTTP_409_CONFLICT, AWAY)
    if body.model is not None:
        await _check_model(db, user, body.model)
        project.orchestrator_provider_id, project.orchestrator_model_id = body.model.provider_id, body.model.model_id
    if project.orchestrator_provider_id is None or not project.orchestrator_model_id:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Choose a model for this project first.")
    if project.orchestrator_model_id.startswith("custom:"):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Custom models can't work in a project yet. Choose a plain model.")
    try:
        files = (
            await attach.take(db, user_id=user.id, project_id=project.id, wanted=_wanted(body.attachments), sees_images=await _sees(db, project.orchestrator_provider_id, project.orchestrator_model_id), binary_puts=relay.puts(project.runner_id))
            if body.attachments
            else []
        )
    except attach.Refused as e:
        raise HTTPException(e.status, NOT_FOUND if e.status == 404 else e.text) from e
    turn = await engine.new_turn_row(db, project, thread, prompt, body.check_command, attachments=files)
    if turn is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "This conversation is very long. Start a new one in this project.")
    await db.commit()
    await db.refresh(turn)
    out = engine.turn_out(turn)
    events.publish(user.id, {"type": "proj", "project": str(project.id), "thread": str(thread.id), "turn": str(turn.id), "ev": "turn", "state": out})
    engine.start(turn, thread)
    return out


def _adopt_model(turn: ProjTurn, project: ProjProject) -> None:
    """Carrying on uses the model the project has now: "choose another model
    and press Continue" is how a model that can't do the work is replaced."""
    if project.orchestrator_provider_id is not None and project.orchestrator_model_id and not project.orchestrator_model_id.startswith("custom:"):
        turn.provider_id, turn.model_id = project.orchestrator_provider_id, project.orchestrator_model_id


@router.get("/turns/{turn_id}")
async def get_turn(turn_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """A prompt, every step taken for it, and its summary (built by code)."""
    turn, _thread = await my_turn(db, user, turn_id)
    steps = (await db.execute(select(ProjStep).where(ProjStep.turn_id == turn.id, ProjStep.agent_id.is_(None)).order_by(ProjStep.seq))).scalars().all()
    return {**engine.turn_out(turn), "steps": [engine.step_out(s) for s in steps]}


@router.post("/turns/{turn_id}/stop")
async def stop_turn(turn_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Stop now, in the middle of a step if need be. What was done stays."""
    turn, thread = await my_turn(db, user, turn_id)
    if engine.stop(turn.id):
        return {"ok": True, "status": "stopping"}
    if turn.status in engine.UNFINISHED:
        # Nothing is running for it (paused, or cut off by a restart): close it here.
        turn.status, turn.pause_reason, turn.finished_at = "stopped", None, datetime.now(timezone.utc)
        turn.summary = {**(turn.summary or {}), "state": "stopped"}
        for gate in (await db.execute(select(ProjGate).where(ProjGate.turn_id == turn.id, ProjGate.status == "pending"))).scalars():
            gate.status, gate.decided_at = "denied", datetime.now(timezone.utc)
        dropped = await asks.cancel(db, turn_ids=[turn.id])
        await db.commit()
        await db.refresh(turn)
        asks.tell(user.id, thread.project_id, thread.id, dropped)
        events.publish(user.id, {"type": "proj", "project": str(thread.project_id), "thread": str(thread.id), "turn": str(turn.id), "ev": "turn", "state": engine.turn_out(turn)})
    return {"ok": True, "status": turn.status}


@router.post("/turns/{turn_id}/resume")
async def resume_turn(turn_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Carry on a prompt that is paused, was cut off, or failed, from its last finished step."""
    turn, thread = await my_turn(db, user, turn_id)
    if engine.running(turn.id):
        return {"ok": True, "status": "running"}
    if turn.status not in ("paused", "interrupted", "failed") or turn.rewind_id is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "There is nothing to carry on here.")
    if turn.status == "paused" and turn.pause_reason == "decision":
        waiting = await asks.open_in(db, thread.project_id)
        unread = [m for m in memory.steers([{"kind": s.kind, "payload": s.payload} for s in (await db.execute(select(ProjStep).where(ProjStep.turn_id == turn.id, ProjStep.agent_id.is_(None), ProjStep.kind.in_(("steer", "steer_read", "steer_end"))).order_by(ProjStep.seq))).scalars()]) if m["state"] == "waiting"]
        if waiting and not unread:
            raise HTTPException(status.HTTP_409_CONFLICT, "This is waiting on you: answer the open decisions (or send a message saying what to do) and it carries on by itself.")
    project = await db.get(ProjProject, thread.project_id)
    if project is None or project.runner_id is None or not relay.online(project.runner_id):
        raise HTTPException(status.HTTP_409_CONFLICT, AWAY)
    other = await _unfinished(db, thread.project_id)
    if other is not None and other.id != turn.id:
        raise HTTPException(status.HTTP_409_CONFLICT, "This project is working on something else. Let it finish, or stop it first.")
    _adopt_model(turn, project)
    turn.status, turn.finished_at = "running", None
    await db.commit()
    engine.start(turn, thread, resume=True, why="owner")
    return {"ok": True, "status": "running"}


@router.get("/turns/{turn_id}/changes")
async def turn_changes(
    turn_id: str, path: str | None = Query(default=None, max_length=400), user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """What this prompt changed in the folder. With ``path``, that file's
    differences (asked of the computer, which holds both versions)."""
    turn, thread = await my_turn(db, user, turn_id)
    summary = turn.summary or {}
    if path is None:
        return {"files": summary.get("files"), "known": summary.get("files") is not None}
    after = summary.get("checkpoint_after")
    if not turn.checkpoint:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    project = await db.get(ProjProject, thread.project_id)
    if project is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    args: dict[str, Any] = {"from": turn.checkpoint, "path": path, "max_chars": 120_000}
    if after:
        args["to"] = after
    await db.close()
    got = await _ask(project, user, "cp.diff", args, timeout=60)
    return {"path": path, "change": got.get("change"), "patch": str(got.get("patch") or "")[:120_000], "truncated": got.get("truncated") is True, "masked": int(got.get("masked") or 0)}


# ------------------------------------------------------------------ questions a run stopped to ask


def _gate_out(g: ProjGate) -> dict[str, Any]:
    return {"id": str(g.id), "turn_id": str(g.turn_id), "kind": g.kind, "status": g.status, "payload": g.payload, "created_at": g.created_at.isoformat() if g.created_at else None}


@router.get("/{project_id}/gates")
async def list_gates(project_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    project = await my_project(db, user, project_id)
    rows = (await db.execute(select(ProjGate).where(ProjGate.project_id == project.id, ProjGate.status == "pending").order_by(ProjGate.created_at))).scalars().all()
    return {"gates": [_gate_out(g) for g in rows]}


class GateAnswer(BaseModel):
    approve: bool
    # For the budget question: the new total budget, in millionths of a dollar.
    budget_micros: int | None = Field(default=None, gt=0, le=MAX_BUDGET_MICROS)


@router.post("/gates/{gate_id}/answer")
async def answer_gate(gate_id: str, body: GateAnswer, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Answer a run's question. Budget: yes with a higher budget carries on; no stops the run."""
    gate = await db.get(ProjGate, _uuid(gate_id))
    if gate is None or gate.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    if gate.status != "pending":
        raise HTTPException(status.HTTP_409_CONFLICT, "That was already answered.")
    project = await db.get(ProjProject, gate.project_id)
    turn = await db.get(ProjTurn, gate.turn_id)
    thread = await db.get(ProjThread, turn.thread_id) if turn is not None else None
    if project is None or turn is None or thread is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    now = datetime.now(timezone.utc)
    if not body.approve:
        gate.status, gate.decided_at = "denied", now
        if turn.status == "paused":
            turn.status, turn.pause_reason, turn.finished_at = "stopped", None, now
            turn.summary = {**(turn.summary or {}), "state": "stopped"}
        await db.commit()
        await db.refresh(turn)
        events.publish(user.id, {"type": "proj", "project": str(project.id), "thread": str(thread.id), "turn": str(turn.id), "ev": "turn", "state": engine.turn_out(turn)})
        return {"ok": True, "status": turn.status}
    if gate.kind == "budget":
        spent = (await _spent(db, [project.id])).get(project.id, 0)
        if body.budget_micros is None or body.budget_micros <= max(project.budget_micros, spent):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Give a budget higher than the one it has now.")
        project.budget_micros = body.budget_micros
    gate.status, gate.decided_at = "approved", now
    carry_on = turn.status == "paused" and turn.rewind_id is None and not engine.running(turn.id)
    if carry_on:
        turn.status = "running"
    await db.commit()
    if carry_on:
        engine.start(turn, thread, resume=True, why="budget")
    return {"ok": True, "status": "running" if carry_on else turn.status, "budget_micros": project.budget_micros}


# ------------------------------------------------------------------ decisions the owner is asked for


async def _asks_for(db: AsyncSession, project_id: uuid.UUID, turn_ids: list[uuid.UUID]) -> list[dict[str, Any]]:
    """Every open decision of the project, and those asked in these prompts (answered ones too: their cards stay)."""
    rows = (
        await db.execute(
            select(ProjAsk).where(ProjAsk.project_id == project_id, (ProjAsk.status == "open") | (ProjAsk.turn_id.in_(turn_ids) if turn_ids else False)).order_by(ProjAsk.seq).limit(500)
        )
    ).scalars().all()
    return [asks.ask_out(a) for a in rows]


@router.get("/{project_id}/asks")
async def list_asks(project_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """The decisions this project has asked its owner for, newest first: the open ones and the last answered ones."""
    project = await my_project(db, user, project_id)
    rows = (await db.execute(select(ProjAsk).where(ProjAsk.project_id == project.id).order_by(ProjAsk.seq.desc()).limit(100))).scalars().all()
    return {"asks": [asks.ask_out(a) for a in rows], "open": sum(1 for a in rows if a.status == "open"), "default_minutes": asks.default_minutes(project.settings)}


class OneAnswer(BaseModel):
    id: uuid.UUID
    # The option chosen (0 is the first), or the owner's own words.
    option: int | None = Field(default=None, ge=0, le=3)
    text: str | None = Field(default=None, max_length=asks.MAX_OWN_WORDS)


class Answers(BaseModel):
    answers: list[OneAnswer] = Field(min_length=1, max_length=asks.MAX_OPEN)


@router.post("/{project_id}/asks/answer")
async def answer_asks(project_id: str, body: Answers, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Answer one decision or several together: an option, or your own words.
    The AI is given the answers as one message, work that waited for them may
    start, and a prompt that was waiting on you carries on by itself. A
    decision already answered may be answered again: that tells the AI the
    new answer; it undoes nothing that was done on the old one."""
    project = await my_project(db, user, project_id)
    pid, uid = project.id, user.id
    await db.close()
    try:
        outs = await asks.answer(pid, uid, [{"id": str(a.id), "option": a.option, "text": a.text} for a in body.answers])
    except asks.Refused as e:
        raise HTTPException(e.status, NOT_FOUND if e.status == 404 else e.text) from e
    left = len(await asks.open_for(pid))
    return {"ok": True, "asks": outs, "open": left}


# ------------------------------------------------------------------ history and rewind


@router.get("/{project_id}/history")
async def project_history(project_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Every prompt in the project, newest first, with what it changed and
    whether the folder can be taken back to just before it."""
    project = await my_project(db, user, project_id)
    rows = (
        await db.execute(
            select(ProjTurn, ProjThread.title)
            .join(ProjThread, ProjThread.id == ProjTurn.thread_id)
            .where(ProjThread.project_id == project.id)
            .order_by(ProjTurn.created_at.desc())
            .limit(300)
        )
    ).all()
    last = (
        await db.execute(select(ProjRewind).where(ProjRewind.project_id == project.id, ProjRewind.undone_at.is_(None)).order_by(ProjRewind.created_at.desc()).limit(1))
    ).scalars().first()
    newer = last is not None and any(t.created_at > last.created_at for t, _ in rows)
    busy = await _unfinished(db, project.id)
    # What the owner sent while each prompt was running, shown under it.
    added: dict[uuid.UUID, list[dict[str, Any]]] = {}
    if rows:
        sent = (
            await db.execute(
                select(ProjStep)
                .where(ProjStep.turn_id.in_([t.id for t, _ in rows]), ProjStep.agent_id.is_(None), ProjStep.kind.in_(("steer", "steer_read", "steer_end")))
                .order_by(ProjStep.seq)
            )
        ).scalars().all()
        for tid in {s.turn_id for s in sent}:
            mine = [{"kind": s.kind, "payload": s.payload} for s in sent if s.turn_id == tid]
            added[tid] = [{"text": m["text"][:300], "state": m["state"]} for m in memory.steers(mine) if not m.get("from")]
    return {
        "turns": [
            {
                "id": str(t.id),
                "messages": added.get(t.id, []),
                "thread_id": str(t.thread_id),
                "thread_title": title,
                "seq": t.seq,
                "prompt": t.prompt[:300],
                "status": t.status,
                "state": (t.summary or {}).get("state"),
                "files": len((t.summary or {}).get("files") or []),
                "rewound": t.rewind_id is not None,
                "can_rewind": bool(t.checkpoint) and t.rewind_id is None and t.status not in engine.UNFINISHED and busy is None,
                "created_at": t.created_at.isoformat() if t.created_at else None,
            }
            for t, title in rows
        ],
        "can_undo": last is not None and not newer and busy is None,
        "last_rewind": {"id": str(last.id), "turn_id": str(last.turn_id), "at": last.created_at.isoformat()} if last is not None else None,
        "rewind_does_not_restore": REWIND_LIMITS,
    }


class RewindTo(BaseModel):
    turn_id: uuid.UUID
    # Work is going (or paused): stop it first, wait for it to settle, then rewind.
    stop: bool = False


STILL_STOPPING = "The work is still stopping. Try again in a moment."


async def _stop_all(uid: uuid.UUID, pid: uuid.UUID) -> None:
    """Stop whatever is unfinished in this project and wait for it to
    settle: a run that is going is stopped (its jobs with it) and waited
    for; one that is paused or was cut off is closed here.

    Every look at the database is a short session of its own: nothing is
    held while the runs are waited for (that can take most of a minute)."""
    from app.database import SessionLocal

    await engine.stop_project(pid)
    for _ in range(20):
        # (Read afresh each time: the run that is stopping writes these rows on sessions of its own.)
        async with SessionLocal() as db:
            left = (
                await db.execute(
                    select(ProjTurn, ProjThread)
                    .join(ProjThread, ProjThread.id == ProjTurn.thread_id)
                    .where(ProjThread.project_id == pid, ProjTurn.status.in_(engine.UNFINISHED), ProjTurn.rewind_id.is_(None))
                )
            ).all()
            going = [t.id for t, _ in left if engine.running(t.id)]
            if not going:
                now = datetime.now(timezone.utc)
                for turn, thread in left:
                    turn.status, turn.pause_reason, turn.finished_at = "stopped", None, now
                    turn.summary = {**(turn.summary or {}), "state": "stopped"}
                    for gate in (await db.execute(select(ProjGate).where(ProjGate.turn_id == turn.id, ProjGate.status == "pending"))).scalars():
                        gate.status, gate.decided_at = "denied", now
                    dropped = await asks.cancel(db, turn_ids=[turn.id])
                    await db.commit()
                    await db.refresh(turn)
                    asks.tell(uid, pid, thread.id, dropped)
                    events.publish(uid, {"type": "proj", "project": str(pid), "thread": str(thread.id), "turn": str(turn.id), "ev": "turn", "state": engine.turn_out(turn)})
                return
        # Still writing its last steps down (the closing save of the folder): wait for that, holding nothing.
        for tid in going:
            try:
                await engine.wait(tid, 15)
            except Exception:  # noqa: BLE001 - looked at again above
                pass
    raise HTTPException(status.HTTP_409_CONFLICT, STILL_STOPPING)


async def _close_preview(project: ProjProject, user: User) -> bool:
    """Stop the project's preview, if one is open, before the folder is put
    back to another state: its app runs in the sandbox on the files as they
    were, and may have been started by a request that is being taken back.
    The simple rule: any rewind (and its undo) closes it. Whether one was."""
    from . import preview

    if preview.of_project(project.id) is None:
        return False
    await preview.close(project, user.id)
    return True


async def _free(db: AsyncSession, project_id: uuid.UUID) -> None:
    if await _unfinished(db, project_id) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "The project is working right now. Let it finish, or stop it first.")


@router.post("/{project_id}/rewind")
async def rewind(project_id: str, body: RewindTo, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Take the folder back to how it was just before a prompt. That prompt
    and the ones after it stay in the history, marked as taken back. The
    folder as it is now is saved first, so this can be undone.

    ``stop``: if work is going (or paused) it is stopped first and waited
    for, then the folder is taken back. Without it, unfinished work is a 409.
    A prompt stopped before its folder was ever saved changed nothing: it is
    marked as taken back and no file is touched."""
    from app.database import SessionLocal

    project = await my_project(db, user, project_id)
    turn, thread = await my_turn(db, user, str(body.turn_id))
    if thread.project_id != project.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    if turn.rewind_id is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "There is no saved point to go back to for that prompt.")
    pid, uid, tid = project.id, user.id, turn.id
    stop_first = body.stop and await _unfinished(db, pid) is not None
    if stop_first and (project.runner_id is None or not relay.online(project.runner_id)):
        raise HTTPException(status.HTTP_409_CONFLICT, AWAY)
    if not stop_first:
        if not turn.checkpoint:
            raise HTTPException(status.HTTP_409_CONFLICT, "There is no saved point to go back to for that prompt.")
        await _free(db, pid)
    # Nothing of the database is held from here while the computer (or work that is stopping) is waited for:
    # each look at it is a short session of its own.
    await db.close()
    stopped = False
    if stop_first:
        await _stop_all(uid, pid)
        stopped = True
        async with SessionLocal() as fresh:
            project = await fresh.get(ProjProject, pid)
            turn = await fresh.get(ProjTurn, tid)
            if project is None or turn is None:
                raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
            # (A prompt that was stopped before anything was saved has nothing to restore.)
            await _free(fresh, pid)
    untouched = not turn.checkpoint and stopped
    if not turn.checkpoint and not untouched:
        raise HTTPException(status.HTTP_409_CONFLICT, "There is no saved point to go back to for that prompt.")
    saved = await _ask(project, user, "cp.take", {"label": "Before a rewind"}, timeout=180)
    if not isinstance(saved.get("id"), str):
        raise HTTPException(status.HTTP_409_CONFLICT, "Your computer couldn't save the folder as it is now, so nothing was changed.")
    # The folder is about to change under whatever is being shown: an open preview is stopped first (any rewind does).
    preview_closed = await _close_preview(project, user)
    got = {"restored": 0} if untouched else await _ask(project, user, "cp.restore", {"id": turn.checkpoint}, timeout=300)
    async with SessionLocal() as fresh:
        row = ProjRewind(user_id=uid, project_id=pid, turn_id=tid, checkpoint_before=saved["id"][:64])
        fresh.add(row)
        await fresh.flush()
        later = (
            await fresh.execute(
                select(ProjTurn)
                .join(ProjThread, ProjThread.id == ProjTurn.thread_id)
                .where(ProjThread.project_id == pid, ProjTurn.created_at >= turn.created_at, ProjTurn.rewind_id.is_(None))
            )
        ).scalars().all()
        for t in later:
            t.rewind_id = row.id
        dropped = await asks.cancel(fresh, turn_ids=[t.id for t in later])
        await fresh.commit()
    asks.tell(uid, pid, thread.id, dropped)
    events.publish(uid, {"type": "proj", "project": str(pid), "ev": "rewound"})
    not_restored = got.get("not_restored") if isinstance(got.get("not_restored"), list) else []
    return {
        "ok": True,
        "files_restored": got.get("restored"),
        "taken_back": len(later),
        "stopped_first": stopped,
        "preview_closed": preview_closed,
        "not_restored": [str(p)[:400] for p in not_restored[:100]],
        "rewind_does_not_restore": REWIND_LIMITS,
        # What that message was, to put back in the message box for editing.
        "restore": {"text": turn.prompt, "attachments": turn.attachments or []},
    }


@router.post("/{project_id}/rewind/undo")
async def undo_rewind(project_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Put the folder back as it was just before the last rewind."""
    from app.database import SessionLocal

    project = await my_project(db, user, project_id)
    last = (
        await db.execute(select(ProjRewind).where(ProjRewind.project_id == project.id, ProjRewind.undone_at.is_(None)).order_by(ProjRewind.created_at.desc()).limit(1))
    ).scalars().first()
    if last is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "There is no rewind to undo.")
    await _free(db, project.id)
    newer = await db.scalar(
        select(func.count()).select_from(ProjTurn).join(ProjThread, ProjThread.id == ProjTurn.thread_id).where(ProjThread.project_id == project.id, ProjTurn.created_at > last.created_at)
    )
    if newer:
        raise HTTPException(status.HTTP_409_CONFLICT, "Work has been done since that rewind, so it can't be undone any more. You can still rewind to a later prompt.")
    last_id, checkpoint = last.id, last.checkpoint_before
    # Nothing of the database is held while the computer puts the folder back.
    await db.close()
    preview_closed = await _close_preview(project, user)
    got = await _ask(project, user, "cp.restore", {"id": checkpoint}, timeout=300)
    async with SessionLocal() as fresh:
        back = (await fresh.execute(select(ProjTurn).where(ProjTurn.rewind_id == last_id))).scalars().all()
        for t in back:
            t.rewind_id = None
        row = await fresh.get(ProjRewind, last_id)
        if row is not None:
            row.undone_at = datetime.now(timezone.utc)
        await fresh.commit()
    events.publish(user.id, {"type": "proj", "project": str(project.id), "ev": "rewound"})
    return {"ok": True, "files_restored": got.get("restored"), "put_back": len(back), "preview_closed": preview_closed}


# ------------------------------------------------------------------ the live stream


def _cursor(raw: str | None) -> tuple[int, int]:
    """``"<prompt number>.<step number>"``: the last step a page already has."""
    try:
        a, b = (raw or "0.0").split(".", 1)
        return max(0, int(a)), max(0, int(b))
    except ValueError:
        return 0, 0


def _frame(data: dict[str, Any], cursor: str | None = None) -> str:
    head = f"id: {cursor}\n" if cursor else ""
    return head + "data: " + json.dumps(data, separators=(",", ":")) + "\n\n"


async def _snapshot(user_id: uuid.UUID, thread_id: uuid.UUID, after: tuple[int, int]) -> tuple[dict[str, Any], list[tuple[int, str, dict[str, Any]]]] | None:
    """How the thread stands now, and its stored steps after ``after``."""
    from app.database import SessionLocal

    async with SessionLocal() as db:
        thread = await db.get(ProjThread, thread_id)
        project = await db.get(ProjProject, thread.project_id) if thread is not None else None
        if thread is None or project is None or thread.user_id != user_id:
            return None
        turns = (await db.execute(select(ProjTurn).where(ProjTurn.thread_id == thread_id).order_by(ProjTurn.seq))).scalars().all()
        seq_of = {t.id: t.seq for t in turns}
        wanted = [t.id for t in turns if t.seq >= after[0]]
        steps: list[tuple[int, str, dict[str, Any]]] = []
        if wanted:
            # The prompt's own steps. A subagent's are on its own stream (crew_router.py).
            rows = (await db.execute(select(ProjStep).where(ProjStep.turn_id.in_(wanted), ProjStep.agent_id.is_(None)).order_by(ProjStep.created_at, ProjStep.seq))).scalars().all()
            for s in sorted(rows, key=lambda s: (seq_of[s.turn_id], s.seq)):
                if (seq_of[s.turn_id], s.seq) > after:
                    steps.append((seq_of[s.turn_id], str(s.turn_id), engine.step_out(s)))
        gates = (await db.execute(select(ProjGate).where(ProjGate.project_id == project.id, ProjGate.status == "pending"))).scalars().all()
        spent = (await _spent(db, [project.id])).get(project.id, 0)
        # Since exactly when the computer has been away, so the page can say so.
        gone = None
        if project.runner_id is not None and not relay.online(project.runner_id):
            gone = relay.away_since(project.runner_id)
            if gone is None:
                runner = await db.get(ProjRunner, project.runner_id)
                gone = runner.last_seen_at if runner is not None else None
        from .crew_router import crew_of_turns

        jobs, agents = await crew_of_turns(db, [t.id for t in turns][-50:])
        hello = {
            "ev": "hello",
            # Decisions waiting for the owner (the whole project's) and the ones asked in this conversation.
            "asks": await _asks_for(db, project.id, [t.id for t in turns][-50:]),
            # With a crew: every job of these prompts and every agent that worked one.
            "jobs": jobs,
            "agents": agents,
            "thread": str(thread_id),
            "project": str(project.id),
            "turns": [engine.turn_out(t) for t in turns],
            "gates": [_gate_out(g) for g in gates],
            "online": relay.online(project.runner_id),
            "away_since": gone.isoformat() if gone is not None else None,
            "runner": str(project.runner_id) if project.runner_id else None,
            "spent_micros": spent,
            "budget_micros": project.budget_micros,
            "live": [x for x in (engine.live(t.id) for t in turns) if x is not None],
        }
        return hello, steps


@router.get("/threads/{thread_id}/events")
async def thread_events(
    thread_id: str,
    request: Request,
    after: str | None = Query(default=None, max_length=24),
    user: User = Depends(require_projects_user),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    """Live: every step of the agent's work in this conversation, command
    output as it is printed, and the computer coming and going. Server-Sent
    Events; ``: ping`` every 20 s. ``after`` (or ``Last-Event-ID``) is the
    last step the page has, as ``<prompt number>.<step number>``."""
    thread = await my_thread(db, user, thread_id)
    tid, uid = thread.id, user.id
    start = _cursor(after or request.headers.get("last-event-id"))
    # Open for hours: give the pooled connection back now (2026-11-03). What
    # the stream reads later, it reads on short sessions of its own.
    await db.close()
    return StreamingResponse(
        _stream(request, uid, tid, start), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}
    )


async def _stream(request: Request, user_id: uuid.UUID, thread_id: uuid.UUID, after: tuple[int, int]) -> AsyncGenerator[str, None]:
    q = events.subscribe(user_id)  # before the snapshot, so nothing falls between the two
    try:
        snap = await _snapshot(user_id, thread_id, after)
        if snap is None:
            return
        hello, steps = snap
        runner_id = hello["runner"]
        seq_of = {t["id"]: t["seq"] for t in hello["turns"]}
        have: dict[str, int] = {}
        yield _frame(hello)
        for turn_seq, turn_id, step in steps:
            have[turn_id] = step["seq"]
            yield _frame({"ev": "step", "turn": turn_id, "step": step}, f"{turn_seq}.{step['seq']}")
        while True:
            if await request.is_disconnected():
                return
            try:
                event = await asyncio.wait_for(q.get(), timeout=PING_SECONDS)
            except asyncio.TimeoutError:
                yield ": ping\n\n"
                continue
            kind = event.get("type")
            if kind == "runner":
                if runner_id and event.get("runner") == runner_id:
                    yield _frame({"ev": "computer", "online": bool(event.get("online")), **({"since": event["since"]} if event.get("since") and not event.get("online") else {})})
                continue
            if kind != "proj":
                continue
            if event.get("ev") == "rewound":
                if event.get("project") == hello["project"]:
                    again = await _snapshot(user_id, thread_id, (10**9, 0))
                    if again is not None:
                        yield _frame({**again[0], "ev": "turns"})
                continue
            if event.get("ev") == "ask":
                # A decision was asked, answered or dropped, in any conversation of this project: the bar counts them all.
                if event.get("project") == hello["project"]:
                    yield _frame({"ev": "ask", "ask": event.get("ask")})
                continue
            if event.get("thread") != str(thread_id):
                continue
            turn_id = str(event.get("turn"))
            ev = event.get("ev")
            if ev in ("job", "crew_agent"):
                # A job changed state, or an agent's card did (what it is doing now, its cost).
                yield _frame({k: v for k, v in event.items() if k not in ("type", "thread", "project")})
                continue
            if event.get("agent") is not None and ev != "spend":
                continue  # a subagent's own steps and output: its page listens on its own stream
            if ev == "turn":
                seq_of[turn_id] = event["state"]["seq"]
                yield _frame({"ev": "turn", "turn": event["state"]})
            elif ev == "step":
                step = event["step"]
                last = have.get(turn_id)
                if last is None:
                    last = after[1] if seq_of.get(turn_id) == after[0] else 0
                if step["seq"] <= last:
                    continue  # already sent from the database
                if step["seq"] > last + 1:
                    # One was missed on the way here: read them back from the database.
                    missed = await _snapshot(user_id, thread_id, (seq_of.get(turn_id, 0), last))
                    for turn_seq, tid, s in missed[1] if missed else []:
                        if tid == turn_id and s["seq"] > have.get(tid, last):
                            have[tid] = s["seq"]
                            yield _frame({"ev": "step", "turn": tid, "step": s}, f"{turn_seq}.{s['seq']}")
                    continue
                have[turn_id] = step["seq"]
                yield _frame({"ev": "step", "turn": turn_id, "step": step}, f"{seq_of.get(turn_id, 0)}.{step['seq']}")
            elif ev in ("out", "delta", "spend", "put"):
                yield _frame({k: v for k, v in event.items() if k not in ("type", "thread", "project", "agent")})
    except asyncio.CancelledError:
        return
    finally:
        events.unsubscribe(user_id, q)
