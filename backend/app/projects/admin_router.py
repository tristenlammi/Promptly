"""Admin → Projects (``/api/admin/projects``): the one switch.

Turning Projects on for this server is all an admin does here. Nothing on any
admin route shows projects, runs, folders, computers, content or what a
project cost: those are their owner's alone (``router.py``).
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.audit import EVENT_APP_SETTINGS_CHANGED, record_event
from app.auth.deps import require_admin
from app.auth.models import User
from app.database import get_db

from .access import enabled

router = APIRouter()


@router.get("/settings")
async def get_settings(db: AsyncSession = Depends(get_db), _admin: User = Depends(require_admin)) -> dict[str, bool]:
    return {"enabled": await enabled(db)}


class SettingsPatch(BaseModel):
    enabled: bool


@router.patch("/settings")
async def patch_settings(
    body: SettingsPatch, request: Request, db: AsyncSession = Depends(get_db), admin: User = Depends(require_admin)
) -> dict[str, bool]:
    from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings

    row = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
    if row is None:
        row = AppSettings(id=SINGLETON_APP_SETTINGS_ID)
        db.add(row)
    row.projects_enabled = body.enabled
    await record_event(
        db, event_type=EVENT_APP_SETTINGS_CHANGED, request=request, user_id=admin.id, identifier=admin.username, detail=f"projects_enabled={body.enabled}"
    )
    await db.commit()
    if not body.enabled:
        # Off means off: every computer's line is closed now, not at its next hello.
        from . import relay

        await relay.drop_all()
        # ...and every preview's address stops working.
        from . import preview

        preview.forget_all()
    return {"enabled": body.enabled}
