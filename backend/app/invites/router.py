"""Joining with an invite, and getting your phone ready.

Without signing in (the secret is the ticket; it comes in the body, so no
address, access log or Referer ever holds it):

    POST /api/join/look     what the welcome says; doesn't use the link up
    POST /api/join          use it: makes the account and signs them in
    POST /api/join/phone    a phone, with the code a computer shows: signs in
                            the same person there

Signed in:

    GET  /api/join/setup           the steps, and which are done
    POST /api/join/setup           a step done or skipped
    POST /api/join/setup/finish    they've been through it
    POST /api/join/setup/offer     what's offered later on Today: done, no or later
    POST /api/join/phone/start     that code (five minutes, once)
    POST /api/join/phone/status    has the phone used it yet?

A wrong, used, taken-back or old link gets one and the same answer.
"""
from __future__ import annotations

import hashlib
import json
import logging
import secrets
import uuid
from collections.abc import Awaitable, Callable
from datetime import timedelta
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.audit import record_event, request_meta, safe_dict
from app.auth.deps import get_current_user
from app.auth.email_address import no_email
from app.auth.events import EVENT_INVITE_USED, EVENT_LOGIN_SUCCESS
from app.auth.models import User
from app.auth.password_policy import validate_password_strength
from app.auth.schemas import NEW_MEMBER_HIDDEN_NAV, AuthResponse
from app.auth.utils import ahash_password
from app.config import get_settings
from app.database import get_db

from . import core, setup
from .models import Invite, MemberSetup

logger = logging.getLogger("promptly.invites")
router = APIRouter()

PHONE_SECONDS = 300
# The computer-to-phone code is part of joining, not a way in for good.
PHONE_DAYS = 30
_PHONE = "promptly:join-phone:{}"
_PHONE_DONE = "promptly:join-phone-done:{}"


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


class Look(BaseModel):
    token: str = Field(max_length=400)


@router.post("/look")
async def look(
    body: Look, request: Request, response: Response, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    from app.rooms.core import user_out

    _no_store(response)
    await core.enough_tries(request, "join")
    inv = await core.find(db, body.token)
    if inv is None:
        await core.wrong_try(request, "join")
        raise core.dead()
    host = await db.get(User, inv.created_by)
    who = user_out(host) if host else {}
    return {
        "name": inv.name,
        "family": inv.family,
        "kind": inv.kind,
        "username": await core.free_username(db, inv.name),
        "invited_by": {k: who.get(k) for k in ("username", "avatar_url", "color")},
    }


class Join(BaseModel):
    token: str = Field(max_length=400)
    username: str = Field(min_length=3, max_length=64, pattern=r"^[A-Za-z0-9_.-]+$")
    password: str = Field(min_length=1, max_length=128)
    timezone: str | None = Field(default=None, max_length=64)
    language: str | None = Field(default=None, max_length=35)

    @field_validator("password")
    @classmethod
    def _strong(cls, v: str) -> str:
        validate_password_strength(v)
        return v


@router.post("", response_model=AuthResponse, status_code=status.HTTP_201_CREATED)
async def join(
    body: Join, request: Request, response: Response, db: AsyncSession = Depends(get_db)
) -> AuthResponse:
    _no_store(response)
    if get_settings().SINGLE_USER_MODE:
        raise core.dead()
    await core.enough_tries(request, "join")
    # A cheap look first, so a wrong link costs no password hashing; the hash
    # is made before the link is claimed, so nobody waits on it.
    if await core.find(db, body.token) is None:
        await core.wrong_try(request, "join")
        raise core.dead()
    await db.rollback()
    password_hash = await ahash_password(body.password)

    inv = await core.claim(db, body.token)
    if inv is None:  # someone else was a moment sooner
        await db.rollback()
        await core.wrong_try(request, "join")
        raise core.dead()
    if await core.taken(db, body.username):
        await db.rollback()  # the link stays good
        raise HTTPException(status.HTTP_409_CONFLICT, "Someone here already has that name. Try another.")

    role = "admin" if inv.role == "admin" else "user"
    user = User(
        email=no_email(body.username),
        username=body.username,
        password_hash=password_hash,
        role=role,
        settings={
            "hidden_nav": list(NEW_MEMBER_HIDDEN_NAV),
            # They get the setup pages in place of the first sign-in welcome.
            "features_chosen": True,
            **core.phone_settings(body.timezone, body.language),
        },
        must_change_password=False,
        **(await core.allowances(db, inv.kind)),
    )
    db.add(user)
    try:
        await db.flush()
        inv.user_id = user.id
        await setup.begin(db, user, inv.kind, inv.created_by)
        await record_event(
            db,
            request=request,
            event_type=EVENT_INVITE_USED,
            user_id=user.id,
            identifier=user.username,
            detail=safe_dict({"invite": str(inv.id), "kind": inv.kind, "role": role}),
        )
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "Someone here already has that name. Try another.") from e
    invite_id = inv.id
    await db.refresh(user)

    from app.items.service import install_defaults as install_default_apps
    from app.files.system_folders import seed_system_folders

    # None of these may cost them the account they just made.
    await _extra(db, user, "folders", lambda: seed_system_folders(db, user))
    await _extra(db, user, "apps", lambda: install_default_apps(db, user))

    async def calendars() -> None:
        row = await db.get(Invite, invite_id)
        if row is not None:
            await core.put_on_calendars(db, row, user)

    await _extra(db, user, "calendars", calendars)

    async def groups() -> None:
        row = await db.get(Invite, invite_id)
        if row is not None:
            await core.put_in_groups(db, row, user)

    await _extra(db, user, "groups", groups)
    await _tell_inviter(db, user)
    return await _sign_in(db, user, request, response, detail="invite")


async def _extra(db: AsyncSession, user: User, what: str, run: Callable[[], Awaitable[Any]]) -> None:
    try:
        await run()
        await db.commit()
    except Exception:  # noqa: BLE001
        logger.exception("joining: %s not set up for user %s", what, user.id)
        await db.rollback()
    await db.refresh(user)


async def _tell_inviter(db: AsyncSession, user: User) -> None:
    row = await db.get(MemberSetup, user.id)
    if row is None or row.invited_by is None:
        return
    from app.notifications.dispatch import notify_user

    await notify_user(
        user_id=row.invited_by,
        category="invite",
        title=f"{user.username} has joined",
        body="Say hi, or see how far they are in Settings, This Promptly, People.",
        url="/settings/server/people",
        actor_user_id=user.id,
    )


async def _sign_in(db: AsyncSession, user: User, request: Request, response: Response, *, detail: str) -> AuthResponse:
    """A session, exactly as signing in gives one: a second step first for
    someone who has one, or where this Promptly asks everyone for one."""
    from app.auth.router import _issue_mfa_challenge, _issue_mfa_enrollment, _issue_tokens_for
    from app.mfa import service as mfa_service
    from app.mfa import trusted as trusted_devices
    from app.mfa.service import MfaOutcome

    decision = await mfa_service.mfa_decision_for(db, user=user, trusted_token=trusted_devices.cookie_token(request))
    waiting = {MfaOutcome.CHALLENGE: "awaiting_mfa", MfaOutcome.ENROLLMENT_REQUIRED: "awaiting_enrollment"}.get(
        decision.outcome
    )
    if waiting is None:
        ip, _ = request_meta(request)
        user.last_login_at = core.now()
        user.last_login_ip = ip[:64] or None
    await record_event(
        db,
        request=request,
        event_type=EVENT_LOGIN_SUCCESS,
        user_id=user.id,
        identifier=user.username,
        detail=waiting or detail,
    )
    await db.commit()
    await db.refresh(user)
    if decision.outcome is MfaOutcome.CHALLENGE:
        to = decision.challenge_email_to
        # A code by email is sent from the next screen's "send again".
        return _issue_mfa_challenge(
            user, method=decision.challenge_method or "totp", email_hint=mfa_service.mask_email(to) if to else None
        )
    if decision.outcome is MfaOutcome.ENROLLMENT_REQUIRED:
        return _issue_mfa_enrollment(user)
    return _issue_tokens_for(user, response)


# ------------------------------------------------------------------ the steps


async def _mine(db: AsyncSession, user: User) -> MemberSetup:
    row = await setup.load(db, user)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "There's nothing to set up.")
    return row


@router.get("/setup")
async def my_setup(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any] | None:
    """``null`` for someone whose account was made another way."""
    row = await setup.load(db, user)
    return await setup.out(db, user, row) if row else None


class StepIn(BaseModel):
    key: str = Field(max_length=16)
    state: Literal["done", "skipped"]


@router.post("/setup")
async def set_step(
    body: StepIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)
) -> dict[str, Any]:
    row = await _mine(db, user)
    # Two devices at once: neither may write over the other's step.
    await db.refresh(row, with_for_update=True)
    if body.key in core.OFFER_ORDER and body.key not in row.steps or body.key == "calendar":
        # A page from before the setup was shorter: it's an offer now, or
        # nothing at all. They go on to the next either way.
        setup.answer(row, body.key, "done" if body.state == "done" else "later")
        await db.commit()
        await db.refresh(row)
        return await setup.out(db, user, row)
    if body.key not in row.steps:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That isn't one of the steps.")
    if row.steps[body.key] != "done":
        row.steps = {**row.steps, body.key: body.state}
        setup.settle(user, row)
    await db.commit()
    await db.refresh(row)
    await db.refresh(user)
    return await setup.out(db, user, row)


@router.post("/setup/finish")
async def finish(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    row = await _mine(db, user)
    setup.finish(user, row)
    await db.commit()
    await db.refresh(row)
    await db.refresh(user)
    return await setup.out(db, user, row)


class OfferIn(BaseModel):
    key: str = Field(max_length=16)
    said: Literal["done", "no", "later"]


@router.post("/setup/offer")
async def answer_offer(
    body: OfferIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)
) -> dict[str, Any]:
    row = await _mine(db, user)
    await db.refresh(row, with_for_update=True)
    if not setup.answer(row, body.key, body.said):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That isn't one of them.")
    await db.commit()
    await db.refresh(row)
    await db.refresh(user)
    return await setup.out(db, user, row)


# ------------------------------------------------------------------ on with the phone


def _digest(code: str) -> str:
    return hashlib.sha256(code.strip().encode("utf-8", "replace")).hexdigest()


class PhoneStart(BaseModel):
    origin: str = Field(min_length=8, max_length=300)


class PhoneCode(BaseModel):
    code: str = Field(max_length=400)


@router.post("/phone/start")
async def phone_start(
    body: PhoneStart,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """A code for the phone's camera, while they're still new."""
    from app.auth.pairing_router import _clean_origin
    from app.mfa.totp import qr_data_uri
    from app.redis_client import redis

    _no_store(response)
    row = await _mine(db, user)
    if not row.steps or row.created_at < core.now() - timedelta(days=PHONE_DAYS):
        raise HTTPException(status.HTTP_409_CONFLICT, "Sign in on your phone with your name and password.")
    origin = _clean_origin(body.origin, request)
    code = secrets.token_hex(16)
    await redis.set(
        _PHONE.format(_digest(code)),
        json.dumps({"user_id": str(user.id), "tv": user.token_version}),
        ex=PHONE_SECONDS,
    )
    return {"code": code, "qr": qr_data_uri(f"{origin}/join#phone.{code}"), "seconds": PHONE_SECONDS}


@router.post("/phone/status")
async def phone_status(body: PhoneCode, user: User = Depends(get_current_user)) -> dict[str, str]:
    from app.redis_client import redis

    digest = _digest(body.code)
    for key, answer in ((_PHONE_DONE, "used"), (_PHONE, "waiting")):
        raw = await redis.get(key.format(digest))
        if raw is not None and json.loads(raw).get("user_id") == str(user.id):
            return {"state": answer}
    return {"state": "expired"}


@router.post("/phone", response_model=AuthResponse)
async def phone(
    body: PhoneCode, request: Request, response: Response, db: AsyncSession = Depends(get_db)
) -> AuthResponse:
    from app.redis_client import redis

    _no_store(response)
    await core.enough_tries(request, "join_phone")
    digest = _digest(body.code)
    raw = await redis.getdel(_PHONE.format(digest))  # once only
    data = json.loads(raw) if raw else None
    user = await db.get(User, uuid.UUID(data["user_id"])) if data else None
    # Signed out everywhere, or a new password since: the code is dead too.
    if user is None or user.disabled or user.token_version != data["tv"]:
        await core.wrong_try(request, "join_phone")
        raise core.dead()
    await redis.set(_PHONE_DONE.format(digest), json.dumps({"user_id": str(user.id)}), ex=PHONE_SECONDS)
    return await _sign_in(db, user, request, response, detail="setup_code")


__all__ = ["router"]
