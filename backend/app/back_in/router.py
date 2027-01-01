"""Back in without your password.

Without signing in (secrets come in the body, never in an address):

    GET  /api/auth/back-in/ways          does email work here? (yes or no, nothing else)
    POST /api/auth/back-in/ask           ask a device they're signed in on; the
                                         answer is the same for a name nobody has
    POST /api/auth/back-in/ask/state     has it said yes yet?
    POST /api/auth/back-in/ask/finish    after a yes: the new password, signed in
    POST /api/auth/back-in/link/look     an admin's link: whose is it?
    POST /api/auth/back-in/link          use it: the new password, signed in

On a device that's signed in:

    GET  /api/auth/back-in/asks          what's asking for you now
    POST /api/auth/back-in/asks/{id}     no, or yes with the code it shows

An admin makes a link at ``POST /api/admin/users/{id}/back-in-link``
(``admin/router.py``, beside the other password actions).
"""
from __future__ import annotations

import logging
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from limits import parse
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.audit import record_event, request_meta, safe_dict
from app.auth.deps import get_current_user
from app.auth.events import EVENT_BACK_IN_ANSWERED, EVENT_BACK_IN_LINK_USED
from app.auth.models import User
from app.auth.schemas import AuthResponse
from app.auth.utils import ahash_password
from app.background import spawn
from app.config import get_settings
from app.database import get_db
from app.invites import core as invites
from app.rate_limit import rate_limit

from . import asks, links
from .core import choose_password, strong_enough, tell_changed

logger = logging.getLogger("promptly.back_in")
router = APIRouter()

_LIMIT_ASK = rate_limit(parse("10 per 10 minutes"), bucket="back_in_ask")
_LIMIT_STATE = rate_limit(parse("120/minute"), bucket="back_in_state")
_LIMIT_ANSWER = rate_limit(parse("20/minute"), bucket="back_in_answer")

OVER = "That took too long, or it was answered already. Ask again."
WRONG = "That isn't the number. Look at the other screen again."


def _not_here() -> None:
    if get_settings().SINGLE_USER_MODE:
        raise invites.dead()


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


@router.get("/ways")
async def ways(request: Request, db: AsyncSession = Depends(get_db)) -> dict[str, bool]:
    """Only whether a link can be mailed from here at all: nothing about
    anybody, so the page never offers an email that will not come."""
    from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings
    from app.public_origin import link_origin

    cfg = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
    return {"email": bool(cfg and cfg.smtp_configured and await link_origin(db, request))}


# ------------------------------------------------------------- another device


class AskIn(BaseModel):
    name: str = Field(min_length=1, max_length=320)


class AskOut(BaseModel):
    id: str
    secret: str
    code: str
    seconds: int


@router.post("/ask", response_model=AskOut)
async def ask(
    body: AskIn,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(_LIMIT_ASK),
) -> AskOut:
    _not_here()
    _no_store(response)
    ip, agent = request_meta(request)
    got, secret, tell = await asks.start(db, body.name, user_agent=agent, ip=ip)
    if tell and got.user_id:
        # Behind the answer, so how long it takes says nothing either.
        spawn(_tell(got), name="back-in-ask")
    return AskOut(id=got.id, secret=secret, code=got.code, seconds=asks.ASK_SECONDS)


async def _tell(got: asks.Ask) -> None:
    from app.notifications.dispatch import notify_user

    await notify_user(
        user_id=got.user_id,
        category="system_alert",
        title="Is this you?",
        body=f"{got.device} wants to get into your Promptly without the password. Open this to say yes or no.",
        url=f"/back-in/{got.id}",
        tag=f"back-in:{got.id}",
        until=got.until(),
        ttl=asks.ASK_SECONDS,
        urgency="high",
        must=True,
    )


class AskKey(BaseModel):
    id: str = Field(max_length=64)
    secret: str = Field(max_length=200)


class AskFinish(AskKey):
    password: str = Field(min_length=1, max_length=128)


@router.post("/ask/state")
async def ask_state(body: AskKey, response: Response, _: None = Depends(_LIMIT_STATE)) -> dict[str, str]:
    _no_store(response)
    return {"state": await asks.state(body.id, body.secret)}


@router.post("/ask/finish", response_model=AuthResponse)
async def ask_finish(
    body: AskFinish,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(_LIMIT_ASK),
) -> AuthResponse:
    from app.invites.router import _sign_in

    _not_here()
    _no_store(response)
    gone = HTTPException(status.HTTP_409_CONFLICT, OVER)
    if await asks.state(body.id, body.secret) != "yes":
        raise gone
    strong_enough(body.password)
    password_hash = await ahash_password(body.password)
    user = await asks.let_in(db, body.id, body.secret)
    if user is None or not await asks.use_up(body.id):
        await db.rollback()
        raise gone
    await choose_password(db, request, user, password_hash, how="other_device")
    await db.commit()
    await db.refresh(user)
    await tell_changed(db, user)
    return await _sign_in(db, user, request, response, detail="other_device")


class AnswerIn(BaseModel):
    yes: bool
    # A yes needs it: typed over from the page that asks.
    code: str = Field(default="", max_length=12)


class AskShown(BaseModel):
    id: str
    device: str
    address: str
    asked_at: datetime
    until: datetime


@router.get("/asks", response_model=list[AskShown])
async def my_asks(response: Response, user: User = Depends(get_current_user)) -> list[dict[str, Any]]:
    _no_store(response)
    return [asks.out(a) for a in await asks.waiting(user)]


@router.post("/asks/{ask_id}", status_code=status.HTTP_204_NO_CONTENT)
async def answer_ask(
    ask_id: str,
    body: AnswerIn,
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
    _: None = Depends(_LIMIT_ANSWER),
) -> None:
    """Somebody else's, an old one and one that's answered are the same
    answer. A wrong code may be typed again, twice."""
    from app.bell import dealt

    said = await asks.answer(user, ask_id, body.code, body.yes)
    if said == "wrong":
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, WRONG)
    if said == "over":
        raise HTTPException(status.HTTP_404_NOT_FOUND, OVER)
    await record_event(
        db,
        request=request,
        event_type=EVENT_BACK_IN_ANSWERED,
        user_id=user.id,
        identifier=user.username,
        detail="yes" if body.yes else "no",
    )
    await db.commit()
    await dealt(user.id, f"back-in:{ask_id}")


# ------------------------------------------------------------- an admin's link


class LinkLook(BaseModel):
    token: str = Field(max_length=400)


class LinkUse(LinkLook):
    password: str = Field(min_length=1, max_length=128)


@router.post("/link/look")
async def link_look(
    body: LinkLook, request: Request, response: Response, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    from app.rooms.core import user_out

    _no_store(response)
    await invites.enough_tries(request, "join")
    user = await links.find(db, body.token)
    if user is None:
        await invites.wrong_try(request, "join")
        raise invites.dead()
    who = user_out(user)
    return {k: who.get(k) for k in ("username", "avatar_url", "color")}


@router.post("/link", response_model=AuthResponse)
async def link_use(
    body: LinkUse, request: Request, response: Response, db: AsyncSession = Depends(get_db)
) -> AuthResponse:
    from app.auth import admin_notice
    from app.invites.router import _sign_in

    _not_here()
    _no_store(response)
    await invites.enough_tries(request, "join")
    if await links.find(db, body.token) is None:
        await invites.wrong_try(request, "join")
        raise invites.dead()
    strong_enough(body.password)  # the link stays good
    await db.rollback()
    password_hash = await ahash_password(body.password)
    got = await links.claim(db, body.token)
    if got is None:  # someone was a moment sooner
        await db.rollback()
        await invites.wrong_try(request, "join")
        raise invites.dead()
    user, link = got
    await choose_password(db, request, user, password_hash, how="back_in_link")
    await record_event(
        db,
        request=request,
        event_type=EVENT_BACK_IN_LINK_USED,
        user_id=user.id,
        identifier=user.username,
        detail=safe_dict({"made_by": str(link.created_by) if link.created_by else ""}),
    )
    await db.commit()
    await db.refresh(user)
    await admin_notice.tell(db, user, admin_notice.BACK_IN_USED)
    await db.refresh(user)
    return await _sign_in(db, user, request, response, detail="back_in_link")


__all__ = ["router"]
