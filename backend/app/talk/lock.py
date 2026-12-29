"""What Talk does for a phone that's locked (owner's word, 2026-12-29).

Anyone can speak to a locked phone, so it only does what anyone in the room
could be let do: :data:`OPEN`. Everything else waits for an unlock, **tools
added later too**, because this lists what's allowed and not what isn't.

* The phone says when it locks and unlocks (``lock {locked}``), so locking it
  halfway through a conversation counts from the next thing said.
* The gate (``tools.VoiceGate``) refuses at the moment a tool would run,
  whatever the model was offered or told. A yes to a question asked before the
  phone locked is refused the same way (``session._settle``).
* A locked turn isn't told who it's talking to: no memory, no instructions of
  theirs, and nothing said before the phone locked (:func:`since`).
* Refused, the session says :data:`UNLOCK`, tells the phone (``unlock``), and
  answers the same question by itself if it's unlocked within
  :data:`UNLOCK_S`.
"""
from __future__ import annotations

import uuid
from typing import Any

UNLOCK = "Unlock your phone for that."
UNLOCK_S = 60.0

OPEN = frozenset(
    {
        "set_timer", "set_alarm", "my_clock", "web_search", "more_tools",
        # The house, which has its own rules: nothing here opens a door on a
        # locked phone (``home/automations.py``).
        "home_control", "home_music", "home_automation",
        # The trip that's running on the screen in front of them.
        "trip_status", "check_route", "add_stop", "end_trip",
    }
)


def allows(name: str | None, args: dict[str, Any] | None = None) -> bool:
    """May this run while the phone is locked?"""
    if name in OPEN:
        return True
    if name == "add_to_note":
        # The shopping list, and no other note: adding reads nothing out.
        from app.notes import shopping

        return shopping.means_shopping(str((args or {}).get("note") or ""))
    return False


def since(rows: list[Any], first: str | None, asked: uuid.UUID) -> list[Any]:
    """The conversation from the first thing said after the phone locked. Only
    what was just asked when that isn't known."""
    ids = [str(m.id) for m in rows]
    if first and first in ids:
        return rows[ids.index(first) :]
    return [m for m in rows if m.id == asked]
