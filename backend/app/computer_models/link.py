"""The line to each computer.

The Promptly desktop app dials **out** to ``/api/computer-models/ws`` and
keeps the socket open, so nothing is opened on the home's router. This module
holds those sockets in this process's memory (one uvicorn worker). No database
connection is held while one idles.

Protocol (JSON text frames, each with a ``t``)::

    pc  -> {"t":"hello","id":"<uuid>","key":"<key>"}
    srv -> {"t":"welcome","ping":25}
    pc  -> {"t":"models","agents":[{"id","name","tools":bool,"models":[{"id","name","effort":bool}]}]}
    srv -> {"t":"ask","id","agent","model","effort"?,"system","prompt","tools"?:[{"name","description","parameters"}]}
    pc  -> {"t":"text","id","s"} | {"t":"think","id","s"}
    pc  -> {"t":"call","id","call","name","args"}   the agent wants one of those tools
    srv -> {"t":"result","id","call","s"}           what the tool, run here, said
    pc  -> {"t":"end","id","ok":true,"in"?,"out"?} | {"t":"end","id","ok":false,"error"}
    srv -> {"t":"stop","id"}
    pc  -> {"t":"projects","on":bool,"build"?}      Projects may be opened from away (projects.py)
    srv -> {"t":"open","id"}                        a page of the owner's opened
    both   {"t":"data","id","s","more"?} | {"t":"close","id","why"?}
    srv -> {"t":"file","id","path"}                 one of the app's own files
    pc  -> {"t":"file","id","ok":true,"s","more"?} | {"t":"file","id","ok":false}
    pc  -> {"t":"news","kind","title","project","thread"}
    pc  -> {"t":"asks","name"}                      a device waits for the person's yes
    pc  -> {"t":"hands","on":bool,"v":1}            it may book appointments (app/booking/hands.py)
    srv -> {"t":"hand","id","run","tool","args","allowed"?} | {"t":"hand_show","run","why"?} | {"t":"hand_end","run"}
    pc  -> {"t":"handed","id","ok",…} | {"t":"hand_done","run"} | {"t":"hand_view",…} | {"t":"hand_window",…}
    pc  -> {"t":"forget"}        disconnected there: take it off the person's list
    either side -> {"t":"ping"} / {"t":"pong"}

``text`` and ``think`` are pieces to append. What a computer sends is cut to
size and shown to nobody but its owner.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect

logger = logging.getLogger("promptly.computer_models.link")

PING_S = 25.0
SILENT_S = 70.0  # nothing heard for this long: the line is dead
HELLO_S = 10.0
MAX_FRAME = 512 * 1024
MAX_ANSWER = 4 * 1024 * 1024  # characters of one answer, thinking included
MAX_AGENTS = 20
MAX_MODELS = 60
# Wrong hellos from one address before it's turned away for a while.
MAX_BAD_HELLOS = 10
BAD_WINDOW_S = 600.0

CLOSE_BAD = 4401
CLOSE_REVOKED = 4403
CLOSE_REPLACED = 4409
CLOSE_BUSY = 4429

_AGENT = re.compile(r"^[a-z][a-z0-9_\-]{0,31}$")
# A model's id as an agent names it ("opus", "openai/gpt-5.4", "gemini-3.1-pro[low]").
_MODEL = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/@\[\]+\-]{0,89}$")


def digest(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


class Offline(Exception):
    """The computer isn't connected, or went away."""


@dataclass
class Line:
    link_id: uuid.UUID
    user_id: uuid.UUID
    name: str
    ws: WebSocket
    heard: float = field(default_factory=time.monotonic)
    agents: list[dict[str, Any]] = field(default_factory=list)
    asks: dict[str, asyncio.Queue] = field(default_factory=dict)
    # Projects from away (projects.py): the app's build while it may be opened,
    # the pages open now, the files asked for, and when news was last passed on.
    projects: str | None = None
    pages: dict[str, Any] = field(default_factory=dict)
    files: dict[str, asyncio.Queue] = field(default_factory=dict)
    news: list[float] = field(default_factory=list)
    asked: list[float] = field(default_factory=list)
    # It may book appointments in a browser of its own (app/booking/hands.py).
    hands: bool = False
    send_lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    async def send(self, msg: dict[str, Any]) -> None:
        async with self.send_lock:
            await self.ws.send_text(json.dumps(msg, separators=(",", ":")))

    def takes_tools(self, agent: str) -> bool:
        return any(a["id"] == agent and a.get("tools") is True for a in self.agents)

    def offers(self, agent: str, model: str) -> bool:
        return any(a["id"] == agent and any(m["id"] == model for m in a["models"]) for a in self.agents)


_lines: dict[uuid.UUID, Line] = {}
_bad: dict[str, list[float]] = {}


def reset() -> None:
    """Tests."""
    _lines.clear()
    _bad.clear()


def of(user_id: uuid.UUID) -> list[Line]:
    """This person's computers that are connected now. By their user id and nothing else."""
    return [line for line in _lines.values() if line.user_id == user_id]


def online(link_id: uuid.UUID) -> Line | None:
    return _lines.get(link_id)


async def drop(link_id: uuid.UUID, code: int = CLOSE_REVOKED) -> None:
    line = _lines.pop(link_id, None)
    if line is not None:
        _give_up(line)
        await _close(line.ws, code)


# ------------------------------------------------------------------ one question


class Ask:
    """One question to a computer, from asking to its answer. While the agent
    there waits for a tool the answer stays open; :meth:`result` lets it go on."""

    def __init__(self, line: Line) -> None:
        self.line = line
        self.id = uuid.uuid4().hex
        self._queue: asyncio.Queue = asyncio.Queue()
        self._done = False
        self._size = 0

    async def start(self, *, agent: str, model: str, effort: str | None, system: str, prompt: str, tools: list[dict[str, Any]] | None = None) -> None:
        msg: dict[str, Any] = {"t": "ask", "id": self.id, "agent": agent, "model": model, "system": system, "prompt": prompt}
        if effort:
            msg["effort"] = effort
        if tools:
            msg["tools"] = tools
        self.line.asks[self.id] = self._queue
        await self._send(msg)

    async def result(self, call: str, text: str) -> None:
        await self._send({"t": "result", "id": self.id, "call": call, "s": text})

    async def _send(self, msg: dict[str, Any]) -> None:
        try:
            await self.line.send(msg)
        except Exception as e:  # noqa: BLE001 - any failure to send is a dead line
            self._over()
            raise Offline() from e

    async def next(self, timeout_s: float) -> tuple[str, Any]:
        """``("text", piece)``, ``("think", piece)``, ``("call", frame)``, and
        last ``("end", frame)``. ``asyncio.TimeoutError`` when nothing came."""
        item = await asyncio.wait_for(self._queue.get(), timeout=timeout_s)
        if item is None:
            self._over()
            raise Offline()
        kind, value = item
        if kind == "end":
            self._over()
        elif kind != "call":
            self._size += len(value)
            if self._size > MAX_ANSWER:
                await self.stop()
                return "end", {"ok": False, "error": "The answer was too long to pass on."}
        return kind, value

    def _over(self) -> None:
        self._done = True
        self.line.asks.pop(self.id, None)

    async def stop(self) -> None:
        """Tells the computer to stop, unless it has ended. Safe to call twice."""
        if self._done:
            return
        self._over()
        try:
            await asyncio.shield(self.line.send({"t": "stop", "id": self.id}))
        except Exception:  # noqa: BLE001 - a dead line has stopped anyway
            pass


def _give_up(line: Line) -> None:
    from . import projects

    projects.gone(line)
    from app.booking import hands

    hands.gone(line)
    for queue in line.asks.values():
        queue.put_nowait(None)


# ------------------------------------------------------------------ the computer's side


def _text(v: Any, limit: int) -> str:
    return " ".join(v.split())[:limit] if isinstance(v, str) else ""


def clean_agents(raw: Any) -> list[dict[str, Any]]:
    """Only the fields we know, at sizes we choose."""
    out: list[dict[str, Any]] = []
    for a in raw[:MAX_AGENTS] if isinstance(raw, list) else []:
        if not isinstance(a, dict) or not isinstance(a.get("id"), str) or not _AGENT.match(a["id"]) or any(o["id"] == a["id"] for o in out):
            continue
        models: dict[str, dict[str, Any]] = {}
        for m in a["models"][:MAX_MODELS] if isinstance(a.get("models"), list) else []:
            if isinstance(m, dict) and isinstance(m.get("id"), str) and _MODEL.match(m["id"]):
                models.setdefault(m["id"], {"id": m["id"], "name": _text(m.get("name"), 80) or m["id"], "effort": m.get("effort") is True})
        if models:
            out.append({"id": a["id"], "name": _text(a.get("name"), 40) or a["id"], "tools": a.get("tools") is True, "models": list(models.values())})
    return out


async def _close(ws: WebSocket, code: int) -> None:
    try:
        await ws.close(code=code)
    except Exception:  # noqa: BLE001
        pass


def _caller(ws: WebSocket) -> str:
    """Who is dialling, for counting wrong hellos: the same spoof-resistant
    address the rate limiter uses (behind nginx the peer is nginx itself)."""
    from app.auth.audit import request_meta

    try:
        ip, _ua = request_meta(ws)  # type: ignore[arg-type]  # reads .headers and .client only
    except Exception:  # noqa: BLE001
        ip = ""
    return ip or (ws.client.host if ws.client else "?")


def _too_many_bad(ip: str, now: float) -> bool:
    hits = [t for t in _bad.get(ip, []) if now - t < BAD_WINDOW_S]
    if hits:
        _bad[ip] = hits
    else:
        _bad.pop(ip, None)
    return len(hits) >= MAX_BAD_HELLOS


def _note_bad(ip: str, now: float) -> None:
    if len(_bad) > 5000:
        _bad.clear()
    _bad.setdefault(ip, []).append(now)


async def _known(link_id: uuid.UUID, key: str) -> tuple[uuid.UUID, str] | None:
    """``(owner, name)`` when this is a computer someone allowed. Its own short session."""
    import hmac

    from app.auth.models import User
    from app.database import SessionLocal

    from .models import ComputerLink
    from .service import may_have

    async with SessionLocal() as db:
        row = await db.get(ComputerLink, link_id)
        if row is None or not hmac.compare_digest(row.key_hash, digest(key)):
            return None
        user = await db.get(User, row.user_id)
        if user is None or not may_have(user):
            return None
        row.last_seen_at = datetime.now(timezone.utc)
        await db.commit()
        return row.user_id, row.name


async def _seen(link_id: uuid.UUID) -> None:
    from app.database import SessionLocal

    from .models import ComputerLink

    try:
        async with SessionLocal() as db:
            row = await db.get(ComputerLink, link_id)
            if row is not None:
                row.last_seen_at = datetime.now(timezone.utc)
                await db.commit()
    except Exception:  # noqa: BLE001 - only a "last seen"
        logger.exception("saving computer %s failed", link_id)


async def _forget(link_id: uuid.UUID) -> None:
    from app.database import SessionLocal

    from .models import ComputerLink

    async with SessionLocal() as db:
        row = await db.get(ComputerLink, link_id)
        if row is not None:
            await db.delete(row)
            await db.commit()


async def serve(ws: WebSocket) -> None:
    """One computer's connection, start to finish."""
    from . import disabled

    await ws.accept()
    ip, now = _caller(ws), time.monotonic()
    if _too_many_bad(ip, now):
        await _close(ws, CLOSE_BUSY)
        return
    try:
        raw = await asyncio.wait_for(ws.receive_text(), timeout=HELLO_S)
        hello = json.loads(raw) if len(raw) <= 4096 else None
        link_id, key = uuid.UUID(str(hello["id"])), hello["key"]
        if hello.get("t") != "hello" or not isinstance(key, str) or not (16 <= len(key) <= 256):
            raise ValueError("hello")
    except (asyncio.TimeoutError, WebSocketDisconnect, ValueError, KeyError, TypeError, RuntimeError):
        _note_bad(ip, now)
        await _close(ws, CLOSE_BAD)
        return
    known = None if disabled() else await _known(link_id, key)
    if known is None:
        _note_bad(ip, now)
        await _close(ws, CLOSE_REVOKED)
        return
    await drop(link_id, CLOSE_REPLACED)  # the same computer dialled again: the newer line wins
    line = Line(link_id=link_id, user_id=known[0], name=known[1], ws=ws)
    _lines[link_id] = line
    pinger = asyncio.create_task(_ping(line))
    try:
        await line.send({"t": "welcome", "ping": int(PING_S)})
        while True:
            raw = await asyncio.wait_for(ws.receive_text(), timeout=SILENT_S)
            line.heard = time.monotonic()
            if len(raw) > MAX_FRAME:
                continue
            try:
                msg = json.loads(raw)
            except ValueError:
                continue
            if isinstance(msg, dict):
                await _heard(line, msg)
    except (WebSocketDisconnect, asyncio.TimeoutError, RuntimeError):
        pass
    except Exception:  # noqa: BLE001
        logger.exception("computer %s line failed", link_id)
    finally:
        pinger.cancel()
        if _lines.get(link_id) is line:
            _lines.pop(link_id, None)
        _give_up(line)
        await _seen(link_id)
        await _close(ws, 1000)


async def _ping(line: Line) -> None:
    try:
        while True:
            await asyncio.sleep(PING_S)
            await line.send({"t": "ping"})
    except Exception:  # noqa: BLE001 - the reader notices a dead line
        return


async def _heard(line: Line, msg: dict[str, Any]) -> None:
    t = msg.get("t")
    if t in ("text", "think", "call", "end"):
        queue = line.asks.get(str(msg.get("id")))
        if queue is None:
            return
        if t in ("call", "end"):
            queue.put_nowait((t, msg))
        elif isinstance(msg.get("s"), str) and msg["s"]:
            queue.put_nowait((t, msg["s"]))
    elif t in ("projects", "data", "close", "file", "news", "asks"):
        from . import projects

        await projects.heard(line, msg)
    elif t in ("hands", "handed", "hand_done", "hand_view", "hand_window"):
        from app.booking import hands

        await hands.heard(line, msg)
    elif t == "models":
        agents = clean_agents(msg.get("agents"))
        if agents != line.agents:
            line.agents = agents
            from . import service

            await service.keep_models(line.user_id)
    elif t == "forget":
        await _forget(line.link_id)
        await drop(line.link_id)
    elif t == "ping":
        await line.send({"t": "pong"})
