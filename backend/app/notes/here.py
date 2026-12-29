"""Who has a note open right now ("Sam is here too").

Kept in this process's memory only (Promptly runs one), for the people on the
note only: never stored, never in a list, gone a minute after a phone goes
quiet. The app says it is there every 25 seconds while the note is on the
screen, and once more when it closes it.
"""
from __future__ import annotations

import time
import uuid

LASTS_S = 60.0
_open: dict[uuid.UUID, dict[uuid.UUID, float]] = {}


def who(note_id: uuid.UUID, among: list[uuid.UUID] | None = None) -> list[uuid.UUID]:
    """The people with it open (only those still on the note, ``among``)."""
    now = time.monotonic()
    there = _open.get(note_id)
    if not there:
        return []
    for u in [u for u, until in there.items() if until < now]:
        del there[u]
    if not there:
        _open.pop(note_id, None)
        return []
    return [u for u in there if among is None or u in among]


def set_here(note_id: uuid.UUID, user_id: uuid.UUID, here: bool) -> bool:
    """Whether that changed who is there."""
    before = user_id in who(note_id)
    if len(_open) > 200:  # phones that went quiet, on notes nobody asked about since
        for nid in list(_open):
            who(nid)
    if here:
        _open.setdefault(note_id, {})[user_id] = time.monotonic() + LASTS_S
    elif before:
        del _open[note_id][user_id]
        if not _open[note_id]:
            del _open[note_id]
    return before != here


__all__ = ["LASTS_S", "set_here", "who"]
