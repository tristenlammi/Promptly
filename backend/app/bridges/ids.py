"""The names things go by between a bridge and us."""
from __future__ import annotations

import hashlib
import secrets
import uuid

from .setup import DOMAIN


def user_handle(user_id: uuid.UUID) -> str:
    return f"@u_{user_id.hex}:{DOMAIN}"


def user_of(handle: str) -> uuid.UUID | None:
    name = handle.removeprefix("@").partition(":")[0]
    if not name.startswith("u_"):
        return None
    try:
        return uuid.UUID(hex=name[2:])
    except ValueError:
        return None


def room_handle(room_id: uuid.UUID) -> str:
    return f"!{room_id.hex}:{DOMAIN}"


def room_of(handle: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(hex=handle.removeprefix("!").partition(":")[0])
    except ValueError:
        return None


def new_event() -> str:
    return "$" + secrets.token_urlsafe(32)


def event_of(*parts: str) -> str:
    """The same call again (the bridge didn't hear our answer) is the same
    event."""
    return "$" + hashlib.sha256("\0".join(parts).encode()).hexdigest()


def digest(*parts: object) -> str:
    return hashlib.sha256("\0".join(str(p) for p in parts).encode()).hexdigest()
