"""``/api/bell``: the list, reading it, and its buttons (see :mod:`app.bell`)."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db

from . import service

router = APIRouter()


@router.get("")
async def get_bell(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    return await service.collect(db, user)


class ReadIn(BaseModel):
    # None: all of it.
    keys: list[str] | None = Field(default=None, max_length=500)


@router.post("/read")
async def read(body: ReadIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    undo = await service.read(db, user, [k[:120] for k in body.keys] if body.keys is not None else None)
    return {**await service.collect(db, user), "undo": undo}


class Back(BaseModel):
    key: str = Field(max_length=120)
    upto: str | None = Field(default=None, max_length=40)


class UnreadIn(BaseModel):
    back: list[Back] = Field(max_length=600)


@router.post("/unread")
async def unread(body: UnreadIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    try:
        await service.unread(db, user, [b.model_dump() for b in body.back])
    except ValueError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, detail="That can't be put back.") from exc
    return await service.collect(db, user)


class DoIn(BaseModel):
    key: str = Field(max_length=120)
    action: str = Field(max_length=32)


@router.post("/do")
async def do(body: DoIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    from app.notifications.actions import ActionRefused

    try:
        said = await service.do(db, user, body.key, body.action)
    except ActionRefused as exc:
        await db.rollback()
        await db.refresh(user)
        raise HTTPException(status.HTTP_409_CONFLICT, detail="That has changed in the meantime.") from exc
    return {**await service.collect(db, user), "said": said}
