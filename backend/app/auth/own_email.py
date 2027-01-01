"""Your own email address: add it, change it, take it away.

    GET    /api/auth/me/email        what it is, whether this server can send
                                     mail, and one that's waiting for a yes
    PUT    /api/auth/me/email        a new one (with your password)
    DELETE /api/auth/me/email        none at all (with your password)
    POST   /api/auth/confirm-email   the link in the email, signed in or not

It's how you get back in by email when you've forgotten your password, so it
always takes the password, and when the server can send mail nothing changes
until the link sent to the new address is opened. The link is
``<address>/confirm-email#<secret>``: after the ``#`` it reaches no log, and
only its hash is kept (Redis, a day, one at a time).

An address somebody else here already uses isn't said out loud: that address
gets a mail saying so, and the page reads the same. Without mail there is
nothing to confirm with, so it's saved at once; then an address in use is
refused, and so is any change where this server signs people in by their email
address (single sign-on), because nobody would have proved it's theirs.

Codes for two-step verification that go by email keep going where they went.
"""
from __future__ import annotations

import json
import logging
import uuid

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.audit import EVENT_EMAIL_CHANGED, record_event
from app.auth.deps import get_current_user
from app.auth.email_address import EmailAddress, is_real_email, no_email, shown_email
from app.auth.models import User
from app.auth.utils import averify_password
from app.database import get_db

logger = logging.getLogger("promptly.auth")
router = APIRouter()

CONFIRM_SECONDS = 24 * 3600
_TOKEN = "promptly:own-email:{}"
_WAITING = "promptly:own-email-for:{}"
TAKEN = "Somebody here already uses that address."


class EmailState(BaseModel):
    email: str
    #: A link can be mailed from this server.
    mail: bool
    #: The address a link was sent to and that hasn't been confirmed yet.
    waiting: str | None = None


class EmailIn(BaseModel):
    email: EmailAddress
    password: str = Field(min_length=1, max_length=128)


class PasswordIn(BaseModel):
    password: str = Field(min_length=1, max_length=128)


class TokenIn(BaseModel):
    token: str = Field(max_length=400)


async def _mail_origin(db: AsyncSession, request: Request) -> str | None:
    """Where a link would point, or None when none can be sent."""
    from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings
    from app.public_origin import link_origin

    cfg = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
    return await link_origin(db, request) if cfg is not None and cfg.smtp_configured else None


async def _taken(db: AsyncSession, email: str, user: User) -> bool:
    return bool(await db.scalar(select(func.count(User.id)).where(func.lower(User.email) == email, User.id != user.id)))


async def _check_password(request: Request, user: User, password: str) -> None:
    from app.invites.core import enough_tries, wrong_try

    await enough_tries(request, "own_email")
    if not await averify_password(password, user.password_hash):
        await wrong_try(request, "own_email")
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That isn't your password.")


async def _forget(user_id: uuid.UUID) -> None:
    from app.redis_client import redis

    old = await redis.getdel(_WAITING.format(user_id))
    if old:
        await redis.delete(_TOKEN.format(json.loads(old)["hash"]))


async def _waiting(user: User) -> str | None:
    from app.redis_client import redis

    raw = await redis.get(_WAITING.format(user.id))
    return json.loads(raw)["email"] if raw else None


async def _save(db: AsyncSession, request: Request, user: User, email: str) -> None:
    """``email`` is theirs from now on ("" for none). Commits, and tells them."""
    from app.mfa.models import METHOD_EMAIL
    from app.mfa.service import get_secret

    old = user.email
    secret = await get_secret(db, user_id=user.id)
    if secret is not None and secret.method == METHOD_EMAIL and not secret.email_address:
        secret.email_address = old
    user.email = email or no_email(user.username)
    await record_event(
        db, request=request, event_type=EVENT_EMAIL_CHANGED, user_id=user.id, identifier=user.username, detail="own"
    )
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, TAKEN) from e
    await db.refresh(user)
    if is_real_email(old) and old.lower() != user.email.lower():
        await _mail(
            db,
            old,
            "Promptly: your email address was changed",
            f"Hi {user.username},\n\nYour Promptly account no longer uses this address. Links to choose a new "
            "password won't come here any more.\n\nIf you didn't do this, tell whoever looks after your Promptly now.",
        )


async def _mail(db: AsyncSession, to: str, subject: str, text: str) -> bool:
    from app.mfa.smtp import send_message

    try:
        await send_message(db, to=to, subject=subject, text_body=text)
        return True
    except Exception:  # noqa: BLE001 - never who it was for
        logger.info("own email: a message was not sent")
        return False


@router.get("/me/email", response_model=EmailState)
async def my_email(
    request: Request, response: Response, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)
) -> EmailState:
    response.headers["Cache-Control"] = "no-store"
    return EmailState(
        email=shown_email(user.email), mail=await _mail_origin(db, request) is not None, waiting=await _waiting(user)
    )


@router.put("/me/email", response_model=EmailState)
async def set_my_email(
    body: EmailIn, request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)
) -> EmailState:
    from app.auth.oidc import load_oidc_config
    from app.invites.core import new_token, token_hash
    from app.redis_client import redis

    await _check_password(request, user, body.password)
    email = body.email
    if not is_real_email(email):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Enter an email address like name@example.com.")
    origin = await _mail_origin(db, request)
    if email == (user.email or "").lower():
        await _forget(user.id)
        return EmailState(email=shown_email(user.email), mail=origin is not None)
    taken = await _taken(db, email, user)
    if origin is None:
        if await load_oidc_config(db) is not None:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "People sign in here with their email address, so only whoever looks after this Promptly can change it.",
            )
        if taken:
            raise HTTPException(status.HTTP_409_CONFLICT, TAKEN)
        await _save(db, request, user, email)
        return EmailState(email=shown_email(user.email), mail=False)

    await _forget(user.id)
    if taken:
        sent = await _mail(
            db,
            email,
            "Promptly: this address is already in use",
            "Hi,\n\nSomeone tried to add this address to their Promptly account. An account here already uses it, "
            "so nothing was changed. You don't have to do anything.",
        )
        held = {"email": email, "hash": "-"}
    else:
        token = new_token()
        digest = token_hash(token)
        sent = await _mail(
            db,
            email,
            "Promptly: confirm your email address",
            f"Hi {user.username},\n\nOpen this link within a day to use this address for your Promptly account:\n\n"
            f"{origin}/confirm-email#{token}\n\nWith it you can get back in if you forget your password. "
            "If you didn't ask for this, you can ignore this email.",
        )
        held = {"email": email, "hash": digest}
        if sent:
            await redis.set(
                _TOKEN.format(digest),
                json.dumps({"user_id": str(user.id), "email": email, "tv": user.token_version}),
                ex=CONFIRM_SECONDS,
            )
    if not sent:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "The email couldn't be sent. Is the address right? Try again in a moment.")
    await redis.set(_WAITING.format(user.id), json.dumps(held), ex=CONFIRM_SECONDS)
    return EmailState(email=shown_email(user.email), mail=True, waiting=email)


@router.delete("/me/email", response_model=EmailState)
async def remove_my_email(
    body: PasswordIn, request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)
) -> EmailState:
    await _check_password(request, user, body.password)
    await _forget(user.id)
    if is_real_email(user.email):
        await _save(db, request, user, "")
    return EmailState(email="", mail=await _mail_origin(db, request) is not None)


@router.post("/confirm-email")
async def confirm_email(
    body: TokenIn, request: Request, response: Response, db: AsyncSession = Depends(get_db)
) -> dict[str, str]:
    """Whoever opens the link has the mailbox: that's all it has to show."""
    from app.invites.core import dead, enough_tries, token_hash, wrong_try
    from app.redis_client import redis

    response.headers["Cache-Control"] = "no-store"
    await enough_tries(request, "confirm_email")
    raw = await redis.getdel(_TOKEN.format(token_hash(body.token)))
    data = json.loads(raw) if raw else None
    user = await db.get(User, uuid.UUID(data["user_id"])) if data else None
    # Another password or signed out everywhere since: whoever asked may not
    # be the one who's in charge of it now.
    if user is None or user.disabled or user.token_version != data["tv"] or await _taken(db, data["email"], user):
        await wrong_try(request, "confirm_email")
        raise dead()
    await _save(db, request, user, data["email"])
    await redis.delete(_WAITING.format(user.id))
    return {"email": data["email"]}


__all__ = ["router"]
