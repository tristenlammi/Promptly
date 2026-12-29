"""What Macros' own page asks the server (``/api/items/k/meals/…``): today's
suggestions, what the words in the box mean, a guess at food without numbers,
and a photo. Reading only, but for ``do``, which runs what the box plainly
said (water, "same as yesterday", "only one egg") with an undo. Logging itself
is an ordinary action (``log_lines``, ``log_suggestion``).
"""
from __future__ import annotations

import asyncio
import uuid
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db

from . import guess, quick, reading, recipes, suggest
from .models import DAY_ENDS_AT, DAY_RE, hydrate

router = APIRouter()
MOST_PHOTO = 25 * 1024 * 1024
NO_MODEL = "No AI model is set up here, so there's nobody to guess. You can type the calories yourself."
NO_EYES = "None of the AI models here can look at a photo. You can type what it is instead."


async def _open(db: AsyncSession, user: User, file_id: uuid.UUID, *, edit: bool = False) -> tuple[Any, dict, Any]:
    from app.items import service
    from app.items.registry import get_spec

    try:
        row, doc, _ = await service.load(db, user, file_id, **({"need": "edit"} if edit else {}))
    except service.ItemNotFound:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Item not found") from None
    if doc.kind != "meals":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Item not found")
    return row, hydrate(doc.data or {}), service.make_context(db, user, row.id, get_spec("meals"))


@router.get("/today/{file_id}")
async def today_endpoint(file_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """What to pencil into today. Only on the person's own diary: it's made
    from their habits, their Recipes and their Workout."""
    row, data, ctx = await _open(db, user, file_id)
    mine = row.user_id == user.id
    offers = await suggest.of(ctx, data) if mine else []
    return {
        "today": ctx.today.isoformat(), "day_ends_at": DAY_ENDS_AT,
        "suggestions": [{k: v for k, v in s.items() if k not in ("items", "at")} | {"foods": [i["name"] for i in s["items"]][:12]} for s in offers],
    }


class BoxIn(BaseModel):
    text: str = Field(max_length=600)
    # What was logged a moment ago, for "only one egg".
    just: str | None = Field(default=None, max_length=40)
    # The day the page shows. Counts where the words name none.
    day: str | None = Field(default=None, pattern=DAY_RE.pattern)


@router.post("/box/{file_id}")
async def box_endpoint(file_id: uuid.UUID, body: BoxIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    row, data, ctx = await _open(db, user, file_id)
    known = {f["id"]: f for f in await recipes.recipe_foods(db, user)} if row.user_id == user.id else {}
    return reading.read(body.text, data, ctx, known, just=body.just, shown=body.day)


class DoIn(BoxIn):
    pick: str | None = Field(default=None, max_length=40)  # the saved meal chosen when two fitted


@router.post("/do/{file_id}")
async def do_endpoint(file_id: uuid.UUID, body: DoIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> Any:
    pending = None
    words = body.text
    if body.pick:
        _, data, ctx = await _open(db, user, file_id, edit=True)
        got = reading.read(body.text, data, ctx, {}, just=body.just, shown=body.day)
        meal = next((m for m in data["meals"] if m["id"] == body.pick), None)
        if got.get("kind") != "which" or meal is None:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="That meal isn't there any more.")
        pending, words = {"choices": [{"id": meal["id"], "name": meal["name"]}], "then": got["then"]}, meal["name"]
    said = await quick.do(db, user, words, loose=True, just=body.just, pending=pending, file_id=file_id, shown=body.day)
    if said is None:
        await _open(db, user, file_id, edit=True)  # not theirs: say that instead
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="That changed in the meantime. Try it again.")
    if not said.ok:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=said.says)
    from app.items.router import with_file

    return with_file({"says": said.says, "undo": said.undo, "logged": said.logged, "data": said.doc.data, "revision": said.doc.revision})


class GuessIn(BaseModel):
    foods: list[str] = Field(min_length=1, max_length=guess.MOST)


async def _quota(request: Request, user: User, db: AsyncSession) -> None:
    from app.chat.router import _enforce_send_quotas

    await _enforce_send_quotas(request, user, db)


@router.post("/guess/{file_id}")
async def guess_endpoint(file_id: uuid.UUID, body: GuessIn, request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    await _open(db, user, file_id, edit=True)
    await _quota(request, user, db)
    try:
        return {"lines": await guess.words(db, user, body.foods)}
    except guess.NoModel:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=NO_MODEL) from None
    except guess.CantGuess:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="No guess this time. Try again, or type the calories yourself.") from None


@router.post("/photo/{file_id}")
async def photo_endpoint(
    file_id: uuid.UUID, request: Request, photo: UploadFile = File(...), said: str = Form(default="", max_length=200),
    db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user),
) -> dict:
    """What a photo of a meal shows. The photo isn't kept."""
    await _open(db, user, file_id, edit=True)
    raw = await photo.read(MOST_PHOTO + 1)
    if len(raw) > MOST_PHOTO:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="That photo is too big.")
    try:
        picture = await asyncio.to_thread(guess.jpeg, raw)
    except Exception:  # noqa: BLE001 — whatever it is, it isn't a picture Pillow can open
        raise HTTPException(status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, detail="That isn't a photo I can open.") from None
    await _quota(request, user, db)
    try:
        return await guess.photo(db, user, picture, said)
    except guess.NoModel:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=NO_EYES) from None
    except guess.CantGuess:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="I couldn't make out the food this time. Try again, or type what it is.") from None


__all__ = ["router"]
