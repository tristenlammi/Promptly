"""Homework over the API (``/api/study/sheets``). Every answer is the whole
sheet as it now stands (:func:`app.study.sheets.view`)."""
from __future__ import annotations

import uuid
from typing import Any, Literal

from fastapi import APIRouter, Depends, Request, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db
from app.study import sheets
from app.study.base import StudyError
from app.study.http import as_http, quotas

router = APIRouter()
WAIT = 20.0


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SheetIn(_In):
    file_ids: list[uuid.UUID] = Field(default_factory=list, max_length=sheets.MAX_PHOTOS)
    text: str = Field(default="", max_length=8000)


class PhotosIn(_In):
    file_ids: list[uuid.UUID] = Field(min_length=1, max_length=sheets.MAX_PHOTOS)


class QuestionIn(_In):
    id: str | None = Field(default=None, max_length=16)
    text: str = Field(default="", max_length=2000)
    written: str | None = Field(default=None, max_length=1000)


class SheetPatch(_In):
    mode: Literal["with_me", "check", "teach"] | None = None
    questions: list[QuestionIn] | None = Field(default=None, max_length=sheets.MAX_QUESTIONS)


class TextIn(_In):
    text: str = Field(default="", max_length=4000)
    give_up: bool = False


@router.post("", status_code=status.HTTP_201_CREATED)
async def create(body: SheetIn, request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    from app.study.router import _level, _locked

    await quotas(request, user, db)
    try:
        s = await sheets.create(db, user, level=_locked(user) or _level(user), file_ids=body.file_ids, text=body.text)
    except StudyError as e:
        raise as_http(e) from e
    return sheets.view(s)


@router.get("/{sheet_id:uuid}")
async def one(sheet_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    try:
        return sheets.view(await sheets.get(db, user, sheet_id))
    except StudyError as e:
        raise as_http(e) from e


@router.patch("/{sheet_id:uuid}")
async def patch(sheet_id: uuid.UUID, body: SheetPatch, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    try:
        rows = [q.model_dump() for q in body.questions] if body.questions is not None else None
        return sheets.view(await sheets.edit(db, user, sheet_id, mode=body.mode, questions=rows))
    except StudyError as e:
        raise as_http(e) from e


@router.post("/{sheet_id:uuid}/photo")
async def photo(sheet_id: uuid.UUID, body: PhotosIn, request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """Take the picture again."""
    await quotas(request, user, db)
    try:
        s = await sheets.get(db, user, sheet_id)
        await sheets.retake(db, user, s, body.file_ids)
        return sheets.view(await sheets.get(db, user, sheet_id))
    except StudyError as e:
        raise as_http(e) from e


@router.post("/{sheet_id:uuid}/check")
async def check(sheet_id: uuid.UUID, request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    await quotas(request, user, db)
    try:
        return sheets.view(await sheets.check_written(db, user, sheet_id))
    except StudyError as e:
        raise as_http(e) from e


@router.post("/{sheet_id:uuid}/teach")
async def teach(sheet_id: uuid.UUID, request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """A short course on what the sheet is about. Returns its id."""
    from app.study import service

    await quotas(request, user, db)
    try:
        s = await sheets.teach(db, user, sheet_id)
    except StudyError as e:
        raise as_http(e) from e
    if s.status == "building" and s.build_stage == "queued":
        service.start_build(s.id)
    return {"subject_id": str(s.id)}


@router.post("/{sheet_id:uuid}/questions/{qid}/open")
async def open_question(sheet_id: uuid.UUID, qid: str, request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """This question's help. ``ready: false`` on it: still being written, ask again."""
    await quotas(request, user, db)
    try:
        return sheets.view(await sheets.open_question(db, user, sheet_id, qid, wait=WAIT))
    except StudyError as e:
        raise as_http(e) from e


@router.post("/{sheet_id:uuid}/questions/{qid}/try")
async def attempt(sheet_id: uuid.UUID, qid: str, body: TextIn, request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    await quotas(request, user, db)
    try:
        return sheets.view(await sheets.attempt(db, user, sheet_id, qid, body.text))
    except StudyError as e:
        raise as_http(e) from e


@router.post("/{sheet_id:uuid}/questions/{qid}/look")
async def look(sheet_id: uuid.UUID, qid: str, request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """"That doesn't look right": the last go is looked at again."""
    await quotas(request, user, db)
    try:
        return sheets.view(await sheets.look_again(db, user, sheet_id, qid))
    except StudyError as e:
        raise as_http(e) from e


@router.post("/{sheet_id:uuid}/questions/{qid}/hint")
async def hint(sheet_id: uuid.UUID, qid: str, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    try:
        return sheets.view(await sheets.hint(db, user, sheet_id, qid))
    except StudyError as e:
        raise as_http(e) from e


@router.post("/{sheet_id:uuid}/questions/{qid}/show")
async def show(sheet_id: uuid.UUID, qid: str, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """How it goes. 409 ``not_yet`` until there were two real goes."""
    try:
        return sheets.view(await sheets.show(db, user, sheet_id, qid))
    except StudyError as e:
        raise as_http(e) from e


@router.post("/{sheet_id:uuid}/questions/{qid}/similar")
async def similar(sheet_id: uuid.UUID, qid: str, body: TextIn, request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    await quotas(request, user, db)
    try:
        return sheets.view(await sheets.try_similar(db, user, sheet_id, qid, body.text, give_up=body.give_up))
    except StudyError as e:
        raise as_http(e) from e


@router.post("/{sheet_id:uuid}/questions/{qid}/ask")
async def ask(sheet_id: uuid.UUID, qid: str, body: TextIn, request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    await quotas(request, user, db)
    try:
        return sheets.view(await sheets.ask(db, user, sheet_id, qid, body.text))
    except StudyError as e:
        raise as_http(e) from e
