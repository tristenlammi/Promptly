"""The live preview's routes.

Two routers, on purpose:

``router``   the project owner's own (``/api/projects/{id}/preview``): what is
             open, start one, stop it. The one Projects dependency, and the
             project looked up by owner, like every other Projects route. This
             is the only place a preview's address (with its key) is given out.

``content``  the preview itself (``/api/projects/pv/{key}/...``). **No
             session, no dependency, no database**: whoever holds the key gets
             the app's answer and nothing else. See ``preview.py`` for why that
             is the safe way round, and for what every answer here carries.
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, WebSocket, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.responses import RedirectResponse, Response

from app.auth.models import User
from app.database import get_db

from . import preview, preview_origin
from .access import require_projects_user
from .router import my_project

router = APIRouter(dependencies=[Depends(require_projects_user)])
content = APIRouter()


class StartPreview(BaseModel):
    """What to show: a port something in the sandbox already listens on, or a
    folder of pages (``""`` is the project folder itself)."""

    port: int | None = Field(default=None, ge=1024, le=65535)
    static_dir: str | None = Field(default=None, max_length=400)

    @model_validator(mode="after")
    def _one(self) -> "StartPreview":
        if (self.port is None) == (self.static_dir is None):
            raise ValueError("Give a port or a folder, one of the two.")
        return self


@router.get("/{project_id}/preview")
async def preview_state(project_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """What is being shown for this project, and what could be."""
    project = await my_project(db, user, project_id)
    # Nothing of the database is held while the computer is asked.
    await db.close()
    return await preview.state(project, user.id)


@router.post("/{project_id}/preview")
async def preview_start(project_id: str, body: StartPreview, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    project = await my_project(db, user, project_id)
    await db.close()
    try:
        return {"preview": await preview.start(project, user.id, port=body.port, static_dir=body.static_dir)}
    except preview.Refused as e:
        raise HTTPException(e.status, e.words) from e


@router.get("/preview-address")
async def preview_address(user: User = Depends(require_projects_user)) -> dict[str, Any]:
    """Where a preview can be shown at an address of its own: the domain an
    admin set (``*.localhost`` needs none), why not if Promptly's cookies would
    reach it, and what the page needs to try an address from the browser."""
    domain = await preview_origin.domain()
    return {"domain": domain, "problem": preview_origin.cookie_problem(preview_origin.suffix_of(domain)), "probe": preview_origin.probe()}


@router.post("/{project_id}/preview/ticket")
async def preview_ticket(project_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, str]:
    """A one-time way in to the preview's own address, for this page to open
    now. Only the project's owner gets one; it is good once, for a minute."""
    project = await my_project(db, user, project_id)
    await db.close()
    pv = preview.of_project(project.id)
    if pv is None or pv.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No preview is open for this project.")
    return {"ticket": preview_origin.ticket(pv)}


@router.delete("/{project_id}/preview")
async def preview_stop(project_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, bool]:
    project = await my_project(db, user, project_id)
    await db.close()
    return {"stopped": await preview.close(project, user.id)}


# ------------------------------------------------------------------ the preview itself

_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]


@content.get(preview_origin.FRAME_PATH, include_in_schema=False)
async def preview_frame(request: Request) -> Response:
    """The page of Promptly's own that frames a preview's own address. No
    session and nothing of anyone's: see ``preview_origin.frame_page``."""
    return await preview_origin.frame_page(request)


@content.api_route("/pv/{key}", methods=["GET", "HEAD"], include_in_schema=False)
async def preview_top(key: str, request: Request) -> Response:
    """Without its closing slash the app's own relative links would point
    beside the preview instead of into it."""
    if preview.find(key) is None:
        return await preview.serve(request, key)
    query = request.url.query
    return RedirectResponse(f"{preview.PREFIX}{key}/" + (f"?{query}" if query else ""), status_code=status.HTTP_308_PERMANENT_REDIRECT, headers=dict(preview.ISOLATION))


@content.api_route("/pv/{key}/{path:path}", methods=_METHODS, include_in_schema=False)
async def preview_content(key: str, path: str, request: Request) -> Response:
    return await preview.serve(request, key)


@content.websocket("/pv/{key}/{path:path}")
async def preview_socket(ws: WebSocket, key: str, path: str) -> None:
    await preview.tunnel(ws, key)
