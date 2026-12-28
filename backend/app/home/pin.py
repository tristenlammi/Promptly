"""The home's PIN: asked for before anything is unlocked or opened.

Off until whoever looks after the home sets one. While it's on, the server
asks for it for every unlock and for opening a garage door, a gate or an
entrance door (``relay.needs_confirm``), however it is asked for:

* **the page, a widget, a scene that opens something**: the PIN goes with
  the request (``router.act``);
* **an automation** (a time, a device, the run button): only what it was
  allowed when someone typed the PIN to save it (``tasks.home_opens``,
  ``automations.openings``). Turning the PIN off, or connecting another
  Home Assistant, takes every such permission away (:func:`take_back`);
* **the assistant and voice**: never, PIN or not. The one exception is an
  automation somebody switched on for it, apart from saving it and with the
  PIN typed again (``tasks.home_voice``, ``automations.by_voice``). That
  falls back to off when the automation changes or the PIN is turned off,
  and never counts on a locked phone;
* **undo**: never opens or unlocks (``undo.py``).

Locking and closing never ask. (A door that's wired as a plain switch asks
both ways: either can open it. ``relay.needs_confirm``.)

The PIN is kept as a slow hash, is never logged and never sent back. Wrong
tries are counted per person and home, in the database: five, then a wait
that grows to an hour. A right one clears the count.
"""
from __future__ import annotations

import re
import uuid
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, func, or_, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

from .models import HomePin, HomePinTry

SHAPE = re.compile(r"\A[0-9]{4,8}\Z")
FREE_TRIES = 5
WAITS_S = (60, 5 * 60, 15 * 60, 60 * 60)

NEEDED = "This home asks for its PIN to unlock or open. Type it to carry on."
RULES = "A PIN is 4 to 8 numbers."


class Wrong(Exception):
    """Not the PIN. The words are for the person."""


class Wait(Exception):
    """Too many wrong ones. The words are for the person."""


def _wait_words(until: datetime) -> str:
    left = max(1, round((until - datetime.now(timezone.utc)).total_seconds() / 60))
    return f"Too many wrong tries. Try again in {left} minute{'' if left == 1 else 's'}."


async def is_set(db: AsyncSession, home_id: uuid.UUID) -> bool:
    return await db.get(HomePin, home_id) is not None


async def _counted(db: AsyncSession, home_id: uuid.UUID, user_id: uuid.UUID, right: Callable[[], Awaitable[bool]], wrong: str) -> None:
    """Try something secret, with the tries counted. The try is counted
    before it is checked, in one statement, so a hundred at once are a
    hundred tries. Commits."""
    now = datetime.now(timezone.utc)
    put = insert(HomePinTry).values(home_id=home_id, user_id=user_id, wrong=1)
    n = (
        await db.execute(
            put.on_conflict_do_update(
                index_elements=[HomePinTry.home_id, HomePinTry.user_id],
                set_={"wrong": HomePinTry.wrong + 1},
                where=or_(HomePinTry.wait_until.is_(None), HomePinTry.wait_until <= now),
            ).returning(HomePinTry.wrong)
        )
    ).scalar_one_or_none()
    until = None
    if n is not None and n >= FREE_TRIES:
        until = now + timedelta(seconds=WAITS_S[min(n - FREE_TRIES, len(WAITS_S) - 1)])
        await db.execute(update(HomePinTry).where(HomePinTry.home_id == home_id, HomePinTry.user_id == user_id).values(wait_until=until))
    await db.commit()
    if n is None:
        row = await db.get(HomePinTry, (home_id, user_id), populate_existing=True)
        raise Wait(_wait_words(row.wait_until if row is not None and row.wait_until else now))
    if await right():
        await db.execute(delete(HomePinTry).where(HomePinTry.home_id == home_id, HomePinTry.user_id == user_id))
        await db.commit()
        return
    if until is not None:
        raise Wait(_wait_words(until))
    left = FREE_TRIES - n
    raise Wrong(f"{wrong} {left} {'try' if left == 1 else 'tries'} left.")


async def check(db: AsyncSession, home_id: uuid.UUID, user_id: uuid.UUID, typed: str) -> None:
    """:class:`Wrong` or :class:`Wait` unless ``typed`` is the home's PIN.
    Commits (the count of tries), so do it before changing anything."""
    from app.auth.utils import averify_password

    row = await db.get(HomePin, home_id)
    if row is None:
        return
    kept = row.pin_hash
    # A string that can't be a PIN is a slip, not a guess.
    if not SHAPE.match(typed):
        raise Wrong(RULES)
    await _counted(db, home_id, user_id, lambda: averify_password(typed, kept), "That isn't the PIN.")


async def save(db: AsyncSession, home_id: uuid.UUID, typed: str) -> None:
    """Set or change it. Commits nothing."""
    from app.auth.utils import ahash_password

    hashed = await ahash_password(typed)
    put = insert(HomePin).values(home_id=home_id, pin_hash=hashed)
    await db.execute(put.on_conflict_do_update(index_elements=[HomePin.home_id], set_={"pin_hash": hashed, "updated_at": func.now()}))


async def turn_off(db: AsyncSession, home_id: uuid.UUID) -> None:
    """No PIN any more, and nothing it allowed: an automation that opens
    something has to be allowed again. Commits nothing."""
    await db.execute(delete(HomePin).where(HomePin.home_id == home_id))
    await db.execute(delete(HomePinTry).where(HomePinTry.home_id == home_id))
    await take_back(db, home_id)


async def take_back(db: AsyncSession, home_id: uuid.UUID) -> None:
    """Every automation of this home that was allowed to unlock or open
    something has to be allowed again. Commits nothing."""
    from app.tasks.models import Task

    await db.execute(update(Task).where(Task.home_id == home_id).values(home_opens=None, home_voice=None))


# ------------------------------------------------------------------ forgotten


async def way_back(db: AsyncSession, user: User) -> str | None:
    """What this person can prove themselves with when the PIN is forgotten:
    their sign-in ``code`` (two-step sign-in), their ``password``, or None
    (an account that only signs in through another service)."""
    from app.mfa import service as mfa

    secret = await mfa.get_secret(db, user_id=user.id)
    if secret is not None and secret.enrolled_at is not None and secret.totp_secret_encrypted:
        return "code"
    if user.password_hash and user.password_hash != "!":
        return "password"
    return None


async def prove(db: AsyncSession, home_id: uuid.UUID, user: User, typed: str) -> None:
    """The same person as signed in, by :func:`way_back`. Counted with the
    PIN's own tries. Commits."""
    from app.auth.utils import averify_password, decrypt_secret
    from app.mfa import service as mfa
    from app.mfa import totp

    how, user_id, kept = await way_back(db, user), user.id, user.password_hash
    if how is None:
        raise Wrong("Your account has no password here, so it can't be used instead of the PIN.")
    secret = (await mfa.get_secret(db, user_id=user_id)) if how == "code" else None
    sealed = secret.totp_secret_encrypted if secret is not None else None

    async def right() -> bool:
        if how == "password":
            return await averify_password(typed, kept)
        try:
            plain = decrypt_secret(sealed or "")
        except ValueError:
            return False
        code = typed.replace(" ", "")
        return bool(plain and totp.verify_code(plain, code) and await totp.consume_totp(user_id, code))

    await _counted(db, home_id, user_id, right, "That isn't right.")
