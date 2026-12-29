"""Settings, This Promptly, Home (``/api/admin/home``): turn Promptly Home on for this server.

That's all an admin does here. Which homes there are, who is in them, what
they're connected to and what devices they have are not shown here or
anywhere else to an admin.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.audit import EVENT_APP_SETTINGS_CHANGED, record_event
from app.auth.deps import require_admin
from app.auth.models import User
from app.database import get_db

from . import connection
from .router import enabled

router = APIRouter()


@router.get("/settings")
async def get_settings(db: AsyncSession = Depends(get_db), _admin: User = Depends(require_admin)) -> dict[str, bool]:
    return {"enabled": await enabled(db)}


class SettingsPatch(BaseModel):
    enabled: bool


@router.patch("/settings")
async def patch_settings(body: SettingsPatch, request: Request, db: AsyncSession = Depends(get_db), admin: User = Depends(require_admin)) -> dict[str, bool]:
    from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings

    row = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
    if row is None:
        row = AppSettings(id=SINGLETON_APP_SETTINGS_ID)
        db.add(row)
    row.home_enabled = body.enabled
    await record_event(db, event_type=EVENT_APP_SETTINGS_CHANGED, request=request, user_id=admin.id, identifier=admin.username, detail=f"home_enabled={body.enabled}")
    await db.commit()
    await (connection.start_all() if body.enabled else connection.stop_all())
    return {"enabled": body.enabled}
