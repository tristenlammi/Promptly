"""The orchestrator proposes the team (``propose_crew``), and saved teams.

The prompt's own agent (the orchestrator, or the lone agent of a project
with no crew yet) may *propose* a crew: a tree of members, each a seat with
a name of its own, a job (builder, scout, reviewer, adviser), a model, what
to use it for and instructions. The same model may be in any number of
seats. What this file keeps, by code:

* **Only the owner's models.** Called with no members the tool answers
  with the table of models this owner may use (name, id, price, context
  size, whether it uses tools and sees pictures, and what the owner already
  uses it for: in this project's crew, or else in their other projects'
  crews and saved teams). A member that names any other model
  is refused, by name.
* **Checked exactly like a save.** The same shape rules
  (``crewrules.shape_problem``: one orchestrator, a builder, at most 16
  members, three levels, only a builder has reports) and the same check of
  every model for its role (``crewrules.judge``).
* **Nothing is saved and nothing runs from a proposal.** It becomes a
  decision card (a ``proj_asks`` row with ``proposal``) that blocks
  everything, like any decision that does: the work waits for the owner.
  The crew itself only ever changes through the owner's own save
  (``PUT /{id}/crew``), which the card's "Use this team" and "Change it"
  call; "Keep it simple" saves nothing.
* A proposal is never taken by a timeout: it has no "go with the
  recommended option".

A saved team (``proj_crew_templates``) is a crew's shape under a name, the
owner's own, to start another project from. It is loaded into the crew
setup and saved there like any crew, so every model is checked again.
"""
from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import func, select

from . import asks, crewrules, scrub
from .models import ROLES, ProjAsk, ProjCrew, ProjCrewTemplate, ProjProject

TITLE = "The team for this project"
OPTIONS = [
    {"label": "Use this team", "leads_to": "This crew is saved for the project and the work goes on with it."},
    {"label": "Change it", "leads_to": "You change the team on the crew map first; what you save is what is used."},
    {"label": "Keep it simple", "leads_to": "Nothing is saved: the work goes on with the project as it is set up now."},
]
MAX_WHY = 600
MAX_TABLE = 40
MAX_TEMPLATES = 30
NAME_CHARS = 80


async def table(db: Any, user: Any, project_id: Any = None) -> list[dict[str, Any]]:
    """The models this owner may put in a crew, as the proposing agent is
    shown them. With ``project_id``: what the owner says they use each for
    (their own words; costs nothing to add): from the crew this project has,
    or, for a model they have said nothing about here, from their other
    projects' crews and their saved teams."""
    from app.models_config.router import list_available_models_for

    from . import engine

    uses: dict[tuple[str, str], list[str]] = {}
    if project_id is not None:
        for r in await crewrules.members(db, project_id):
            words = " ".join((r.good_at or "").split())
            if words and words not in uses.setdefault((str(r.provider_id), r.model_id), []):
                uses[(str(r.provider_id), r.model_id)].append(words)
        # Said elsewhere by the same owner: only for a model with no words in this project.
        here = {k for k, v in uses.items() if v}
        other = (await db.execute(select(ProjCrew.provider_id, ProjCrew.model_id, ProjCrew.good_at).where(ProjCrew.user_id == user.id, ProjCrew.project_id != project_id, ProjCrew.good_at != "").limit(400))).all()
        saved = (await db.execute(select(ProjCrewTemplate.members).where(ProjCrewTemplate.user_id == user.id).limit(MAX_TEMPLATES))).scalars().all()
        said = [(str(p), str(m), g) for p, m, g in other] + [(str(x.get("provider_id")), str(x.get("model_id")), x.get("good_at")) for t in saved for x in (t or []) if isinstance(x, dict)]
        for provider_id, model_id, good_at in said:
            words = " ".join(str(good_at or "").split())
            if words and (provider_id, model_id) not in here and words not in uses.setdefault((provider_id, model_id), []):
                uses[(provider_id, model_id)].append(words)
    out = []
    for m in (await list_available_models_for(user, db))[:MAX_TABLE]:
        j = await crewrules.judge(db, user, m.provider_id, m.model_id, "builder")
        a = j if j.ok else await crewrules.judge(db, user, m.provider_id, m.model_id, "adviser")
        if not a.ok:
            continue
        out.append(
            {
                "id": m.model_id,
                "name": m.display_name,
                "provider_id": str(m.provider_id),
                "price_usd_per_million_tokens": {"in": j.price[0] / 1_000_000, "out": j.price[1] / 1_000_000} if j.price else None,
                "context_tokens": j.context,
                # A model that can't use tools can only be an adviser.
                "can_be": ["orchestrator", "builder", "scout", "reviewer", "adviser"] if j.ok else ["adviser"],
                "sees_pictures": bool(engine.sees_images(j.provider or a.provider, m.model_id)),
                **({"the_owner_uses_it_for": "; ".join(uses[(str(m.provider_id), m.model_id)])[:300]} if (str(m.provider_id), m.model_id) in uses else {}),
            }
        )
    return out


def tier(prices: list[tuple[int, int] | None]) -> dict[str, Any]:
    """A rough word for what a team costs to run, from its members' prices
    (USD micros per million tokens). Rough on purpose: what a request costs
    depends on the work."""
    known = [p for p in prices if p]
    if not known:
        return {"name": "unknown", "words": "No price is known for these models, so the cost can't be estimated."}
    top = max(p[1] for p in known) / 1_000_000
    mean = sum(p[1] for p in known) / len(known) / 1_000_000
    n = len(prices)
    if top < 3 and n <= 4:
        name, words = "low", "Low: inexpensive models, and few of them."
    elif top >= 30 or (mean >= 10 and n >= 5):
        name, words = "high", "High: expensive models, or many members working at once."
    else:
        name, words = "medium", "Medium: a mix of prices, or several members working at once."
    return {"name": name, "words": words, "members": n, "dearest_out_usd_per_million": round(top, 2)}


async def check(db: Any, user: Any, given: list[dict[str, Any]]) -> tuple[str | None, list[dict[str, Any]], dict[str, Any]]:
    """A proposed team as it would be saved: (what is wrong in plain words or
    None, the members cleaned, the cost tier)."""
    models = await table(db, user)
    by_id = {m["id"]: m for m in models}
    lower = {m["id"].lower(): m for m in models}
    rows: list[dict[str, Any]] = []
    for i, g in enumerate(given):
        if not isinstance(g, dict):
            return "Each member is an object with role and model.", [], {}
        role = str(g.get("role") or "").strip().lower()
        if role not in ROLES:
            return f"There is no role {role[:40]!r}. A member is an orchestrator, builder, scout, reviewer or adviser.", [], {}
        wanted = str(g.get("model") or "").strip()
        m = by_id.get(wanted) or lower.get(wanted.lower())
        if m is None:
            return f"{wanted[:120]!r} is not one of the models the owner may use. Use an id from the table exactly as it is given (call propose_crew with no members to see the table).", [], {}
        rows.append(
            {
                "key": " ".join(str(g.get("key") or f"m{i + 1}").split())[:64],
                "parent": (" ".join(str(g.get("parent")).split())[:64] or None) if g.get("parent") else None,
                "role": role,
                "fallback": False,
                "provider_id": m["provider_id"],
                "model_id": m["id"],
                # The seat's own name (given one below when left out), and the model's.
                "name": crewrules.clean_name(g.get("name")),
                "model_name": m["name"],
                "note": "",
                "good_at": crewrules.clean_words(g.get("good_at"), crewrules.GOOD_AT_CHARS),
                "prompt": crewrules.clean_prompt(g.get("instructions")),
            }
        )
    if len({r["key"] for r in rows}) != len(rows):
        return "Two members have the same key. Give each member a key of its own.", [], {}
    problem = crewrules.shape_problem(rows)
    if problem:
        return problem, [], {}
    for r, name in zip(rows, crewrules.fill_names(rows)):
        r["name"] = name[: crewrules.NAME_CHARS]
    prices = []
    for r in rows:
        j = await crewrules.judge(db, user, uuid.UUID(r["provider_id"]), r["model_id"], r["role"])
        if not j.ok:
            return j.why, [], {}
        prices.append(j.price)
    return None, rows, tier(prices)


def writer(run: Any, args: dict[str, Any], done: dict[str, Any], made: list[dict[str, Any]]) -> Any:
    """``propose_crew``, as one write in the transaction that stores its
    result step (like ``asks.writer``)."""

    async def _write(db: Any) -> None:
        from app.auth.models import User

        if run.agent_id is not None or run.role not in (None, "orchestrator"):
            done.update(ok=False, error="Only the orchestrator can propose the team.", code="bad_call")
            return
        project = await db.get(ProjProject, run.project_id)
        user = await db.get(User, run.user_id)
        if project is None or user is None:
            done.update(ok=False, error="This project was deleted.", code="gone")
            return
        given = args.get("members") or []
        if not given:
            done.update(
                ok=True,
                data={
                    "models": await table(db, user, run.project_id),
                    "roles": {
                        "orchestrator": "plans and hands out the work (exactly one, at the top)",
                        "builder": "changes files and runs commands; may have members reporting to it",
                        "scout": "reads and reports",
                        "reviewer": "reads landed work and gives a verdict",
                        "adviser": "answers in words from files it is given",
                    },
                    "rules": f"At most {crewrules.MAX_MEMBERS} members and {crewrules.MAX_DEPTH} levels under the orchestrator; only a builder can have members reporting to it (parent = that builder's key). One orchestrator and at least one builder. "
                    "Each member is one agent that does one job at a time, with a name of its own: for work that should go on side by side, propose several members. The same model may be used for any number of them.",
                    "next": "Call propose_crew again with members. Only these models can be used: any other is refused.",
                },
            )
            return
        have = await asks.open_in(db, run.project_id)
        if any(a.proposal for a in have):
            done.update(ok=False, error="A team is already proposed and waiting for the owner. Wait for their answer: it is given to you as a message.", code="full")
            return
        if len(have) + 1 > asks.MAX_OPEN:
            done.update(ok=False, error=f"{len(have)} decisions are already waiting for the owner. Wait for answers before proposing a team.", code="full")
            return
        problem, rows, cost = await check(db, user, given)
        if problem:
            done.update(ok=False, error=problem + " Nothing was proposed.", code="bad_call")
            return
        why = scrub.text(" ".join(str(args.get("why") or "").split()))[0][:MAX_WHY]
        last = (await db.scalar(select(func.max(ProjAsk.seq)).where(ProjAsk.project_id == run.project_id))) or 0
        row = ProjAsk(
            user_id=run.user_id,
            project_id=run.project_id,
            turn_id=run.turn_id,
            seq=last + 1,
            title=TITLE,
            question=why or "The orchestrator suggests this team for the work.",
            options=OPTIONS,
            recommended=0,
            allow_other=False,
            blocks_all=True,
            blocks="",
            meanwhile="",
            status="open",
            auto_at=None,  # a team is never taken by a timeout
            proposal={"members": rows, "tier": cost},
        )
        db.add(row)
        await db.flush()
        await db.refresh(row)
        made.append(asks.ask_out(row))
        done.update(
            ok=True,
            data={
                "proposed": len(rows),
                "decision": row.seq,
                "cost": cost.get("name"),
                "next": "The owner has been shown the team. Nothing is saved and no work may start until they answer: use it, change it, or keep the project as it is. "
                "Their answer is given to you as a message. Do not start work and do not propose again: call wait, or give your closing words, and the work waits for the owner at no cost.",
            },
        )

    return _write


__all__ = ["MAX_TEMPLATES", "NAME_CHARS", "OPTIONS", "TITLE", "check", "table", "tier", "writer"]
