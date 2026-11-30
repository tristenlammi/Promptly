"""Projects for the person who owns them (``/api/projects``).

Every route here carries the one Projects dependency (admin accounts only for
now, and only while the feature is on), and every project, thread and
computer is looked up **by owner**: someone else's is a 404, another admin's
included. No admin route shows projects, runs, folders or what one cost.

A project needs a dollar budget when it is made, and a paired computer that
is connected: the folder is chosen on that computer and comes here as an id
it made up, never as a path.
"""
from __future__ import annotations

import asyncio
import json
import re
import uuid
from collections.abc import AsyncGenerator
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db

from . import access, checks, events, relay, spend
from .access import NOT_FOUND, require_projects_user
from . import asks
from .models import NETWORK_MODES, ProjAsk, ProjProject, ProjRunner, ProjThread, ProjTurn
from .runner_router import my_runner, runner_out

# The one route anyone signed in may call: "is Projects there for me?"
open_router = APIRouter()
router = APIRouter(dependencies=[Depends(require_projects_user)])

MAX_PROJECTS = 200
MAX_THREADS = 500
# $100,000: a typo guard, not a limit anyone should meet.
MAX_BUDGET_MICROS = 100_000 * 1_000_000
PING_SECONDS = 20.0


@open_router.get("/available")
async def available(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict[str, bool]:
    """Whether to show Projects to this person at all. Says only yes or no."""
    return {"available": await access.allowed(db, user)}


def _uuid(value: str) -> uuid.UUID:
    try:
        return uuid.UUID(value)
    except ValueError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND) from e


async def my_project(db: AsyncSession, user: User, project_id: str) -> ProjProject:
    """This person's project, or a 404 that says nothing about whether it exists."""
    row = await db.get(ProjProject, _uuid(project_id))
    if row is None or row.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    return row


async def _spent(db: AsyncSession, project_ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
    """What each project has cost so far: the sum of its ledger rows."""
    if not project_ids:
        return {}
    from app.billing.models import UsageLedger

    rows = await db.execute(
        select(UsageLedger.project_id, func.coalesce(func.sum(UsageLedger.cost_micros), 0))
        .where(UsageLedger.project_id.in_(project_ids))
        .group_by(UsageLedger.project_id)
    )
    return {pid: int(total or 0) for pid, total in rows.all()}


async def _open_decisions(db: AsyncSession, project_ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
    """How many decisions each project is waiting on its owner for."""
    if not project_ids:
        return {}
    rows = await db.execute(select(ProjAsk.project_id, func.count()).where(ProjAsk.project_id.in_(project_ids), ProjAsk.status == "open").group_by(ProjAsk.project_id))
    return {pid: int(n) for pid, n in rows.all()}


def _out(p: ProjProject, runner: ProjRunner | None, spent: int, open_decisions: int = 0) -> dict[str, Any]:
    return {
        "id": str(p.id),
        "name": p.name,
        # ``path``: where the folder is on that computer, as the computer said it (None: it didn't). Text to show the owner, nothing more.
        "folder": {"id": p.folder_id, "name": p.folder_label, "path": p.folder_path},
        # Decisions the AI is waiting on the owner for, and the "go with the recommended option" setting (None: off).
        "open_decisions": open_decisions,
        "decision_default_minutes": asks.default_minutes(p.settings),
        "computer": runner_out(runner) if runner is not None and runner.revoked_at is None else None,
        "budget_micros": p.budget_micros,
        # From the usage ledger (``_spent``): the one figure the budget bar, this list and the hold all go by.
        "spent_micros": spent,
        "model": {"provider_id": str(p.orchestrator_provider_id), "model_id": p.orchestrator_model_id}
        if p.orchestrator_provider_id and p.orchestrator_model_id
        else None,
        "network_mode": p.network_mode,
        # "This project uses Docker": its sandbox has a Docker of its own. ``docker_offer``: the one-time
        # "this folder has Docker files" question may still be put (never answered, and not a Docker project).
        "uses_docker": bool(p.uses_docker),
        "docker_offer": not p.uses_docker and not (p.settings or {}).get("docker_offer_done"),
        # False: this computer's Promptly Desktop said it can't take a file in pieces (too old). None: fine as far as is known.
        "binary_puts": relay.puts(p.runner_id),
        # The command that shows the work is right; run by Promptly after each prompt.
        # (``check_command`` is the first of them, for older pages.)
        "check_command": (checks.of_project(p.settings) or [None])[0],
        "check_commands": checks.of_project(p.settings),
        # Whether to offer check commands found in the folder (the owner said "not now": no).
        "suggest_checks": not (p.settings or {}).get("no_check_suggestions"),
        # Where a provider has several hosts for a model: the fastest (True, the default) or the cheapest.
        "prefer_speed": not (p.settings or {}).get("prefer_price"),
        "created_at": p.created_at.isoformat() if p.created_at else None,
        "updated_at": p.updated_at.isoformat() if p.updated_at else None,
    }


async def _one(db: AsyncSession, p: ProjProject) -> dict[str, Any]:
    runner = await db.get(ProjRunner, p.runner_id) if p.runner_id else None
    out = _out(p, runner, (await _spent(db, [p.id])).get(p.id, 0), (await _open_decisions(db, [p.id])).get(p.id, 0))
    out.update(await _sight(db, p))
    return out


async def _sight(db: AsyncSession, p: ProjProject) -> dict[str, Any]:
    """Whether the model a message goes to can see pictures (the catalog flag
    the chat uses), and which other crew members can: so the page can say so
    before a picture is sent."""
    from app.models_config.models import ModelProvider

    from . import crewrules, engine

    providers: dict[uuid.UUID, Any] = {}

    async def sees(provider_id: uuid.UUID | None, model_id: str | None) -> bool:
        if provider_id is None or not model_id:
            return False
        if provider_id not in providers:
            providers[provider_id] = await db.get(ModelProvider, provider_id)
        return engine.sees_images(providers[provider_id], model_id)

    crew = []
    for row in await crewrules.members(db, p.id):
        if row.role != "orchestrator" and await sees(row.provider_id, row.model_id) and not any(c["model_id"] == row.model_id for c in crew):
            crew.append({"role": row.role, "model_id": row.model_id})
    return {"sees_images": await sees(p.orchestrator_provider_id, p.orchestrator_model_id), "crew_sees_images": crew}


class ModelChoice(BaseModel):
    provider_id: uuid.UUID
    model_id: str = Field(min_length=1, max_length=255)


async def _check_model(db: AsyncSession, user: User, choice: ModelChoice) -> None:
    """Only a model this person may use (the same list the chat picker shows)."""
    from app.models_config.router import list_available_models_for

    for m in await list_available_models_for(user, db):
        if m.provider_id == choice.provider_id and m.model_id == choice.model_id:
            return
    raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "That model isn't one you can use.")


async def _budget_floor(db: AsyncSession, choice: ModelChoice | None) -> tuple[int, str]:
    from app.models_config.models import ModelProvider

    provider = await db.get(ModelProvider, choice.provider_id) if choice is not None else None
    return await spend.minimum_budget(db, provider, choice.model_id if choice is not None else None)


@router.get("/budget-floor")
async def budget_floor(
    provider_id: uuid.UUID | None = None,
    model_id: str | None = Query(default=None, max_length=255),
    user: User = Depends(require_projects_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """The smallest budget a new project may be given, and why, for a model
    (or for none chosen yet). Only for a model this person may use."""
    choice = ModelChoice(provider_id=provider_id, model_id=model_id) if provider_id is not None and model_id else None
    if choice is not None:
        await _check_model(db, user, choice)
    least, why = await _budget_floor(db, choice)
    return {"min_micros": least, "why": why}


# ------------------------------------------------------------------ projects


@router.get("")
async def list_projects(user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    rows = (
        await db.execute(
            select(ProjProject).where(ProjProject.user_id == user.id, ProjProject.archived_at.is_(None)).order_by(ProjProject.updated_at.desc())
        )
    ).scalars().all()
    runner_ids = {p.runner_id for p in rows if p.runner_id}
    runners = (
        {r.id: r for r in (await db.execute(select(ProjRunner).where(ProjRunner.id.in_(runner_ids)))).scalars().all()} if runner_ids else {}
    )
    spent = await _spent(db, [p.id for p in rows])
    waiting = await _open_decisions(db, [p.id for p in rows])
    return {"projects": [_out(p, runners.get(p.runner_id), spent.get(p.id, 0), waiting.get(p.id, 0)) for p in rows]}


class NewProject(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    runner_id: uuid.UUID
    # The id the computer gave the folder when it was picked there.
    folder_id: str = Field(min_length=8, max_length=64)
    # Required: a project can't be made without a budget. Dollars × 1,000,000.
    budget_micros: int = Field(gt=0, le=MAX_BUDGET_MICROS)
    model: ModelChoice | None = None
    network_mode: str = "open"
    # "This project uses Docker". Only ever the owner's own choice.
    uses_docker: bool = False


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_project(body: NewProject, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    if body.network_mode not in NETWORK_MODES:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Unknown internet setting.")
    name = body.name.strip()
    if not name:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Give the project a name.")
    runner = await my_runner(db, user, str(body.runner_id))
    if not relay.online(runner.id):
        raise HTTPException(status.HTTP_409_CONFLICT, "That computer isn't connected right now. Open Promptly on it and try again.")
    # Only a folder that computer itself has named, in this connection.
    found = relay.folder(runner.id, body.folder_id)
    if found is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Choose the folder on that computer first.")
    if body.model is not None:
        await _check_model(db, user, body.model)
    least, why = await _budget_floor(db, body.model)
    if body.budget_micros < least:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, why)
    have = await db.scalar(select(func.count()).select_from(ProjProject).where(ProjProject.user_id == user.id))
    if (have or 0) >= MAX_PROJECTS:
        raise HTTPException(status.HTTP_409_CONFLICT, "That's the most projects you can have. Delete one first.")
    row = ProjProject(
        user_id=user.id,
        runner_id=runner.id,
        folder_id=found["id"],
        folder_label=found["name"],
        folder_path=found.get("path"),
        name=name,
        budget_micros=body.budget_micros,
        orchestrator_provider_id=body.model.provider_id if body.model else None,
        orchestrator_model_id=body.model.model_id if body.model else None,
        network_mode=body.network_mode,
        uses_docker=body.uses_docker,
        settings={"docker_offer_done": True} if body.uses_docker else {},
    )
    db.add(row)
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "That folder already has a project.") from e
    await db.refresh(row)
    return _out(row, runner, 0)


@router.get("/{project_id}")
async def get_project(project_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    return await _one(db, await my_project(db, user, project_id))


class ProjectPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    # A new total, never below what has been spent (topping up is raising it).
    budget_micros: int | None = Field(default=None, gt=0, le=MAX_BUDGET_MICROS)
    model: ModelChoice | None = None
    network_mode: str | None = None
    # An empty string takes the check away.
    check_command: str | None = Field(default=None, max_length=2000)
    # All of the project's checks, run in order; all must pass. An empty list: none.
    check_commands: list[str] | None = Field(default=None, max_length=20)
    # False: stop offering check commands found in the folder.
    suggest_checks: bool | None = None
    # True: use a model's fastest host. False: its cheapest.
    prefer_speed: bool | None = None
    # "If I don't answer in N minutes, go with the recommended option." 0: off (the default).
    decision_default_minutes: int | None = Field(default=None, ge=0, le=asks.MAX_DEFAULT_MINUTES)
    # "This project uses Docker". Only while nothing is being worked on: the sandbox is made again.
    uses_docker: bool | None = None
    # False: the owner said "not now" to "this folder has Docker files": never offered again.
    docker_offer: bool | None = None


@router.patch("/{project_id}")
async def patch_project(
    project_id: str, body: ProjectPatch, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    row = await my_project(db, user, project_id)
    switched = False
    if body.name is not None:
        row.name = body.name.strip() or row.name
    if body.network_mode is not None:
        if body.network_mode not in NETWORK_MODES:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Unknown internet setting.")
        row.network_mode = body.network_mode
    if body.model is not None:
        await _check_model(db, user, body.model)
        row.orchestrator_provider_id = body.model.provider_id
        row.orchestrator_model_id = body.model.model_id
    if body.check_commands is not None or body.check_command is not None:
        if any(len(c) > checks.MAX_CHECK_CHARS for c in body.check_commands or []):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "A check command is too long.")
        wanted = [c for c in (body.check_commands if body.check_commands is not None else [body.check_command or ""]) if c.strip()]
        if len(wanted) > checks.MAX_CHECKS:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"A project can have up to {checks.MAX_CHECKS} check commands.")
        settings = dict(row.settings or {})
        settings.pop("check", None)
        settings["checks"] = checks.clean(wanted)
        row.settings = settings
    if body.decision_default_minutes is not None:
        settings = dict(row.settings or {})
        if body.decision_default_minutes:
            settings["decision_default_minutes"] = body.decision_default_minutes
        else:
            settings.pop("decision_default_minutes", None)
        row.settings = settings
    if body.prefer_speed is not None:
        settings = dict(row.settings or {})
        if body.prefer_speed:
            settings.pop("prefer_price", None)
        else:
            settings["prefer_price"] = True
        row.settings = settings
    if body.suggest_checks is not None:
        settings = dict(row.settings or {})
        settings["no_check_suggestions"] = not body.suggest_checks
        row.settings = settings
    if body.docker_offer is False or body.uses_docker is not None:
        settings = dict(row.settings or {})
        settings["docker_offer_done"] = True
        row.settings = settings
    if body.uses_docker is not None and body.uses_docker != bool(row.uses_docker):
        if await busy(db, row.id):
            raise HTTPException(status.HTTP_409_CONFLICT, DOCKER_BUSY)
        row.uses_docker = body.uses_docker
        switched = True
    if body.budget_micros is not None:
        spent = (await _spent(db, [row.id])).get(row.id, 0)
        if body.budget_micros < spent:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "The budget can't be less than what the project has already spent.")
        row.budget_micros = body.budget_micros
    await db.commit()
    await db.refresh(row)
    out = await _one(db, row)
    # Nothing of the database is held while the computer is asked.
    await db.close()
    if switched:
        # The sandbox is made again as the other kind, and what ran in the old one is gone: an open preview with it.
        from . import preview

        if preview.of_project(row.id) is not None:
            await preview.close(row, user.id)
            out["preview_closed"] = True
    return out


DOCKER_BUSY = "This project is in the middle of something (working, paused or waiting). Let it finish or stop it first: changing this makes the project's sandbox again."


async def busy(db: AsyncSession, project_id: uuid.UUID) -> bool:
    """Whether anything is unfinished in this project (working, paused, waiting, cut off)."""
    from . import engine

    waiting = await db.scalar(
        select(func.count())
        .select_from(ProjTurn)
        .join(ProjThread, ProjThread.id == ProjTurn.thread_id)
        .where(ProjThread.project_id == project_id, ProjTurn.status.in_(engine.UNFINISHED), ProjTurn.rewind_id.is_(None))
    )
    return bool(waiting) or engine.project_running(project_id)


# Files at the top of a folder that say "this is a Docker project".
DOCKER_FILES = ("compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml", "Dockerfile")


async def docker_files(runner_id: uuid.UUID | None, user_id: uuid.UUID, folder_id: str) -> list[str]:
    """Which of ``DOCKER_FILES`` are at the top of that folder, asked of the
    computer with the owner's read-only ``view.tree``. Names from a fixed
    list only; ``[]`` on any trouble (it is only for an offer). Nothing is
    read, run or changed, and nothing is switched by asking."""
    if runner_id is None or not relay.online(runner_id):
        return []
    try:
        got = await relay.request(runner_id, user_id, "view.tree", {"path": "", "depth": 1, "max_entries": 2000}, folder=folder_id, timeout=20)
    except (relay.RunnerSaidNo, relay.RunnerOffline, relay.RunnerTimeout, relay.NotYours, ValueError):
        return []
    entries = got.get("entries") if isinstance(got, dict) and isinstance(got.get("entries"), list) else []
    top = {str(e.get("path")) for e in entries[:2000] if isinstance(e, dict) and e.get("dir") is not True}
    return [name for name in DOCKER_FILES if name in top]


@router.get("/runners/{runner_id}/folders/{folder_id}/docker-files")
async def folder_docker_files(runner_id: str, folder_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """For the new-project page: whether the chosen folder has Docker files, so Docker can be offered. Switches nothing."""
    runner = await my_runner(db, user, runner_id)
    await db.close()
    if relay.folder(runner.id, folder_id) is None:
        return {"found": []}
    return {"found": await docker_files(runner.id, user.id, folder_id)}


@router.get("/{project_id}/docker-files")
async def project_docker_files(project_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """For the one-time card in a project: ``offer`` is true only while the
    owner has never answered and the folder has Docker files. Switches nothing."""
    row = await my_project(db, user, project_id)
    if row.uses_docker or (row.settings or {}).get("docker_offer_done"):
        return {"offer": False, "found": []}
    await db.close()
    found = await docker_files(row.runner_id, user.id, row.folder_id)
    return {"offer": bool(found), "found": found}


OLD_FOR_SERVICES = "Promptly Desktop on that computer is too old to list a project's services. Update Promptly Desktop there and try again."
_SERVICE_DIR = re.compile(r"^[A-Za-z0-9._/-]{0,200}$")


@router.get("/{project_id}/services")
async def project_services(
    project_id: str, dir: str = Query(default="", max_length=200), user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """The compose services running in a Docker project's sandbox, and the
    ports each publishes (``preview.services``). It runs a command on the
    computer, so it is asked when the owner opens the list or presses
    Refresh, never on a timer. It starts nothing."""
    row = await my_project(db, user, project_id)
    if not row.uses_docker:
        return {"docker": False, "compose": False, "services": [], "note": None}
    if not _SERVICE_DIR.match(dir) or dir.startswith("/") or any(part in ("..", ".") or part.startswith("-") for part in dir.split("/") if part):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "That isn't a folder inside the project.")
    await db.close()
    return await services(row.runner_id, user.id, row.folder_id, dir)


def clean_services(got: Any) -> dict[str, Any]:
    """A runner's answer to ``preview.services`` as plain, bounded data (it is someone's computer talking)."""
    got = got if isinstance(got, dict) else {}
    out = []
    for s in (got.get("services") if isinstance(got.get("services"), list) else [])[:100]:
        if not isinstance(s, dict):
            continue
        ports = []
        for p in (s.get("ports") if isinstance(s.get("ports"), list) else [])[:50]:
            if isinstance(p, dict) and isinstance(p.get("published"), int) and not isinstance(p.get("published"), bool) and 0 < p["published"] < 65536:
                target = p.get("target") if isinstance(p.get("target"), int) and not isinstance(p.get("target"), bool) else 0
                ports.append({"published": p["published"], "target": target, "protocol": "udp" if p.get("protocol") == "udp" else "tcp"})
        out.append({"service": str(s.get("service") or "")[:120], "name": str(s.get("name") or "")[:200], "state": str(s.get("state") or "")[:40], "health": str(s.get("health") or "")[:40], "ports": ports})
    out.sort(key=lambda s: s["service"])
    note = got.get("note")
    return {"docker": got.get("docker") is True, "compose": got.get("compose") is True, "services": out, "note": " ".join(str(note).split())[:300] if isinstance(note, str) and note.strip() else None}


async def services(runner_id: uuid.UUID | None, user_id: uuid.UUID, folder_id: str, dir: str = "") -> dict[str, Any]:
    """``preview.services`` for a page. HTTP errors in plain words."""
    away = "Your computer isn't connected right now. Open Promptly Desktop on it and try again."
    if runner_id is None or not relay.online(runner_id):
        raise HTTPException(status.HTTP_409_CONFLICT, away)
    try:
        got = await relay.request(runner_id, user_id, "preview.services", {"dir": dir} if dir else {}, folder=folder_id, timeout=40)
    except relay.RunnerSaidNo as e:
        if e.code == "unknown_op":
            raise HTTPException(status.HTTP_409_CONFLICT, OLD_FOR_SERVICES) from e
        if e.code in ("paused", "halted"):
            raise HTTPException(status.HTTP_409_CONFLICT, relay.PAUSED_ON_PC if e.code == "paused" else relay.HALTED_ON_PC) from e
        raise HTTPException(status.HTTP_409_CONFLICT, "Your computer couldn't list the services just now. Try again in a moment.") from e
    except (relay.RunnerOffline, relay.RunnerTimeout) as e:
        raise HTTPException(status.HTTP_409_CONFLICT, away) from e
    except relay.NotYours as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND) from e
    return clean_services(got)


@router.delete("/{project_id}")
async def delete_project(project_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, bool]:
    """Forget the project here: its threads and their history. Nothing on the
    computer is touched; the folder and everything in it stay as they are."""
    row = await my_project(db, user, project_id)
    from app.database import SessionLocal

    from . import attach, engine, preview
    from .models import ProjAttachment

    pid = row.id
    # Nothing of the database is held while its work stops and its preview closes (each can take a while).
    await db.close()
    await engine.stop_project(pid)
    if preview.of_project(pid) is not None:
        await preview.close(row, user.id)
    async with SessionLocal() as fresh:
        gone = await fresh.get(ProjProject, pid)
        if gone is None:
            return {"ok": True}
        # What was attached to its messages goes with it: the rows by cascade, the stored files here.
        stored = list((await fresh.execute(select(ProjAttachment.storage_path).where(ProjAttachment.project_id == pid))).scalars().all())
        await fresh.delete(gone)
        await fresh.commit()
    attach.delete_blobs(stored)
    # Nothing of it is kept in this process's memory either.
    engine.forget_project(pid)
    relay.forget_project(pid)
    return {"ok": True}


class MoveProject(BaseModel):
    runner_id: uuid.UUID
    # The id that computer gave the folder when it was picked there.
    folder_id: str = Field(min_length=8, max_length=64)


@router.post("/{project_id}/move")
async def move_project(
    project_id: str, body: MoveProject, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """Point the project at a folder on another of this person's connected
    computers (its own computer is gone, or was connected afresh as a new
    one). The conversations, the budget and what was spent stay. Only while
    nothing is being worked on, and only onto a folder that computer itself
    has named in this connection: the folder is picked there first.

    What does not come along: the saved states of the folder ("rewind")
    live on the old computer, so earlier prompts can't be rewound from the
    new one."""
    row = await my_project(db, user, project_id)
    runner = await my_runner(db, user, str(body.runner_id))
    if not relay.online(runner.id):
        raise HTTPException(status.HTTP_409_CONFLICT, "That computer isn't connected right now. Open Promptly Desktop on it and try again.")
    found = relay.folder(runner.id, body.folder_id)
    if found is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Choose the folder on that computer first.")
    from . import engine

    waiting = await db.scalar(
        select(func.count())
        .select_from(ProjTurn)
        .join(ProjThread, ProjThread.id == ProjTurn.thread_id)
        .where(ProjThread.project_id == row.id, ProjTurn.status.in_(engine.UNFINISHED), ProjTurn.rewind_id.is_(None))
    )
    if waiting or engine.project_running(row.id):
        raise HTTPException(status.HTTP_409_CONFLICT, "This project is in the middle of something (working, paused or waiting). Stop it first, then move the project.")
    if row.runner_id == runner.id and row.folder_id == found["id"]:
        return await _one(db, row)
    # A preview is of the folder on the computer it was started on: it stops with the move.
    from . import preview

    if preview.of_project(row.id) is not None:
        # Nothing of the database is held while the computer is told; the move is written afresh after.
        from app.database import SessionLocal

        pid, rid = row.id, runner.id
        await db.close()
        await preview.close(row, user.id)
        async with SessionLocal() as fresh:
            row = await fresh.get(ProjProject, pid)
            if row is None or row.user_id != user.id:
                raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
            if await busy(fresh, pid):
                raise HTTPException(status.HTTP_409_CONFLICT, "This project is in the middle of something (working, paused or waiting). Stop it first, then move the project.")
            return await _moved(fresh, row, rid, found)
    return await _moved(db, row, runner.id, found)


async def _moved(db: AsyncSession, row: ProjProject, runner_id: uuid.UUID, found: dict[str, Any]) -> dict[str, Any]:
    row.runner_id = runner_id
    row.folder_id = found["id"]
    row.folder_label = found["name"]
    row.folder_path = found.get("path")
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "That folder already has a project. Choose another folder.") from e
    await db.refresh(row)
    # No line may go on speaking for this project from what it remembered.
    relay.forget_project(row.id)
    return await _one(db, row)


def _status(p: ProjProject, runner: ProjRunner | None) -> dict[str, Any]:
    usable = runner is not None and runner.revoked_at is None
    on = usable and relay.online(runner.id)
    return {
        "computer": runner_out(runner) if usable else None,
        "online": bool(on),
        # Whether the computer, in this connection, has named this project's folder.
        "folder_known": bool(on and relay.folder(runner.id, p.folder_id) is not None),
    }


@router.get("/{project_id}/status")
async def project_status(project_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Whether this project's computer is connected right now."""
    row = await my_project(db, user, project_id)
    return _status(row, await db.get(ProjRunner, row.runner_id) if row.runner_id else None)


@router.get("/{project_id}/events")
async def project_events(
    project_id: str, request: Request, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)
) -> StreamingResponse:
    """Live: the computer coming and going, and what its runner reports about
    this project. Server-Sent Events; ``: ping`` every 20 s."""
    row = await my_project(db, user, project_id)
    runner = await db.get(ProjRunner, row.runner_id) if row.runner_id else None
    first = _status(row, runner)
    pid, rid, uid = row.id, row.runner_id, user.id
    # The stream can stay open for hours and would hold a pooled connection
    # the whole time (2026-11-03). Give it back; nothing below reads the database.
    await db.close()
    return StreamingResponse(
        _stream(request, uid, pid, rid, first),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


async def _stream(
    request: Request, user_id: uuid.UUID, project_id: uuid.UUID, runner_id: uuid.UUID | None, first: dict[str, Any]
) -> AsyncGenerator[str, None]:
    q = events.subscribe(user_id)
    try:
        yield "data: " + json.dumps({"type": "status", **first}, separators=(",", ":")) + "\n\n"
        while True:
            if await request.is_disconnected():
                return
            try:
                event = await asyncio.wait_for(q.get(), timeout=PING_SECONDS)
            except asyncio.TimeoutError:
                yield ": ping\n\n"
                continue
            # Only what is about this project or its computer.
            if event.get("type") == "evt":
                if event.get("project") != str(project_id):
                    continue
            elif runner_id is None or event.get("runner") != str(runner_id):
                continue
            yield "data: " + json.dumps(event, separators=(",", ":")) + "\n\n"
    except asyncio.CancelledError:
        return
    finally:
        events.unsubscribe(user_id, q)


# ------------------------------------------------------------------ threads


def _thread_out(t: ProjThread, turns: int = 0) -> dict[str, Any]:
    return {
        "id": str(t.id),
        "project_id": str(t.project_id),
        "title": t.title,
        "turns": turns,
        "created_at": t.created_at.isoformat() if t.created_at else None,
        "updated_at": t.updated_at.isoformat() if t.updated_at else None,
    }


@router.get("/{project_id}/threads")
async def list_threads(project_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    project = await my_project(db, user, project_id)
    rows = (
        await db.execute(
            select(ProjThread, func.count(ProjTurn.id))
            .outerjoin(ProjTurn, ProjTurn.thread_id == ProjThread.id)
            .where(ProjThread.project_id == project.id, ProjThread.user_id == user.id)
            .group_by(ProjThread.id)
            .order_by(ProjThread.updated_at.desc())
        )
    ).all()
    return {"threads": [_thread_out(t, n) for t, n in rows]}


class NewThread(BaseModel):
    title: str = Field(default="", max_length=200)


@router.post("/{project_id}/threads", status_code=status.HTTP_201_CREATED)
async def create_thread(
    project_id: str, body: NewThread, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    project = await my_project(db, user, project_id)
    have = await db.scalar(select(func.count()).select_from(ProjThread).where(ProjThread.project_id == project.id))
    if (have or 0) >= MAX_THREADS:
        raise HTTPException(status.HTTP_409_CONFLICT, "This project has too many conversations. Delete the project's old ones first.")
    row = ProjThread(user_id=user.id, project_id=project.id, title=body.title.strip())
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return _thread_out(row)


@router.get("/threads/{thread_id}")
async def get_thread(thread_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    row = await db.get(ProjThread, _uuid(thread_id))
    if row is None or row.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    turns = (await db.execute(select(ProjTurn).where(ProjTurn.thread_id == row.id).order_by(ProjTurn.seq))).scalars().all()
    out = _thread_out(row, len(turns))
    out["turn_list"] = [
        {
            "id": str(t.id),
            "seq": t.seq,
            "prompt": t.prompt,
            "status": t.status,
            "created_at": t.created_at.isoformat() if t.created_at else None,
            "finished_at": t.finished_at.isoformat() if t.finished_at else None,
        }
        for t in turns
    ]
    return out
