"""Which model does it.

In this order: the person's own Claude on a connected computer that takes tools
(its middle model), the model an admin chose for booking, a Sonnet of the
server's that this person may use (the newest), the default chat model. If one
fails in the middle, the next goes on from there.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.computer_models import MODEL_PREFIX, TYPE, link
from app.computer_models import service as computers
from app.models_config.models import ModelProvider
from app.models_config.models import shared_pool

EFFORT = "medium"


@dataclass(frozen=True)
class Brain:
    provider: ModelProvider
    model_id: str
    sees: bool = False
    #: Runs on the person's own computer.
    theirs: bool = False


def middle(models: list[dict]) -> str | None:
    """The middle size of Claude: the newest, which its program names first."""
    sonnets = [m for m in models if re.search("sonnet", f"{m['id']} {m['name']}", re.I)]
    plain = [m for m in sonnets if not re.search(r"\[1m\]|1m context", f"{m['id']} {m['name']}", re.I)]
    pick = (plain or sonnets or models)[:1]
    return pick[0]["id"] if pick else None


def newness(model_id: str) -> tuple[int, ...]:
    """"claude-sonnet-5-6" after "claude-sonnet-4.5". A date in a name isn't a version."""
    return tuple(int(n) for n in re.findall(r"(?<!\d)\d{1,2}(?!\d)", model_id.split("/")[-1]))


async def _theirs(db: AsyncSession, user: User) -> Brain | None:
    if not computers.may_have(user):
        return None
    for line in link.of(user.id):
        agent = next((a for a in line.agents if a["id"] == "claude" and a.get("tools") is True), None)
        model = middle(agent["models"]) if agent else None
        row = await computers.my_row(db, user.id) if model else None
        if model and row is not None:
            return Brain(row, f"{MODEL_PREFIX}claude/{model}", theirs=True)
    return None


async def candidates(db: AsyncSession, user: User) -> list[Brain]:
    from app.app_settings.defaults import load_effective_defaults
    from app.chat.router import _model_supports_vision
    from app.custom_models.resolver import is_custom_model_id, resolve_custom_model
    from app.models_config.access import is_model_allowed
    from app.models_config.provider import _model_tool_support

    out: list[Brain] = []

    def add(provider: ModelProvider | None, model_id: str | None) -> None:
        if provider is None or not model_id or not provider.enabled or provider.type == TYPE:
            return
        if _model_tool_support(provider, model_id) is False or any(b.provider.id == provider.id and b.model_id == model_id for b in out):
            return
        out.append(Brain(provider, model_id, sees=_model_supports_vision(provider, model_id)))

    async def chosen(pid, mid, *, ask: bool) -> None:  # noqa: ANN001
        """A model from the settings, one of their own making included."""
        if not pid or not mid:
            return
        if is_custom_model_id(mid):
            found = await resolve_custom_model(mid, db)
            provider, base = (found.base_provider, found.base_model_id) if found else (None, None)
        else:
            provider, base = await db.get(ModelProvider, pid), mid
        if base and (not ask or await is_model_allowed(user, db, model_id=mid, base_model_id=base)):
            add(provider, base)

    own = await _theirs(db, user)
    if own is not None:
        out.append(own)
    d = await load_effective_defaults(db)
    # An admin chose this one for booking, for everybody here.
    await chosen(d.booking_provider_id, d.booking_model_id, ask=False)
    sonnets = []
    for p in (await db.execute(select(ModelProvider).where(shared_pool(), ModelProvider.enabled.is_(True)))).scalars():
        for m in p.models or []:
            mid = str(m.get("id") or "") if isinstance(m, dict) else ""
            if re.search("sonnet", mid, re.I) and (p.enabled_models is None or mid in p.enabled_models) and await is_model_allowed(user, db, model_id=mid, base_model_id=mid):
                sonnets.append((newness(mid), p, mid))
    for _new, p, mid in sorted(sonnets, key=lambda x: x[0], reverse=True)[:1]:
        add(p, mid)
    await chosen(d.default_chat_provider_id, d.default_chat_model_id, ask=True)
    return out
