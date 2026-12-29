"""Telling a person's other devices that their clock changed: "ask again", and nothing else.

* **A page that's open** listens to ``GET /api/clock/events``.
* **A phone** gets a silent push, encrypted for it like every push, without a word of what
  changed. It then asks with its own password. Only Promptly for Android newer than
  ``KNOWS_CLOCK`` is sent one: an older app, or a browser, would show an empty notification.
  A phone whose notifications are switched off hears when the Clock is next opened.

This is why a timer stopped on the laptop stops ringing on the phone. Nothing depends on it:
a phone rings by itself.
"""
from __future__ import annotations

import asyncio
import json
import logging
import uuid
from collections.abc import AsyncGenerator, Iterable

from fastapi import Request

from app.background import spawn
from app.notifications import devices, dispatch

logger = logging.getLogger("promptly.clock")

KNOWS_CLOCK = (1, 22, 0)
_EVENT = json.dumps({"type": "clock"})


def channel(user_id: uuid.UUID | str) -> str:
    return f"clock:u:{user_id}"


def takes_clock(user_agent: str | None) -> bool:
    return devices.native_version(user_agent) > KNOWS_CLOCK


async def changed(user_ids: Iterable[uuid.UUID], *, but: str = "") -> None:
    """After the change is committed. ``but``: the phone it came from."""
    from app.redis_client import redis

    for uid in set(user_ids):
        try:
            await redis.publish(channel(uid), _EVENT)
        except Exception:  # noqa: BLE001 - it's there when they next look
            logger.debug("clock publish failed", exc_info=True)
        spawn(_push(uid, but), name=f"clock-push-{uid}")


async def _push(user_id: uuid.UUID, but: str) -> None:
    payload = dispatch.PushPayload(title="", body="", category="clock", ttl=24 * 3600, urgency="high", topic="clock")
    try:
        async with dispatch._session_maker() as db:
            await dispatch.deliver(
                db, user_id, payload,
                only=lambda row: takes_clock(row.user_agent) and (not but or devices.native_install(row.user_agent) != but),
            )
    except Exception:  # noqa: BLE001
        logger.warning("clock: the phones weren't told", exc_info=True)


async def stream(user_id: uuid.UUID, request: Request) -> AsyncGenerator[str, None]:
    from app.redis_client import redis

    pubsub = redis.pubsub()
    try:
        await pubsub.subscribe(channel(user_id))
        yield ": connected\n\n"
        while not await request.is_disconnected():
            message = await pubsub.get_message(ignore_subscribe_messages=True, timeout=20.0)
            yield ": ping\n\n" if message is None else f"data: {_EVENT}\n\n"
    except asyncio.CancelledError:
        return
    finally:
        try:
            await pubsub.unsubscribe()
            await pubsub.aclose()
        except Exception:  # noqa: BLE001
            pass
