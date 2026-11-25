"""What a Projects page is told while it is open: a computer came online or
went away, and what a runner reports about one of its owner's projects.

In this process's memory (one uvicorn worker, see CLAUDE.md), one set of
listeners per person. An event is only ever put on its owner's list, so a
page can't hear about someone else's computer or project.
"""
from __future__ import annotations

import asyncio
import uuid
from typing import Any

MAX_QUEUED = 200

_listeners: dict[uuid.UUID, set[asyncio.Queue]] = {}


def reset() -> None:
    """Tests."""
    _listeners.clear()


def subscribe(user_id: uuid.UUID) -> asyncio.Queue:
    q: asyncio.Queue = asyncio.Queue(maxsize=MAX_QUEUED)
    _listeners.setdefault(user_id, set()).add(q)
    return q


def unsubscribe(user_id: uuid.UUID, q: asyncio.Queue) -> None:
    mine = _listeners.get(user_id)
    if mine is None:
        return
    mine.discard(q)
    if not mine:
        _listeners.pop(user_id, None)


def publish(user_id: uuid.UUID, event: dict[str, Any]) -> None:
    """To this person's open pages. A page that has fallen far behind misses
    the event; it asks for the current state when it next looks."""
    for q in list(_listeners.get(user_id, ())):
        try:
            q.put_nowait(event)
        except asyncio.QueueFull:
            pass
