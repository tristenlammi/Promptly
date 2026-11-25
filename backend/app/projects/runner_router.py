"""Pairing a computer, and the computers a person has paired.

Pairing is made for a desktop app that has nothing yet:

1. The app calls ``connect/start`` and shows the short code it gets back.
2. The person, signed in to Promptly as an admin, types that code on the
   Projects page, sees what is asking, and allows it (or doesn't).
3. The app, which has been polling with a secret only it holds, collects its
   credential **once**. The server keeps only the credential's hash.

The credential is good for one thing: dialling in to ``runner/ws`` as that
one computer of that one person. It can be taken away (``DELETE``), and it
stops working the moment its owner may no longer use Projects.

Two routers: ``pc`` is what a computer calls with no person signed in (it
only checks the server-wide switch; who approved is checked when they do),
``router`` is what a person calls and carries the one Projects dependency.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, WebSocket, status
from limits import parse
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.database import get_db
from app.rate_limit import rate_limit

from . import access, relay, tokens
from .access import NOT_FOUND, require_on, require_projects_user
from .models import PLATFORMS, ProjConnect, ProjProject, ProjRunner

pc = APIRouter()
router = APIRouter(dependencies=[Depends(require_projects_user)])

CONNECT_TTL = timedelta(minutes=10)
MAX_RUNNERS = 10
MAX_WAITING = 100
# A person choosing a folder in a dialog on the computer.
PICK_S = 180.0

_LIMIT_CONNECT = rate_limit(parse("20/minute"), bucket="proj_connect")
_LIMIT_POLL = rate_limit(parse("120/minute"), bucket="proj_poll")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _uuid(value: str) -> uuid.UUID:
    try:
        return uuid.UUID(value)
    except ValueError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND) from e


# ------------------------------------------------------------------ the computer's side


@pc.websocket("/runner/ws")
async def runner_line(ws: WebSocket) -> None:
    """Where a runner dials in. Not a person: its credential is the proof."""
    await relay.serve(ws)


class ConnectStart(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    platform: str = Field(min_length=1, max_length=16)


@pc.post("/runners/connect/start", status_code=status.HTTP_201_CREATED)
async def connect_start(
    body: ConnectStart, db: AsyncSession = Depends(get_db), _on: None = Depends(require_on), _rl: None = Depends(_LIMIT_CONNECT)
) -> dict[str, Any]:
    if body.platform not in PLATFORMS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Unknown kind of computer.")
    await db.execute(delete(ProjConnect).where(ProjConnect.expires_at <= _now()))
    # Nobody is signed in here, so anyone who can reach the server can ask:
    # only so many may be waiting at once.
    waiting = await db.scalar(select(func.count()).select_from(ProjConnect))
    if (waiting or 0) >= MAX_WAITING:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Too many computers are waiting to be connected. Try again in a few minutes.")
    poll = tokens.new_secret()
    row = ProjConnect(
        code=tokens.new_code(),
        poll_hash=tokens.digest(poll),
        name=relay.folder_label(body.name)[:120],
        platform=body.platform,
        expires_at=_now() + CONNECT_TTL,
    )
    db.add(row)
    await db.commit()
    return {"id": str(row.id), "code": tokens.show_code(row.code), "poll_secret": poll, "expires_at": row.expires_at.isoformat()}


class ConnectPoll(BaseModel):
    id: uuid.UUID
    poll_secret: str = Field(min_length=16, max_length=128)


@pc.post("/runners/connect/poll")
async def connect_poll(
    body: ConnectPoll, db: AsyncSession = Depends(get_db), _on: None = Depends(require_on), _rl: None = Depends(_LIMIT_POLL)
) -> dict[str, Any]:
    row = await db.scalar(select(ProjConnect).where(ProjConnect.id == body.id).with_for_update())
    if row is None or row.expires_at <= _now() or not tokens.same(row.poll_hash, tokens.digest(body.poll_secret)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    if row.status != "approved":
        return {"status": row.status}
    user = await db.get(User, row.user_id) if row.user_id else None
    # Whoever approved it must still be allowed, and must not have signed out everywhere since.
    if user is None or not await access.allowed(db, user) or row.token_version != user.token_version:
        await db.delete(row)
        await db.commit()
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    # The credential is made here and handed over once: only its hash is kept.
    token = tokens.new_token()
    runner = ProjRunner(user_id=user.id, name=row.name, platform=row.platform, token_hash=tokens.digest(token))
    db.add(runner)
    await db.flush()
    await db.delete(row)
    await db.commit()
    return {"status": "approved", "runner_id": str(runner.id), "token": token}


# ------------------------------------------------------------------ the person's side


async def _pending(db: AsyncSession, code: str, user: User) -> ProjConnect:
    """The request behind a code. Once someone has answered it, it is theirs:
    to anyone else it is as gone as a code that never was."""
    clean = tokens.clean_code(code)
    row = await db.scalar(select(ProjConnect).where(ProjConnect.code == clean).with_for_update()) if clean else None
    if row is None or row.expires_at <= _now() or (row.user_id is not None and row.user_id != user.id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That code isn't valid any more. Ask the computer for a new one.")
    return row


@router.get("/runners/connect/code/{code}")
async def connect_info(
    code: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db), _rl: None = Depends(_LIMIT_CONNECT)
) -> dict[str, Any]:
    row = await _pending(db, code, user)
    return {"name": row.name, "platform": row.platform, "status": row.status}


@router.post("/runners/connect/code/{code}/approve")
async def connect_approve(
    code: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db), _rl: None = Depends(_LIMIT_CONNECT)
) -> dict[str, bool]:
    row = await _pending(db, code, user)
    if row.status != "pending":
        raise HTTPException(status.HTTP_409_CONFLICT, "That code was already used.")
    have = await db.scalar(select(func.count()).select_from(ProjRunner).where(ProjRunner.user_id == user.id, ProjRunner.revoked_at.is_(None)))
    if (have or 0) >= MAX_RUNNERS:
        raise HTTPException(status.HTTP_409_CONFLICT, f"You can connect up to {MAX_RUNNERS} computers. Remove one first.")
    row.status = "approved"
    row.user_id = user.id
    row.token_version = user.token_version
    await db.commit()
    return {"ok": True}


@router.post("/runners/connect/code/{code}/deny")
async def connect_deny(
    code: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db), _rl: None = Depends(_LIMIT_CONNECT)
) -> dict[str, bool]:
    row = await _pending(db, code, user)
    if row.status == "pending":
        row.status = "denied"
        row.user_id = user.id
        await db.commit()
    return {"ok": True}


def runner_out(row: ProjRunner) -> dict[str, Any]:
    live = relay.link(row.id)
    return {
        "id": str(row.id),
        "name": row.name,
        "platform": row.platform,
        "online": live is not None,
        "version": row.version,
        "engine": (row.engine or {}).get("kind") if isinstance(row.engine, dict) else None,
        "last_seen_at": row.last_seen_at.isoformat() if row.last_seen_at else None,
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


async def my_runner(db: AsyncSession, user: User, runner_id: str) -> ProjRunner:
    """This person's computer, or a 404 that says nothing about whether it exists."""
    row = await db.get(ProjRunner, _uuid(runner_id))
    if row is None or row.user_id != user.id or row.revoked_at is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    return row


@router.get("/runners")
async def list_runners(user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    rows = (
        await db.execute(
            select(ProjRunner).where(ProjRunner.user_id == user.id, ProjRunner.revoked_at.is_(None)).order_by(ProjRunner.created_at)
        )
    ).scalars().all()
    return {"runners": [runner_out(r) for r in rows]}


class RunnerPatch(BaseModel):
    name: str = Field(min_length=1, max_length=120)


@router.patch("/runners/{runner_id}")
async def rename_runner(
    runner_id: str, body: RunnerPatch, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    row = await my_runner(db, user, runner_id)
    row.name = body.name.strip()[:120] or row.name
    await db.commit()
    return runner_out(row)


@router.delete("/runners/{runner_id}")
async def remove_runner(runner_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, bool]:
    """Cut a computer off: its credential stops working at once and its line
    is closed. Its projects stay (with no computer) until they are deleted."""
    row = await my_runner(db, user, runner_id)
    row.revoked_at = _now()
    await db.execute(ProjProject.__table__.update().where(ProjProject.runner_id == row.id).values(runner_id=None))
    await db.commit()
    await relay.drop(row.id)
    return {"ok": True}


@router.get("/runners/{runner_id}/folders")
async def runner_folders(runner_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """The folders already picked on this computer (ids and labels; never paths)."""
    row = await my_runner(db, user, runner_id)
    return {"online": relay.online(row.id), "folders": relay.folders(row.id)}


@router.post("/runners/{runner_id}/pick-folder")
async def pick_folder(
    runner_id: str, user: User = Depends(require_projects_user), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """Open the folder dialog **on that computer**. What comes back is an id
    the computer made up and a label: the server never learns the path, and
    never names one."""
    row = await my_runner(db, user, runner_id)
    rid, uid = row.id, user.id
    # The person may take a minute over the dialog: don't hold a pooled connection for it.
    await db.close()
    try:
        answer = await relay.request(rid, uid, "folder.pick", timeout=PICK_S)
    except relay.RunnerOffline as e:
        raise HTTPException(status.HTTP_409_CONFLICT, "That computer isn't connected right now.") from e
    except relay.RunnerTimeout as e:
        raise HTTPException(status.HTTP_504_GATEWAY_TIMEOUT, "No folder was chosen in time.") from e
    except relay.NotYours as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND) from e
    except relay.RunnerSaidNo as e:
        if e.code == "cancelled":
            return {"picked": False}
        if e.code == "refused":
            # The computer won't have this folder as a project (a whole drive, a system folder…): its reason is shown.
            why = " ".join(str(e.error or "").split())[:300].rstrip(".")
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"That folder can't be used for a project: {why or 'the computer refused it'}. Choose another folder.") from e
        if e.code in ("paused", "halted"):
            raise HTTPException(status.HTTP_409_CONFLICT, relay.PAUSED_ON_PC if e.code == "paused" else relay.HALTED_ON_PC) from e
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, e.error) from e
    found = relay.clean_folder(answer)
    if found is None:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "The computer sent back something that isn't a folder.")
    relay.remember_folder(rid, found)
    return {"picked": True, "folder": found}
