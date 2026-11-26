"""The live preview's ops, for the stand-in computer in ``projects_fake.py``.

Like everything else there, nothing is real: a "folder of pages" is the
folder's dictionary of files, and an "app on a port" is a function a test
gives (``runner.preview.apps[5173] = fn``) that turns a request into an
answer. The shapes are the contract's ("Additions: the live preview"):

    preview.open   {port? | static_dir? | command?, base?, wait_s?}
    preview.close  {}
    preview.status {}
    preview.fetch  {preview, method, path, headers, body?, length?, more?, upgrade?}
    preview.read   {preview, stream, wait_ms?}
    preview.write  {preview, stream, body, end?}
    preview.drop   {preview, stream}

An app function is ``fn(ask) -> Answer`` where ``ask`` is a dict (``method``,
``path``, ``headers`` as a list of pairs, ``body`` bytes).
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import struct
from dataclasses import dataclass, field
from typing import Any

PIECE = 256 * 1024
OPS = frozenset({"preview.open", "preview.close", "preview.status", "preview.fetch", "preview.read", "preview.write", "preview.drop"})
_NEVER = {"host", "hostname", "url", "uri", "address", "addr", "ip", "target", "scheme", "origin", "socket", "container"}
_TYPES = {"html": "text/html; charset=utf-8", "css": "text/css; charset=utf-8", "js": "text/javascript; charset=utf-8", "json": "application/json; charset=utf-8", "txt": "text/plain; charset=utf-8", "svg": "image/svg+xml"}


@dataclass
class Answer:
    status: int = 200
    headers: list[list[str]] = field(default_factory=lambda: [["Content-Type", "text/html; charset=utf-8"]])
    body: bytes = b""
    # Pieces sent one per read, after ``body`` (an event stream). A piece of None: wait to be released.
    pieces: list[bytes | None] | None = None
    # The body never ends by itself (the reader has to let go of it).
    endless: bool = False


@dataclass
class _Stream:
    queue: list[bytes | None]
    endless: bool = False
    gate: asyncio.Event = field(default_factory=asyncio.Event)
    # A request whose body is still arriving.
    ask: dict[str, Any] | None = None
    owed: int = 0
    # A WebSocket: bytes written by the server are frames to answer.
    socket: bool = False
    inbox: bytearray = field(default_factory=bytearray)


class PreviewSide:
    """One stand-in computer's previews: one per folder, as on the real one."""

    def __init__(self) -> None:
        # port -> app function. What "is listening in the sandbox".
        self.apps: dict[int, Any] = {}
        # command -> (port, app): a dev server a preview can start.
        self.commands: dict[str, tuple[int, Any]] = {}
        # folder id -> {"id", "mode", "port", "static_dir", "command"}
        self.open: dict[str, dict[str, Any]] = {}
        self.streams: dict[str, _Stream] = {}
        # Every request an app (or a folder of pages) was asked, as the helper would send it.
        self.asked: list[dict[str, Any]] = []
        self.started: list[dict[str, Any]] = []
        self.stopped: list[str] = []
        self.dropped: list[str] = []
        self._n = 0

    def _name(self, prefix: str) -> str:
        self._n += 1
        return f"{prefix}{self._n}_0000beef"

    def release(self) -> None:
        for s in self.streams.values():
            s.gate.set()

    # ------------------------------------------------------------------ the ops

    async def do(self, runner: Any, rid: str, op: str, args: dict[str, Any], msg: dict[str, Any], folder: dict[str, Any]) -> None:
        fid = str(msg.get("folder"))

        async def no(error: str, code: str) -> None:
            await runner._finish(rid, ok=False, error=error, code=code)

        async def yes(data: dict[str, Any]) -> None:
            await runner._finish(rid, ok=True, data=data)

        if any(k.lower() in _NEVER for k in args):
            await no("A preview only ever reaches the app inside the project's own sandbox. It can't be pointed anywhere else.", "refused")
            return
        if str(msg.get("sandbox") or "").startswith("sandbox_c_"):
            await no("That sandbox doesn't belong to that folder.", "no_sandbox")
            return
        if op == "preview.status":
            await yes({"preview": self._describe(self.open[fid]) if fid in self.open else None, "ports": sorted(self.apps)})
            return
        if op == "preview.close":
            await yes({"closed": self._close(fid)})
            return
        if op == "preview.open":
            await self._open(fid, args, folder, yes, no)
            return
        mine = self.open.get(fid)
        if mine is None or args.get("preview") != mine["id"]:
            await no("No preview is open in that sandbox.", "no_preview")
            return
        if op == "preview.fetch":
            await self._fetch(mine, args, folder, yes, no)
        elif op == "preview.read":
            await self._read(args, yes, no)
        elif op == "preview.write":
            await self._write(mine, args, yes, no)
        elif op == "preview.drop":
            sid = str(args.get("stream"))
            if self.streams.pop(sid, None) is None:
                await no("That response is not open any more.", "no_stream")
            else:
                self.dropped.append(sid)
                await yes({"dropped": True})

    def _describe(self, mine: dict[str, Any]) -> dict[str, Any]:
        out: dict[str, Any] = {"preview": mine["id"], "mode": mine["mode"], "log": ""}
        if mine["mode"] == "port":
            out |= {"port": mine["port"], "listening": mine["port"] in self.apps}
        else:
            out |= {"static_dir": mine["static_dir"], "listening": True}
        if mine.get("command"):
            out |= {"running": mine["port"] in self.apps, "exit": None, "log": f"ready on http://localhost:{mine['port']}\n"}
        else:
            out |= {"running": None, "exit": None}
        return out

    def _close(self, fid: str) -> bool:
        mine = self.open.pop(fid, None)
        if mine is None:
            return False
        if mine.get("command"):
            self.apps.pop(mine["port"], None)
            self.stopped.append(mine["command"])
        self.streams.clear()
        return True

    async def _open(self, fid: str, args: dict[str, Any], folder: dict[str, Any], yes: Any, no: Any) -> None:
        port, command, static_dir = args.get("port"), args.get("command"), args.get("static_dir")
        if port is not None and not (isinstance(port, int) and not isinstance(port, bool) and 1024 <= port <= 65535):
            await no("A preview can only be of a port from 1024 to 65535 inside the project's own sandbox.", "refused")
            return
        if static_dir is not None and (port is not None or command is not None):
            await no("A preview is of a folder of pages or of a running app, not both.", "refused")
            return
        if static_dir is None and port is None and command is None:
            await no("Say what to show: a port, a command that starts the app, or a folder of pages.", "refused")
            return
        self._close(fid)
        self.started.append(dict(args))
        mine: dict[str, Any] = {"id": self._name("pv"), "mode": "port", "port": port, "static_dir": None, "command": None}
        if static_dir is not None:
            parts = [p for p in str(static_dir).split("/") if p]
            if ".." in parts or str(static_dir).startswith("/") or "\\" in str(static_dir) or ":" in str(static_dir):
                await no("That is outside the folder.", "outside")
                return
            if any(p.startswith(".") for p in parts):
                await no("That folder can't be shown as a preview.", "refused")
                return
            under = "/".join(parts)
            if under and not any(f.startswith(under + "/") for f in folder["files"]):
                await no("No such folder.", "not_found")
                return
            mine |= {"mode": "static", "static_dir": under, "port": None}
        elif command is not None:
            known = self.commands.get(command)
            if known is None:
                await no("The command ended straight away (exit 127) instead of staying up. It said: sh: 1: command not found", "preview_failed")
                return
            self.apps[known[0]] = known[1]
            mine |= {"port": known[0], "command": command}
        self.open[fid] = mine
        await yes(self._describe(mine))

    @staticmethod
    def _head(status: int, headers: list[list[str]], first: bytes, done: bool, stream: str | None, **more: Any) -> dict[str, Any]:
        out: dict[str, Any] = {"status": status, "headers": headers, "body": base64.b64encode(first).decode(), "done": done, **more}
        if stream is not None:
            out["stream"] = stream
        return out

    def _answer(self, answer: Answer) -> dict[str, Any]:
        """An app's answer as ``preview.fetch`` gives it: the head, the first piece, and a stream for the rest."""
        body = answer.body
        queue: list[bytes | None] = [body[i : i + PIECE] for i in range(PIECE, len(body), PIECE)]
        queue += list(answer.pieces or [])
        first = body[:PIECE]
        if not queue and not answer.endless:
            return self._head(answer.status, answer.headers, first, True, None)
        sid = self._name("s")
        self.streams[sid] = _Stream(queue=queue, endless=answer.endless)
        return self._head(answer.status, answer.headers, first, False, sid)

    def _static(self, mine: dict[str, Any], ask: dict[str, Any], folder: dict[str, Any]) -> Answer:
        plain = [["content-type", "text/plain; charset=utf-8"], ["cache-control", "no-store"]]
        if ask["method"] not in ("GET", "HEAD"):
            return Answer(405, plain, b"This preview is a folder of pages: it can only be read.")
        from urllib.parse import unquote

        path = unquote(ask["path"].split("?", 1)[0])
        rel = path.lstrip("/")
        if rel == "" or rel.endswith("/"):
            rel += "index.html"
        whole = f"{mine['static_dir']}/{rel}" if mine["static_dir"] else rel
        parts = whole.split("/")
        if any(p in ("", ".", "..") or p.startswith(".") for p in parts) or "\\" in whole or ":" in whole:
            return Answer(404, plain, b"Nothing to show at that address.")
        files: dict[str, str] = folder["files"]
        if whole not in files:
            if not path.endswith("/") and any(f.startswith(whole + "/") for f in files):
                return Answer(301, [["location", path + "/"], ["cache-control", "no-store"]], b"")
            return Answer(404, plain, b"Nothing to show at that address.")
        data = files[whole].encode()
        kind = _TYPES.get(whole.rsplit(".", 1)[-1].lower(), "application/octet-stream")
        return Answer(200, [["content-type", kind], ["content-length", str(len(data))], ["cache-control", "no-store"]], b"" if ask["method"] == "HEAD" else data)

    async def _fetch(self, mine: dict[str, Any], args: dict[str, Any], folder: dict[str, Any], yes: Any, no: Any) -> None:
        path, method = str(args.get("path", "")), str(args.get("method", "GET"))
        if not path.startswith("/") or path.startswith("//") or any(not (0x21 <= ord(c) <= 0x7E) for c in path) or method in ("CONNECT", "TRACE") or not method.isupper():
            await no("A preview request names a path inside the app, starting with one /. It can't name another place.", "refused")
            return
        headers = [[str(h[0]), str(h[1])] for h in args.get("headers") or []]
        if any("\r" in v or "\n" in v or "\r" in k or "\n" in k for k, v in headers):
            await no("A header of that request is not one that can be sent on.", "refused")
            return
        first = base64.b64decode(args.get("body") or "")
        ask = {"method": method, "path": path, "headers": headers, "body": first, "upgrade": args.get("upgrade") is True}
        length = int(args.get("length", len(first)))
        if args.get("more") is True and len(first) < length:
            sid = self._name("s")
            self.streams[sid] = _Stream(queue=[], ask=ask, owed=length - len(first))
            await yes({"stream": sid, "sending": True})
            return
        await self._serve(mine, ask, folder, yes, no)

    async def _serve(self, mine: dict[str, Any], ask: dict[str, Any], folder: dict[str, Any], yes: Any, no: Any) -> None:
        self.asked.append(ask)
        if mine["mode"] == "static":
            await yes(self._answer(self._static(mine, ask, folder)))
            return
        app = self.apps.get(mine["port"])
        if app is None:
            await no(f"Nothing is answering on port {mine['port']} in the sandbox.", "not_listening")
            return
        if ask["upgrade"]:
            key = next((v for k, v in ask["headers"] if k.lower() == "sec-websocket-key"), "")
            accept = base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
            wanted = next((v for k, v in ask["headers"] if k.lower() == "sec-websocket-protocol"), "")
            head = [["Upgrade", "websocket"], ["Connection", "Upgrade"], ["Sec-WebSocket-Accept", accept]]
            if wanted:
                head.append(["Sec-WebSocket-Protocol", wanted.split(",")[0].strip()])
            sid = self._name("s")
            self.streams[sid] = _Stream(queue=[server_frame(1, b"hello from the app")], endless=True, socket=True)
            await yes({"status": 101, "headers": head, "body": "", "done": False, "stream": sid, "upgraded": True})
            return
        answer = app(ask)
        if asyncio.iscoroutine(answer):
            answer = await answer
        await yes(self._answer(answer))

    async def _read(self, args: dict[str, Any], yes: Any, no: Any) -> None:
        sid = str(args.get("stream"))
        s = self.streams.get(sid)
        if s is None:
            await no("That response is not open any more.", "no_stream")
            return
        wait = min(int(args.get("wait_ms", 15000)), 25000) / 1000
        if s.queue and s.queue[0] is None:
            # Held until a test lets it go.
            try:
                await asyncio.wait_for(s.gate.wait(), timeout=wait)
                s.queue.pop(0)
            except asyncio.TimeoutError:
                await yes({"body": "", "done": False})
                return
        if not s.queue:
            if s.endless:
                try:
                    await asyncio.wait_for(s.gate.wait(), timeout=min(wait, 0.05))
                    s.gate.clear()
                except asyncio.TimeoutError:
                    pass
                if not s.queue:
                    await yes({"body": "", "done": False})
                    return
            else:
                self.streams.pop(sid, None)
                await yes({"body": "", "done": True})
                return
        piece = s.queue.pop(0) or b""
        done = not s.queue and not s.endless
        if done:
            self.streams.pop(sid, None)
        await yes({"body": base64.b64encode(piece).decode(), "done": done})

    async def _write(self, mine: dict[str, Any], args: dict[str, Any], yes: Any, no: Any) -> None:
        sid = str(args.get("stream"))
        s = self.streams.get(sid)
        if s is None:
            await no("That response is not open any more.", "no_stream")
            return
        data = base64.b64decode(args.get("body") or "")
        if s.socket:
            # Frames from the server's end of the socket: each text message is said back in capitals.
            s.inbox += data
            for opcode, payload in client_frames(s.inbox):
                if opcode == 1:
                    s.queue.append(server_frame(1, payload.upper()))
                elif opcode == 8:
                    s.queue.append(server_frame(8, payload[:2]))
                    s.endless = False
            s.gate.set()
            if args.get("end") is True:
                self.streams.pop(sid, None)
            await yes({"done": args.get("end") is True})
            return
        if s.ask is None or len(data) > s.owed:
            self.streams.pop(sid, None)
            await no("That request's body does not add up.", "refused")
            return
        s.ask["body"] += data
        s.owed -= len(data)
        if s.owed > 0:
            await yes({"sending": True, "left": s.owed})
            return
        ask = s.ask
        self.streams.pop(sid, None)
        folder: dict[str, Any] = {"files": {}}
        await self._serve(mine, ask, folder, yes, no)


def server_frame(opcode: int, payload: bytes) -> bytes:
    """A WebSocket frame as a server sends it (not masked)."""
    n = len(payload)
    head = bytes([0x80 | opcode])
    if n < 126:
        head += bytes([n])
    elif n < 65536:
        head += bytes([126]) + struct.pack(">H", n)
    else:
        head += bytes([127]) + struct.pack(">Q", n)
    return head + payload


def client_frames(buf: bytearray) -> list[tuple[int, bytes]]:
    """Whole (masked) frames from a client, taken off the front of ``buf``. A frame that
    is not masked is a protocol error for a real server; here it is a failed test."""
    out: list[tuple[int, bytes]] = []
    while len(buf) >= 2:
        opcode, n, at = buf[0] & 0x0F, buf[1] & 0x7F, 2
        assert buf[1] & 0x80, "a client's frame must be masked"
        if n == 126:
            if len(buf) < 4:
                break
            n, at = struct.unpack(">H", buf[2:4])[0], 4
        elif n == 127:
            if len(buf) < 10:
                break
            n, at = struct.unpack(">Q", buf[2:10])[0], 10
        if len(buf) < at + 4 + n:
            break
        key = bytes(buf[at : at + 4])
        payload = bytes(b ^ key[i % 4] for i, b in enumerate(buf[at + 4 : at + 4 + n]))
        del buf[: at + 4 + n]
        out.append((opcode, payload))
    return out
