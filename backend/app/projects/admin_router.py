"""Admin → Projects (``/api/admin/projects``): the one switch.

Turning Projects on for this server is all an admin does here. Nothing on any
admin route shows projects, runs, folders, computers, content or what a
project cost: those are their owner's alone (``router.py``).
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.audit import EVENT_APP_SETTINGS_CHANGED, record_event
from app.auth.deps import require_admin
from app.auth.models import User
from app.database import get_db

from .access import enabled

router = APIRouter()


async def _shown(db: AsyncSession) -> dict[str, Any]:
    from . import preview_origin

    preview_origin.invalidate()
    domain = await preview_origin.domain()
    return {
        "enabled": await enabled(db),
        # Where a preview gets an address of its own (``*.preview.example.org``), or None.
        "preview_domain": domain,
        # Plain words when that can't be used because Promptly's own cookies would reach it.
        "preview_problem": preview_origin.cookie_problem(preview_origin.suffix_of(domain)),
    }


@router.get("/settings")
async def get_settings(db: AsyncSession = Depends(get_db), _admin: User = Depends(require_admin)) -> dict[str, Any]:
    return await _shown(db)


class SettingsPatch(BaseModel):
    """Only what is given changes. ``preview_domain``: ``""`` clears it."""

    enabled: bool | None = None
    preview_domain: str | None = Field(default=None, max_length=255)


@router.patch("/settings")
async def patch_settings(
    body: SettingsPatch, request: Request, db: AsyncSession = Depends(get_db), admin: User = Depends(require_admin)
) -> dict[str, Any]:
    from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings

    from . import preview_origin

    domain: str | None = None
    if body.preview_domain is not None:
        try:
            domain = preview_origin.clean_domain(body.preview_domain)
        except ValueError as e:
            raise HTTPException(422, str(e)) from e
        problem = preview_origin.cookie_problem(preview_origin.suffix_of(domain))
        if domain is not None and problem:
            raise HTTPException(409, problem)

    row = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
    if row is None:
        row = AppSettings(id=SINGLETON_APP_SETTINGS_ID)
        db.add(row)
    changed = []
    if body.enabled is not None:
        row.projects_enabled = body.enabled
        changed.append(f"projects_enabled={body.enabled}")
    if body.preview_domain is not None:
        row.projects_preview_domain = domain
        changed.append(f"projects_preview_domain={domain or 'none'}")
    if changed:
        await record_event(
            db, event_type=EVENT_APP_SETTINGS_CHANGED, request=request, user_id=admin.id, identifier=admin.username, detail=", ".join(changed)
        )
    await db.commit()
    preview_origin.invalidate()
    if body.enabled is False:
        # Off means off: every computer's line is closed now, not at its next hello.
        from . import relay

        await relay.drop_all()
        # ...and every preview's address stops working.
        from . import preview

        preview.forget_all()
    return await _shown(db)
