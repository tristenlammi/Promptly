"""Who may use Projects. One place, read by every route and by pairing.

Today: the server-wide switch (``app_settings.projects_enabled``, off by
default) AND an admin account. The day it becomes a per-account switch, only
:func:`may_use` changes.

Everyone else gets a 404 that says nothing about whether the feature, a
project or a computer exists.
"""
from __future__ import annotations

from fastapi import Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db

NOT_FOUND = "Not found"


async def enabled(db: AsyncSession) -> bool:
    from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings

    row = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
    return bool(row is not None and getattr(row, "projects_enabled", False))


def may_use(user: User | None, on: bool) -> bool:
    """The whole rule. ``on`` is the server-wide switch."""
    return bool(on and user is not None and user.role == "admin" and not getattr(user, "disabled", False))


async def allowed(db: AsyncSession, user: User | None) -> bool:
    return may_use(user, await enabled(db))


async def require_projects_user(
    user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> User:
    """The one dependency on every Projects route a person calls."""
    if not await allowed(db, user):
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    return user


async def require_on(db: AsyncSession = Depends(get_db)) -> None:
    """For the two calls a computer makes before it has anything (asking to
    be paired, collecting its credential): no person is signed in there, so
    only the switch can be checked. Who approved it is checked with
    :func:`may_use` when it is approved and again when the credential is made."""
    if not await enabled(db):
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
