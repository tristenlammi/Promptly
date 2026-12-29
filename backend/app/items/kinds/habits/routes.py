"""``/api/items/k/habits/…``: what Habits needs beside its file.

  ``GET    /around``                   the page's other half: the habit we do
                                       together, invites, Sunday's idea
  ``GET    /row``                      today's circles, as Today and Tasks draw them
  ``GET    /follow``                   what a new habit could follow by itself
  ``POST   /{file_id}/fill``           tick the last 30 days from the app a habit follows
  ``POST   /{file_id}/together``       ask people to do one habit with me
  ``POST   /together/{id}/join``       yes (``habit``: with one I already have)
  ``POST   /together/{id}/no``         not now
  ``DELETE /together/{id}``            stop doing it together (``who``: take one off)
  ``POST   /from-task``                a repeating task becomes a habit
  ``POST   /{file_id}/to-task``        and back

Every one is the caller's own: a Habits file shared with you never shows here.
"""
from __future__ import annotations

import copy
import uuid
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db
from app.items import service
from app.items.spec import ActionError

from . import engine as E
from . import follow, swap, together
from .actions import MAX_HABITS, _new_id
from .ideas import sunday_idea

router = APIRouter()


def _bad(e: Exception | str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))


async def _load(db: AsyncSession, user: User, file_id: uuid.UUID, kind: str = "habits"):  # noqa: ANN202
    try:
        row, doc, _access = await service.load(db, user, file_id, need="edit", lock=True)
    except service.ItemNotFound:
        row = doc = None
    if row is None or doc.kind != kind or row.user_id != user.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="That isn't there any more.")
    return row, doc


async def _save(db: AsyncSession, user: User, row: Any, doc: Any, data: dict, **kw: Any) -> None:
    try:
        await service.save_data(db, user, row, doc, data, base_revision=None, **kw)
    except service.ItemError as e:
        raise _bad(e) from e


def _now(user: User, data: dict) -> tuple[datetime, int]:
    return datetime.now(service.zone_for(user)), int((data.get("settings") or {}).get("day_ends_at") or 0)


@router.get("/around")
async def around(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    found = await service.primary_file(db, user, "habits")
    data = (found[1].data if found else None) or {}
    today = E.logical_today(*_now(user, data))
    return {"day": today.isoformat(), "idea": sunday_idea(data, today), **await together.state(db, user, today)}


@router.get("/row")
async def row(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict | None:
    from app.today.core import habit_circles, habits_section

    found = await service.primary_file(db, user, "habits")
    section = habits_section(found[0].id, found[1].data or {}, datetime.now(service.zone_for(user))) if found else None
    if section:
        section["circles"] = await habit_circles(db, user, section)
    return section


@router.get("/follow")
async def can_follow(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    return {"rules": await follow.offers(db, user)}


class Fill(BaseModel):
    habit: str = Field(max_length=48)


@router.post("/{file_id}/fill")
async def fill(file_id: uuid.UUID, body: Fill, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    row, doc = await _load(db, user, file_id)
    data = copy.deepcopy(doc.data)
    n = await follow.fill(db, user, data, [body.habit], days=E.HITS_DAYS)
    if n:
        await _save(db, user, row, doc, data, keep_version=True, version_label="Before filling in earlier days")
    await db.commit()
    return {"days": n}


class Invite(BaseModel):
    habit: str = Field(max_length=48)
    people: list[uuid.UUID] = Field(min_length=1, max_length=11)


@router.post("/{file_id}/together")
async def invite(file_id: uuid.UUID, body: Invite, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    row, doc = await _load(db, user, file_id)
    data = copy.deepcopy(doc.data)
    try:
        cid = await together.invite(db, user, data, body.habit, body.people)
    except together.Refused as e:
        raise _bad(e) from e
    await _save(db, user, row, doc, data)
    await db.commit()
    return {"circle": cid}


class Join(BaseModel):
    habit: str | None = Field(default=None, max_length=48)


@router.post("/together/{circle_id}/join")
async def join(circle_id: uuid.UUID, body: Join, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    try:
        hid = await together.join(db, user, circle_id, body.habit)
    except (together.Refused, ActionError, service.ItemError) as e:
        raise _bad(e) from e
    await db.commit()
    return {"habit": hid}


@router.post("/together/{circle_id}/no")
async def say_no(circle_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    await together.decline(db, user, circle_id)
    await db.commit()
    return {"ok": True}


@router.delete("/together/{circle_id}")
async def leave(circle_id: uuid.UUID, who: uuid.UUID | None = None, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    try:
        await together.leave(db, user, circle_id, who)
    except together.Refused as e:
        raise _bad(e) from e
    await db.commit()
    return {"ok": True}


class FromTask(BaseModel):
    file_id: uuid.UUID
    task: str = Field(max_length=40)


@router.post("/from-task")
async def from_task(body: FromTask, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    trow, tdoc = await _load(db, user, body.file_id, "tasks")
    try:
        hrow, _made = await service.open_app(db, user, "habits")
    except service.ItemError as e:
        raise _bad(e) from e
    hrow, hdoc = await _load(db, user, hrow.id)
    tasks, habits = copy.deepcopy(tdoc.data), copy.deepcopy(hdoc.data)
    task = next((t for t in tasks["tasks"] if t["id"] == body.task), None)
    if task is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="That task isn't there any more.")
    if len(habits["habits"]) >= MAX_HABITS:
        raise _bad(f"There's room for {MAX_HABITS} habits.")
    try:
        h = swap.to_habit(task, tasks, habits, _now(user, habits)[0], _new_id(habits, task["title"]))
    except ActionError as e:
        raise _bad(e) from e
    tasks["tasks"] = [t for t in tasks["tasks"] if t["id"] != body.task]
    habits["settings"]["onboarded"] = True
    # The habit holds the task as it was, so it doesn't go to the trash too.
    await _save(db, user, trow, tdoc, tasks, trash_removed=False)
    await _save(db, user, hrow, hdoc, habits)
    await db.commit()
    return {"file_id": str(hrow.id), "habit": h["id"], "name": h["name"], "days": len(h["logs"])}


class ToTask(BaseModel):
    habit: str = Field(max_length=48)


@router.post("/{file_id}/to-task")
async def to_task(file_id: uuid.UUID, body: ToTask, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    # Tasks first, as above: two at once never wait for each other.
    try:
        trow, _made = await service.open_app(db, user, "tasks")
    except service.ItemError as e:
        raise _bad(e) from e
    trow, tdoc = await _load(db, user, trow.id, "tasks")
    hrow, hdoc = await _load(db, user, file_id)
    tasks, habits = copy.deepcopy(tdoc.data), copy.deepcopy(hdoc.data)
    h = next((h for h in E.active(habits) if h["id"] == body.habit), None)
    if h is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="That habit isn't there any more.")
    from app.items.kinds.tasks.logic import make_id

    now, boundary = _now(user, habits)
    try:
        t = swap.to_task(h, tasks, now, boundary, make_id("t", h["id"], now.isoformat(), taken={x["id"] for x in tasks["tasks"]}))
    except ActionError as e:
        raise _bad(e) from e
    await _save(db, user, trow, tdoc, tasks)
    await _save(db, user, hrow, hdoc, habits)
    await db.commit()
    return {"file_id": str(trow.id), "task": t["id"], "title": t["title"], "due": t["due"]}
