"""Attachments, for the person who owns the project (``/api/projects``).

Same rules as the other Projects routers: every route carries the one
Projects dependency, and every project and attachment is looked up **by
owner** (404 for anyone else, another admin included). Nothing here is
reachable from an admin route. File names and contents are never logged.
"""
from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.database import get_db

from . import attach
from .access import NOT_FOUND, require_projects_user
from .models import ProjAttachment
from .router import my_project

router = APIRouter(dependencies=[Depends(require_projects_user)])


async def my_attachment(db: AsyncSession, user: User, attachment_id: str) -> ProjAttachment:
    row = await attach.mine(db, user.id, attachment_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    return row


@router.post("/{project_id}/attachments", status_code=status.HTTP_201_CREATED)
async def add_attachment(
    project_id: str, file: UploadFile | None = File(default=None), user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """Attach a file to the message being written: a picture, a document,
    any file the app's upload allowlist takes. It is checked, stored as the
    owner's private project data, and (a document) read into text now, so
    the page can say how it was read before anything is sent."""
    project = await my_project(db, user, project_id)
    if file is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Choose a file to attach.")
    try:
        row = await attach.store(db, user_id=user.id, project_id=project.id, upload=file)
    except attach.Refused as e:
        raise HTTPException(e.status, e.text) from e
    try:
        await db.commit()
    except BaseException:
        attach.delete_blobs([row.storage_path])
        raise
    await db.refresh(row)
    return attach.out(row)


@router.get("/attachments/{attachment_id}")
async def get_attachment(attachment_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    return attach.out(await my_attachment(db, user, attachment_id))


@router.get("/attachments/{attachment_id}/content")
async def attachment_content(
    attachment_id: str, w: int | None = Query(default=None), user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)
) -> FileResponse:
    """The file itself, for its owner. Never drawn as a page: it is sent as a
    download unless it is a picture. ``w``: a picture's small copy that wide
    (one of ``attach.THUMB_WIDTHS``), which is what a message draws."""
    from app.files.storage import absolute_path

    row = await my_attachment(db, user, attachment_id)
    stored, kind, mime, filename = row.storage_path, row.kind, row.mime, row.filename
    await db.close()
    picture = kind == "image" and mime != "image/svg+xml"
    if w is not None:
        if w not in attach.THUMB_WIDTHS or not picture:
            raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
        try:
            small = await asyncio.to_thread(attach.make_thumb, stored, w)
        except ValueError as e:
            raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND) from e
        if small is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
        return FileResponse(
            absolute_path(small),
            media_type="image/webp",
            headers={"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'", "Cache-Control": "private, max-age=3600"},
        )
    try:
        path = absolute_path(stored)
    except ValueError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND) from e
    if not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    return FileResponse(
        path,
        media_type=mime if picture else "application/octet-stream",
        filename=filename,
        content_disposition_type="inline" if picture else "attachment",
        headers={"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'", "Cache-Control": "private, max-age=3600"},
    )


@router.delete("/attachments/{attachment_id}")
async def remove_attachment(attachment_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, bool]:
    """Take back a file that was attached but not sent. One that is part of
    a message stays (the message shows it); it goes when the project does."""
    from sqlalchemy import select, text

    from .models import ProjJob, ProjThread, ProjTurn

    row = await my_attachment(db, user, attachment_id)
    key = f'[{{"id": "{row.id}"}}]'
    has = [{"id": str(row.id)}]
    on_turn = await db.scalar(select(ProjTurn.id).join(ProjThread, ProjThread.id == ProjTurn.thread_id).where(ProjThread.project_id == row.project_id, ProjTurn.attachments.contains(has)).limit(1))
    on_job = await db.scalar(select(ProjJob.id).where(ProjJob.project_id == row.project_id, ProjJob.attachments.contains(has)).limit(1))
    on_step = await db.scalar(
        text(
            "select 1 from proj_steps s join proj_turns t on t.id = s.turn_id join proj_threads h on h.id = t.thread_id "
            "where h.project_id = :p and s.kind = 'steer' and s.payload -> 'attachments' @> cast(:k as jsonb) limit 1"
        ),
        {"p": row.project_id, "k": key},
    )
    if on_turn is not None or on_job is not None or on_step is not None:
        return {"ok": True, "kept": True}
    path = row.storage_path
    await db.delete(row)
    await db.commit()
    attach.delete_blobs([path])
    return {"ok": True, "kept": False}


__all__ = ["my_attachment", "router"]
