"""The bell: the one list of what's new (``GET /api/bell``).

It has two kinds of lines:

* **kept** (``notifications`` rows, written by ``dispatch.notify_user``): a
  reminder, an invitation, an agent that needs you. Each knows what it's
  about (``thing``) and its buttons.
* **live** (:mod:`app.bell.live`): what waits in Rooms, Calls, Porch and Mail,
  pages on their way to another device, and what the day asks for (a dose, a
  bill, when to leave). Read from the app itself every time, so nothing is
  copied, it can't show what the person can't see any more, and it's gone as
  soon as it's dealt with there. No AI has a part in any of it.

A kept line leaves the same way: :mod:`app.bell.settle` asks its app whether
the task is done, the invitation answered, the event over.

The board's "Needs you" shows the lines of this same list that have a
``rank``. Whatever changes here is told to the person's open pages as
``{"type": "bell"}`` on their live stream (:func:`changed`), so reading it on
one device reads it on all.
"""
from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import Iterable
from datetime import datetime, timezone

logger = logging.getLogger("promptly.bell")


async def changed(user_ids: Iterable[uuid.UUID]) -> None:
    """Their open pages look again. Best-effort."""
    from app.rooms.core import publish

    await publish(user_ids, {"type": "bell"})


def soon(user_id: uuid.UUID) -> None:
    """The same in a moment, once the change that's being saved is saved."""
    from app.background import spawn

    from .live import forget_day

    async def tell() -> None:
        await asyncio.sleep(1)
        await forget_day(user_id)
        await changed([user_id])

    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return
    spawn(tell(), name=f"bell-{user_id}")


async def dealt(user_id: uuid.UUID, thing: str) -> None:
    """Whatever the list has about ``thing`` was dealt with elsewhere."""
    from sqlalchemy import update

    from app.database import SessionLocal
    from app.notifications.models import Notification

    try:
        async with SessionLocal() as db:
            r = await db.execute(
                update(Notification)
                .where(Notification.user_id == user_id, Notification.thing == thing, Notification.dealt_at.is_(None))
                .values(dealt_at=datetime.now(timezone.utc))
            )
            await db.commit()
        if r.rowcount:
            from .service import take_down

            await take_down(user_id, [thing])
            await changed([user_id])
    except Exception:  # noqa: BLE001 — it goes when it's opened, then
        logger.warning("a line of the bell could not be settled", exc_info=True)


__all__ = ["changed", "dealt", "soon"]
