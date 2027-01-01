"""``/api/items/k/health/…``: what Health needs beside its file.

  ``GET    /around``            what other apps add to the page, and when each
                                watch or phone was last heard from
  ``GET    /detail``            one day as it went: the night, the heart rate by
                                the minute and the steps by the hour
  ``POST   /import``            the person's own phone brings what it and their
                                watch measured
  ``DELETE /sources/{id}``      no more from this one, and what it sent goes
  ``POST   /sources/{id}/on``   it may send again

Always the caller's own Health: there's no address in here that names another
person's. Nothing measured is ever logged, and what's sent back about an import
is how many, never what.
"""
from __future__ import annotations

import copy
import hashlib
import uuid
from datetime import date
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.basic import client_ip, user_from_basic
from app.auth.deps import _bearer, get_current_user
from app.auth.models import User
from app.database import get_db
from app.items import service
from app.items.registry import get_spec

from . import detail, neighbours, nights, phones, watch

router = APIRouter()

SCOPE = "health"
MAX_BYTES = 4 * 1024 * 1024
HEARD = "sources_heard"  # {source id: when}, server-only state beside the file
AGAIN = "sources_again"  # when a source was last turned on again
# Goes up when this server learns to keep something it didn't before: then
# every phone sends its last month once more. 2: the detail of a day.
WANTS = 2


async def phone_user(
    request: Request, credentials: HTTPAuthorizationCredentials | None = Depends(_bearer), db: AsyncSession = Depends(get_db)
) -> User:
    """The linked phone's app password (scope ``health``), or the signed-in person."""
    if (request.headers.get("authorization") or "").lower().startswith("basic "):
        return await user_from_basic(db, request.headers["authorization"], scope=SCOPE, ip=client_ip(request))
    return await get_current_user(request, credentials, db)


async def _mine(db: AsyncSession, user: User) -> tuple[Any, Any]:
    """The person's own Health file, locked."""
    found = await service.primary_file(db, user, "health")
    if found is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="There's no Health app yet. Open it once first.")
    row, doc, _access = await service.load(db, user, found[0].id, need="edit", lock=True)
    return row, doc


async def _save(db: AsyncSession, user: User, row: Any, doc: Any, data: dict) -> None:
    try:
        await service.save_data(db, user, row, doc, data, base_revision=None, source="sync", trash_removed=False)
    except service.ItemError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e


async def _mark(db: AsyncSession, file_id: Any) -> str:
    """Which Health this is, and since when everything is wanted again. A phone
    only sends what's new; when this changes, it sends all it has."""
    return hashlib.sha256(f"{file_id}|{await service.get_state(db, file_id, AGAIN) or ''}|{WANTS}".encode()).hexdigest()[:16]


class ImportIn(BaseModel):
    """Everything since last time, or everything there is: sending the same
    thing again is always fine. See ``watch.DayIn`` and ``watch.RecordIn`` for
    what a day and a record hold."""

    days: list[dict[str, Any]] = Field(default_factory=list, max_length=4_000)
    records: list[dict[str, Any]] = Field(default_factory=list, max_length=4_000)
    details: list[dict[str, Any]] = Field(default_factory=list, max_length=400, description="What was measured through a day: ``watch.DetailIn``")
    deleted: list[str] = Field(default_factory=list, max_length=4_000, description="Ids the source took back")


@router.post("/import")
async def bring(payload: ImportIn, request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(phone_user)) -> dict:
    size = request.headers.get("content-length") or "0"
    if size.isdigit() and int(size) > MAX_BYTES:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Send it in smaller parts.")
    row, doc = await _mine(db, user)
    data = copy.deepcopy(doc.data)
    now = service.make_context(db, user, row.id).now
    got = watch.Import(**payload.model_dump())
    out = watch.merge(data, got, now)
    extra = detail.taken(data, got)
    if any(r["what"] == "heart" for r in extra) and not await detail.any_heart(db, row.id):
        out["saved"] += watch.show(data, "heart")
    if out["saved"] or out["removed"] or out["heard"]:
        await _save(db, user, row, doc, data)
    await detail.keep(db, row.id, extra)
    await detail.sweep(db, row.id, data)
    if out["heard"]:
        heard = dict(await service.get_state(db, row.id, HEARD) or {})
        heard.update({s: now.isoformat(timespec="seconds") for s in out["heard"]})
        await service.set_state(db, row.id, HEARD, heard)
    mark = await _mark(db, row.id)
    await db.commit()
    return {"saved": out["saved"], "removed": out["removed"], "skipped": out["skipped"][:200], "revision": doc.revision, "mark": mark}


@router.get("/around")
async def around(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    out: dict[str, Any] = {"lines": [], "water": None, "heard": {}, "macros": False}
    for kind, line in (("workout", neighbours.from_workout), ("meals", neighbours.from_macros)):
        found = await service.primary_file(db, user, kind, recent=True)  # the last week
        if found is None:
            continue
        data = found[1].data or {}
        # Each app's own day: at one in the morning, Macros is still in yesterday.
        today = service.make_context(db, user, None, get_spec(kind)).today
        if kind == "meals":
            out["macros"] = True
            out["water"] = neighbours.water(data, today)
        if text := line(data, today):
            out["lines"].append({"kind": kind, "text": text, "url": f"/apps/{kind}/{found[0].id}" + ("?tab=progress" if kind == "workout" else "")})
    mine = await service.primary_file(db, user, "health")
    if mine is not None:
        out["heard"] = await service.get_state(db, mine[0].id, HEARD) or {}
        if out["heard"]:
            await phones.ask(user.id)
    return out


@router.get("/detail")
async def through_the_day(day: date | None = None, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """One day as it went. ``night`` is null when nothing recorded it: the page
    then says nothing about it, rather than that it was a bad one."""
    found = await service.primary_file(db, user, "health")
    if found is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="There's no Health app yet. Open it once first.")
    row, doc = found
    ctx = service.make_context(db, user, row.id)
    day = day or ctx.today
    data = doc.data or {}
    got = await detail.read(db, row.id, data, day)
    return {
        "day": day.isoformat(), "heart": got["heart"], "steps": got["steps"],
        "night": nights.night(data, day, got, ctx.now), "heart_day": nights.heart_day(data, day, got),
    }


@router.delete("/sources/{source_id}")
async def stop(source_id: str, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    row, doc = await _mine(db, user)
    data = copy.deepcopy(doc.data)
    if not any(s["id"] == source_id for s in data.get("sources") or []):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="That isn't there any more.")
    n = watch.forget(data, source_id)
    await _save(db, user, row, doc, data)
    await detail.sweep(db, row.id, data)
    await db.commit()
    return {"removed": n, "revision": doc.revision}


@router.post("/sources/{source_id}/on")
async def again(source_id: str, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    row, doc = await _mine(db, user)
    data = copy.deepcopy(doc.data)
    src = next((s for s in data.get("sources") or [] if s["id"] == source_id), None)
    if src is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="That isn't there any more.")
    src["off"] = False
    await _save(db, user, row, doc, data)
    # What it sent before went when it was turned off: the phone sends it again.
    await service.set_state(db, row.id, AGAIN, uuid.uuid4().hex)
    await db.commit()
    return {"revision": doc.revision}
