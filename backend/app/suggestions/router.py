"""Suggestions on Today.

    GET  /api/suggestions/settings     on or off, and the model
    PUT  /api/suggestions/settings     turn on with a model, or off
    POST /api/suggestions/not-now      don't offer to turn them on again
    POST /api/suggestions/{id}/accept  the one button: adds it
    POST /api/suggestions/{id}/dismiss not this one
    POST /api/suggestions/{id}/undo    take either back

They come to Today with the rest of the day (``today/hub.py``).
"""
from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, status
from pydantic import BaseModel, Field
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db

from . import service
from .models import Suggestion
from .scan import choice, look_again

router = APIRouter()


class SettingsIn(BaseModel):
    """A model turns them on; none turns them off."""

    provider_id: uuid.UUID | None = None
    model_id: str | None = Field(default=None, max_length=255)


@router.get("/settings")
async def get_settings(user: User = Depends(get_current_user)) -> dict[str, Any]:
    return {"model": choice(user)}


@router.put("/settings")
async def set_settings(body: SettingsIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    from app.files.editor_ai import resolve_model

    settings = dict(user.settings or {})
    if body.provider_id and body.model_id:
        await resolve_model(db, user, body.provider_id, body.model_id)
        if choice(user) is None:
            await look_again(db, user)
        settings[service.SETTING] = {"provider_id": str(body.provider_id), "model_id": body.model_id}
    else:
        settings.pop(service.SETTING, None)
        # Turned off by hand: not offered again, and nothing read from your mail stays behind.
        settings[service.NOT_NOW] = True
        await db.execute(delete(Suggestion).where(Suggestion.user_id == user.id, Suggestion.state == "new"))
    user.settings = settings
    await db.commit()
    return {"model": settings.get(service.SETTING)}


@router.post("/not-now", status_code=status.HTTP_204_NO_CONTENT)
async def not_now(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    user.settings = {**(user.settings or {}), service.NOT_NOW: True}
    await db.commit()


@router.post("/{sid}/accept")
async def accept(sid: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    return await service.accept(db, user, sid)


@router.post("/{sid}/dismiss", status_code=status.HTTP_204_NO_CONTENT)
async def dismiss(sid: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    await service.dismiss(db, user, sid)


@router.post("/{sid}/undo", status_code=status.HTTP_204_NO_CONTENT)
async def undo(sid: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    await service.undo(db, user, sid)
