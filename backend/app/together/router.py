"""Everything about it, mounted at ``/api/together``.

  GET  /find?q=                        trips and people by name (Ctrl+K)
  GET  /{kind}/{id}?part=first|rest    one part of a trip's, event's or person's page
  POST /add                            it belongs: link the two       {about, thing}
  POST /no                             "Not this", for the viewer     {about, thing}
  POST /no/undo                        take that back                 {about, thing}

``kind`` is trip, event, contact, person or user, with the ids links use
(``app/links/refs.py``). Everything is the viewer's own view, and what they
can't open is a 404, never a 403.
"""
from __future__ import annotations

from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db
from app.links import refs

from . import find as find_mod
from . import service
from .subject import NotHere, Subject, load

router = APIRouter()


class RefIn(BaseModel):
    kind: str = Field(max_length=16)
    id: str = Field(min_length=1, max_length=120)


class PairIn(BaseModel):
    about: RefIn
    thing: RefIn


def _gone() -> HTTPException:
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found")


async def _both(db: AsyncSession, user: User, body: PairIn) -> tuple[Subject, tuple[str, str]]:
    thing = (body.thing.kind, body.thing.id)
    try:
        s = await load(db, user, body.about.kind, body.about.id)
    except NotHere:
        raise _gone() from None
    if not refs.valid(*thing) or await refs.resolve(db, user, *thing) is None:
        raise _gone()
    return s, thing


@router.get("/find")
async def find(
    q: str = Query(..., min_length=1, max_length=120), limit: int = Query(5, ge=1, le=20), db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)
) -> dict:
    return {"results": await find_mod.find(db, user, q, limit=limit) if len(q.strip()) > 1 else []}


@router.post("/add", status_code=201)
async def add(body: PairIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    s, thing = await _both(db, user, body)
    got = await service.add(db, user, s, thing)
    if got is None:
        raise _gone()
    await db.commit()
    return got


@router.post("/no", status_code=204)
async def no(body: PairIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    s, thing = await _both(db, user, body)
    await service.say_no(db, user, s, thing)
    await db.commit()


@router.post("/no/undo", status_code=204)
async def undo(body: PairIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    s, thing = await _both(db, user, body)
    await service.undo_no(db, user, s, thing)
    await db.commit()


@router.get("/{kind}/{id}")
async def everything(
    kind: str,
    id: str,  # noqa: A002
    part: Literal["first", "rest", "all"] = Query("first"),
    on: date | None = Query(None, description="Which day of a repeating event"),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    # Every source has a session of its own: don't hold this one meanwhile.
    await db.close()
    try:
        return await service.gather(user, kind[:16], id[:120], part, on=on)
    except NotHere:
        raise _gone() from None


__all__ = ["router"]
