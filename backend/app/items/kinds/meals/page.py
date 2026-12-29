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
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db

from app.items.parts import ask

from . import guess, quick, reading, recipes, suggest
from .models import DAY_ENDS_AT, DAY_RE, hydrate

router = APIRouter()
MOST_PHOTO = 25 * 1024 * 1024
NO_MODEL = "No AI model is set up here, so there's nobody to guess. You can type the calories yourself."
NO_EYES = "None of the AI models here can look at a photo. You can type what it is instead."


async def _open(db: AsyncSession, user: User, file_id: uuid.UUID, *, edit: bool = False) -> tuple[Any, dict, Any]:
    """(file, its data for ``ask``, context)."""
    from app.items import service
    from app.items.registry import get_spec

    try:
        row, doc, _ = await service.load(db, user, file_id, need="edit" if edit else "read", recent=True)
    except service.ItemNotFound:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Item not found") from None
    if doc.kind != "meals":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Item not found")
    return row, doc.data or {}, service.make_context(db, user, row.id, get_spec("meals"))


@router.get("/today/{file_id}")
async def today_endpoint(file_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """What to pencil into today. Only on the person's own diary: it's made
    from their habits, their Recipes and their Workout."""
    row, data, ctx = await _open(db, user, file_id)
    mine = row.user_id == user.id
    offers = await ask(db, data, lambda d: suggest.of(ctx, hydrate(d))) if mine else []
    return {
        "today": ctx.today.isoformat(), "day_ends_at": DAY_ENDS_AT,
        "suggestions": [{k: v for k, v in s.items() if k not in ("items", "at")} | {"foods": [i["name"] for i in s["items"]][:12]} for s in offers],
    }


@router.get("/older/{file_id}")
async def older_endpoint(file_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """What the page counts over the months it hasn't got: how often each food
    and each part of the day was used, and the last days with something in them."""
    await _open(db, user, file_id)
    days = "(SELECT d.key AS day, coalesce(d.value -> 'entries', '[]'::jsonb) AS had FROM item_parts p, jsonb_each(p.data) d WHERE p.file_id = :f AND p.current) x"
    foods: dict[str, int] = {}
    slots: dict[str, int] = {}
    for food, slot, n in (await db.execute(text(f"SELECT e ->> 'food_ref', e ->> 'slot', count(*) FROM {days}, jsonb_array_elements(x.had) e GROUP BY 1, 2"), {"f": file_id})).all():
        if food:
            foods[food] = foods.get(food, 0) + n
        if slot:
            slots[slot] = slots.get(slot, 0) + n
    logged = (await db.execute(text(f"SELECT x.day FROM {days} WHERE jsonb_array_length(x.had) > 0 ORDER BY 1 DESC LIMIT 400"), {"f": file_id})).scalars().all()
    return {"foods": foods, "slots": slots, "days": logged}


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
    return await ask(db, data, lambda d: reading.read(body.text, hydrate(d), ctx, known, just=body.just, shown=body.day))


class DoIn(BoxIn):
    pick: str | None = Field(default=None, max_length=40)  # the saved meal chosen when two fitted


@router.post("/do/{file_id}")
async def do_endpoint(file_id: uuid.UUID, body: DoIn, recent: bool = False, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> Any:
    pending = None
    words = body.text
    if body.pick:
        _, data, ctx = await _open(db, user, file_id, edit=True)
        got = await ask(db, data, lambda d: reading.read(body.text, hydrate(d), ctx, {}, just=body.just, shown=body.day))
        meal = next((m for m in data.get("meals") or [] if m["id"] == body.pick), None)
        if got.get("kind") != "which" or meal is None:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="That meal isn't there any more.")
        pending, words = {"choices": [{"id": meal["id"], "name": meal["name"]}], "then": got["then"]}, meal["name"]
    said = await quick.do(db, user, words, loose=True, just=body.just, pending=pending, file_id=file_id, shown=body.day)
    if said is None:
        await _open(db, user, file_id, edit=True)  # not theirs: say that instead
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="That changed in the meantime. Try it again.")
    if not said.ok:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=said.says)
    from app.items.parts import open_months
    from app.items.router import held, with_file

    if not recent:
        await open_months(db, said.doc)
    return with_file({"says": said.says, "undo": said.undo, "logged": said.logged, **held(said.doc, recent), "revision": said.doc.revision})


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
    except guess.NoModel:  # nothing went wrong: there is just no guess
        return {"lines": [None] * len(body.foods), "why": NO_MODEL}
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
