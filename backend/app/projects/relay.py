"""The line to each paired computer.

A computer's runner dials **out** to ``/api/projects/runner/ws`` and keeps the
socket open, so nothing is opened on that computer or its router. This module
holds those sockets and the requests in flight on them, in this process's
memory (one uvicorn worker, see CLAUDE.md). No database connection is held
while a socket idles: the few reads and writes use their own short sessions.
Written the way ``home/relay.py`` is, with long calls, streamed output and a
reconnect that loses nothing.

Protocol 2 (JSON text frames, each with a ``t``)::

    run -> {"t":"hello","runner":"<uuid>","key":"<credential>","v":"<version>",
            "proto":2,"os":"windows","engine":{"kind":"own"|"desktop","version","wall":{...}}}
    srv -> {"t":"welcome","ping":25,"proto":2,"min_proto":2,"max_frame":524288}
    run -> {"t":"folders","folders":[{"id","name","git"?,"path"?}]}   every folder picked on it
                                                                   (``path``: the full path, as text for the owner to read; optional)
                                           (ids and labels only: paths stay on the computer)
    srv -> {"t":"req","id":"<req>","op":"<group.what>","folder"?:"<id>","sandbox"?:"<id>","args":{...},"replay"?:true}
                                           "replay": only say what became of this id if you
                                           already have it (output and answer, as for an id seen
                                           twice); if you never saw it, do NOT do it now: answer
                                           ``res ok:false code:"unknown"``
    run -> {"t":"out","id":"<req>","seq":1,"s":"o"|"e","d":"<text>"}    streamed output; seq counts up from 1
    run -> {"t":"res","id":"<req>","ok":true,"data":...}
         | {"t":"res","id":"<req>","ok":false,"error":"<words>","code":"<short>"}
    srv -> {"t":"cancel","id":"<req>"}     the runner still answers with a ``res``
    srv -> {"t":"resume","ids":["<req>",...],"seq":{"<req>":<last seq heard>}}
                                           after a reconnect: "what became of these?" The runner
                                           sends again every ``out`` after that seq and the ``res``
                                           if it has one; an id it doesn't know gets
                                           ``res ok:false code:"unknown"``
    run -> {"t":"evt","kind":"proc"|"sandbox"|"gate"|"land","project":"<uuid>","data":{...}}
    either -> {"t":"ping"}   the other -> {"t":"pong"}

A request's ``id`` is the same on a retry, so the runner never does one thing
twice. There is no op that runs a command on the computer itself and none that
takes one of its paths: a folder is named by the id the computer gave it.

A runner is only ever driven by its owner: :func:`start` is the one function
that sends to a runner, and it refuses anyone else. What a runner sends back
is someone's computer talking: frames are capped in size and rate, anything
about a request or a project that isn't its own is dropped and counted, and a
line that keeps doing it is closed.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect

from app.background import spawn

from . import events

logger = logging.getLogger("promptly.projects.relay")

PROTO = 2
MIN_PROTO = 2
PING_S = 25.0
SILENT_S = 70.0  # nothing heard for this long: the line is dead
HELLO_S = 10.0
CALL_S = 30.0
# How long a request that can outlive a dropped line waits for the computer
# to dial back in before it's given up on.
RECONNECT_GRACE_S = 120.0
MAX_FRAME = 512 * 1024
MAX_HELLO = 8192
# Frames a runner may send: this many a second, with this much saved up.
FRAMES_PER_S = 200.0
FRAME_BURST = 400.0
# Frames about a request or project that isn't its own, before it's cut off.
MAX_STRIKES = 20
# ...counted over this long, so an honest runner's rare slip never adds up.
STRIKE_WINDOW_S = 600.0
# Requests lately given up on (timed out, line lost): a late answer to one
# of these is expected, and is dropped without counting against the runner.
MAX_RECENT = 512
MAX_CALLS = 64
# Output kept for one request. The runner is meant to send head and tail only.
MAX_CALL_OUTPUT = 8 * 1024 * 1024
MAX_FOLDERS = 200
# A runner's own words for why something failed (an engine's reason can be a long line).
MAX_ERROR_CHARS = 1000
# Wrong-credential hellos from one address before it's turned away for a while.
MAX_BAD_HELLOS = 10
BAD_WINDOW_S = 600.0
# Addresses whose wrong hellos are counted at once. Past this, the stale ones go
# first, then those furthest from being turned away: never everyone's count at once.
MAX_BAD_ADDRESSES = 5000
# A request whose caller stopped waiting (it was cancelled) is told to stop at
# the computer, and given up on here if no answer comes in this long.
ABANDONED_S = 30.0

CLOSE_TOO_BIG = 1009
CLOSE_BAD = 4401
# This computer was removed: its credential is no good and never will be again.
CLOSE_REVOKED = 4403
CLOSE_MISBEHAVING = 4408
CLOSE_REPLACED = 4409
# Its owner may not use Projects right now (switched off on the server, or the
# owner is not an admin at the moment). The credential is still good: the
# runner keeps it and tries again slowly.
CLOSE_NOT_ALLOWED = 4423
CLOSE_PROTO = 4426
CLOSE_BUSY = 4429

EVENT_KINDS = frozenset({"proc", "sandbox", "gate", "land"})

# What the owner is told for the answers a runner gives about its own state
# (error codes ``paused`` and ``halted``; see the contract's Additions).
PAUSED_ON_PC = (
    "Work is paused on your computer: Pause was pressed in Promptly Desktop there. "
    "Resume it there and this carries on (press Continue here if it doesn't start by itself)."
)
HALTED_ON_PC = (
    "Your computer needs attention. Promptly Desktop's safety stop is on there (something couldn't be shut down cleanly), "
    "so nothing more will run on that computer until you clear it in Promptly Desktop on the computer itself. What was done so far is kept."
)
_OP = re.compile(r"^[a-z]{1,16}(\.[a-z_]{1,24}){1,2}$")
_FOLDER_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")


class RunnerOffline(Exception):
    """The computer isn't connected (or went away and didn't come back)."""


class RunnerTimeout(Exception):
    """It didn't answer in time. The request was cancelled."""


class NotYours(Exception):
    """Someone other than the runner's owner tried to drive it."""


class RunnerSaidNo(Exception):
    def __init__(self, error: str, code: str = "") -> None:
        super().__init__(error)
        self.error = error
        self.code = code


def _text(v: Any, limit: int) -> str:
    return str(v)[:limit] if isinstance(v, (str, int, float)) and not isinstance(v, bool) else ""


def folder_label(raw: Any) -> str:
    """A folder's name for people. If a runner sends a whole path, only its
    last part is kept: a path on the computer is never stored here."""
    name = _CONTROL.sub("", _text(raw, 1000)).strip()
    if "/" in name or "\\" in name:
        parts = [p for p in re.split(r"[\\/]+", name) if p.strip()]
        name = parts[-1].strip() if parts else ""
    return name.rstrip(":")[:200] or "Folder"


async def _note_paths(runner_id: uuid.UUID, user_id: uuid.UUID, paths: dict[str, str]) -> None:
    """A computer said where its folders are: its owner's projects on it keep that, to show the owner."""
    if not paths:
        return
    try:
        from sqlalchemy import select

        from app.database import SessionLocal

        from .models import ProjProject

        async with SessionLocal() as db:
            rows = (await db.execute(select(ProjProject).where(ProjProject.runner_id == runner_id, ProjProject.user_id == user_id, ProjProject.folder_id.in_(list(paths))))).scalars().all()
            changed = False
            for row in rows:
                if row.folder_path != paths[row.folder_id]:
                    row.folder_path, changed = paths[row.folder_id], True
            if changed:
                await db.commit()
    except Exception as e:  # noqa: BLE001 - only the kind: a path is never logged
        logger.error("keeping folder paths for runner %s failed: %s", runner_id, type(e).__name__)


def clean_folder(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    fid = raw.get("id")
    if not isinstance(fid, str) or not _FOLDER_ID.match(fid):
        return None
    out: dict[str, Any] = {"id": fid, "name": folder_label(raw.get("name")), "git": raw.get("git") is True}
    path = folder_path(raw.get("path"))
    if path:
        out["path"] = path
    return out


MAX_FOLDER_PATH = 1024


def folder_path(raw: Any) -> str | None:
    """The folder's full path as the computer said it, or None (an older app
    sends none). Plain text for the owner to read: control characters out,
    cut to size. Nothing is ever addressed by it, and it is never logged."""
    if not isinstance(raw, str):
        return None
    return _CONTROL.sub("", raw).strip()[:MAX_FOLDER_PATH] or None


def _clean_engine(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    out: dict[str, Any] = {
        "kind": raw.get("kind") if raw.get("kind") in ("own", "desktop") else "unknown",
        "version": _text(raw.get("version"), 32),
    }
    wall = raw.get("wall")
    if isinstance(wall, dict):
        out["wall"] = {str(k)[:40]: (v if isinstance(v, bool) else _text(v, 80)) for k, v in list(wall.items())[:40]}
    docker = raw.get("docker")
    if isinstance(docker, dict):
        # Whether it can make Docker sandboxes, as it last found. A hint for the settings page, nothing more.
        out["docker"] = {"available": docker.get("available") is True, "reason": _CONTROL.sub(" ", _text(docker.get("reason"), 300)).strip()}
    return out


@dataclass
class Call:
    """One request to a runner, from when it's sent to when it's answered."""

    id: str
    runner_id: uuid.UUID
    user_id: uuid.UUID
    op: str
    durable: bool
    fut: asyncio.Future
    out: asyncio.Queue = field(default_factory=asyncio.Queue)
    seq: int = 0
    out_bytes: int = 0
    truncated: bool = False
    # Asked to stop. Said again when the runner dials back in, in case the
    # line was down the first time.
    cancelled: bool = False
    grace: asyncio.TimerHandle | None = None
    # Set when the caller stopped waiting: settles the call if the computer never answers.
    abandoned: asyncio.TimerHandle | None = None
    # The line "cancel" was last said on.
    told: Any = None

    async def result(self, timeout: float = CALL_S) -> Any:
        """Its answer. Raises :class:`RunnerSaidNo`, :class:`RunnerOffline`
        or, when it takes too long, :class:`RunnerTimeout` (and cancels it).

        A caller that is cancelled while it waits (a page that went) does not
        leave a request that is not durable behind: the computer is told to
        stop it, and it is given up on here if no answer comes soon."""
        try:
            return await asyncio.wait_for(asyncio.shield(self.fut), timeout=timeout)
        except asyncio.TimeoutError as e:
            await self.cancel()
            _settle(self, exc=RunnerTimeout())
            raise RunnerTimeout() from e
        except asyncio.CancelledError:
            # A durable request (a command) is left to finish: a cancelled run is the server
            # going down, and the next one asks what became of it. Its owner stops it on purpose
            # when it means to (Stop, a folder window let go of: :meth:`abandon`).
            if not self.durable:
                self.abandon()
            raise

    def abandon(self) -> None:
        """Nobody waits for this any more: ask the computer to stop it, and
        settle it after :data:`ABANDONED_S` if it never answers. Whoever still
        holds the future (a run waiting for its "cancelled") still gets the
        computer's own answer when that comes first."""
        if self.fut.done() or self.abandoned is not None:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        self.abandoned = loop.call_later(ABANDONED_S, _give_up, self)
        if not self.cancelled:
            spawn(self.cancel(), name=f"proj-cancel-{self.id}")

    async def output(self) -> AsyncIterator[tuple[int, str, str]]:
        """``(seq, "o" | "e", text)`` as it arrives, until the request ends."""
        while True:
            item = await self.out.get()
            if item is None:
                return
            yield item

    async def cancel(self) -> None:
        """Ask the runner to stop it. It still answers (usually with code
        ``cancelled``), and that answer is what :meth:`result` gives."""
        self.cancelled = True
        live = _links.get(self.runner_id)
        # Said once on a line (a reconnect says it again: ``_take_over``).
        if live is None or self.fut.done() or self.told is live:
            return
        self.told = live
        try:
            await live.send({"t": "cancel", "id": self.id})
        except Exception:  # noqa: BLE001 - a dead line fails the call by itself
            pass


@dataclass
class Link:
    runner_id: uuid.UUID
    user_id: uuid.UUID
    ws: WebSocket
    name: str = ""
    version: str = ""
    proto: int = PROTO
    platform: str = ""
    engine: dict[str, Any] | None = None
    connected: float = field(default_factory=time.monotonic)
    heard: float = field(default_factory=time.monotonic)
    folders: dict[str, dict[str, Any]] = field(default_factory=dict)
    # Whether it has said what folders it holds on this line yet.
    told: bool = False
    # Projects of its owner's that live on it, as far as we've checked.
    projects: set[uuid.UUID] = field(default_factory=set)
    strikes: int = 0
    strikes_since: float = field(default_factory=time.monotonic)
    tokens: float = FRAME_BURST
    refilled: float = field(default_factory=time.monotonic)
    # It answered ``unknown_op`` to a put: too old to take a file in pieces (until it dials in again).
    no_puts: bool = False
    send_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    # Set once this line is over and everything about its end is written down.
    ended: asyncio.Event = field(default_factory=asyncio.Event)

    async def send(self, msg: dict[str, Any]) -> None:
        raw = json.dumps(msg, separators=(",", ":"))
        if len(raw) > MAX_FRAME:
            raise ValueError("That is too much to send to the computer in one go.")
        async with self.send_lock:
            await self.ws.send_text(raw)


_links: dict[uuid.UUID, Link] = {}
# Requests in flight, by runner. Kept apart from the line they went out on:
# one that can outlive a dropped line is still here when the runner dials back.
_calls: dict[uuid.UUID, dict[str, Call]] = {}
_recent: dict[uuid.UUID, dict[str, None]] = {}
_bad: dict[str, list[float]] = {}
# When each computer's line last dropped (gone from here once it is back).
_gone: dict[uuid.UUID, datetime] = {}
# What a ``folders`` message sets going (keeping folder paths, waking the work
# that waited for the computer): at most one at a time per computer. A message
# that comes while it is going leaves its paths here and it goes round again.
_after_folders: dict[uuid.UUID, dict[str, Any]] = {}
_after_folders_tasks: dict[uuid.UUID, asyncio.Task] = {}


def reset() -> None:
    """Tests."""
    for calls in _calls.values():
        for call in calls.values():
            if call.grace is not None:
                call.grace.cancel()
            if call.abandoned is not None:
                call.abandoned.cancel()
    for task in list(_after_folders_tasks.values()):
        task.cancel()
    _after_folders.clear()
    _after_folders_tasks.clear()
    _links.clear()
    _calls.clear()
    _recent.clear()
    _bad.clear()
    _gone.clear()
    events.reset()
    from . import picks

    picks.reset()


def link(runner_id: uuid.UUID) -> Link | None:
    return _links.get(runner_id)


def online(runner_id: uuid.UUID | None) -> bool:
    return runner_id is not None and runner_id in _links


def away_since(runner_id: uuid.UUID | None) -> datetime | None:
    """When this computer's line dropped, if it is away now and that happened
    since this server started (before that: its ``last_seen_at``)."""
    return None if runner_id is None or runner_id in _links else _gone.get(runner_id)


def folders(runner_id: uuid.UUID) -> list[dict[str, Any]]:
    live = _links.get(runner_id)
    return list(live.folders.values()) if live is not None else []


def folder(runner_id: uuid.UUID, folder_id: str) -> dict[str, Any] | None:
    live = _links.get(runner_id)
    return live.folders.get(folder_id) if live is not None else None


def folders_told(runner_id: uuid.UUID) -> bool:
    """Whether this computer, on its current line, has named its folders yet."""
    live = _links.get(runner_id)
    return live is not None and live.told


def puts(runner_id: uuid.UUID | None) -> bool | None:
    """Whether this computer takes files in pieces (``fs.put_*``): False once it
    has said it does not know the op on this line, None when it is away or was never asked."""
    live = _links.get(runner_id) if runner_id is not None else None
    if live is None:
        return None
    return False if live.no_puts else None


def no_puts(runner_id: uuid.UUID | None) -> None:
    live = _links.get(runner_id) if runner_id is not None else None
    if live is not None:
        live.no_puts = True


def docker_hint(engine: Any) -> dict[str, Any] | None:
    """``{"available", "reason"}`` from a runner's stored ``engine``, or None (an older app doesn't say)."""
    got = engine.get("docker") if isinstance(engine, dict) else None
    if not isinstance(got, dict):
        return None
    return {"available": got.get("available") is True, "reason": str(got.get("reason") or "")[:300]}


def forget_project(project_id: uuid.UUID) -> None:
    """A project moved to another computer (or was deleted): no line may speak for it from memory."""
    for live in _links.values():
        live.projects.discard(project_id)


async def forget_runner(runner_id: uuid.UUID) -> None:
    """A computer was removed: its line is closed and nothing of it is kept
    here (its requests are given up on at once, not after the usual wait for
    it to dial back in, since it never will)."""
    live = _links.get(runner_id)
    await drop(runner_id)
    if live is not None:
        try:
            await asyncio.wait_for(live.ended.wait(), timeout=5)
        except asyncio.TimeoutError:
            pass
    for call in list(_calls.get(runner_id, {}).values()):
        _settle(call, exc=RunnerOffline())
    _calls.pop(runner_id, None)
    _recent.pop(runner_id, None)
    _gone.pop(runner_id, None)
    _after_folders.pop(runner_id, None)
    task = _after_folders_tasks.pop(runner_id, None)
    if task is not None:
        task.cancel()


async def close_all(code: int = 1001) -> None:
    """Server shutdown: every computer's line is closed (each dials back in to
    the next server by itself)."""
    for runner_id in list(_links):
        await drop(runner_id, code)


def remember_folder(runner_id: uuid.UUID, found: dict[str, Any]) -> None:
    live = _links.get(runner_id)
    if live is not None and (found["id"] in live.folders or len(live.folders) < MAX_FOLDERS):
        live.folders[found["id"]] = found


def in_flight(runner_id: uuid.UUID) -> int:
    return len(_calls.get(runner_id, {}))


# ------------------------------------------------------------------ the server's side


def _give_up(call: Call) -> None:
    call.abandoned = None
    _settle(call, exc=RunnerTimeout())


def _settle(call: Call, *, result: Any = None, exc: Exception | None = None) -> None:
    if call.grace is not None:
        call.grace.cancel()
        call.grace = None
    if call.abandoned is not None:
        call.abandoned.cancel()
        call.abandoned = None
    mine = _calls.get(call.runner_id)
    if mine is not None:
        mine.pop(call.id, None)
        if not mine:
            _calls.pop(call.runner_id, None)
    if call.fut.done():
        return
    if exc is not None:
        # Given up on from this side: its answer may still turn up.
        late = _recent.setdefault(call.runner_id, {})
        late[call.id] = None
        while len(late) > MAX_RECENT:
            late.pop(next(iter(late)))
        call.fut.set_exception(exc)
    else:
        call.fut.set_result(result)
    call.out.put_nowait(None)


def _seen(fut: asyncio.Future) -> None:
    # An answer nobody waited for (the caller had already given up) is not an error to log.
    if not fut.cancelled():
        fut.exception()


async def start(
    runner_id: uuid.UUID,
    user_id: uuid.UUID,
    op: str,
    args: dict[str, Any] | None = None,
    *,
    folder: str | None = None,
    sandbox: str | None = None,
    durable: bool = False,
    call_id: str | None = None,
    replay_only: bool = False,
) -> Call:
    """Send one request to a runner. **The only way anything is sent to one**,
    and it goes only when ``user_id`` is the runner's owner.

    ``durable``: the request outlives a dropped line (a long command): it
    waits for the runner to dial back in and asks what became of it.
    ``call_id``: pass the same id on a retry and the runner does it once.
    ``replay_only``: ask what became of ``call_id`` without doing it if the
    runner never saw it (a command that was in flight when this server
    stopped: its outcome is either known there, or unknown).
    """
    live = _links.get(runner_id)
    if live is None:
        raise RunnerOffline()
    if live.user_id != user_id:
        logger.warning("refused a request to runner %s from someone who doesn't own it", runner_id)
        raise NotYours()
    if not _OP.match(op):
        raise ValueError("op")
    mine = _calls.setdefault(runner_id, {})
    if len(mine) >= MAX_CALLS:
        raise RunnerSaidNo("That computer has too much to do right now. Try again in a moment.", "busy")
    rid = call_id or uuid.uuid4().hex
    if rid in mine:
        raise ValueError("That request is already running.")
    fut: asyncio.Future = asyncio.get_running_loop().create_future()
    fut.add_done_callback(_seen)
    call = Call(id=rid, runner_id=runner_id, user_id=user_id, op=op, durable=durable, fut=fut)
    mine[rid] = call
    msg: dict[str, Any] = {"t": "req", "id": rid, "op": op, "args": args or {}}
    if folder is not None:
        msg["folder"] = folder
    if sandbox is not None:
        msg["sandbox"] = sandbox
    if replay_only:
        msg["replay"] = True
    try:
        await live.send(msg)
    except ValueError:
        _settle(call, exc=RunnerOffline())
        raise
    except (WebSocketDisconnect, RuntimeError) as e:
        if not durable:
            _settle(call, exc=RunnerOffline())
            raise RunnerOffline() from e
        # It may have gone out, or not. Asked about when the line is back.
    return call


async def request(
    runner_id: uuid.UUID,
    user_id: uuid.UUID,
    op: str,
    args: dict[str, Any] | None = None,
    *,
    folder: str | None = None,
    timeout: float = CALL_S,
) -> Any:
    """Ask the runner for one thing and wait for its answer."""
    call = await start(runner_id, user_id, op, args, folder=folder)
    return await call.result(timeout=timeout)


async def drop(runner_id: uuid.UUID, code: int = CLOSE_REVOKED) -> None:
    live = _links.get(runner_id)
    if live is None:
        return
    try:
        await live.ws.close(code=code)
    except Exception:  # noqa: BLE001
        pass


async def drop_all() -> None:
    """Projects was switched off: every computer's line is closed now. Not
    as "removed": each keeps its sign-in and comes back when it is on again."""
    for runner_id in list(_links):
        await drop(runner_id, CLOSE_NOT_ALLOWED)


# ------------------------------------------------------------------ the runner's side


def _fresh_bad(ip: str, now: float) -> list[float]:
    """This address's wrong hellos still in the window. An address with none is not kept."""
    hits = [t for t in _bad.get(ip, ()) if now - t < BAD_WINDOW_S]
    if hits:
        _bad[ip] = hits
    else:
        _bad.pop(ip, None)
    return hits


def _too_many_bad(ip: str, now: float) -> bool:
    return len(_fresh_bad(ip, now)) >= MAX_BAD_HELLOS


def _note_bad(ip: str, now: float) -> None:
    _bad.setdefault(ip, []).append(now)
    if len(_bad) > MAX_BAD_ADDRESSES:
        _prune_bad(now)


def _prune_bad(now: float) -> None:
    """Too many addresses counted: those with nothing left in the window go,
    then (still too many) the ones furthest from being turned away, oldest
    first. An address that is turned away right now is never let off by a
    flood of others."""
    for ip in list(_bad):
        _fresh_bad(ip, now)
    over = len(_bad) - MAX_BAD_ADDRESSES * 9 // 10
    if over <= 0:
        return
    light = sorted((ip for ip, hits in _bad.items() if len(hits) < MAX_BAD_HELLOS), key=lambda ip: (len(_bad[ip]), _bad[ip][-1]))
    for ip in light[:over]:
        _bad.pop(ip, None)


def _caller(ws: WebSocket) -> str:
    """Who is dialling, for counting wrong hellos: the same spoof-resistant
    address the rate limiter uses (see ``home/relay.py``)."""
    from app.auth.audit import request_meta

    try:
        ip, _ua = request_meta(ws)  # type: ignore[arg-type]  # reads .headers and .client only
    except Exception:  # noqa: BLE001
        ip = ""
    return ip or (ws.client.host if ws.client else "?")


async def _close(ws: WebSocket, code: int) -> None:
    try:
        await ws.close(code=code)
    except Exception:  # noqa: BLE001
        pass


async def _known_runner(runner_id: uuid.UUID, key: str) -> tuple[str, uuid.UUID | None, str]:
    """``("ok" | "bad" | "revoked" | "not_allowed", owner, name)``. Its own
    short session. ``revoked`` is only ever about the runner itself (it was
    removed). A runner that is fine but whose owner may not use Projects
    right now is ``not_allowed``: turned away, but not told to forget itself."""
    from app.auth.models import User
    from app.database import SessionLocal

    from . import access, tokens
    from .models import ProjRunner

    async with SessionLocal() as db:
        row = await db.get(ProjRunner, runner_id)
        if row is None or not tokens.same(row.token_hash, tokens.digest(key)):
            return "bad", None, ""
        if row.revoked_at is not None:
            return "revoked", None, ""
        owner = await db.get(User, row.user_id)
        if not await access.allowed(db, owner):
            return "not_allowed", None, ""
        return "ok", row.user_id, row.name


async def _save(live: Link, *, hello: bool = False) -> None:
    from app.database import SessionLocal

    from .models import ProjRunner

    try:
        async with SessionLocal() as db:
            row = await db.get(ProjRunner, live.runner_id)
            if row is None:
                return
            row.last_seen_at = datetime.now(timezone.utc)
            if hello:
                row.version = live.version or None
                row.proto = live.proto
                row.engine = live.engine
            await db.commit()
    except Exception:  # noqa: BLE001 - a missed "last seen" must not drop the line
        logger.exception("saving runner %s failed", live.runner_id)


async def _owns_project(live: Link, project_id: uuid.UUID) -> bool:
    """Whether this project is its owner's and lives on this runner."""
    if project_id in live.projects:
        return True
    from sqlalchemy import select

    from app.database import SessionLocal

    from .models import ProjProject

    async with SessionLocal() as db:
        hit = await db.scalar(
            select(ProjProject.id).where(
                ProjProject.id == project_id,
                ProjProject.runner_id == live.runner_id,
                ProjProject.user_id == live.user_id,
            )
        )
    if hit is None:
        return False
    live.projects.add(project_id)
    return True


def _allow_frame(live: Link) -> bool:
    now = time.monotonic()
    live.tokens = min(FRAME_BURST, live.tokens + (now - live.refilled) * FRAMES_PER_S)
    live.refilled = now
    if live.tokens < 1.0:
        return False
    live.tokens -= 1.0
    return True


def _strike(live: Link) -> None:
    now = time.monotonic()
    if now - live.strikes_since > STRIKE_WINDOW_S:
        live.strikes, live.strikes_since = 0, now
    live.strikes += 1


def _expire(call: Call) -> None:
    call.grace = None
    _settle(call, exc=RunnerOffline())


def _line_gone(live: Link) -> None:
    """The current line of a runner dropped: requests that can't outlive it
    fail now; the rest wait a while for it to dial back in."""
    loop = asyncio.get_running_loop()
    for call in list(_calls.get(live.runner_id, {}).values()):
        if not call.durable:
            _settle(call, exc=RunnerOffline())
        elif call.grace is None:
            call.grace = loop.call_later(RECONNECT_GRACE_S, _expire, call)


async def _take_over(live: Link, before: list[Call]) -> None:
    """A runner is (back) on the line: ask what became of what it was doing.
    ``before``: the requests that were in flight when this line took over.
    One sent on this line since (it is usable from the welcome on) is left alone."""
    waiting: list[Call] = []
    for call in before:
        if call.fut.done():
            continue
        if not call.durable:
            _settle(call, exc=RunnerOffline())
            continue
        if call.grace is not None:
            call.grace.cancel()
            call.grace = None
        waiting.append(call)
    if waiting:
        await live.send({"t": "resume", "ids": [c.id for c in waiting], "seq": {c.id: c.seq for c in waiting}})
    for call in waiting:
        if call.cancelled:
            await live.send({"t": "cancel", "id": call.id})


async def serve(ws: WebSocket) -> None:
    """One runner's connection, start to finish."""
    await ws.accept()
    ip = _caller(ws)
    now = time.monotonic()
    if _too_many_bad(ip, now):
        await _close(ws, CLOSE_BUSY)
        return
    try:
        raw = await asyncio.wait_for(ws.receive_text(), timeout=HELLO_S)
        hello = json.loads(raw) if len(raw) <= MAX_HELLO else None
        runner_id = uuid.UUID(str(hello["runner"]))
        key = hello["key"]
        if hello.get("t") != "hello" or not isinstance(key, str) or not (16 <= len(key) <= 256):
            raise ValueError("hello")
    except (asyncio.TimeoutError, WebSocketDisconnect, ValueError, KeyError, TypeError, RuntimeError):
        _note_bad(ip, now)
        await _close(ws, CLOSE_BAD)
        return
    verdict, user_id, name = await _known_runner(runner_id, key)
    if verdict == "not_allowed":
        # Its credential was right, so this is not counted as a wrong hello:
        # it will ask again every minute until its owner may use Projects.
        await _close(ws, CLOSE_NOT_ALLOWED)
        return
    if verdict != "ok" or user_id is None:
        _note_bad(ip, now)
        await _close(ws, CLOSE_REVOKED if verdict == "revoked" else CLOSE_BAD)
        return
    proto = hello.get("proto")
    if not isinstance(proto, int) or isinstance(proto, bool) or proto < MIN_PROTO:
        # A runner too old to talk to: it should update itself.
        try:
            await ws.send_text(json.dumps({"t": "bye", "reason": "proto", "min_proto": MIN_PROTO}))
        except Exception:  # noqa: BLE001
            pass
        await _close(ws, CLOSE_PROTO)
        return

    old = _links.get(runner_id)
    if old is not None:  # the same runner dialled again: the newer line wins
        await _close(old.ws, CLOSE_REPLACED)
    live = Link(
        runner_id=runner_id,
        user_id=user_id,
        ws=ws,
        name=name,
        version=_text(hello.get("v"), 32),
        proto=min(proto, PROTO),
        platform=_text(hello.get("os"), 16),
        engine=_clean_engine(hello.get("engine")),
    )
    _links[runner_id] = live
    _gone.pop(runner_id, None)
    before = list(_calls.get(runner_id, {}).values())
    pinger = asyncio.create_task(_ping(live))
    code = 1000
    try:
        await live.send({"t": "welcome", "ping": int(PING_S), "proto": live.proto, "min_proto": MIN_PROTO, "max_frame": MAX_FRAME})
        await _save(live, hello=True)
        await _take_over(live, before)
        events.publish(user_id, {"type": "runner", "runner": str(runner_id), "online": True})
        while True:
            raw = await asyncio.wait_for(ws.receive_text(), timeout=SILENT_S)
            live.heard = time.monotonic()
            if len(raw) > MAX_FRAME:
                code = CLOSE_TOO_BIG
                break
            if not _allow_frame(live):
                code = CLOSE_BUSY
                break
            try:
                msg = json.loads(raw)
            except ValueError:
                msg = None
            if not isinstance(msg, dict):
                _strike(live)
            else:
                await _from_runner(live, msg)
            if live.strikes >= MAX_STRIKES:
                logger.warning("runner %s kept sending what isn't its own; line closed", runner_id)
                code = CLOSE_MISBEHAVING
                break
    except (WebSocketDisconnect, asyncio.TimeoutError, RuntimeError, KeyError):
        pass
    except Exception:  # noqa: BLE001
        logger.exception("runner %s line failed", runner_id)
    finally:
        pinger.cancel()
        if _links.get(runner_id) is live:
            _links.pop(runner_id, None)
            _line_gone(live)
            _gone[runner_id] = datetime.now(timezone.utc)
            events.publish(user_id, {"type": "runner", "runner": str(runner_id), "online": False, "since": _gone[runner_id].isoformat()})
        try:
            await _save(live)
            await _close(ws, code)
        finally:
            live.ended.set()


def _folders_said(live: Link, paths: dict[str, str]) -> None:
    """After a ``folders`` message: at most one round of that work per
    computer in flight. One that comes while it is going only says "again",
    leaving its paths, and the round is done once more after this one."""
    job = _after_folders.get(live.runner_id)
    if job is not None:
        job.update(paths=paths, user=live.user_id, again=True)
        return
    _after_folders[live.runner_id] = {"paths": paths, "user": live.user_id, "again": False}
    task = spawn(_after_folders_loop(live.runner_id), name=f"proj-folders-{live.runner_id}")
    if task is None:
        _after_folders.pop(live.runner_id, None)
    else:
        _after_folders_tasks[live.runner_id] = task


async def _after_folders_loop(runner_id: uuid.UUID) -> None:
    from . import engine

    try:
        while True:
            job = _after_folders.get(runner_id)
            if job is None:
                return
            job["again"] = False
            paths, user_id = job["paths"], job["user"]
            if paths:
                await _note_paths(runner_id, user_id, paths)
            try:
                await engine.wake(runner_id, user_id)
            except Exception:  # noqa: BLE001 - never drop the line over this
                logger.exception("waking runs for runner %s failed", runner_id)
            if not job["again"]:
                return
    finally:
        if _after_folders_tasks.get(runner_id) is asyncio.current_task():
            _after_folders_tasks.pop(runner_id, None)
            _after_folders.pop(runner_id, None)


async def _ping(live: Link) -> None:
    try:
        while True:
            await asyncio.sleep(PING_S)
            await live.send({"t": "ping"})
    except Exception:  # noqa: BLE001 - the reader notices a dead line
        return


async def _from_runner(live: Link, msg: dict[str, Any]) -> None:
    t = msg.get("t")
    if t in ("out", "res"):
        # Only ever looked up among this runner's own requests: an id that
        # belongs to another runner's request is simply not found.
        rid = _text(msg.get("id"), 64)
        call = _calls.get(live.runner_id, {}).get(rid)
        if call is None:
            if rid not in _recent.get(live.runner_id, {}):
                _strike(live)
            return
        if t == "out":
            seq, data = msg.get("seq"), msg.get("d")
            if not isinstance(seq, int) or isinstance(seq, bool) or not isinstance(data, str):
                _strike(live)
                return
            if seq <= call.seq:
                return  # sent again after a reconnect; already have it
            call.seq = seq
            if call.out_bytes + len(data) > MAX_CALL_OUTPUT:
                call.truncated = True
                return
            call.out_bytes += len(data)
            call.out.put_nowait((seq, "e" if msg.get("s") == "e" else "o", data))
        elif msg.get("ok") is True:
            _settle(call, result=msg.get("data"))
        else:
            _settle(call, exc=RunnerSaidNo(_text(msg.get("error"), MAX_ERROR_CHARS) or "The computer couldn't do that.", _text(msg.get("code"), 32)))
    elif t == "folders":
        found: dict[str, dict[str, Any]] = {}
        for raw in msg.get("folders") if isinstance(msg.get("folders"), list) else []:
            f = clean_folder(raw)
            if f is not None:
                found[f["id"]] = f
            if len(found) >= MAX_FOLDERS:
                break
        live.folders = found
        live.told = True
        paths = {fid: f["path"] for fid, f in found.items() if f.get("path")}
        events.publish(live.user_id, {"type": "folders", "runner": str(live.runner_id)})
        # It has said what it holds: its folders' paths are kept, and work that was waiting for this computer carries on.
        _folders_said(live, paths)
    elif t == "evt":
        kind = msg.get("kind")
        try:
            project_id = uuid.UUID(str(msg.get("project")))
        except ValueError:
            project_id = None
        if kind not in EVENT_KINDS or project_id is None or not await _owns_project(live, project_id):
            _strike(live)
            return
        data = msg.get("data")
        events.publish(live.user_id, {"type": "evt", "project": str(project_id), "kind": kind, "data": data if isinstance(data, dict) else {}})
    elif t == "ping":
        await live.send({"t": "pong"})
    elif t == "pong":
        return
    else:
        _strike(live)
