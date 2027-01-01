"""The link an admin makes: ``<address>/join#back.<secret>``.

Like an invite's (``invites/core.py``) the secret is after the ``#``, so it
reaches no server log, and only its hash is stored. What makes it stop working
(used, replaced, a day old, another password since, the account turned off, the
admin gone or no longer an admin) is one condition, :func:`_open`, and an
outsider gets one answer for all of it.

It allows exactly what a temporary password allows: whoever opens it can choose
the password and sign in, after the second step if they have one. So it's
never silent: the person is told when it's made and again when it's used.
"""
from __future__ import annotations

import hashlib
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import and_, exists, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.auth.models import User
from app.invites.core import new_token, now, token_hash

from .models import BackInLink

HOURS = 24
EXPIRES = timedelta(hours=HOURS)


def mark_of(user: User) -> str:
    return hashlib.sha256(user.password_hash.encode()).hexdigest()


async def make(db: AsyncSession, user: User, by: User) -> tuple[str, datetime]:
    """A new one, in place of any they had. Returns the secret, this once."""
    token = new_token()
    row = {
        "token_hash": token_hash(token),
        "made_for": mark_of(user),
        "created_by": by.id,
        "created_at": now(),
        "expires_at": now() + EXPIRES,
        "used_at": None,
    }
    await db.execute(
        insert(BackInLink)
        .values(user_id=user.id, **row)
        .on_conflict_do_update(index_elements=["user_id"], set_=row)
    )
    return token, row["expires_at"]


def _open(at: datetime) -> Any:
    maker, owner = aliased(User), aliased(User)
    return and_(
        BackInLink.used_at.is_(None),
        BackInLink.expires_at > at,
        exists().where(maker.id == BackInLink.created_by, maker.role == "admin", maker.disabled.is_(False)),
        exists().where(
            owner.id == BackInLink.user_id,
            owner.disabled.is_(False),
            func.encode(func.sha256(func.convert_to(owner.password_hash, "UTF8")), "hex") == BackInLink.made_for,
        ),
    )


async def find(db: AsyncSession, token: str) -> User | None:
    """Whose it is, without using it up."""
    return (
        await db.execute(
            select(User)
            .join(BackInLink, BackInLink.user_id == User.id)
            .where(BackInLink.token_hash == token_hash(token), _open(now()))
        )
    ).scalar_one_or_none()


async def claim(db: AsyncSession, token: str) -> tuple[User, BackInLink] | None:
    """Use it, once, in the caller's transaction."""
    at = now()
    row = (
        await db.execute(
            update(BackInLink)
            .where(BackInLink.token_hash == token_hash(token), _open(at))
            .values(used_at=at)
            .returning(BackInLink)
            .execution_options(synchronize_session=False)
        )
    ).scalar_one_or_none()
    if row is None:
        return None
    user = await db.get(User, row.user_id, with_for_update=True, populate_existing=True)
    return (user, row) if user is not None else None


__all__ = ["HOURS", "claim", "find", "make", "mark_of"]
