"""Asking a device you're still signed in on to let you back in.

The page without a session sends a name and gets a six-digit code to show. The
devices that name is signed in on are told what is asking, and answer no, or
yes by typing that code. After a yes the page may choose a new password, once.

What keeps it safe:

* **Nothing tells a stranger whether a name exists.** An unknown name, an
  account that's off and one nobody answers get the same reply, take the same
  steps here, and simply run out.
* **A yes is the code, typed over from the page that asks.** The device is
  never shown it, so nobody lets a stranger in by tapping yes without
  looking. Three wrong ones are a no.
* **Only that person's own sessions** see or answer it, and only a real
  session: an app password (a phone's backup, a widget) can't.
* It lasts five minutes, is answered once and used once, and dies when they
  sign out everywhere or get another password in between.
* A name can only make its devices buzz a few times an hour, silently, so it
  can't be used to pester someone until they tap yes.

It all lives in Redis and is gone when it expires.
"""
from __future__ import annotations

import json
import re
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.invites.core import token_hash

# How long the code is shown and may be answered.
ASK_SECONDS = 300
# How long they have to think of a password after a yes.
CHOOSE_SECONDS = 600
# Times an hour one name reaches its devices.
PER_HOUR = 5
# Wrong codes before it counts as a no.
TRIES = 3

_ASK = "promptly:back-in:ask:{}"
_SAID = "promptly:back-in:said:{}"
_USED = "promptly:back-in:used:{}"
_MINE = "promptly:back-in:mine:{}"
_COUNT = "promptly:back-in:count:{}"
_WRONG = "promptly:back-in:wrong:{}"

Said = Literal["yes", "no"]
Answered = Literal["ok", "wrong", "over"]


@dataclass(slots=True)
class Ask:
    id: str
    # None: nobody has that name. Everything else about it is the same.
    user_id: uuid.UUID | None
    token_version: int
    code: str
    poll_hash: str
    device: str
    address: str
    at: datetime

    def until(self) -> datetime:
        return self.at + timedelta(seconds=ASK_SECONDS)


def device_words(user_agent: str) -> str:
    """"Safari on an iPhone": enough to recognise, from what it says it is."""
    ua = user_agent or ""
    if "PromptlyAndroid" in ua:
        return "The Promptly app on an Android phone"
    where = next(
        (
            name
            for pattern, name in (
                (r"iPhone|iPod", "an iPhone"),
                (r"iPad", "an iPad"),
                (r"Android", "an Android phone" if "Mobile" in ua else "an Android tablet"),
                (r"Windows", "a Windows computer"),
                (r"CrOS", "a Chromebook"),
                (r"Macintosh|Mac OS X", "a Mac"),
                (r"Linux|X11", "a Linux computer"),
            )
            if re.search(pattern, ua)
        ),
        None,
    )
    what = next(
        (
            name
            for pattern, name in (
                (r"Edg(e|A|iOS)?/", "Edge"),
                (r"SamsungBrowser", "Samsung Internet"),
                (r"Firefox|FxiOS", "Firefox"),
                (r"Chrome|CriOS", "Chrome"),
                (r"Safari", "Safari"),
            )
            if re.search(pattern, ua)
        ),
        None,
    )
    if what and where:
        return f"{what} on {where}"
    return what or (where[0].upper() + where[1:] if where else "A browser")


def _public(ip: str) -> str:
    """The address, when it's one on the internet. A private one says nothing
    that's certain (behind a proxy everybody has one), so it isn't shown."""
    import ipaddress

    try:
        return ip if ipaddress.ip_address(ip).is_global else ""
    except ValueError:
        return ""


async def _named(db: AsyncSession, name: str) -> User | None:
    """Whoever signs in with that, whatever its capitals (as the sign-in page
    has it); two people whose names only differ in capitals: the exact one."""
    low = name.lower()
    rows = (
        await db.execute(select(User).where(or_(func.lower(User.username) == low, func.lower(User.email) == low)).limit(5))
    ).scalars().all()
    exact = [u for u in rows if name == u.username]
    found = exact or rows
    return found[0] if len(found) == 1 and not found[0].disabled else None


async def start(db: AsyncSession, name: str, *, user_agent: str, ip: str) -> tuple[Ask, str, bool]:
    """A new request. Returns it, the secret its page polls with, and whether
    there's somebody to tell."""
    from app.redis_client import redis

    typed = name.strip().lower()
    user = await _named(db, name.strip())
    poll = secrets.token_urlsafe(32)
    ask = Ask(
        id=secrets.token_hex(16),
        user_id=user.id if user else None,
        token_version=user.token_version if user else 0,
        code=f"{secrets.randbelow(1_000_000):06d}",
        poll_hash=token_hash(poll),
        device=device_words(user_agent),
        address=_public(ip),
        at=datetime.now(timezone.utc),
    )
    # The same calls for a name nobody has, so the time it takes says nothing.
    who = str(user.id) if user else f"none:{token_hash(typed)}"
    count = int(await redis.incr(_COUNT.format(who)))
    if count == 1:
        await redis.expire(_COUNT.format(who), 3600)
    heard = count <= PER_HOUR
    await redis.set(
        _ASK.format(ask.id),
        json.dumps(
            {
                "user_id": str(ask.user_id) if ask.user_id and heard else None,
                "tv": ask.token_version,
                "code": ask.code,
                "poll": ask.poll_hash,
                "device": ask.device,
                "address": ask.address,
                "at": ask.at.isoformat(),
            }
        ),
        ex=ASK_SECONDS,
    )
    await redis.sadd(_MINE.format(who), ask.id)
    await redis.expire(_MINE.format(who), ASK_SECONDS)
    return ask, poll, user is not None and heard


async def _load(ask_id: str) -> Ask | None:
    from app.redis_client import redis

    if not re.fullmatch(r"[0-9a-f]{32}", ask_id or ""):
        return None
    raw = await redis.get(_ASK.format(ask_id))
    if raw is None:
        return None
    d = json.loads(raw)
    return Ask(
        id=ask_id,
        user_id=uuid.UUID(d["user_id"]) if d["user_id"] else None,
        token_version=d["tv"],
        code=d["code"],
        poll_hash=d["poll"],
        device=d["device"],
        address=d["address"],
        at=datetime.fromisoformat(d["at"]),
    )


async def _said(ask_id: str) -> str | None:
    from app.redis_client import redis

    return await redis.get(_SAID.format(ask_id))


# ------------------------------------------------------- on a signed-in device


async def waiting(user: User) -> list[Ask]:
    """What's asking right now, the newest first."""
    from app.redis_client import redis

    ids = await redis.smembers(_MINE.format(user.id))
    out = []
    for one_id in ids:
        one = await mine(user, one_id)
        if one is not None:
            out.append(one)
    return sorted(out, key=lambda a: a.at, reverse=True)


async def mine(user: User, ask_id: str) -> Ask | None:
    """That request, if it's for this person and still has no answer."""
    ask = await _load(ask_id)
    if ask is None or ask.user_id != user.id or ask.token_version != user.token_version:
        return None
    return ask if await _said(ask.id) is None else None


async def answer(user: User, ask_id: str, code: str, yes: bool) -> Answered:
    """One answer: a no, or a yes with the code that's on the other screen."""
    from app.redis_client import redis

    ask = await mine(user, ask_id)
    if ask is None:
        return "over"
    if yes:
        # Counted before it's compared, so many at once get no more tries.
        tries = int(await redis.incr(_WRONG.format(ask.id)))
        await redis.expire(_WRONG.format(ask.id), CHOOSE_SECONDS)
        right = tries <= TRIES and secrets.compare_digest(ask.code.encode(), re.sub(r"\s", "", code).encode())
        if not right:
            if tries < TRIES:
                return "wrong"
            await redis.set(_SAID.format(ask.id), "no", ex=CHOOSE_SECONDS, nx=True)
            return "over"
    if not await redis.set(_SAID.format(ask.id), "yes" if yes else "no", ex=CHOOSE_SECONDS, nx=True):
        return "over"
    if yes:
        await redis.expire(_ASK.format(ask.id), CHOOSE_SECONDS)
    return "ok"


# ------------------------------------------------------- on the page that asks


async def _by_page(ask_id: str, poll: str) -> Ask | None:
    ask = await _load(ask_id)
    if ask is None or not secrets.compare_digest(ask.poll_hash, token_hash(poll)):
        return None
    return ask


async def state(ask_id: str, poll: str) -> str:
    """``waiting``, ``yes``, ``no`` or ``over``."""
    ask = await _by_page(ask_id, poll)
    if ask is None:
        return "over"
    return await _said(ask.id) or "waiting"


async def let_in(db: AsyncSession, ask_id: str, poll: str) -> User | None:
    """Whoever said yes, if this page may still choose their password."""
    ask = await _by_page(ask_id, poll)
    if ask is None or ask.user_id is None or await _said(ask.id) != "yes":
        return None
    user = await db.get(User, ask.user_id, with_for_update=True, populate_existing=True)
    if user is None or user.disabled or user.token_version != ask.token_version:
        return None
    return user


async def use_up(ask_id: str) -> bool:
    """True for the first to get here, and only them."""
    from app.redis_client import redis

    first = await redis.set(_USED.format(ask_id), "1", ex=CHOOSE_SECONDS, nx=True)
    if first:
        await redis.delete(_ASK.format(ask_id))
    return bool(first)


def out(ask: Ask) -> dict[str, Any]:
    """For the device that's asked. Not the code: that's for them to type."""
    return {
        "id": ask.id,
        "device": ask.device,
        "address": ask.address,
        "asked_at": ask.at,
        "until": ask.until(),
    }


__all__ = ["ASK_SECONDS", "Ask", "answer", "device_words", "let_in", "mine", "out", "start", "state", "use_up", "waiting"]
