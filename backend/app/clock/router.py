"""``/api/clock``: a person's timers and alarms on all of their devices.

    POST /clock/sync                 what changed on this device; the answer is everything as it is now
    GET  /clock                      everything as it is now
    GET  /clock/events               a page that's open: "ask again" (Server-Sent Events)
    GET  /clock/routines             the home routines an alarm may start
    POST /clock/alarms/{id}/rang     it's ringing: start its routine

The phone signs in with its app password (scope ``widgets``), a page with its session. All of
it is about the person who asks: there is no way to name anybody else, for anyone.
"""
from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import StreamingResponse
from limits import parse
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db
from app.rate_limit import rate_limit
from app.widgets.router import widget_user

from . import live, routines, service
from .models import ClockAlarm

router = APIRouter()

_READ = rate_limit(parse("240/minute"), bucket="clock_read")
_WRITE = rate_limit(parse("120/minute"), bucket="clock_write")
#: Later than this, the lights coming on would be a surprise.
RANG_LATE_MS = 10 * 60_000


@router.get("", dependencies=[Depends(_READ)])
async def now(soft: bool = False, db: AsyncSession = Depends(get_db), user: User = Depends(widget_user)) -> dict[str, Any]:
    return await service.everything(db, user, soft=soft)


@router.post("/sync", dependencies=[Depends(_WRITE)])
async def sync(body: service.SyncIn, db: AsyncSession = Depends(get_db), user: User = Depends(widget_user)) -> dict[str, Any]:
    tell = await service.merge(db, user, body)
    if tell:
        await live.changed(tell, but=body.device if body.device != service.WEB else "")
    return await service.everything(db, user, soft=body.soft)


@router.get("/events")
async def events(request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> StreamingResponse:
    # The stream lives for hours: it must not hold a pooled connection.
    await db.close()
    return StreamingResponse(live.stream(user.id, request), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.get("/routines", dependencies=[Depends(_READ)])
async def my_routines(db: AsyncSession = Depends(get_db), user: User = Depends(widget_user)) -> dict[str, Any]:
    return {"routines": await routines.choices(db, user)}


class RangIn(BaseModel):
    ago_ms: int = Field(default=0, ge=0)


@router.post("/alarms/{alarm_id}/rang", dependencies=[Depends(_WRITE)])
async def rang(alarm_id: uuid.UUID, body: RangIn, db: AsyncSession = Depends(get_db), user: User = Depends(widget_user)) -> dict[str, Any]:
    """The phone says its alarm began to ring (once: not again after a snooze)."""
    from app.redis_client import redis

    a = await db.get(ClockAlarm, (user.id, alarm_id))
    if a is None or a.gone_at is not None or a.routine_id is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That alarm starts nothing.")
    if body.ago_ms > RANG_LATE_MS:
        return {"started": False, "why": "The phone was offline when it rang."}
    if not await redis.set(f"promptly:clock-rang:{user.id}:{alarm_id}", "1", ex=2 * RANG_LATE_MS // 1000, nx=True):
        return {"started": False, "why": "It was started a moment ago."}
    ok, why = await routines.start(db, user.id, a.routine_id)
    return {"started": ok, "why": why}
