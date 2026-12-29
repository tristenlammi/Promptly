"""Asking a person's own phones for what their watch has by now, when they open Health.

A silent push, encrypted for the phone like every push and without a word in it. The phone
then reads what's new and sends it with its own password (``watch.py``). Only Promptly for
Android newer than ``KNOWS_WATCH`` is sent one: an older app, or a browser, would show an
empty notification. Nothing depends on it: a phone also reads by itself.
"""
from __future__ import annotations

import logging
import uuid

from app.background import spawn
from app.notifications import devices, dispatch

logger = logging.getLogger("promptly.health")

KNOWS_WATCH = (1, 22, 0)
EVERY_S = 600


def takes_watch(user_agent: str | None) -> bool:
    return devices.native_version(user_agent) > KNOWS_WATCH


async def ask(user_id: uuid.UUID) -> bool:
    """At most once in ten minutes, however often the page is opened."""
    from app.redis_client import redis

    try:
        if not await redis.set(f"promptly:health-ask:{user_id}", "1", ex=EVERY_S, nx=True):
            return False
    except Exception:  # noqa: BLE001 - the page works without it
        logger.debug("health: couldn't ask the phones", exc_info=True)
        return False
    spawn(_push(user_id), name=f"health-push-{user_id}")
    return True


async def _push(user_id: uuid.UUID) -> None:
    payload = dispatch.PushPayload(title="", body="", category="health", ttl=EVERY_S, urgency="normal", topic="health")
    try:
        async with dispatch._session_maker() as db:
            await dispatch.deliver(db, user_id, payload, only=lambda row: takes_watch(row.user_agent))
    except Exception:  # noqa: BLE001
        logger.warning("health: the phones weren't asked", exc_info=True)
