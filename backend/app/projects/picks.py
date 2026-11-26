"""Choosing a folder on a computer, without one long request.

The folder window opens **on the computer**, and the person there may take
their time over it (or be in another room). So the page does not wait on one
request: it starts the pick, and then asks every couple of seconds what has
become of it, for up to :data:`WAIT_S`.

Two things can end a pick with a folder:

* the computer answers the ``folder.pick`` request (the usual way);
* the computer names a folder it had not named when the pick started (its
  ``folders`` message). That is how a **late** choice counts: the request
  may be long gone (the line dropped, the computer was slow), but the runner
  still registers the folder, and that is what was asked for.

Kept in this process's memory, one per computer (one uvicorn worker, see
CLAUDE.md). Only the computer's owner starts, reads or cancels one: the
routes look the computer up by owner first.
"""
from __future__ import annotations

import asyncio
import logging
import time
import uuid
from dataclasses import dataclass, field
from typing import Any

from . import relay

logger = logging.getLogger("promptly.projects.picks")

# How long a pick stays open for the person at the computer.
WAIT_S = 15 * 60.0

WAITING = "waiting"
# How a pick can end. ``failed`` carries words (and the HTTP status the one-request route used to give).
ENDED = ("picked", "cancelled", "refused", "failed", "expired")


@dataclass
class Pick:
    runner_id: uuid.UUID
    user_id: uuid.UUID
    started: float = field(default_factory=time.monotonic)
    state: str = WAITING
    folder: dict[str, Any] | None = None
    error: str | None = None
    status: int = 200
    # Folder ids the computer had named when this started. None until it has named them.
    before: set[str] | None = None
    call: relay.Call | None = None
    task: asyncio.Task | None = None
    done: asyncio.Event = field(default_factory=asyncio.Event)


_picks: dict[uuid.UUID, Pick] = {}


def reset() -> None:
    """Tests."""
    for pick in _picks.values():
        if pick.task is not None:
            pick.task.cancel()
    _picks.clear()


def _end(pick: Pick, state: str, *, folder: dict[str, Any] | None = None, error: str | None = None, status: int = 200) -> None:
    if pick.state != WAITING:
        return
    pick.state, pick.folder, pick.error, pick.status = state, folder, error, status
    pick.done.set()


def _words(text: Any) -> str:
    return " ".join(str(text or "").split())[:300].rstrip(".")


async def _watch(pick: Pick) -> None:
    """Wait for the computer's own answer to the request."""
    assert pick.call is not None
    try:
        answer = await pick.call.result(timeout=WAIT_S)
    except relay.RunnerOffline:
        # The line dropped and stayed down. The window may still be open there:
        # a folder that turns up when the computer is back still counts.
        return
    except relay.RunnerTimeout:
        _end(pick, "expired", error="No folder was chosen in time.", status=504)
        return
    except relay.RunnerSaidNo as e:
        if e.code == "cancelled":
            _end(pick, "cancelled")
        elif e.code == "refused":
            # The computer won't have this folder as a project (a whole drive, a system folder…): its reason is shown.
            _end(pick, "refused", error=f"That folder can't be used for a project: {_words(e.error) or 'the computer refused it'}. Choose another folder.", status=422)
        elif e.code in ("paused", "halted"):
            _end(pick, "failed", error=relay.PAUSED_ON_PC if e.code == "paused" else relay.HALTED_ON_PC, status=409)
        else:
            _end(pick, "failed", error=_words(e.error) or "The computer couldn't open the folder window.", status=502)
        return
    except Exception as e:  # noqa: BLE001 - a pick must always end
        logger.error("folder pick on runner %s failed: %s", pick.runner_id, type(e).__name__)
        _end(pick, "failed", error="The folder couldn't be chosen. Try again.", status=502)
        return
    found = relay.clean_folder(answer)
    if found is None:
        _end(pick, "failed", error="The computer sent back something that isn't a folder.", status=502)
        return
    relay.remember_folder(pick.runner_id, found)
    _end(pick, "picked", folder=found)


def look(pick: Pick) -> Pick:
    """``pick`` as it stands now: a folder the computer has named since it
    started ends it, and so does running out of time."""
    if pick.state != WAITING:
        return pick
    if relay.folders_told(pick.runner_id):
        named = relay.folders(pick.runner_id)
        if pick.before is None:
            pick.before = {f["id"] for f in named}
        else:
            fresh = [f for f in named if f["id"] not in pick.before]
            if fresh:
                _end(pick, "picked", folder=fresh[-1])
                return pick
    if time.monotonic() - pick.started > WAIT_S:
        _end(pick, "expired", error="No folder was chosen in time.", status=504)
    return pick


def current(runner_id: uuid.UUID, user_id: uuid.UUID) -> Pick | None:
    pick = _picks.get(runner_id)
    if pick is None or pick.user_id != user_id:
        return None
    return look(pick)


async def start(runner_id: uuid.UUID, user_id: uuid.UUID) -> Pick:
    """Open the folder window on that computer (or carry on with the one
    that is already open: a second press never opens a second window).
    Raises what :func:`relay.start` raises when it can't be asked at all."""
    have = current(runner_id, user_id)
    if have is not None and have.state == WAITING and have.call is not None and not have.call.fut.done():
        return have
    pick = Pick(runner_id=runner_id, user_id=user_id)
    if relay.folders_told(runner_id):
        pick.before = {f["id"] for f in relay.folders(runner_id)}
    # Durable: a line that drops for a moment while the window is open loses nothing.
    pick.call = await relay.start(runner_id, user_id, "folder.pick", durable=True)
    old = _picks.get(runner_id)
    if old is not None:
        _let_go(old)
    _picks[runner_id] = pick
    pick.task = asyncio.create_task(_watch(pick), name=f"proj-pick-{runner_id}")
    return pick


def _let_go(pick: Pick) -> None:
    """A pick nobody follows any more: its watcher ends, and a ``folder.pick``
    still open at the computer is told to stop and is given up on here (it
    would otherwise hold one of that computer's requests for fifteen minutes)."""
    if pick.task is not None:
        pick.task.cancel()
    if pick.call is not None:
        pick.call.abandon()


def forget(runner_id: uuid.UUID) -> None:
    """A computer was removed: its pick goes."""
    pick = _picks.pop(runner_id, None)
    if pick is not None:
        _let_go(pick)


async def cancel(runner_id: uuid.UUID, user_id: uuid.UUID) -> None:
    """The person on the page gave up. The computer is told to close the window."""
    pick = current(runner_id, user_id)
    if pick is None or pick.state != WAITING:
        return
    _end(pick, "cancelled")
    if pick.call is not None and not pick.call.fut.done():
        await pick.call.cancel()


def out(pick: Pick | None) -> dict[str, Any]:
    if pick is None:
        return {"state": "none"}
    shown: dict[str, Any] = {"state": pick.state, "seconds": int(time.monotonic() - pick.started), "wait_seconds": int(WAIT_S)}
    if pick.folder is not None:
        shown["folder"] = pick.folder
    if pick.error:
        shown["error"] = pick.error
    return shown


__all__ = ["ENDED", "WAITING", "WAIT_S", "Pick", "cancel", "current", "forget", "look", "out", "reset", "start"]
