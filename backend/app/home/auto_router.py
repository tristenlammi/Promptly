"""A home's automations (``/api/home/{home}/automations``).

Everyone in the home sees them, can run one and can see how its runs went.
Making, changing and deleting them is for whoever looks after the home
(``access.py``). Nobody outside the home gets anything but a 404, an admin
included.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field, SecretStr
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db
from app.tasks.flow_graph import FlowGraph
from app.tasks.models import Task, TaskRun

from . import access, assistant, automations, pin, relay
from .models import Home, HomeBox
from .router import _on, _with_pin

router = APIRouter()


async def _limit(request: Request) -> None:
    from limits import parse

    from app.rate_limit import rate_limit

    await rate_limit(parse("120/minute"), bucket="home_auto")(request)


AUTO = [Depends(_on), Depends(_limit)]


async def _role(db: AsyncSession, user: User, home_id: uuid.UUID) -> str:
    role = await access.role_in(db, user.id, home_id)
    if role is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Home not found")
    return role


async def _manager(db: AsyncSession, user: User, home_id: uuid.UUID) -> None:
    if not access.manages(await _role(db, user, home_id)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, access.ONLY_MANAGER)


async def _task(db: AsyncSession, home_id: uuid.UUID, auto_id: uuid.UUID) -> Task:
    row = await db.get(Task, auto_id)
    if row is None or row.home_id != home_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Automation not found")
    return row


def _run_out(run: TaskRun, *, steps: bool = False) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": str(run.id),
        "status": run.status,
        "trigger": run.trigger,
        "started_at": (run.started_at or run.created_at).isoformat() if (run.started_at or run.created_at) else None,
        "finished_at": run.finished_at.isoformat() if run.finished_at else None,
        "error": run.error,
    }
    if steps:
        out["steps"] = [
            {"node_id": r.get("node_id"), "status": r.get("status"), "text": str(r.get("output") or "")[:300]}
            for r in (run.node_runs or [])
            if not str(r.get("type") or "").startswith("trigger.") and r.get("status") != "skipped"
        ]
    return out


async def _out(db: AsyncSession, task: Task, latest: TaskRun | None, can_edit: bool, *, graph: bool = False, here: Any = False) -> dict[str, Any]:
    g = automations.graph_of(task)
    if here is False and task.home_id:
        here = await automations.around(db, task.home_id)
    doors = await automations.what_opens(db, task.home_id, g) if task.home_id else {}
    kind, words = automations.trigger_words(g)
    out: dict[str, Any] = {
        "id": str(task.id),
        "name": task.title,
        "phrases": list(task.phrases or []),
        "enabled": bool(task.enabled),
        "trigger": {"kind": kind, "words": words},
        "steps": automations.steps_in(g),
        "next_run_at": task.next_run_at.isoformat() if task.next_run_at else None,
        "last": _run_out(latest) if latest is not None else None,
        "can_edit": can_edit,
        # It unlocks or opens something (allowed with the home's PIN), what
        # ("unlocks Front door"), and whether a phrase may start it all the same.
        "opens": bool(task.home_opens or doors),
        "opening": list(doors.values()),
        "voice": await automations.by_voice(db, task),
        # What it uses that isn't in the home any more, by name.
        "missing": automations.missing(g, here or None),
    }
    if graph:
        out["graph"] = g.model_dump(mode="json")
    return out


async def _latest(db: AsyncSession, ids: list[uuid.UUID]) -> dict[uuid.UUID, TaskRun]:
    if not ids:
        return {}
    rows = (
        await db.execute(select(TaskRun).where(TaskRun.task_id.in_(ids)).order_by(TaskRun.task_id, TaskRun.created_at.desc()).distinct(TaskRun.task_id))
    ).scalars().all()
    return {r.task_id: r for r in rows}


@router.get("/{home_id}/automations", dependencies=AUTO)
async def list_automations(home_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    role = await _role(db, user, home_id)
    rows = (await db.execute(select(Task).where(Task.home_id == home_id).order_by(func.lower(Task.title)))).scalars().all()
    latest = await _latest(db, [t.id for t in rows])
    can_edit = access.manages(role)
    here = await automations.around(db, home_id)
    return {"can_edit": can_edit, "automations": [await _out(db, t, latest.get(t.id), can_edit, here=here) for t in rows]}


class NewBody(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    timezone: str = Field(default="", max_length=64)


@router.post("/{home_id}/automations", dependencies=AUTO, status_code=status.HTTP_201_CREATED)
async def create_automation(home_id: uuid.UUID, body: NewBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    await _manager(db, user, home_id)
    name = " ".join(body.name.split())
    if not name:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Give it a name.")
    count = await db.scalar(select(func.count(Task.id)).where(Task.home_id == home_id))
    if int(count or 0) >= automations.MAX_PER_HOME:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"A home can have {automations.MAX_PER_HOME} automations. Delete one you no longer use.")
    home = await db.get(Home, home_id)
    assert home is not None
    task = Task(
        # It runs as the home's owner, so it goes with the home, not with
        # whoever happened to make it.
        user_id=home.owner_id,
        home_id=home_id,
        title=name[:80],
        prompt="",
        frequency="daily",
        hour=7,
        minute=0,
        timezone=_zone(body.timezone, user),
        # Off until it has something to do: saving its first steps turns it on.
        enabled=False,
        notify=False,
        notify_mode="never",
        retention_runs=automations.RUNS_KEPT,
        flow_graph=automations.blank_graph(),
        phrases=[],
    )
    db.add(task)
    await db.commit()
    await db.refresh(task)
    relay.bump(home_id)
    return await _out(db, task, None, True, graph=True)


def _zone(given: str, user: User) -> str:
    from zoneinfo import ZoneInfo

    for name in (given, str((getattr(user, "settings", None) or {}).get("timezone") or ""), "Australia/Sydney"):
        try:
            if name:
                ZoneInfo(name)
                return name
        except Exception:  # noqa: BLE001
            continue
    return "UTC"


@router.get("/{home_id}/automations/{auto_id}", dependencies=AUTO)
async def get_automation(home_id: uuid.UUID, auto_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    role = await _role(db, user, home_id)
    task = await _task(db, home_id, auto_id)
    latest = await _latest(db, [task.id])
    return await _out(db, task, latest.get(task.id), access.manages(role), graph=True)


class SaveBody(BaseModel):
    name: str | None = Field(default=None, max_length=80)
    phrases: list[str] | None = None
    enabled: bool | None = None
    graph: FlowGraph | None = None
    timezone: str = Field(default="", max_length=64)
    # The home's PIN, to allow what this automation unlocks or opens.
    pin: SecretStr = SecretStr("")


@router.put("/{home_id}/automations/{auto_id}", dependencies=AUTO)
async def save_automation(
    home_id: uuid.UUID, auto_id: uuid.UUID, body: SaveBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)
) -> dict[str, Any]:
    await _manager(db, user, home_id)
    task = await _task(db, home_id, auto_id)
    await _allow(db, home_id, user, task, body)
    was = (task.title, list(task.phrases or []), automations.graph_of(task), set(task.home_opens or []))
    try:
        if body.name is not None:
            name = " ".join(body.name.split())
            if not name:
                raise automations.Problem("Give it a name.")
            task.title = name[:80]
        if body.phrases is not None:
            phrases = automations.clean_phrases(body.phrases)
            taken = await automations.clash(db, home_id, phrases, but=task.id)
            if taken:
                raise automations.Problem(taken)
            task.phrases = phrases
        first = False
        if body.graph is not None:
            checked = await automations.validate(db, home_id, body.graph, tz_default=_zone(body.timezone, user) if body.timezone else task.timezone)
            first = automations.steps_in(automations.graph_of(task)) < 1
            from app.tasks.flow_service import snapshot_flow_version

            await snapshot_flow_version(db, task, checked)
            automations.apply(task, checked)
            task.home_opens = await automations.openings(db, home_id, checked) or None
        title, phrases_were, flow, opened = was
        if task.title != title or list(task.phrases or []) != phrases_were or set(task.home_opens or []) != opened or not automations.same_flow(flow, automations.graph_of(task)):
            # Not the automation that was let be started by voice any more.
            task.home_voice = None
        if body.enabled is not None:
            task.enabled = bool(body.enabled)
        elif first:
            task.enabled = True
        if task.enabled and automations.steps_in(automations.graph_of(task)) < 1:
            raise automations.Problem("Add at least one thing for it to do before switching it on.")
        # The schedule follows the switch.
        automations.apply(task, automations.graph_of(task))
    except automations.Problem as e:
        await db.rollback()
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(e)) from e
    task.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(task)
    relay.bump(home_id)
    latest = await _latest(db, [task.id])
    return await _out(db, task, latest.get(task.id), True, graph=True)


class VoiceBody(BaseModel):
    on: bool = False
    # "Yes, by voice": asked for apart from the PIN, which is typed again.
    confirm: bool = False
    pin: SecretStr = SecretStr("")


@router.put("/{home_id}/automations/{auto_id}/voice", dependencies=AUTO)
async def by_voice(home_id: uuid.UUID, auto_id: uuid.UUID, body: VoiceBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """Let one that unlocks or opens something be started by its phrase and
    by the assistant, or take that back. Never part of saving it: its own
    question, its own yes, and the PIN again."""
    await _manager(db, user, home_id)
    task = await _task(db, home_id, auto_id)
    if body.on:
        doors = set(await automations.what_opens(db, home_id, automations.graph_of(task)))
        if not doors:
            raise HTTPException(status.HTTP_409_CONFLICT, "This automation doesn't open anything, so its phrase already works.")
        if not await pin.is_set(db, home_id) or not doors <= set(task.home_opens or []):
            raise HTTPException(status.HTTP_409_CONFLICT, "Save this automation with the home's PIN first.")
        if not body.confirm:
            raise HTTPException(status.HTTP_428_PRECONDITION_REQUIRED, "Say you're sure first.")
        seen = task.updated_at
        await _with_pin(db, home_id, user.id, body.pin)
        # (Checking the PIN commits: what's allowed is what was asked about.)
        await db.refresh(task, with_for_update=True)
        if task.updated_at != seen:
            await db.rollback()
            raise HTTPException(status.HTTP_409_CONFLICT, "This automation was changed just now. Look at it again first.")
        task.home_voice = sorted(doors)
    else:
        task.home_voice = None
    await db.commit()
    await db.refresh(task)
    relay.bump(home_id)
    latest = await _latest(db, [task.id])
    return await _out(db, task, latest.get(task.id), True, graph=True)


async def _allow(db: AsyncSession, home_id: uuid.UUID, user: User, task: Task, body: SaveBody) -> None:
    """An automation that unlocks or opens something is saved with the PIN:
    when that's new, and when what it does, what it's called or what it
    answers to changes (each is a way of starting it). Asked before anything
    is changed, since checking a PIN commits its count of tries."""
    before = automations.graph_of(task)
    try:
        after = await automations.validate(db, home_id, body.graph.model_copy(deep=True), tz_default=task.timezone) if body.graph is not None else before
        opens = await automations.openings(db, home_id, after)
    except automations.Problem as e:
        if body.graph is None:  # switching off one that no longer works is always fine
            return
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(e)) from e
    if not opens:
        return
    as_it_was = (
        set(opens) <= set(task.home_opens or [])
        and automations.same_flow(before, after)
        and (body.phrases is None or [automations.phrase_key(p) for p in body.phrases] == [automations.phrase_key(p) for p in task.phrases or []])
        and (body.name is None or automations.phrase_key(body.name) == automations.phrase_key(task.title))
    )
    # (With nothing sent but the switch, there's nothing new to allow.)
    if not as_it_was and (body.graph is not None or body.phrases is not None or body.name is not None):
        await _with_pin(db, home_id, user.id, body.pin)


@router.delete("/{home_id}/automations/{auto_id}", dependencies=AUTO)
async def delete_automation(home_id: uuid.UUID, auto_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, bool]:
    await _manager(db, user, home_id)
    task = await _task(db, home_id, auto_id)
    await db.delete(task)
    await db.commit()
    automations.forget(home_id)
    relay.bump(home_id)
    return {"ok": True}


class RunBody(BaseModel):
    # "Yes, go on": asked for by the page when it unlocks or opens something.
    confirm: bool = False


@router.post("/{home_id}/automations/{auto_id}/run", dependencies=AUTO)
async def run_automation(home_id: uuid.UUID, auto_id: uuid.UUID, body: RunBody | None = None, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """Anyone in the home, switched on or not (trying one out)."""
    await _role(db, user, home_id)
    task = await _task(db, home_id, auto_id)
    if not (body is not None and body.confirm) and await automations.opens(db, task):
        raise HTTPException(status.HTTP_428_PRECONDITION_REQUIRED, "Say you're sure first.")
    try:
        run = await automations.run_now(db, task, "manual", wait=3.0)
    except automations.Problem as e:
        raise HTTPException(status.HTTP_409_CONFLICT, str(e)) from e
    ok, words = automations.result_words(task.title, run)
    return {"ok": ok, "words": words, "run": _run_out(run, steps=True)}


@router.get("/{home_id}/automations/{auto_id}/runs", dependencies=AUTO)
async def runs(
    home_id: uuid.UUID, auto_id: uuid.UUID, limit: int = Query(default=10, ge=1, le=30), db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)
) -> dict[str, Any]:
    await _role(db, user, home_id)
    task = await _task(db, home_id, auto_id)
    rows = (await db.execute(select(TaskRun).where(TaskRun.task_id == task.id).order_by(TaskRun.created_at.desc()).limit(limit))).scalars().all()
    return {"runs": [_run_out(r, steps=True) for r in rows]}


@router.get("/{home_id}/automations-music", dependencies=AUTO)
async def find_music(
    home_id: uuid.UUID,
    box_id: uuid.UUID,
    q: str = Query(min_length=1, max_length=120),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """Music to pick for a "play music" step, from Music Assistant."""
    await _manager(db, user, home_id)
    box = await db.get(HomeBox, box_id)
    if box is None or box.home_id != home_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Home not found")
    # Nothing of ours holds a database connection while it's asked.
    await db.commit()
    from . import music

    try:
        found = await assistant.music_search({"box_id": box.id, "id": ""}, q.strip())
    except assistant.CantDo as e:
        raise HTTPException(status.HTTP_409_CONFLICT, str(e)) from e
    return {"results": [{"uri": r["uri"], "kind": r["kind"], "words": music.describe(r)} for r in found[: music.MAX_OPTIONS]]}
