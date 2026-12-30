"""``/api/booking``: what the card asks and says. The person's own bookings only;
for anybody else, an admin included, there is nothing here (404)."""
from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.computer_models import link
from app.database import get_db

from . import hands, service

router = APIRouter()

#: How long a look at a card waits for something new.
LOOK_S = 20.0


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class DetailsIn(_In):
    name: str = Field(max_length=120)
    email: str = Field(max_length=254)
    phone: str = Field(max_length=40)


class AnswerIn(_In):
    question: str = Field(max_length=40)
    choice: str | None = Field(default=None, max_length=64)
    text: str = Field(default="", max_length=500)


class BookIn(_In):
    version: int


def _no(e: service.No) -> HTTPException:
    return HTTPException(status_code=e.status, detail=str(e))


@router.get("/status")
async def status(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    may = await service.may_book(db, user)
    ready = hands.ready(user.id) if may else []
    return {
        "may": may,
        "computer": ready[0].name if ready else None,
        # On, but not turned on for booking there.
        "computers": [x.name for x in link.of(user.id)] if may else [],
        "details": await service.details(db, user) if may else None,
    }


@router.put("/details")
async def put_details(body: DetailsIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    if not await service.may_book(db, user):
        raise HTTPException(404, "Not found")
    try:
        return await service.save_details(db, user, body.name, body.email, body.phone)
    except service.No as e:
        raise _no(e) from e


@router.get("/runs/{run_id}")
async def get_run(
    run_id: uuid.UUID, after: int | None = Query(default=None), user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """The card. With ``after`` (the version the page has) the answer comes when
    there is something newer, or after a while. No connection is held meanwhile."""
    live = service.live_of(user.id, run_id)
    if live is None:
        try:
            return await service.view(db, user.id, run_id)
        except service.No as e:
            raise _no(e) from e
    await db.close()
    await live.changed(-1 if after is None else after, LOOK_S if live.ended_at is None else 0.0)
    return service.view_live(live)


@router.get("/runs/{run_id}/picture")
async def picture(run_id: uuid.UUID, user: User = Depends(get_current_user)) -> Response:
    live = service.live_of(user.id, run_id)
    if live is None or live.picture is None:
        raise HTTPException(404, "Not found")
    return Response(live.picture, media_type="image/jpeg", headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})


@router.get("/runs/{run_id}/watch")
async def watch(run_id: uuid.UUID, after: int = Query(default=0, ge=0), user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> Response:
    """The page as it is at the computer, for who looks on. The answer comes when
    there is a newer picture than ``after``, or without one after a while."""
    await db.close()
    try:
        seen = await service.watch(user.id, run_id, after, LOOK_S)
    except service.No as e:
        raise _no(e) from e
    if seen is None:
        return Response(status_code=204)
    return Response(seen[1], media_type="image/jpeg", headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "X-Picture": str(seen[0])})


@router.post("/runs/{run_id}/answer")
async def answer(run_id: uuid.UUID, body: AnswerIn, user: User = Depends(get_current_user)) -> dict[str, Any]:
    try:
        return await service.answer(user.id, run_id, question=body.question, choice=body.choice, text=body.text)
    except service.No as e:
        raise _no(e) from e


@router.post("/runs/{run_id}/book")
async def book(run_id: uuid.UUID, body: BookIn, user: User = Depends(get_current_user)) -> dict[str, Any]:
    try:
        return await service.press(user.id, run_id, body.version)
    except service.No as e:
        raise _no(e) from e


@router.post("/runs/{run_id}/done")
async def done(run_id: uuid.UUID, user: User = Depends(get_current_user)) -> dict[str, Any]:
    try:
        return await service.done(user.id, run_id)
    except service.No as e:
        raise _no(e) from e


@router.post("/runs/{run_id}/show", status_code=204)
async def show(run_id: uuid.UUID, user: User = Depends(get_current_user)) -> None:
    try:
        await service.show(user.id, run_id)
    except service.No as e:
        raise _no(e) from e


@router.post("/runs/{run_id}/stop")
async def stop(run_id: uuid.UUID, user: User = Depends(get_current_user)) -> dict[str, Any]:
    try:
        return await service.stop(user.id, run_id)
    except service.No as e:
        raise _no(e) from e


@router.post("/runs/{run_id}/again")
async def again(run_id: uuid.UUID, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    try:
        return await service.again(db, user, run_id)
    except service.No as e:
        raise _no(e) from e
