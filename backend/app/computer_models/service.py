"""The database side: a person's own provider row, who may send to it, and
what their settings show.

The row (``model_providers``, type ``computer``) belongs to one person. It
holds no key and no address: it is only what a chat's ``provider_id`` points
at. A turn still has to pass ``core.check`` and find that person's own
computer connected.
"""
from __future__ import annotations

import uuid
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.models_config.models import ModelProvider

from . import MODEL_PREFIX, NAME, TYPE, disabled, link
from .core import MAX_PROMPT_CHARS
from .models import ComputerLink

CHAT_ONLY = "The models on your computer only answer chat messages you send. Choose another model for this."
NOT_SHARED = "That model runs on one person's own computer, so it can't be used for this."


def may_have(user: User) -> bool:
    """Not while it is switched off, and not someone an admin locked to one model."""
    return not disabled() and not user.disabled and not user.model_locked


def offered(user_id: uuid.UUID) -> list[dict[str, Any]]:
    """The models this person's connected computers offer now, as catalog rows."""
    rows: dict[str, dict[str, Any]] = {}
    for line in link.of(user_id):
        for agent in line.agents:
            for m in agent["models"]:
                mid = f"{MODEL_PREFIX}{agent['id']}/{m['id']}"
                rows.setdefault(mid, {
                    "id": mid,
                    "display_name": m["name"],
                    # Promptly's own tools, run here. No pictures.
                    "supports_tools": agent.get("tools") is True,
                    "supports_vision": False,
                    "supports_native_reasoning": m["effort"],
                    # What one request can carry, not a claim about the model.
                    "context_window": MAX_PROMPT_CHARS // 4,
                    "note": f"{agent['name']} on {line.name}",
                })
    return list(rows.values())


async def my_row(db: AsyncSession, user_id: uuid.UUID) -> ModelProvider | None:
    return await db.scalar(
        select(ModelProvider).where(ModelProvider.type == TYPE, ModelProvider.user_id == user_id).order_by(ModelProvider.created_at).limit(1)
    )


async def keep_models(user_id: uuid.UUID) -> None:
    """A computer said what it offers: make this person's row, or bring it up
    to date. With nothing offered the row keeps what it had, so a chat that
    used one still knows its name."""
    from app.database import SessionLocal

    models = offered(user_id)
    if not models:
        return
    async with SessionLocal() as db:
        row = await my_row(db, user_id)
        if row is None:
            db.add(ModelProvider(user_id=user_id, name=NAME, type=TYPE, enabled=True, models=models, enabled_models=None))
        else:
            row.models = models
        await db.commit()


def check_send(provider: ModelProvider | None, user: User, *, chat: bool = True) -> None:
    """Called by every chat route right after it loaded the provider a request
    names: someone else's row does not exist, and one's own only takes chat
    messages. Does nothing for every other provider. This is the early,
    friendly refusal; the one that cannot be got round is ``core.check``."""
    if provider is None or provider.type != TYPE:
        return
    if provider.user_id != user.id or not may_have(user):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown provider")
    if not chat:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=CHAT_ONLY)


async def refuse_shared(db: AsyncSession, *provider_ids: uuid.UUID | None) -> None:
    """For settings that pick a model for everyone, or for background work."""
    for pid in {p for p in provider_ids if p is not None}:
        row = await db.get(ModelProvider, pid)
        if row is not None and row.type == TYPE:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=NOT_SHARED)


async def helper_model(db: AsyncSession, user: User, provider: ModelProvider, model_id: str) -> tuple[ModelProvider, str]:
    """The model the small jobs around a chat turn use (its title, memory, a
    search query, a mention). For any ordinary provider, the chat's own. For a
    person's computer never that: those jobs are Promptly's doing, not the
    person's turn. They use the server's default chat model if this person may
    use it; otherwise they get the same row back, are refused in
    ``core.check``, and fall back the way they do when any model fails."""
    if provider.type != TYPE:
        return provider, model_id
    from app.app_settings.defaults import load_effective_defaults
    from app.custom_models.resolver import is_custom_model_id, resolve_custom_model
    from app.models_config.access import is_model_allowed

    defaults = await load_effective_defaults(db)
    if not defaults.default_chat_configured:
        return provider, model_id
    chosen = defaults.default_chat_model_id or ""
    if is_custom_model_id(chosen):
        resolved = await resolve_custom_model(chosen, db)
        other, base = (resolved.base_provider, resolved.base_model_id) if resolved is not None else (None, "")
    else:
        other, base = await db.get(ModelProvider, defaults.default_chat_provider_id), chosen
    if other is not None and other.enabled and other.type != TYPE and await is_model_allowed(user, db, model_id=chosen, base_model_id=base):
        return other, base
    return provider, model_id


async def shown(db: AsyncSession, user: User) -> dict[str, Any]:
    """What the person's own settings show: their computers, nobody else's."""
    if not may_have(user):
        return {"available": False, "computers": []}
    rows = (await db.execute(select(ComputerLink).where(ComputerLink.user_id == user.id).order_by(ComputerLink.created_at))).scalars().all()
    computers = []
    for r in rows:
        line = link.online(r.id)
        computers.append({
            "id": str(r.id),
            "name": r.name,
            "platform": r.platform,
            "online": line is not None,
            "last_seen_at": r.last_seen_at.isoformat() if r.last_seen_at else None,
            "agents": [{"name": a["name"], "models": len(a["models"])} for a in line.agents] if line is not None else [],
        })
    return {"available": True, "computers": computers}
