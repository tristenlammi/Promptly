"""What Rooms does by itself every other minute (``app/tasks/worker.py``)."""
from __future__ import annotations

from app.database import SessionLocal

from . import bridges, groups, live, service


async def run() -> int:
    """Shared locations whose time is up first; then what's left behind:
    deleted messages once Undo has run out, files attached to a message nobody
    sent, groups and topics deleted a day ago."""
    async with SessionLocal() as db:
        n = await live.finish(db)
        n += await service.purge_deleted(db)
        n += await service.purge_unsent(db)
        n += await bridges.tidy(db)
        return n + await groups.purge_gone(db)
