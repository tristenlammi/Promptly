"""Routes for models on your computer (``/api/computer-models``).

Allowing a computer works like signing a TV in: the app on the computer asks
for a code and shows it, the person types or confirms it in Promptly where
they are signed in, and the app collects a key of its own.

    POST /link/start   the app: a code to show, and a secret to collect with
    POST /link/look    the person: what is asking, behind this code?
    POST /link/allow   the person: yes    POST /link/deny   no
    POST /link/collect the app: the key, once, after a yes
    GET  /             the person's computers      DELETE /{id}  take one off
    WS   /ws           where a computer dials in
    POST /borrow, WS /borrow/ws   using those models from another computer (``borrow.py``)
    /projects, /ui     Projects on it, from away (``projects.py``)

The key opens the line in ``link.py`` and nothing else: it cannot read a
chat, a file or anything of the account.
"""
from __future__ import annotations

import json
import secrets
import time
import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, WebSocket, status
from limits import parse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.audit import record_event
from app.auth.deps import get_current_user
from app.auth.events import EVENT_COMPUTER_LINKED, EVENT_COMPUTER_UNLINKED
from app.auth.models import User
from app.database import get_db
from app.rate_limit import rate_limit

from . import borrow, disabled, link, projects, service
from .models import ComputerLink

router = APIRouter()
router.include_router(projects.router)

CODE_SECONDS = 600
MAX_PER_USER = 10
PLATFORMS = ("windows", "linux", "macos")
# No vowels (no words) and nothing that looks like something else.
_LETTERS = "BCDFGHJKMNPQRSTVWXZ23456789"
_ASKING = "promptly:computer-link:{}"  # by the hash of the app's secret
_CODE = "promptly:computer-code:{}"  # by the hash of the code: which one is asking

_LIMIT_APP = rate_limit(parse("60/minute"), bucket="computer_link_app")
_LIMIT_START = rate_limit(parse("10/minute"), bucket="computer_link_start")
_LIMIT_BORROW = rate_limit(parse("30/minute"), bucket="computer_borrow")
_LIMIT_CODE = rate_limit(parse("10/minute"), bucket="computer_link_code")
GONE = "That code isn't right, or it has run out. Get a new one in the Promptly app."


async def _person(user: User = Depends(get_current_user)) -> User:
    if not service.may_have(user):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    return user


class Start(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    platform: str = Field(default="", max_length=16)


class Code(BaseModel):
    code: str = Field(min_length=8, max_length=16)

    def key(self) -> str:
        return _CODE.format(link.digest("".join(c for c in self.code.upper() if c.isalnum())))


class Collect(BaseModel):
    secret: str = Field(min_length=16, max_length=128)


@router.post("/link/start")
async def link_start(body: Start, _rl: None = Depends(_LIMIT_START)) -> dict[str, Any]:
    from app.redis_client import redis

    if disabled():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    secret = secrets.token_urlsafe(32)
    code = "".join(secrets.choice(_LETTERS) for _ in range(8))
    asking = _ASKING.format(link.digest(secret))
    name = "".join(c for c in " ".join(body.name.split()) if c.isprintable())[:80] or "Computer"
    row = {"state": "waiting", "name": name, "platform": body.platform if body.platform in PLATFORMS else ""}
    await redis.set(asking, json.dumps(row), ex=CODE_SECONDS)
    await redis.set(_CODE.format(link.digest(code)), asking, ex=CODE_SECONDS)
    return {"code": f"{code[:4]}-{code[4:]}", "secret": secret, "expires_at": int(time.time()) + CODE_SECONDS}


async def _asking(code: Code) -> tuple[str, dict[str, Any]]:
    from app.redis_client import redis

    key = await redis.get(code.key())
    raw = await redis.get(key) if key else None
    row = json.loads(raw) if raw else None
    if row is None or row["state"] != "waiting":
        raise HTTPException(status.HTTP_404_NOT_FOUND, GONE)
    return key, row


@router.post("/link/look")
async def link_look(body: Code, user: User = Depends(_person), _rl: None = Depends(_LIMIT_CODE)) -> dict[str, str]:
    _key, row = await _asking(body)
    return {"name": row["name"], "platform": row["platform"]}


async def _answer(body: Code, state: str, user: User) -> dict[str, bool]:
    from app.redis_client import redis

    key, row = await _asking(body)
    # The code works once: whoever takes it away is the one whose answer counts.
    if await redis.getdel(body.key()) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, GONE)
    await redis.set(key, json.dumps({**row, "state": state, "user_id": str(user.id)}), ex=CODE_SECONDS)
    return {"ok": True}


@router.post("/link/allow")
async def link_allow(body: Code, user: User = Depends(_person), db: AsyncSession = Depends(get_db), _rl: None = Depends(_LIMIT_CODE)) -> dict[str, bool]:
    have = await db.scalar(select(func.count(ComputerLink.id)).where(ComputerLink.user_id == user.id))
    if (have or 0) >= MAX_PER_USER:
        raise HTTPException(status.HTTP_409_CONFLICT, "You have too many computers connected. Remove one first.")
    return await _answer(body, "allowed", user)


@router.post("/link/deny")
async def link_deny(body: Code, user: User = Depends(_person), _rl: None = Depends(_LIMIT_CODE)) -> dict[str, bool]:
    return await _answer(body, "denied", user)


@router.post("/link/collect")
async def link_collect(body: Collect, request: Request, db: AsyncSession = Depends(get_db), _rl: None = Depends(_LIMIT_APP)) -> dict[str, Any]:
    from app.redis_client import redis

    asking = _ASKING.format(link.digest(body.secret))
    raw = await redis.get(asking)
    if raw is None:
        return {"state": "expired"}
    row = json.loads(raw)
    if row["state"] != "allowed":
        return {"state": row["state"]}
    if await redis.getdel(asking) is None:  # once only
        return {"state": "expired"}
    user = await db.get(User, uuid.UUID(row["user_id"]))
    if user is None or not service.may_have(user):
        return {"state": "denied"}
    key = "pcl_" + secrets.token_urlsafe(32)
    made = ComputerLink(user_id=user.id, name=row["name"], platform=row["platform"], key_hash=link.digest(key))
    db.add(made)
    await db.flush()
    await record_event(db, event_type=EVENT_COMPUTER_LINKED, request=request, user_id=user.id, identifier=user.username, detail=row["name"])
    await db.commit()
    return {"state": "linked", "id": str(made.id), "key": key, "username": user.username}


@router.get("")
async def mine(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    return await service.shown(db, user)


@router.delete("/{link_id}")
async def remove(link_id: uuid.UUID, request: Request, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict[str, bool]:
    row = await db.get(ComputerLink, link_id)
    if row is None or row.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    await db.delete(row)
    await record_event(db, event_type=EVENT_COMPUTER_UNLINKED, request=request, user_id=user.id, identifier=user.username, detail=row.name)
    await db.commit()
    await link.drop(link_id)
    return {"ok": True}


@router.post("/borrow")
async def borrow_ticket(request: Request, _user: User = Depends(_person), _rl: None = Depends(_LIMIT_BORROW)) -> dict[str, str]:
    """For the app this page is shown in: lets it open one connection as this person."""
    token = (request.headers.get("authorization") or "").removeprefix("Bearer ").strip()
    return {"ticket": borrow.ticket(await projects._sign_in(token))}


@router.websocket("/borrow/ws")
async def borrow_line(ws: WebSocket) -> None:
    await borrow.serve(ws)


@router.websocket("/ws")
async def line(ws: WebSocket) -> None:
    """Where a computer dials in. Not a person: its own key is the proof."""
    await link.serve(ws)
