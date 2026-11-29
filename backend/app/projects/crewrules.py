"""Which models a project's crew may be made of, and the proof each time.

A crew is the owner's choice of models, each given a role. The choice is
checked **when it is saved and again every time an agent is started**
(:func:`judge`), because an admin may have narrowed what this person may
use in between. The checks, in order:

1. the model is one this person may use at all: the same list the chat
   picker shows (``list_available_models_for``, which applies
   ``effective_allow_set`` and ``model_locked``);
2. custom models are refused (they are a persona over another model, and an
   agent runs as itself);
3. a model that can't call tools is refused for every role that needs them.
   It may still be an **adviser**, who is only given text and only writes
   text. When the provider's catalog doesn't say, one tiny request is made
   once (:func:`tool_check`): the model is offered one harmless tool and
   asked to call it; what it did is kept per owner and model;
4. a model with no price is refused: every project has a budget, and a
   budget can't be kept against a model whose cost isn't known.

Nothing here reads what a model wrote for meaning, and nothing is logged
but ids and the kind of thing that went wrong.
"""
from __future__ import annotations

import logging
import re
import uuid
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select

from .models import ROLES, TOOL_ROLES, ProjCrew, ProjModelCheck

logger = logging.getLogger("promptly.projects.crew")

NOT_YOURS = "{model} isn't a model you can use any more. Take it out of the crew, or ask an admin."
CUSTOM = "{model} is a custom model, and custom models can't work in a project yet. Choose a plain model."
NO_TOOLS = "{model} can't use tools, so it can't be the {role}. It can still be an adviser, which only reads and writes words."
FAILED_CHECK = "{model} didn't call a tool when Promptly asked it to, so it can't be the {role}. It can still be an adviser."
UNPRICED = (
    "{model} has no price set, so the project's budget can't be kept with it. "
    "An admin can set its price under Admin > Model prices, or choose another model."
)

CHECK_TOOL = "promptly_tool_check"
_CHECK_SCHEMA = {
    "type": "function",
    "function": {
        "name": CHECK_TOOL,
        "description": "Call this once with the word ready. It does nothing: it only shows that you can call tools.",
        "parameters": {"type": "object", "properties": {"word": {"type": "string"}}, "required": ["word"], "additionalProperties": False},
    },
}


@dataclass
class Judged:
    ok: bool
    # Why not, in plain words for the owner (and for the orchestrator's result).
    why: str = ""
    code: str = ""
    provider: Any = None
    # "yes" (the catalog says so), "checked" (it passed Promptly's check),
    # "failed" (it didn't), "no" (the catalog says it can't), "unknown".
    tools: str = "unknown"
    name: str = ""
    context: int | None = None
    # USD micros per million tokens, in and out. None: no price.
    price: tuple[int, int] | None = None


def _refuse(text: str, code: str, **more: Any) -> Judged:
    return Judged(ok=False, why=text, code=code, **more)


async def price_of(db: Any, provider: Any, model_id: str) -> tuple[int, int] | None:
    """What a million tokens in and a million out cost. None: no price."""
    from app.billing.pricing import load_price_book, worst_case_micros

    book = await load_price_book(db)
    kw = {"provider_id": getattr(provider, "id", None), "provider_type": getattr(provider, "type", None), "model_id": model_id}
    a = worst_case_micros(book, input_tokens=1_000_000, max_output_tokens=0, **kw)
    b = worst_case_micros(book, input_tokens=0, max_output_tokens=1_000_000, **kw)
    return None if a is None or b is None else (int(a), int(b))


async def judge(db: Any, user: Any, provider_id: uuid.UUID, model_id: str, role: str) -> Judged:
    """May ``user`` have this model in this role, right now? Makes no model call."""
    from app.models_config.models import ModelProvider
    from app.models_config.provider import _known_context_window, _model_tool_support
    from app.models_config.router import list_available_models_for

    shown = model_id[:120]
    if role not in ROLES:
        return _refuse("There is no such role.", "role")
    found = None
    for m in await list_available_models_for(user, db):
        if m.provider_id == provider_id and m.model_id == model_id:
            found = m
            break
    if found is None:
        return _refuse(NOT_YOURS.format(model=shown), "not_allowed", name=shown)
    name = (getattr(found, "display_name", None) or getattr(found, "name", None) or shown)[:120]
    if found.is_custom or found.needs_setup or model_id.startswith("custom:"):
        return _refuse(CUSTOM.format(model=name), "custom", name=name)
    provider = await db.get(ModelProvider, provider_id)
    if provider is None:
        return _refuse(NOT_YOURS.format(model=name), "not_allowed", name=name)
    context = found.context_window or _known_context_window(provider.type, model_id)
    known = _model_tool_support(provider, model_id)
    tools = "yes" if known is True else "no" if known is False else "unknown"
    if known is None:
        row = (
            await db.execute(select(ProjModelCheck).where(ProjModelCheck.user_id == user.id, ProjModelCheck.provider_id == provider_id, ProjModelCheck.model_id == model_id))
        ).scalars().first()
        if row is not None:
            tools = "checked" if row.ok else "failed"
    price = await price_of(db, provider, model_id)
    more = {"provider": provider, "tools": tools, "name": name, "context": context, "price": price}
    if role in TOOL_ROLES and tools == "no":
        return _refuse(NO_TOOLS.format(model=name, role=role), "no_tools", **more)
    if role in TOOL_ROLES and tools == "failed":
        return _refuse(FAILED_CHECK.format(model=name, role=role), "failed_check", **more)
    if price is None:
        return _refuse(UNPRICED.format(model=name), "unpriced", **more)
    return Judged(ok=True, **more)


async def tool_check(db: Any, user: Any, provider: Any, model_id: str, project_id: uuid.UUID, budget_micros: int) -> str | None:
    """Ask the model, once, to call one harmless tool, and keep what it did
    for this owner: ``"checked"`` or ``"failed"``. None when the question
    couldn't be put (the service was busy, the budget is used up): nothing is
    kept then, and it is asked again the next time the crew is saved.

    It is a real model call: it is held against the project's budget and
    written to the ledger like any other."""
    from app.billing import budget
    from app.models_config.provider import ProviderError, ToolCallDelta, model_router

    from . import spend

    called = False
    try:
        hold = await spend.reserve(user=user, provider=provider, model_id=model_id, input_tokens=300, out_limit=200, project_id=project_id, budget_micros=budget_micros)
    except budget.BudgetExceeded:
        return None
    try:
        async for ev in model_router.stream_chat_events(
            provider=provider,
            model_id=model_id,
            messages=[{"role": "user", "content": f"Call the tool {CHECK_TOOL} now, with the word ready. Do not answer in words."}],
            system="You are being checked for whether you can call tools. Call the one tool you are given.",
            temperature=0.0,
            max_tokens=200,
            tools=[_CHECK_SCHEMA],
            include_usage=True,
            source="project",
            bill_to=user.id,
            project_id=project_id,
            reservation_id=hold.id,
        ):
            if isinstance(ev, ToolCallDelta) and ev.name == CHECK_TOOL:
                called = True
    except ProviderError:
        return None
    except Exception as e:  # noqa: BLE001
        logger.error("tool check failed: %s", type(e).__name__)
        return None
    finally:
        await budget.release(hold)
    row = (
        await db.execute(select(ProjModelCheck).where(ProjModelCheck.user_id == user.id, ProjModelCheck.provider_id == provider.id, ProjModelCheck.model_id == model_id))
    ).scalars().first()
    if row is None:
        row = ProjModelCheck(user_id=user.id, provider_id=provider.id, model_id=model_id, ok=called, detail="called" if called else "no_call")
        db.add(row)
    else:
        row.ok, row.detail = called, "called" if called else "no_call"
    await db.commit()
    return "checked" if called else "failed"


# ------------------------------------------------------------------ what a member is good at

GOOD_AT_CHARS = 120
PICK_WHY_CHARS = 200
# Words that say nothing about a strength, left out when strengths are matched.
_FILLER = frozenset(
    "a an and any are as at be but by for from good great in into is it its job jobs of on or so than that the this to very well with work works".split()
)
_WORD = re.compile(r"[a-z0-9]+")


def clean_words(text: Any, limit: int) -> str:
    """Owner or orchestrator words kept on a record: anything that looks like
    a secret hidden, one line, cut to ``limit``."""
    from . import scrub

    return " ".join(scrub.text(str(text or ""))[0].split())[:limit].strip()


def _stems(text: str) -> set[str]:
    # The first four letters of each word that says something: "writing" and "writer" meet at "writ".
    return {w[:4] for w in _WORD.findall((text or "").lower()) if len(w) >= 3 and w not in _FILLER}


def fit(why: str | None, good_at: str | None) -> int:
    """How many of the words in ``why`` match the strengths in ``good_at``. 0: none."""
    return len(_stems(why or "") & _stems(good_at or "")) if why and good_at else 0


async def members(db: Any, project_id: uuid.UUID) -> list[ProjCrew]:
    return list((await db.execute(select(ProjCrew).where(ProjCrew.project_id == project_id).order_by(ProjCrew.role, ProjCrew.rank))).scalars().all())


def pick(rows: list[ProjCrew], role: str, rank: int = 0) -> ProjCrew | None:
    return next((r for r in rows if r.role == role and r.rank == rank), None)


def of_role(rows: list[ProjCrew], role: str) -> list[ProjCrew]:
    """The models that have this role, the role's fallback last."""
    return sorted((r for r in rows if r.role == role), key=lambda r: r.rank)


__all__ = ["CHECK_TOOL", "GOOD_AT_CHARS", "Judged", "PICK_WHY_CHARS", "clean_words", "fit", "judge", "members", "of_role", "pick", "price_of", "tool_check"]
