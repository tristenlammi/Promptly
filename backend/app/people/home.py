"""Who is at home: everybody with an account here but guests, and nobody whose
account is off.

For everything a household shares (House in Contacts, and whatever comes
next). Somebody invited as a guest starts outside it; an admin changes that per
person in Admin → Users ("Lives here"). The person can't themself: it's a
column of its own (``users.lives_here``), not one of their settings.

Always asked of the database, so a switch turned off holds from the next
request on, also for work that has had the person loaded for a while.
"""
from __future__ import annotations

import uuid

from fastapi import Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db

_HOME = (User.lives_here.is_(True), User.disabled.is_(False))


async def at_home(db: AsyncSession, user: User) -> bool:
    """Does this person live here?"""
    return await db.scalar(select(User.id).where(User.id == user.id, *_HOME)) is not None


async def home_ids(db: AsyncSession) -> set[uuid.UUID]:
    """Everybody who lives here."""
    return set((await db.execute(select(User.id).where(*_HOME))).scalars())


async def require_home(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> User:
    """For routes only people at home may use."""
    if not await at_home(db, user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="This is for the people who live here.")
    return user


__all__ = ["at_home", "home_ids", "require_home"]
