"""The crew, for the person who owns the project (``/api/projects``): which
models it is made of, the jobs of a prompt, each agent's own page and live
stream, Stop, new instructions and "hand to another model".

Same rules as the other Projects routers: every route carries the one
Projects dependency, and every project, job and agent is looked up **by
owner** (404 for anyone else, another admin included). Nothing here is
reachable from an admin route. Briefs, steps and output are never logged.
"""
from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import AsyncGenerator
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.database import get_db

from . import attach, crew, crewrules, engine, events, propose, relay
from .access import NOT_FOUND, require_projects_user
from .models import JOB_ENDED, ROLES, TOOL_ROLES, ProjAgent, ProjCrew, ProjCrewTemplate, ProjJob, ProjProject, ProjStep, ProjThread, ProjTurn
from .router import _uuid, my_project
from .runs_router import AWAY, PING_SECONDS, Attached, _ask, _frame, _sees, _wanted, my_turn

router = APIRouter(dependencies=[Depends(require_projects_user)])

MAX_NOTE_CHARS = 600
# A model's counts are shown only once it has this many checked jobs.
MIN_SCORED_JOBS = 10


# ------------------------------------------------------------------ who is in the crew


def _judged_out(j: crewrules.Judged) -> dict[str, Any]:
    return {
        "ok": j.ok,
        "why": j.why or None,
        "code": j.code or None,
        "name": j.name,
        "tools": j.tools,
        "context": j.context,
        "price": {"input_micros_per_mtok": j.price[0], "output_micros_per_mtok": j.price[1]} if j.price else None,
    }


async def _scores(db: AsyncSession, user: User) -> list[dict[str, Any]]:
    """This person's own runs, per model and role: how many jobs that had a
    check, and how many of those were clean. Counts and shares, never a
    ranking; and nothing at all for a model until it has ``MIN_SCORED_JOBS``."""
    first = (
        select(ProjAgent.job_id, ProjAgent.provider_id, ProjAgent.model_id)
        .where(ProjAgent.user_id == user.id, ProjAgent.handover_from.is_(None))
        .subquery()
    )
    rows = (
        await db.execute(
            select(first.c.provider_id, first.c.model_id, ProjJob.role, func.count(), func.sum(case((ProjJob.clean.is_(True), 1), else_=0)))
            .join(first, first.c.job_id == ProjJob.id)
            .where(ProjJob.user_id == user.id, ProjJob.role == "builder", ProjJob.check_command.isnot(None), ProjJob.state.in_(JOB_ENDED))
            .group_by(first.c.provider_id, first.c.model_id, ProjJob.role)
        )
    ).all()
    out = []
    for provider_id, model_id, role, n, clean in rows:
        enough = int(n) >= MIN_SCORED_JOBS
        out.append(
            {
                "provider_id": str(provider_id) if provider_id else None,
                "model_id": model_id,
                "role": role,
                "enough": enough,
                "need": MIN_SCORED_JOBS,
                # Before there are enough, only how many there are so far.
                "jobs": int(n),
                "clean": int(clean or 0) if enough else None,
                "clean_share": round(int(clean or 0) / int(n), 3) if enough else None,
            }
        )
    return sorted(out, key=lambda r: (r["model_id"], r["role"]))


@router.get("/scores")
async def my_scores(user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """How each model did on the jobs **I** gave it. Mine only."""
    return {
        "scores": await _scores(db, user),
        "about": "A clean job is one whose check passed within two tries, with no handover, no stop or new instructions from you, no malformed tool calls, and sent back at most once. "
        "Jobs differ and you choose who gets what, so this says how a model did on the work it was given, not which model is better.",
    }


def _suggest(models: list[dict[str, Any]], current: tuple[str, str] | None) -> list[dict[str, Any]]:
    """A crew to start from, worked out by code from what this person may
    use: the project's own model (or the first usable one) as orchestrator,
    and the cheapest usable model as builder and as scout. Never applied by
    itself: the owner sees it and confirms it."""
    usable = [m for m in models if m["roles"]["builder"]["ok"]]
    if not usable:
        return []

    def cost(m: dict[str, Any]) -> int:
        p = m["roles"]["builder"]["price"] or {}
        return int(p.get("input_micros_per_mtok") or 0) + int(p.get("output_micros_per_mtok") or 0)

    lead = next((m for m in usable if current and (m["provider_id"], m["model_id"]) == current), None) or max(usable, key=cost)
    cheap = min(usable, key=cost)
    out = [{"role": "orchestrator", "fallback": False, "provider_id": lead["provider_id"], "model_id": lead["model_id"], "note": "", "good_at": ""}]
    out.append({"role": "builder", "fallback": False, "provider_id": cheap["provider_id"], "model_id": cheap["model_id"], "note": "", "good_at": ""})
    if (lead["provider_id"], lead["model_id"]) != (cheap["provider_id"], cheap["model_id"]):
        out.append({"role": "builder", "fallback": True, "provider_id": lead["provider_id"], "model_id": lead["model_id"], "note": "", "good_at": ""})
    out.append({"role": "scout", "fallback": False, "provider_id": cheap["provider_id"], "model_id": cheap["model_id"], "note": "", "good_at": ""})
    for m, name in zip(out, crewrules.fill_names(out)):
        m["name"] = name
    return out


@router.get("/{project_id}/crew")
async def get_crew(project_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """The project's crew, every model this person could put in it (with
    what each can be and why not), a suggestion to start from when there is
    no crew yet, and this person's own counts per model."""
    from app.models_config.router import list_available_models_for

    project = await my_project(db, user, project_id)
    rows = sorted(await crewrules.members(db, project.id), key=lambda r: (r.pos, r.created_at))
    members = []
    for r in rows:
        j = await crewrules.judge(db, user, r.provider_id, r.model_id, r.role)
        # ``name`` is the seat's own name; the model's is ``model_name``. ``notebook``: what the seat has kept from its jobs here.
        members.append({"role": r.role, "fallback": r.rank == 1, "provider_id": str(r.provider_id), "model_id": r.model_id, "note": r.note, "good_at": r.good_at,
                        "key": str(r.id), "parent": str(r.parent_id) if r.parent_id else None, "prompt": r.prompt, "budget_micros": r.budget_micros, **_judged_out(j),
                        "model_name": j.name, "name": crewrules.seat_label(r), "notebook": r.notebook})  # fmt: skip
    models = []
    for m in await list_available_models_for(user, db):
        tool_role = await crewrules.judge(db, user, m.provider_id, m.model_id, "builder")
        adviser = await crewrules.judge(db, user, m.provider_id, m.model_id, "adviser")
        models.append(
            {
                "provider_id": str(m.provider_id),
                "provider_name": m.provider_name,
                "model_id": m.model_id,
                "name": m.display_name,
                "context": tool_role.context,
                "tools": tool_role.tools,
                "price": _judged_out(tool_role)["price"],
                # Whether it can have a role that uses tools, and whether it can be an adviser.
                "roles": {"builder": _judged_out(tool_role), "adviser": _judged_out(adviser)},
            }
        )
    current = (str(project.orchestrator_provider_id), project.orchestrator_model_id) if project.orchestrator_provider_id and project.orchestrator_model_id else None
    return {
        "members": members,
        "has_crew": any(r.role == "orchestrator" and r.rank == 0 for r in rows),
        "roles": list(ROLES),
        "tool_roles": list(TOOL_ROLES),
        "models": models,
        "suggestion": _suggest(models, current) if not rows else [],
        "scores": await _scores(db, user),
        # The most agents that work at the same time in this project (fewer when it uses Docker). A member does one job
        # at a time, so a crew with fewer members than this never reaches it.
        "max_at_once": crew.at_once(bool(project.uses_docker)),
        "uses_docker": bool(project.uses_docker),
    }


class Member(BaseModel):
    role: str = Field(max_length=16)
    fallback: bool = False
    provider_id: uuid.UUID
    model_id: str = Field(min_length=1, max_length=255)
    # The seat's name ("UI builder"): one of its own within the crew. Blank: it is given one ("Builder 2").
    # (Longer than a name may be, so the limit is said in plain words rather than refused by the schema.)
    name: str = Field(default="", max_length=200)
    note: str = Field(default="", max_length=MAX_NOTE_CHARS)
    # What the owner uses this member for ("creative writing, page copy"). Kept apart from its role.
    good_at: str = Field(default="", max_length=crewrules.GOOD_AT_CHARS)
    # The tree: this member's own key (any short text the page chose), and the key of the member it reports to (None: the orchestrator).
    key: str | None = Field(default=None, max_length=64)
    parent: str | None = Field(default=None, max_length=64)
    # The owner's own instructions for this member: added to its role's prompt; they never change what it may do.
    prompt: str = Field(default="", max_length=crewrules.PROMPT_CHARS + 200)
    # An optional cap on what this member's branch may spend, inside the project's budget.
    budget_micros: int | None = Field(default=None, ge=0, le=10_000_000_000)


class CrewIn(BaseModel):
    # An empty list takes the crew away: the project goes back to one agent. (Longer than a crew may be, so the
    # limit is said in plain words below rather than refused by the schema.)
    members: list[Member] = Field(max_length=64)


@router.put("/{project_id}/crew")
async def put_crew(project_id: str, body: CrewIn, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Save the crew. Every model is checked now (and again each time an
    agent starts): only what this person may use, no custom models, no model
    without tools in a role that needs them, none without a price. A model
    whose tool use isn't known is asked, once, to call a harmless tool."""
    project = await my_project(db, user, project_id)
    await save_crew(db, user, project, body.members)
    await db.commit()
    return await get_crew(project_id, user, db)


async def save_crew(db: AsyncSession, user: User, project: ProjProject, members: list[Member]) -> None:
    """The one way a project's crew changes: the owner's save (``PUT``), and
    the owner choosing "Use this team" on a proposed team (``asks.answer``).
    Everything is checked here; a refusal is an ``HTTPException`` with plain
    words. The caller commits."""
    body = CrewIn(members=members)
    shape = [{"key": m.key, "parent": m.parent, "role": m.role, "fallback": m.fallback, "provider_id": m.provider_id, "model_id": m.model_id, "name": m.name} for m in body.members]
    problem = crewrules.shape_problem(shape)
    if problem:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, problem)
    names = crewrules.fill_names(shape)
    busy = (
        await db.execute(
            select(ProjTurn.id).join(ProjThread, ProjThread.id == ProjTurn.thread_id).where(ProjThread.project_id == project.id, ProjTurn.status == "running").limit(1)
        )
    ).first()
    if busy is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "The project is working right now. Change the crew when it has finished, or stop it first.")
    checked: set[tuple[uuid.UUID, str, str]] = set()
    for m in body.members:
        # The same model in several seats of a role is checked once.
        if (m.provider_id, m.model_id, m.role) in checked:
            continue
        checked.add((m.provider_id, m.model_id, m.role))
        j = await crewrules.judge(db, user, m.provider_id, m.model_id, m.role)
        if j.ok and j.tools == "unknown" and m.role in TOOL_ROLES:
            # Not known from its catalog: ask it once, and keep the answer.
            await crewrules.tool_check(db, user, j.provider, m.model_id, project.id, project.budget_micros)
            j = await crewrules.judge(db, user, m.provider_id, m.model_id, m.role)
        if not j.ok:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, j.why)
    # A seat keeps its notebook through a save: by its key when the page sent the one it was given, else by its name.
    old = await crewrules.members(db, project.id)
    by_key = {str(r.id): r.notebook for r in old if r.notebook}
    # (By name only for a save that sends no keys at all: with keys, a new member that happens to be given
    # the name of one that was taken out must not get that one's notes.)
    keyed = any((m.key or "") in {str(r.id) for r in old} for m in body.members)
    by_name = {} if keyed else {crewrules.seat_label(r).lower(): r.notebook for r in old if r.notebook}
    for row in old:
        await db.delete(row)
    await db.flush()
    made: dict[str, ProjCrew] = {}
    for i, m in enumerate(body.members):
        notebook = by_key.get(m.key or "") or by_name.get(names[i].lower()) or ""
        row = ProjCrew(user_id=user.id, project_id=project.id, role=m.role, rank=1 if m.fallback else 0, provider_id=m.provider_id, model_id=m.model_id,
                       note=crewrules.clean_words(m.note, MAX_NOTE_CHARS), good_at=crewrules.clean_words(m.good_at, crewrules.GOOD_AT_CHARS),
                       prompt=crewrules.clean_prompt(m.prompt), budget_micros=m.budget_micros, name=names[i][: crewrules.NAME_CHARS], pos=i, notebook=notebook)  # fmt: skip
        db.add(row)
        made[m.key or f"#{i}"] = row
        if m.role == "orchestrator" and not m.fallback:
            project.orchestrator_provider_id, project.orchestrator_model_id = m.provider_id, m.model_id
    await db.flush()
    for i, m in enumerate(body.members):
        if m.parent:
            made[m.key or f"#{i}"].parent_id = made[m.parent].id
    await db.flush()


# ------------------------------------------------------------------ saved teams


def _template_out(t: ProjCrewTemplate) -> dict[str, Any]:
    # A team saved before members had names is given them here, as a save would.
    members = [dict(m) for m in (t.members or []) if isinstance(m, dict) and m.get("role")]
    for m, name in zip(members, crewrules.fill_names(members)):
        m["name"] = name[: crewrules.NAME_CHARS]
    return {"id": str(t.id), "name": t.name, "members": members, "created_at": t.created_at.isoformat() if t.created_at else None}


@router.get("/crew/templates")
async def crew_templates(user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """This person's saved teams: a crew's shape under a name, to start another project from."""
    rows = (await db.execute(select(ProjCrewTemplate).where(ProjCrewTemplate.user_id == user.id).order_by(ProjCrewTemplate.created_at.desc()))).scalars().all()
    return {"templates": [_template_out(t) for t in rows]}


class TemplateIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    # The team as it stands on the page; left out: the crew this project has saved.
    members: list[Member] | None = Field(default=None, max_length=64)


@router.post("/{project_id}/crew/template", status_code=201)
async def save_crew_template(project_id: str, body: TemplateIn, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Save a crew's shape as a named team of this person's. Its models are
    not checked here: a team is loaded into the crew setup and saved there
    like any crew, where every model is checked."""
    project = await my_project(db, user, project_id)
    name = crewrules.clean_words(body.name, propose.NAME_CHARS)
    if not name:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Give the team a name.")
    if body.members is not None:
        given = [{"key": m.key or f"#{i}", "parent": m.parent, "name": crewrules.clean_name(m.name), "role": m.role, "fallback": m.fallback, "provider_id": str(m.provider_id), "model_id": m.model_id,
                  "note": crewrules.clean_words(m.note, MAX_NOTE_CHARS), "good_at": crewrules.clean_words(m.good_at, crewrules.GOOD_AT_CHARS), "prompt": crewrules.clean_prompt(m.prompt), "budget_micros": m.budget_micros}
                 for i, m in enumerate(body.members)]  # fmt: skip
    else:
        given = [{"key": str(r.id), "parent": str(r.parent_id) if r.parent_id else None, "name": r.name, "role": r.role, "fallback": r.rank == 1, "provider_id": str(r.provider_id), "model_id": r.model_id,
                  "note": r.note, "good_at": r.good_at, "prompt": r.prompt, "budget_micros": r.budget_micros}
                 for r in sorted(await crewrules.members(db, project.id), key=lambda r: (r.pos, r.created_at))]  # fmt: skip
    if not given:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "There is no crew to save yet. Set one up first.")
    problem = crewrules.shape_problem(given)
    if problem:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, problem)
    for m, seat in zip(given, crewrules.fill_names(given)):
        m["name"] = seat[: crewrules.NAME_CHARS]
    count = await db.scalar(select(func.count()).select_from(ProjCrewTemplate).where(ProjCrewTemplate.user_id == user.id))
    if (count or 0) >= propose.MAX_TEMPLATES:
        raise HTTPException(status.HTTP_409_CONFLICT, f"You have {propose.MAX_TEMPLATES} saved teams, which is the most there can be. Delete one first.")
    row = ProjCrewTemplate(user_id=user.id, name=name, members=given)
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return _template_out(row)


@router.delete("/crew/templates/{template_id}")
async def delete_crew_template(template_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    row = await db.get(ProjCrewTemplate, _uuid(template_id))
    if row is None or row.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    await db.delete(row)
    await db.commit()
    return {"ok": True}


# ------------------------------------------------------------------ jobs and agents


async def my_job(db: AsyncSession, user: User, job_id: str) -> ProjJob:
    row = await db.get(ProjJob, _uuid(job_id))
    if row is None or row.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    return row


async def my_agent(db: AsyncSession, user: User, agent_id: str) -> ProjAgent:
    row = await db.get(ProjAgent, _uuid(agent_id))
    if row is None or row.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    return row


async def crew_of_turns(db: AsyncSession, turn_ids: list[uuid.UUID]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    if not turn_ids:
        return [], []
    # In a prompt's order, then each job's number: ``seq`` is given by code one after the other, while
    # ``created_at`` is the database clock's, which can step back (a machine's clock being corrected) and
    # once put a reviewer's job before the job it reviewed.
    jobs = (
        await db.execute(select(ProjJob).join(ProjTurn, ProjTurn.id == ProjJob.turn_id).where(ProjJob.turn_id.in_(turn_ids)).order_by(ProjTurn.created_at, ProjJob.turn_id, ProjJob.seq))
    ).scalars().all()
    agents = (
        await db.execute(
            select(ProjAgent)
            .join(ProjTurn, ProjTurn.id == ProjAgent.turn_id)
            .join(ProjJob, ProjJob.id == ProjAgent.job_id)
            .where(ProjAgent.turn_id.in_(turn_ids))
            .order_by(ProjTurn.created_at, ProjAgent.turn_id, ProjJob.seq, ProjAgent.created_at)
        )
    ).scalars().all()
    return [crew.job_out(j) for j in jobs], [crew.agent_out(a) for a in agents]


@router.get("/turns/{turn_id}/jobs")
async def turn_jobs(turn_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """A prompt's jobs and the agents that worked them."""
    turn, _thread = await my_turn(db, user, turn_id)
    jobs, agents = await crew_of_turns(db, [turn.id])
    return {"jobs": jobs, "agents": agents}


@router.get("/jobs/{job_id}")
async def get_job(job_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    job = await my_job(db, user, job_id)
    agents = (await db.execute(select(ProjAgent).where(ProjAgent.job_id == job.id).order_by(ProjAgent.created_at))).scalars().all()
    return {**crew.job_out(job), "agents": [crew.agent_out(a) for a in agents]}


@router.post("/jobs/{job_id}/stop")
async def stop_job(job_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Stop this one job now. The other jobs carry on."""
    job = await my_job(db, user, job_id)
    jid = job.id
    await db.close()
    return {"ok": True, "state": await crew.stop_job(jid, by="owner")}


class Rebrief(BaseModel):
    text: str = Field(min_length=1, max_length=8000)


@router.post("/jobs/{job_id}/rebrief")
async def rebrief_job(job_id: str, body: Rebrief, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """New instructions for a job that is going. Its agent reads them before its next step."""
    return await tell_job(job_id, Tell(text=body.text), user, db)


class Tell(BaseModel):
    text: str = Field(min_length=1, max_length=8000)
    attachments: list[Attached] = Field(default_factory=list, max_length=attach.MAX_PER_MESSAGE)


@router.post("/jobs/{job_id}/tell")
async def tell_job(job_id: str, body: Tell, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """The owner writes to this job's agent while it works. The agent is
    given it before its next step, as the owner's own words, and keeps its
    work; the orchestrator is told in a short note, so it does not work
    against the owner. A job that is over is a 409 that says so."""
    job = await my_job(db, user, job_id)
    text = body.text.strip()
    if not text:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Say what you want it to know.")
    if job.state in JOB_ENDED:
        raise HTTPException(status.HTTP_409_CONFLICT, OVER)
    files: list[dict[str, Any]] = []
    if body.attachments:
        agent = (await db.execute(select(ProjAgent).where(ProjAgent.job_id == job.id).order_by(ProjAgent.created_at.desc()))).scalars().first()
        sees = await _sees(db, agent.provider_id, agent.model_id) if agent is not None else False
        try:
            files = await attach.take(db, user_id=user.id, project_id=job.project_id, wanted=_wanted(body.attachments), sees_images=sees, may_put=False)
        except attach.Refused as e:
            raise HTTPException(e.status, NOT_FOUND if e.status == 404 else e.text) from e
    jid = job.id
    await db.close()
    ok, said = await crew.owner_tell(jid, text, files)
    if not ok:
        raise HTTPException(status.HTTP_409_CONFLICT, OVER if "is over" in said else said)
    return {"ok": True, "said": said}


OVER = "This job is over, so its agent can't be told anything more. Tell the orchestrator instead: it can start new work."


def _step_rows(rows: list[ProjStep]) -> list[dict[str, Any]]:
    return [engine.step_out(s) for s in rows]


@router.get("/agents/{agent_id}")
async def get_agent(
    agent_id: str, after: int = Query(default=0, ge=0), user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """One agent: its job and brief, and every step it took (after ``after``)."""
    agent = await my_agent(db, user, agent_id)
    job = await db.get(ProjJob, agent.job_id)
    steps = (await db.execute(select(ProjStep).where(ProjStep.agent_id == agent.id, ProjStep.seq > after).order_by(ProjStep.seq))).scalars().all()
    # Who gave it the job, when a head of the crew did (its name): the page says whose brief it is.
    given_by = None
    if job is not None and job.parent_job_id is not None:
        given_by = await db.scalar(select(ProjAgent.seat).where(ProjAgent.job_id == job.parent_job_id, ProjAgent.seat.is_not(None)).order_by(ProjAgent.created_at.desc()).limit(1))
    return {**crew.agent_out(agent), "brief": agent.brief, "given_by": given_by, "job": crew.job_out(job) if job is not None else None, "steps": _step_rows(list(steps)), "live": crew.live(agent.id)}


@router.get("/agents/{agent_id}/changes")
async def agent_changes(
    agent_id: str, path: str | None = Query(default=None, max_length=400), user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """What this agent has changed: in its copy while it works there (asked
    of the computer now), or what its job landed in the folder."""
    agent = await my_agent(db, user, agent_id)
    job = await db.get(ProjJob, agent.job_id)
    project = await db.get(ProjProject, agent.project_id)
    if job is None or project is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    if path is None and job.state == "landed":
        return {"files": job.files_changed, "known": job.files_changed is not None, "where": "landed"}
    # Nothing of the database is held while the computer is asked.
    await db.close()
    if agent.copy_id:
        args: dict[str, Any] = {"copy": agent.copy_id, "max_files": 500} if path is None else {"copy": agent.copy_id, "path": path, "max_chars": 120_000}
        got = await _ask(project, user, "copy.diff", args, timeout=60)
        where = "copy"
    elif job.base_checkpoint:
        args = {"from": job.base_checkpoint, "max_files": 500} if path is None else {"from": job.base_checkpoint, "path": path, "max_chars": 120_000}
        if job.landed_checkpoint:
            args["to"] = job.landed_checkpoint
        got = await _ask(project, user, "cp.diff", args, timeout=60)
        where = "landed" if job.landed_checkpoint else "folder"
    else:
        return {"files": [], "known": True, "where": "none"}
    if path is None:
        files = [
            {"path": str(f.get("path"))[:400], "change": f.get("change") if f.get("change") in ("added", "modified", "deleted") else "modified", "added": f.get("added"), "removed": f.get("removed")}
            for f in (got.get("files") if isinstance(got.get("files"), list) else [])[:500]
            if isinstance(f, dict)
        ]
        return {"files": files, "known": True, "where": where}
    return {"path": path, "change": got.get("change"), "patch": str(got.get("patch") or "")[:120_000], "truncated": got.get("truncated") is True, "masked": int(got.get("masked") or 0), "where": where}


class HandOver(BaseModel):
    provider_id: uuid.UUID
    model_id: str = Field(min_length=1, max_length=255)


@router.post("/agents/{agent_id}/handover")
async def hand_over(agent_id: str, body: HandOver, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Hand this agent's job to another model of the crew. The other model
    starts in the same copy, from a note of the work so far that code builds
    from the step log."""
    agent = await my_agent(db, user, agent_id)
    project = await db.get(ProjProject, agent.project_id)
    if project is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    rows = await crewrules.members(db, agent.project_id)
    if not any((r.provider_id, r.model_id) == (body.provider_id, body.model_id) for r in rows):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "That model isn't in this project's crew. Add it to the crew first.")
    if (agent.provider_id, agent.model_id) == (body.provider_id, body.model_id):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "That is the model it is on now. Choose another.")
    j = await crewrules.judge(db, user, body.provider_id, body.model_id, agent.role)
    if not j.ok:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, j.why)
    if project.runner_id is None or not relay.online(project.runner_id):
        raise HTTPException(status.HTTP_409_CONFLICT, AWAY)
    ok, said = await crew.hand_over(agent.id, body.provider_id, body.model_id)
    if not ok:
        raise HTTPException(status.HTTP_409_CONFLICT, said)
    return {"ok": True}


@router.get("/agents/{agent_id}/events")
async def agent_events(
    agent_id: str, request: Request, after: int = Query(default=0, ge=0), user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)
) -> StreamingResponse:
    """Live: every step of this one agent, its command output as it is
    printed and its words as they are written. Server-Sent Events; replays
    the stored steps after ``after`` first, then follows."""
    agent = await my_agent(db, user, agent_id)
    aid, uid = agent.id, user.id
    last = request.headers.get("last-event-id")
    start = max(after, int(last)) if last and last.isdigit() else after
    # Open for hours: give the pooled connection back now. What the stream
    # reads later, it reads on short sessions of its own.
    await db.close()
    return StreamingResponse(_stream(request, uid, aid, start), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


async def _since(user_id: uuid.UUID, agent_id: uuid.UUID, after: int) -> tuple[dict[str, Any], list[dict[str, Any]]] | None:
    from app.database import SessionLocal

    async with SessionLocal() as db:
        agent = await db.get(ProjAgent, agent_id)
        if agent is None or agent.user_id != user_id:
            return None
        job = await db.get(ProjJob, agent.job_id)
        steps = (await db.execute(select(ProjStep).where(ProjStep.agent_id == agent_id, ProjStep.seq > after).order_by(ProjStep.seq))).scalars().all()
        return {"ev": "hello", "who": crew.agent_out(agent), "job": crew.job_out(job) if job is not None else None, "live": crew.live(agent_id)}, _step_rows(list(steps))


async def _stream(request: Request, user_id: uuid.UUID, agent_id: uuid.UUID, after: int) -> AsyncGenerator[str, None]:
    q = events.subscribe(user_id)  # before the snapshot, so nothing falls between the two
    try:
        snap = await _since(user_id, agent_id, after)
        if snap is None:
            return
        hello, steps = snap
        have = after
        job_id = (hello["job"] or {}).get("id")
        yield _frame(hello)
        for s in steps:
            have = s["seq"]
            yield _frame({"ev": "step", "step": s}, str(s["seq"]))
        while True:
            if await request.is_disconnected():
                return
            try:
                event = await asyncio.wait_for(q.get(), timeout=PING_SECONDS)
            except asyncio.TimeoutError:
                yield ": ping\n\n"
                continue
            if event.get("type") != "proj":
                continue
            ev = event.get("ev")
            if ev == "crew_agent" and event["who"]["id"] == str(agent_id):
                yield _frame({"ev": "who", "who": event["who"]})
            elif ev == "job" and event["job"]["id"] == job_id:
                yield _frame({"ev": "job", "job": event["job"]})
            elif event.get("agent") != str(agent_id):
                continue
            elif ev == "step":
                step = event["step"]
                if step["seq"] <= have:
                    continue
                if step["seq"] > have + 1:
                    missed = await _since(user_id, agent_id, have)
                    for s in missed[1] if missed else []:
                        have = s["seq"]
                        yield _frame({"ev": "step", "step": s}, str(s["seq"]))
                    continue
                have = step["seq"]
                yield _frame({"ev": "step", "step": step}, str(step["seq"]))
            elif ev in ("out", "delta"):
                yield _frame({k: v for k, v in event.items() if k not in ("type", "thread", "project", "turn", "agent")})
    except asyncio.CancelledError:
        return
    finally:
        events.unsubscribe(user_id, q)


__all__ = ["crew_of_turns", "router"]
