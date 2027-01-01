"""What every way back in ends with: a new password, and being told."""
from __future__ import annotations

import logging

from fastapi import HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.audit import EVENT_PASSWORD_CHANGE, record_event
from app.auth.models import User
from app.auth.password_policy import validate_password_strength

logger = logging.getLogger("promptly.back_in")

ACTIVITY_URL = "/settings/safe/activity"


def strong_enough(password: str) -> None:
    """422 with the reason. Before a link or a yes is used up by it."""
    try:
        validate_password_strength(password)
    except ValueError as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(e)) from e


async def choose_password(db: AsyncSession, request: Request, user: User, password_hash: str, *, how: str) -> None:
    """Their new password. Every session they had is signed out, and whatever
    was locked after wrong tries is open again. The caller commits."""
    from app.auth import lockout

    user.password_hash = password_hash
    user.must_change_password = False
    user.token_version = (user.token_version or 0) + 1
    user.failed_login_attempts = 0
    user.locked_at = None
    await lockout.clear(user.id)
    await record_event(
        db, request=request, event_type=EVENT_PASSWORD_CHANGE, user_id=user.id, identifier=user.username, detail=how
    )


async def tell_changed(db: AsyncSession, user: User) -> None:
    """To every device and, if they gave one, their email address: for when it
    wasn't them. Never raises."""
    from app.auth.email_address import is_real_email
    from app.mfa.smtp import send_message
    from app.notifications.dispatch import notify_user

    try:
        await notify_user(
            user_id=user.id,
            category="system_alert",
            title="Your password was changed",
            body="You're signed out everywhere else. Wasn't it you? Tell whoever looks after this Promptly now.",
            url=ACTIVITY_URL,
            tag="promptly-account-password",
            must=True,
        )
    except Exception:  # noqa: BLE001
        logger.exception("password change: notification not sent")
    if not is_real_email(user.email):
        return
    try:
        await send_message(
            db,
            to=user.email,
            subject="Promptly: your password was changed",
            text_body=(
                f"Hi {user.username},\n\nYour Promptly password was just changed, with a yes from a device you were "
                "signed in on. You're signed out everywhere else.\n\nIf that wasn't you, tell whoever looks after "
                "your Promptly now."
            ),
        )
    except Exception:  # noqa: BLE001 - email is optional
        logger.info("password change: email not sent")


__all__ = ["ACTIVITY_URL", "choose_password", "strong_enough", "tell_changed"]
