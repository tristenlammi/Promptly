"""A computer without an agent of its own, using the ones on another of the
same person's computers.

The Promptly app on the second computer (its browser's side chat) sends a
message here; it is asked on the first one's line (``link.py``) exactly as a
chat message is, and what the agent there says and which tools it wants go
back. Those tools are the second computer's: nothing of the first is touched
but the agent, which works in an empty folder there and knows no other tools.

``POST /borrow`` gives the app, through Promptly's own page where the person
is signed in, a ticket for one connection. Then::

    pc2 -> {"t":"hello","ticket","link"?}     its own link, when it lends too: that one is left out
    srv -> {"t":"welcome"}
    srv -> {"t":"offers","computers":[{"id","name","agents":[{"id","name","models":[...]}]}]}   again when it changes
    pc2 -> {"t":"ask","id","computer","agent","model","effort"?,"system","prompt","tools"?}
    srv -> {"t":"text"|"think","id","s"} | {"t":"call","id","call","name","args"}
    pc2 -> {"t":"result","id","call","s"} | {"t":"stop","id"}
    srv -> {"t":"end","id","ok",...}
    srv -> {"t":"places","computers":[{"id","name","page"}],"asleep":[{"id","name","seen"}]}   whose projects it
           may open (``projects.py``), its own left out; again when that changes
    pc2 -> {"t":"ticket","id"}
    srv -> {"t":"ticket","id","ticket"}       for one connection to one of those
    either side -> {"t":"ping"} / {"t":"pong"}

Only ever the person's own computers: the lines are looked up by the user the
ticket was made for, and nothing a frame says changes whose they are. Signing
out of the page the ticket came from ends the connection.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import secrets
import time
import uuid
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect

from . import disabled, link, projects
from .core import EFFORTS, HOLD_S, MAX_PROMPT_CHARS, OFFLINE, RUN_TIMEOUT_S

logger = logging.getLogger("promptly.computer_models.borrow")

TICKET_S = 60.0
LOOK_S = 3.0
# How often it is asked whether the person may still.
ALLOWED_S = 60.0
AT_ONCE = 2
MAX_LINES = 5  # per person
MAX_TOOLS = 64
MAX_TICKETS, TICKETS_S = 60, 60.0  # one line may ask for so many in that time
MAX_RESULT = 200_000
_ID = re.compile(r"^[A-Za-z0-9_\-]{1,64}$")
_TOOL = re.compile(r"^[A-Za-z0-9_\-]{1,100}$")

_tickets: dict[str, tuple[projects.Who, float]] = {}
_open: dict[uuid.UUID, int] = {}


def reset() -> None:
    """Tests."""
    _tickets.clear()
    _open.clear()


def ticket(who: projects.Who) -> str:
    now = time.monotonic()
    for k in [k for k, (_, until) in _tickets.items() if until < now]:
        del _tickets[k]
    t = secrets.token_urlsafe(32)
    _tickets[link.digest(t)] = (who, now + TICKET_S)
    return t


def redeem(t: str) -> projects.Who | None:
    who, until = _tickets.pop(link.digest(t), (None, 0.0))
    return who if until >= time.monotonic() else None


def offers(user_id: uuid.UUID, but: str | None) -> list[dict[str, Any]]:
    """The person's other computers and what they offer; only agents that take tools."""
    out = []
    for line in sorted(link.of(user_id), key=lambda x: (x.name, str(x.link_id))):
        agents = [{"id": a["id"], "name": a["name"], "models": a["models"]} for a in line.agents if a.get("tools") is True]
        if agents and str(line.link_id) != but:
            out.append({"id": str(line.link_id), "name": line.name, "agents": agents})
    return out


def _tools(raw: Any) -> list[dict[str, Any]]:
    out = []
    for t in raw[:MAX_TOOLS] if isinstance(raw, list) else []:
        if isinstance(t, dict) and isinstance(t.get("name"), str) and _TOOL.match(t["name"]):
            params = t.get("parameters")
            out.append({
                "name": t["name"],
                "description": str(t.get("description") or "")[:4000],
                "parameters": params if isinstance(params, dict) else {"type": "object", "properties": {}},
            })
    return out


class _Borrower:
    def __init__(self, ws: WebSocket, who: projects.Who, own: str | None) -> None:
        self.ws, self.who, self.user_id, self.own = ws, who, who.user_id, own
        self.lock = asyncio.Lock()
        self.asks: dict[str, link.Ask] = {}
        self.tasks: set[asyncio.Task] = set()
        self.tickets: list[float] = []

    async def send(self, msg: dict[str, Any]) -> None:
        async with self.lock:
            await self.ws.send_text(json.dumps(msg, separators=(",", ":")))

    async def watch(self) -> None:
        """Says what there is, and again when that changes. Ends the connection of somebody who may no longer."""
        told, asked = None, time.monotonic()
        places, there, looked = None, None, 0.0
        try:
            while True:
                now = offers(self.user_id, self.own)
                if now != told:
                    await self.send({"t": "offers", "computers": now})
                    told = now
                # Who is asleep is in the database: asked again when somebody came or went, and now and then.
                can = [c for c in projects.open_now(self.user_id) if c["id"] != self.own]
                if can != there or time.monotonic() - looked > ALLOWED_S:
                    there, looked = can, time.monotonic()
                    now_places = {"computers": can, "asleep": [c for c in await projects.not_now(self.user_id) if c["id"] != self.own]}
                    if now_places != places:
                        await self.send({"t": "places", **now_places})
                        places = now_places
                await asyncio.sleep(LOOK_S)
                if time.monotonic() - asked > ALLOWED_S:
                    asked = time.monotonic()
                    if not await projects._still(self.who):
                        await link._close(self.ws, link.CLOSE_REVOKED)
                        return
                    await self.send({"t": "ping"})
        except Exception:  # noqa: BLE001 - the reader notices a dead line
            return

    def begin(self, msg: dict[str, Any]) -> None:
        task = asyncio.create_task(self.answer(msg))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def answer(self, msg: dict[str, Any]) -> None:
        aid = msg.get("id")
        if not isinstance(aid, str) or not _ID.match(aid) or aid in self.asks:
            return

        async def end(**kw: Any) -> None:
            await self.send({"t": "end", "id": aid, **kw})

        try:
            system, prompt = msg.get("system"), msg.get("prompt")
            if not isinstance(system, str) or not isinstance(prompt, str) or not prompt.strip():
                return await end(ok=False, error="There was nothing to answer.")
            if len(system) + len(prompt) > MAX_PROMPT_CHARS:
                return await end(ok=False, error="This chat has become too long. Start a new one.")
            if len(self.asks) >= AT_ONCE:
                return await end(ok=False, error="It is still answering another message. Try again in a moment.")
            agent, model = str(msg.get("agent")), str(msg.get("model"))
            line = next((x for x in link.of(self.user_id) if str(x.link_id) == msg.get("computer") and str(x.link_id) != self.own), None)
            if line is None or not await projects._still(self.who):
                return await end(ok=False, error=OFFLINE)
            if not line.takes_tools(agent) or not line.offers(agent, model):
                return await end(ok=False, error=f"{line.name} doesn't offer that model any more. Choose another one.")
            effort = msg.get("effort")
            ask = link.Ask(line)
            self.asks[aid] = ask
            try:
                await ask.start(agent=agent, model=model, effort=effort if effort in EFFORTS else None, system=system, prompt=prompt, tools=_tools(msg.get("tools")))
                waits = False
                while True:
                    kind, value = await ask.next(HOLD_S if waits else RUN_TIMEOUT_S)
                    if kind == "end":
                        ok = value.get("ok") is True
                        return await end(ok=ok, **({k: value[k] for k in ("in", "out") if isinstance(value.get(k), int)} if ok else {"error": str(value.get("error") or "It stopped.")[:500]}))
                    waits = kind == "call"
                    if kind == "call":
                        await self.send({"t": "call", "id": aid, "call": str(value.get("call"))[:64], "name": str(value.get("name"))[:100], "args": value.get("args") if isinstance(value.get("args"), dict) else {}})
                    else:
                        await self.send({"t": kind, "id": aid, "s": value})
            finally:
                self.asks.pop(aid, None)
                await asyncio.shield(ask.stop())
        except link.Offline:
            await end(ok=False, error=OFFLINE)
        except asyncio.TimeoutError:
            await end(ok=False, error="It took too long and was stopped.")
        except (WebSocketDisconnect, RuntimeError):
            return

    async def heard(self, msg: dict[str, Any]) -> None:
        t = msg.get("t")
        if t == "ask":
            self.begin(msg)
        elif t == "ping":
            await self.send({"t": "pong"})
        elif t == "ticket" and isinstance(msg.get("id"), str) and _ID.match(msg["id"]):
            now = time.monotonic()
            self.tickets = [x for x in self.tickets if now - x < TICKETS_S]
            if len(self.tickets) < MAX_TICKETS:
                self.tickets.append(now)
                await self.send({"t": "ticket", "id": msg["id"], "ticket": ticket(self.who)})
        elif t in ("result", "stop") and (ask := self.asks.get(str(msg.get("id")))) is not None:
            if t == "stop":
                ask._queue.put_nowait(("end", {"ok": False, "error": "stopped"}))
                await ask.stop()
            elif isinstance(msg.get("s"), str):
                try:
                    await ask.result(str(msg.get("call"))[:64], msg["s"][:MAX_RESULT])
                except link.Offline:
                    ask._queue.put_nowait(None)

    async def close(self) -> None:
        for task in list(self.tasks):
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)


async def serve(ws: WebSocket) -> None:
    await ws.accept()
    ip, now = link._caller(ws), time.monotonic()
    if link._too_many_bad(ip, now):
        return await link._close(ws, link.CLOSE_BUSY)
    try:
        raw = await asyncio.wait_for(ws.receive_text(), timeout=link.HELLO_S)
        hello = json.loads(raw) if len(raw) <= 4096 else None
        who = redeem(str(hello["ticket"])) if hello.get("t") == "hello" else None
        own = hello.get("link")
    except (asyncio.TimeoutError, WebSocketDisconnect, ValueError, KeyError, TypeError, AttributeError, RuntimeError):
        who, own = None, None
    if who is None:
        link._note_bad(ip, now)
        return await link._close(ws, link.CLOSE_BAD)
    user_id = who.user_id
    if disabled() or not await projects._still(who):
        return await link._close(ws, link.CLOSE_REVOKED)
    if _open.get(user_id, 0) >= MAX_LINES:
        return await link._close(ws, link.CLOSE_BUSY)
    _open[user_id] = _open.get(user_id, 0) + 1
    me = _Borrower(ws, who, own if isinstance(own, str) else None)
    watcher = None
    try:
        await me.send({"t": "welcome"})
        watcher = asyncio.create_task(me.watch())
        while True:
            raw = await asyncio.wait_for(ws.receive_text(), timeout=link.SILENT_S)
            # Text can grow sixfold on its way into JSON; a prompt is measured again above.
            if len(raw) > 4 * 1024 * 1024:
                continue
            try:
                msg = json.loads(raw)
            except ValueError:
                continue
            if isinstance(msg, dict):
                await me.heard(msg)
    except (WebSocketDisconnect, asyncio.TimeoutError, RuntimeError):
        pass
    except Exception:  # noqa: BLE001
        logger.exception("a borrowing computer's line failed")
    finally:
        if watcher is not None:
            watcher.cancel()
        await me.close()
        if (left := _open.get(user_id, 1) - 1) > 0:
            _open[user_id] = left
        else:
            _open.pop(user_id, None)
        await link._close(ws, 1000)
