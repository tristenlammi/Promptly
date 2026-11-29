"""A stand-in for the program on a paired computer (the "runner"), for tests.

It speaks protocol 2 to the real endpoint, ``/api/projects/runner/ws``, through
the app itself (ASGI, in the test's own event loop: no network, no thread).
Nothing in it touches a real disk or runs a real command:

* folders are dictionaries of ``path -> text`` held in memory, and so are
  their checkpoints (``cp.take`` copies the dictionary);
* a command is looked up in ``commands`` and "runs" by sending the output
  chunks written there, then its exit code. A command can be told to wait
  (``hold``) so a test can cancel it or drop the line half way.

Like the real runner it keeps an **outbox**: what a request has printed and how
it ended, by request id, so that after the line drops and it dials back in,
the server can ask what became of a request and hear what it missed.

It can also misbehave on purpose (``say`` sends any frame at all), which is
what the hostile-runner tests use.
"""
from __future__ import annotations

import asyncio
import base64
import difflib
import fnmatch
import hashlib
import json
import re
import uuid
from dataclasses import dataclass, field
from typing import Any

import httpx
import pytest

from tests.projects_preview_fake import OPS as PREVIEW_OPS
from tests.projects_preview_fake import PreviewSide

WS_PATH = "/api/projects/runner/ws"
# Every op the server may ask for besides ``folder.pick``. The written
# contract is docs/projects-runner-contract.md.
OPS = frozenset(
    {
        "sandbox.ensure", "fs.read", "fs.read_many", "fs.list_tree", "fs.search", "fs.write", "fs.edit",
        "proc.run", "check.run", "cp.take", "cp.list", "cp.diff", "cp.restore", "view.tree", "view.file",
        "copy.create", "copy.diff", "copy.rebase", "copy.land", "copy.drop", "copy.save", "copy.land_in",
        "preview.services", "fs.put_begin", "fs.put_chunk", "fs.put_end", "fs.put_abort",
    }
    | PREVIEW_OPS
)  # fmt: skip
# What an older Promptly Desktop does not know (``FakeRunner.old``).
NEWER_OPS = frozenset({"preview.services", "fs.put_begin", "fs.put_chunk", "fs.put_end", "fs.put_abort"})
# Never kept in the outbox (the contract's "Not kept").
NOT_KEPT = frozenset({"preview.services", "fs.put_chunk"})
PUT_MAX_BYTES = 20_971_520
PUT_CHUNK_BYTES = 262_144


class Line:
    """One WebSocket to the app, driven as an ASGI client."""

    def __init__(self, ip: str = "203.0.113.9") -> None:
        self.ip = ip
        self._to_app: asyncio.Queue = asyncio.Queue()
        self.from_app: asyncio.Queue = asyncio.Queue()
        self.accepted = False
        self.closed: int | None = None
        self.task: asyncio.Task | None = None

    async def open(self) -> "Line":
        from app.main import app

        scope = {
            "type": "websocket",
            "asgi": {"version": "3.0", "spec_version": "2.3"},
            "http_version": "1.1",
            "scheme": "ws",
            "path": WS_PATH,
            "raw_path": WS_PATH.encode(),
            "query_string": b"",
            "root_path": "",
            "headers": [(b"host", b"test")],
            "client": (self.ip, 50000),
            "server": ("test", 80),
            "subprotocols": [],
            "state": {},
        }
        await self._to_app.put({"type": "websocket.connect"})
        self.task = asyncio.create_task(app(scope, self._to_app.get, self._send))
        _LINES.append(self)
        return self

    async def _send(self, msg: dict[str, Any]) -> None:
        kind = msg["type"]
        if kind == "websocket.accept":
            self.accepted = True
        elif kind == "websocket.send":
            await self.from_app.put(json.loads(msg["text"]))
        elif kind == "websocket.close":
            if self.closed is None:
                self.closed = msg.get("code", 1000)
                await self.from_app.put(None)
                # A real client answers a close by going away.
                await self._to_app.put({"type": "websocket.disconnect", "code": self.closed})

    async def say(self, frame: Any) -> None:
        """Send a frame: a dict as JSON, a str exactly as given."""
        text = frame if isinstance(frame, str) else json.dumps(frame)
        await self._to_app.put({"type": "websocket.receive", "text": text})

    async def hear(self, kind: str | None = None, seconds: float = 3.0) -> dict[str, Any] | None:
        """The next frame from the server (of this kind, skipping others).
        ``None`` when the server closed the line."""
        while True:
            msg = await asyncio.wait_for(self.from_app.get(), timeout=seconds)
            if msg is None or kind is None or msg.get("t") == kind:
                return msg

    async def hang_up(self) -> None:
        """The computer goes away without a word (lid shut, network gone)."""
        if self.closed is None:
            self.closed = 1006
            await self._to_app.put({"type": "websocket.disconnect", "code": 1006})
        await self.ended()

    async def ended(self, seconds: float = 3.0) -> int | None:
        if self.task is not None:
            await asyncio.wait_for(asyncio.shield(self.task), timeout=seconds)
        return self.closed


@dataclass
class Command:
    """What a command "prints" and how it ends."""

    out: list[tuple[str, str]] = field(default_factory=list)  # ("o" | "e", text)
    exit: int = 0
    # Chunks sent before it waits for ``release()`` (None: doesn't wait).
    hold_after: int | None = None
    # Files it leaves changed when it ends (a formatter, a build).
    writes: dict[str, str] = field(default_factory=dict)
    # It ran out of time: no exit code, ``timed_out`` true.
    times_out: bool = False
    # The exit code worked out from the files it ran on (``exit_from(files) -> int``).
    exit_from: Any = None


@dataclass
class _Running:
    task: asyncio.Task
    gate: asyncio.Event
    cancelled: bool = False


_RUNNERS: list["FakeRunner"] = []
_LINES: list[Line] = []


class FakeRunner:
    def __init__(self, name: str = "Sam's PC", platform: str = "windows") -> None:
        self.name, self.platform = name, platform
        self.runner_id: str | None = None
        self.token: str | None = None
        self.line: Line | None = None
        self.welcome: dict[str, Any] | None = None
        # folder id -> {"name": label, "git": bool, "files": {path: text}}
        self.folders: dict[str, dict[str, Any]] = {}
        # What the next folder dialogs "choose": a (label, files) pair, or None for Cancel.
        self.picks: list[tuple[str, dict[str, str]] | None] = []
        self.commands: dict[str, Command] = {}
        # request id -> {"out": [(seq, s, d)], "res": frame | None}
        self.outbox: dict[str, dict[str, Any]] = {}
        # op -> (error, code): make an op fail on purpose.
        self.fail: dict[str, tuple[str, str]] = {}
        # op -> [(error, code), ...]: fail it that many times, then behave.
        self.fail_once: dict[str, list[tuple[str, str]]] = {}
        # Request ids of commands that really ran to their end (each once).
        self.ran: list[str] = []
        # Copies landed in a folder, in the order they landed.
        self.landed: list[str] = []
        # (copy, into): copies landed into another copy (a head's), never into the folder.
        self.landed_in: list[tuple[str, str]] = []
        # Ops this computer answers ``unknown_op`` to (an older Promptly Desktop).
        self.unknown_ops: set[str] = set()
        self.asked: list[dict[str, Any]] = []
        self.heard: list[dict[str, Any]] = []
        # ---- Docker projects and puts (the contract's two newest sections)
        # An older Promptly Desktop: no word about Docker, and the newer ops are unknown.
        self.old = False
        # ``hello.engine.docker``; None: not said.
        self.docker_hello: dict[str, Any] | None = {"available": True, "reason": ""}
        # Set to a code (docker_unavailable | docker_not_ready | docker_wall): what a Docker project's sandbox.ensure answers.
        self.docker_fail: str | None = None
        # The args of every sandbox.ensure, in order.
        self.ensures: list[dict[str, Any]] = []
        # Bytes of files that were put (path -> bytes), by folder id.
        self.blobs: dict[str, dict[str, bytes]] = {}
        # Open puts: id -> {"folder", "path", "size", "sha256", "data", "seq", "last", "part"}.
        self.puts: dict[str, dict[str, Any]] = {}
        # Set: every landing is refused as "changed" though nothing moved, as the real runner does when the files that
        # count as the copy's are not the files that count as the folder's (an ignore rule that leaves out a file the
        # work already holds).
        self.landing_trees_differ = False
        # Ops that arrived while a put was open in that folder and must not have (cp.take, check.run, copy.land).
        self.during_put: list[str] = []
        # Every put op that arrived, in order: (op, put id or path).
        self.put_log: list[tuple[str, str]] = []
        # Set: the next chunk is held until ``put_hold.set()`` (so a test can press Stop in the middle of a put).
        self.put_hold: asyncio.Event | None = None
        self.put_waiting = asyncio.Event()
        self._running: dict[str, _Running] = {}
        self._reader: asyncio.Task | None = None
        # The live preview: apps "listening in the sandbox", and what they were asked.
        self.preview = PreviewSide()
        _RUNNERS.append(self)

    # -------------------------------------------------------------- pairing

    async def pair(self, client, approver_headers: dict[str, str]) -> None:
        """The whole pairing flow, as the desktop app and its owner do it."""
        started = await self.ask_to_pair(client)
        r = await client.post(f"/api/projects/runners/connect/code/{started['code']}/approve", headers=approver_headers)
        assert r.status_code == 200, r.text
        got = await self.collect(client, started)
        assert got["status"] == "approved", got

    async def ask_to_pair(self, client) -> dict[str, Any]:
        r = await client.post("/api/projects/runners/connect/start", json={"name": self.name, "platform": self.platform})
        assert r.status_code == 201, r.text
        return r.json()

    async def collect(self, client, started: dict[str, Any]) -> dict[str, Any]:
        r = await client.post("/api/projects/runners/connect/poll", json={"id": started["id"], "poll_secret": started["poll_secret"]})
        if r.status_code != 200:
            return {"status": f"http {r.status_code}"}
        got = r.json()
        if got.get("status") == "approved":
            self.runner_id, self.token = got["runner_id"], got["token"]
        return got

    # -------------------------------------------------------------- the line

    def hello(self, **over: Any) -> dict[str, Any]:
        return {
            "t": "hello",
            "runner": self.runner_id,
            "key": self.token,
            "v": "0.0.test",
            "proto": 2,
            "os": self.platform,
            "engine": {"kind": "own", "version": "29.1", "wall": {"egress": True}, **({"docker": self.docker_hello} if self.docker_hello is not None and not self.old else {})},
            **over,
        }

    async def connect(self, *, ip: str = "203.0.113.9", **hello_over: Any) -> "FakeRunner":
        """Dial in, say hello, name the folders it has, and start answering."""
        self.line = await Line(ip).open()
        await self.line.say(self.hello(**hello_over))
        self.welcome = await self.line.hear()
        if self.welcome is None or self.welcome.get("t") != "welcome":
            return self
        await self.send_folders()
        self._reader = asyncio.create_task(self._read(self.line))
        return self

    async def send_folders(self) -> None:
        assert self.line is not None
        await self.line.say({"t": "folders", "folders": [{"id": fid, "name": f["name"], "git": f["git"], **({"path": f["path"]} if f.get("path") else {})} for fid, f in self.folders.items()]})

    def add_folder(self, label: str, files: dict[str, str] | None = None, *, git: bool = False) -> str:
        fid = "f_" + uuid.uuid4().hex[:20]
        self.folders[fid] = {"name": label, "git": git, "files": dict(files or {})}
        return fid

    async def say(self, frame: Any) -> None:
        assert self.line is not None
        await self.line.say(frame)

    async def drop(self) -> None:
        """Lose the line. Commands already running keep running into the outbox."""
        line, self.line = self.line, None
        if self._reader is not None:
            self._reader.cancel()
            await asyncio.gather(self._reader, return_exceptions=True)
            self._reader = None
        if line is not None:
            await line.hang_up()

    async def closed(self, seconds: float = 3.0) -> int | None:
        """Wait for the server to close the line; the close code."""
        assert self.line is not None
        return await self.line.ended(seconds)

    def release(self, request_id: str | None = None) -> None:
        """Let a held command carry on (all of them if no id is given)."""
        for rid, run in self._running.items():
            if request_id is None or rid == request_id:
                run.gate.set()

    async def stop(self) -> None:
        for run in list(self._running.values()):
            run.task.cancel()
        await asyncio.gather(*(r.task for r in self._running.values()), return_exceptions=True)
        self._running.clear()
        if self._reader is not None:
            self._reader.cancel()
            await asyncio.gather(self._reader, return_exceptions=True)
            self._reader = None
        if self.line is not None and self.line.task is not None and not self.line.task.done():
            await self.line.hang_up()

    # -------------------------------------------------------------- answering

    async def _emit(self, frame: dict[str, Any]) -> None:
        """Send if there is a line. What matters is already in the outbox."""
        line = self.line
        if line is not None and line.closed is None:
            await line.say(frame)

    async def _read(self, line: Line) -> None:
        while True:
            msg = await line.from_app.get()
            if msg is None:
                return
            t = msg.get("t")
            if t == "req":
                self.asked.append(msg)
                await self._request(msg)
            elif t == "cancel":
                self.heard.append(msg)
                run = self._running.get(msg.get("id"))
                if run is not None:
                    run.cancelled = True
                    run.gate.set()
            elif t == "resume":
                self.heard.append(msg)
                await self._resume(msg)
            elif t == "ping":
                await line.say({"t": "pong"})
            else:
                self.heard.append(msg)

    async def _request(self, msg: dict[str, Any]) -> None:
        rid = msg["id"]
        if msg.get("op") in NOT_KEPT:
            # Answered once, on the line it came on; never in the records.
            await self._unkept(msg)
            return
        if rid in self.outbox:  # the same request again: done once, answered again
            await self._replay(rid, after=0)
            return
        if msg.get("replay"):  # "only if you already have it": never done now
            await self._emit({"t": "res", "id": rid, "ok": False, "error": "This computer has no record of that.", "code": "unknown"})
            return
        self.outbox[rid] = {"out": [], "res": None}
        gate = asyncio.Event()
        task = asyncio.create_task(self._do(msg, gate))
        self._running[rid] = _Running(task=task, gate=gate)

    async def _finish(self, rid: str, *, ok: bool, data: Any = None, error: str = "", code: str = "") -> None:
        frame: dict[str, Any] = {"t": "res", "id": rid, "ok": ok}
        if ok:
            frame["data"] = data
        else:
            frame["error"], frame["code"] = error, code
        self.outbox[rid]["res"] = frame
        self._running.pop(rid, None)
        await self._emit(frame)

    async def _unkept(self, msg: dict[str, Any]) -> None:
        rid, op, args = msg["id"], msg["op"], msg.get("args") or {}

        async def res(ok: bool, data: Any = None, error: str = "", code: str = "") -> None:
            await self._emit({"t": "res", "id": rid, "ok": True, "data": data} if ok else {"t": "res", "id": rid, "ok": False, "error": error, "code": code})

        if msg.get("replay"):
            await res(False, error="This computer has no record of that.", code="unknown")
            return
        if self.old:
            await res(False, error="This computer doesn't know how to do that.", code="unknown_op")
            return
        folder = self.folders.get(msg.get("folder") or "")
        if folder is None:
            await res(False, error="No such folder on this computer.", code="no_folder")
            return
        if op in self.fail:
            await res(False, error=self.fail[op][0], code=self.fail[op][1])
            return
        if self.fail_once.get(op):
            error, code = self.fail_once[op].pop(0)
            if code in ("no_put", "wrong_size"):
                self._close_put(str(args.get("put")))  # the runner has let the put go
            await res(False, error=error, code=code)
            return
        if op == "preview.services":
            if any(k.lower() in ("host", "hostname", "url", "uri", "address", "addr", "ip", "target", "scheme", "origin", "socket", "container") for k in args):
                await res(False, error="A preview can't be pointed at an address.", code="refused")
            elif not folder.get("docker") or not folder.get("sandbox_up"):
                await res(True, {"docker": False, "compose": False, "services": []})
            elif "services" not in folder:
                await res(True, {"docker": True, "compose": False, "services": [], "note": "no configuration file provided: not found"})
            else:
                await res(True, {"docker": True, "compose": True, "services": sorted(folder["services"], key=lambda x: x["service"])})
            return
        # fs.put_chunk
        self.put_log.append((op, str(args.get("put"))))
        if self.put_hold is not None:
            self.put_waiting.set()
            await self.put_hold.wait()
        put = self.puts.get(str(args.get("put")))
        seq = args.get("seq")
        try:
            data = base64.b64decode(str(args.get("data") or ""), validate=True)
        except ValueError:
            await res(False, error="That piece isn't base64.", code="refused")
            return
        if put is None:
            await res(False, error="There is no such put.", code="no_put")
        elif len(data) > PUT_CHUNK_BYTES:
            await res(False, error="That piece is too large.", code="too_large")
        elif seq == put["seq"] - 1 and put["last"] == data:
            await res(True, {"received": len(put["data"]), "next_seq": put["seq"]})  # the same piece again: taken once
        elif seq != put["seq"]:
            await res(False, error="That is not the next piece.", code="out_of_order")
        elif len(put["data"]) + len(data) > put["size"]:
            self._close_put(str(args.get("put")))
            await res(False, error="More arrived than was promised.", code="wrong_size")
        else:
            put["data"] += data
            put["seq"], put["last"] = put["seq"] + 1, data
            await res(True, {"received": len(put["data"]), "next_seq": put["seq"]})

    def _close_put(self, put_id: str) -> None:
        """A put is over: its temporary file goes (that one file, by its exact name)."""
        put = self.puts.pop(put_id, None)
        if put is not None:
            put["files"].pop(put["part"], None)

    def open_puts(self, folder_id: str) -> int:
        return sum(1 for p in self.puts.values() if p["folder"] == folder_id)

    async def _put(self, rid: str, op: str, msg: dict[str, Any], files: dict[str, str], no: Any) -> None:
        """``fs.put_begin`` / ``fs.put_end`` / ``fs.put_abort`` (kept in the outbox like any op)."""
        args = msg.get("args") or {}
        fid = str(msg.get("folder"))
        self.put_log.append((op, str(args.get("put") or args.get("path"))))
        if op == "fs.put_begin":
            path, size, sha = str(args.get("path", "")), args.get("size"), args.get("sha256")
            if not isinstance(size, int) or isinstance(size, bool) or size < 0 or not isinstance(sha, str) or not re.fullmatch(r"[0-9a-f]{64}", sha):
                await no("The size or the SHA-256 is missing or malformed.", "refused")
            elif size > PUT_MAX_BYTES:
                await no("That file is over 20 MB.", "too_large")
            elif self._bad_path(path) or not path:
                await no("That is outside the folder.", "outside")
            elif path == ".git" or path.startswith(".git/"):
                await no("The project's .git folder can't be changed from here.", "protected")
            elif any(p["files"] is files for p in self.puts.values()) and (sum(1 for p in self.puts.values() if p["files"] is files) >= 4 or any(p["files"] is files and p["path"] == path for p in self.puts.values())):
                await no("Too many puts are open here, or one is open for that path already.", "busy")
            else:
                pid = "put_" + uuid.uuid4().hex[:20]
                part = f"{path}.promptly-put-{uuid.uuid4().hex[:8]}.part"
                files[part] = ""  # an ordinary file in the folder until the put ends
                self.puts[pid] = {"folder": fid, "files": files, "path": path, "size": size, "sha256": sha, "data": b"", "seq": 1, "last": None, "part": part}
                await self._finish(rid, ok=True, data={"put": pid, "chunk_bytes": PUT_CHUNK_BYTES})
            return
        pid = str(args.get("put"))
        put = self.puts.get(pid)
        if op == "fs.put_abort":
            self._close_put(pid)
            await self._finish(rid, ok=True, data={"aborted": put is not None})
        elif put is None:
            await no("There is no such put.", "no_put")
        else:
            self._close_put(pid)
            if len(put["data"]) != put["size"]:
                await no("Fewer bytes arrived than were promised.", "wrong_size")
            elif hashlib.sha256(put["data"]).hexdigest() != put["sha256"]:
                await no("The file's SHA-256 is not the one promised.", "bad_hash")
            else:
                created = put["path"] not in files
                try:
                    files[put["path"]] = put["data"].decode("utf-8")
                except UnicodeDecodeError:
                    files[put["path"]] = f"<binary {len(put['data'])} bytes sha256:{put['sha256']}>"
                self.blobs.setdefault(fid, {})[put["path"]] = put["data"]
                await self._finish(rid, ok=True, data={"bytes": len(put["data"]), "hash": put["sha256"], "created": created})

    # ---- the folder, in memory

    @staticmethod
    def _bad_path(path: str) -> bool:
        parts = path.replace("\\", "/").split("/")
        return path.startswith(("/", "\\")) or ".." in parts or ":" in path or "\x00" in path

    @staticmethod
    def file_hash(text: str) -> str:
        return hashlib.sha256(text.encode()).hexdigest()

    @staticmethod
    def tree_hash(files: dict[str, str]) -> str:
        h = hashlib.sha256()
        for path in sorted(files):
            h.update(path.encode() + b"\0" + files[path].encode() + b"\0")
        return h.hexdigest()

    @staticmethod
    def _cut_lines(text: str, start: int, max_lines: int | None, max_chars: int) -> dict[str, Any]:
        lines = text.split("\n")
        if text.endswith("\n"):
            lines = lines[:-1]
        total = len(lines)
        first = max(1, start)
        chosen = lines[first - 1 : (first - 1 + max_lines) if max_lines else None]
        out: list[str] = []
        used = 0
        for line in chosen:
            if used + len(line) + 1 > max_chars and out:
                break
            out.append(line[:max_chars])
            used += len(line) + 1
        end = first + len(out) - 1
        return {"text": "\n".join(out), "lines": total, "start_line": first, "end_line": end, "truncated": end < total}

    def _read_one(self, files: dict[str, str], spec: dict[str, Any], max_chars: int) -> dict[str, Any]:
        path = str(spec.get("path", ""))
        if self._bad_path(path):
            return {"ok": False, "error": "That is outside the folder.", "code": "outside"}
        if path not in files:
            return {"ok": False, "error": "No such file.", "code": "not_found"}
        got = self._cut_lines(files[path], int(spec.get("start_line") or 1), spec.get("max_lines"), max_chars)
        return {"ok": True, **got, "hash": self.file_hash(files[path])}

    @staticmethod
    def _tree(files: dict[str, str], under: str, depth: int, max_entries: int) -> dict[str, Any]:
        base = under.strip("/")
        prefix = base + "/" if base else ""
        seen: dict[str, dict[str, Any]] = {}
        for path in sorted(files):
            if not path.startswith(prefix):
                continue
            parts = path[len(prefix) :].split("/")
            for i in range(1, min(len(parts), depth) + 1):
                sub = prefix + "/".join(parts[:i])
                is_dir = i < len(parts)
                seen.setdefault(sub, {"path": sub, "dir": is_dir, **({} if is_dir else {"size": len(files[path].encode())})})
        entries = sorted(seen.values(), key=lambda e: e["path"])
        return {"entries": entries[:max_entries], "truncated": len(entries) > max_entries}

    def _search(self, files: dict[str, str], args: dict[str, Any]) -> dict[str, Any]:
        query = str(args.get("query", ""))
        flags = 0 if args.get("case") else re.IGNORECASE
        try:
            pattern = re.compile(query if args.get("regex") else re.escape(query), flags)
        except re.error:
            return {"error": "That is not a valid regular expression.", "code": "bad_regex"}
        under = str(args.get("path") or "").strip("/")
        glob = args.get("glob")
        ctx = int(args.get("context") or 0)
        limit = int(args.get("max_matches") or 200)
        matches: list[dict[str, Any]] = []
        searched = 0
        for path in sorted(files):
            if under and not path.startswith(under + "/") and path != under:
                continue
            if glob and not (fnmatch.fnmatch(path, glob) or fnmatch.fnmatch(path.rsplit("/", 1)[-1], glob)):
                continue
            searched += 1
            lines = files[path].split("\n")
            for i, line in enumerate(lines):
                if pattern.search(line):
                    if len(matches) >= limit:
                        return {"matches": matches, "truncated": True, "files_searched": searched}
                    matches.append({"path": path, "line": i + 1, "text": line[:500], "before": lines[max(0, i - ctx) : i], "after": lines[i + 1 : i + 1 + ctx]})
        return {"matches": matches, "truncated": False, "files_searched": searched}

    @staticmethod
    def _diff(a: dict[str, str], b: dict[str, str]) -> list[dict[str, Any]]:
        out = []
        for path in sorted(set(a) | set(b)):
            if a.get(path) == b.get(path):
                continue
            old, new = a.get(path, "").splitlines(), b.get(path, "").splitlines()
            ops = difflib.SequenceMatcher(a=old, b=new, autojunk=False).get_opcodes()
            added = sum(j2 - j1 for tag, _i1, _i2, j1, j2 in ops if tag in ("insert", "replace"))
            removed = sum(i2 - i1 for tag, i1, i2, _j1, _j2 in ops if tag in ("delete", "replace"))
            out.append({"path": path, "change": "added" if path not in a else "deleted" if path not in b else "modified", "added": added, "removed": removed})
        return out

    @staticmethod
    def merge3(base: str | None, mine: str | None, theirs: str | None) -> tuple[bool, str | None]:
        """One file, three ways. ``(clean, text)``; text None: the file is gone.
        Not clean: both sides changed the same (or touching) lines."""
        if mine == base:
            return True, theirs
        if theirs == base or mine == theirs:
            return True, mine
        if base is None or mine is None or theirs is None:
            return False, theirs
        b, m, t = base.splitlines(True), mine.splitlines(True), theirs.splitlines(True)
        ours = [(i1, i2, m[j1:j2]) for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(a=b, b=m, autojunk=False).get_opcodes() if tag != "equal"]
        other = [(i1, i2, t[j1:j2]) for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(a=b, b=t, autojunk=False).get_opcodes() if tag != "equal"]
        for a1, a2, _ in ours:
            for c1, c2, _ in other:
                if a1 <= c2 and c1 <= a2:
                    return False, theirs
        out = list(b)
        for i1, i2, new in sorted(ours + other, key=lambda e: e[0], reverse=True):
            out[i1:i2] = new
        return True, "".join(out)

    @staticmethod
    def head_tail(text: str, head: int, tail: int) -> dict[str, Any]:
        if len(text) <= head + tail:
            return {"head": text, "tail": "", "dropped_chars": 0}
        return {"head": text[:head], "tail": text[-tail:] if tail else "", "dropped_chars": len(text) - head - tail}

    async def _play(self, rid: str, script: Command, gate: asyncio.Event, folder: dict[str, Any]) -> tuple[str, str]:
        """Send a command's output. ``("done" | "cancelled", everything it printed)``."""
        run = self._running[rid]
        said: list[str] = []
        for i, (stream, text) in enumerate(script.out):
            if script.hold_after is not None and i == script.hold_after:
                await gate.wait()
            if run.cancelled:
                break
            seq = i + 1
            said.append(text)
            self.outbox[rid]["out"].append((seq, stream, text))
            await self._emit({"t": "out", "id": rid, "seq": seq, "s": stream, "d": text})
        if script.hold_after is not None and script.hold_after >= len(script.out):
            await gate.wait()
        if run.cancelled:
            return "cancelled", "".join(said)
        folder["files"].update(script.writes)
        self.ran.append(rid)
        return "done", "".join(said)

    async def _do(self, msg: dict[str, Any], gate: asyncio.Event) -> None:
        rid, op, args = msg["id"], msg["op"], msg.get("args") or {}
        folder = self.folders.get(msg.get("folder") or "")
        if op == "folder.pick":
            choice = self.picks.pop(0) if self.picks else None
            if choice is None:
                await self._finish(rid, ok=False, error="No folder was chosen.", code="cancelled")
                return
            if isinstance(choice, str):  # a folder the computer won't have as a project: its reason
                await self._finish(rid, ok=False, error=choice, code="refused")
                return
            label, files = choice
            fid = self.add_folder(label, files)
            await self._finish(rid, ok=True, data={"id": fid, "name": label, "git": False})
            return
        if op not in OPS or (self.old and op in NEWER_OPS):
            await self._finish(rid, ok=False, error="This computer doesn't know how to do that.", code="unknown_op")
            return
        if folder is None:
            await self._finish(rid, ok=False, error="No such folder on this computer.", code="no_folder")
            return
        if op in self.fail:
            error, code = self.fail[op]
            await self._finish(rid, ok=False, error=error, code=code)
            return
        if self.fail_once.get(op):
            error, code = self.fail_once[op].pop(0)
            if op == "fs.put_end":
                self._close_put(str(args.get("put")))  # either way the put is over
            await self._finish(rid, ok=False, error=error, code=code)
            return
        if op.startswith("preview."):
            await self.preview.do(self, rid, op, args, msg, folder)
            return
        files: dict[str, str] = folder["files"]
        cps: dict[str, dict[str, Any]] = folder.setdefault("checkpoints", {})
        copies: dict[str, dict[str, Any]] = folder.setdefault("copies", {})
        path = str(args.get("path", ""))

        async def no(error: str, code: str) -> None:
            await self._finish(rid, ok=False, error=error, code=code)

        # An agent op names the sandbox it runs in: the folder's own, or a copy's.
        where = str(msg.get("sandbox") or "")
        if where.startswith("sandbox_c_"):
            mine = copies.get(where[len("sandbox_c_") :])
            if mine is None:
                await no("That copy's sandbox is gone.", "sandbox_gone")
                return
            files = mine["files"]
            folder = mine  # a command's writes land in the copy
        if op in ("cp.take", "check.run", "copy.land") and any(p["files"] is files for p in self.puts.values()):
            self.during_put.append(op)  # the server must never ask this while a put is open here
        if op.startswith("copy."):
            await self._copy(rid, op, args, folder, cps, copies, no)
            return
        if op.startswith("fs.put_"):
            await self._put(rid, op, msg, files, no)
            return

        if op == "sandbox.ensure":
            self.ensures.append(dict(args))
            real = self.folders[str(msg.get("folder"))]
            ready = {"sandbox": "sandbox_" + str(msg.get("folder"))[:16], "status": "ready"}
            if self.old:
                # Knows nothing of Docker: the argument is ignored and the answer says nothing about it.
                real["sandbox_up"] = True
                await self._finish(rid, ok=True, data=ready)
                return
            wanted = args.get("docker")
            if wanted not in (True, False, None):
                await no("docker must be true or false.", "refused")
                return
            wanted = wanted is True
            if wanted != bool(real.get("docker")):
                # The other kind: the sandbox is made again. The folder is not touched; open puts are lost,
                # and going back to plain throws away what the project's own engine had built.
                for pid in [k for k, v in self.puts.items() if v["folder"] == str(msg.get("folder"))]:
                    self._close_put(pid)
                real["remade"] = real.get("remade", 0) + 1
                if not wanted:
                    real["images"] = []
            real["docker"] = wanted  # written down, whatever comes next
            if wanted and self.docker_fail:
                said = {
                    "docker_unavailable": "Docker isn't available on this computer's sandbox engine: Sysbox is not installed. Projects that don't use Docker still work.",
                    "docker_not_ready": "Docker inside the project's sandbox didn't start in time, so the sandbox was taken away again (dockerd: timeout). The project's files were not touched.",
                    "docker_wall": "The wall check found a way out of a container inside a Docker sandbox (it reached 192.168.1.1). No Docker sandbox will be started.",
                }[self.docker_fail]
                real["sandbox_up"] = False
                await no(said, self.docker_fail)
                return
            real["sandbox_up"] = True
            await self._finish(rid, ok=True, data={**ready, "docker": {"ready": wanted, "version": "27.3.1" if wanted else ""}})
        elif op in ("fs.list_tree", "view.tree"):
            if self._bad_path(path):
                await no("That is outside the folder.", "outside")
            else:
                await self._finish(rid, ok=True, data=self._tree(files, path, int(args.get("depth") or 3), int(args.get("max_entries") or 2000)))
        elif op in ("fs.read", "view.file"):
            got = self._read_one(files, args, int(args.get("max_chars") or 60_000))
            if got.pop("ok"):
                await self._finish(rid, ok=True, data=got)
            else:
                await no(got["error"], got["code"])
        elif op == "fs.read_many":
            budget = int(args.get("max_chars") or 60_000)
            out = []
            for spec in args.get("files") or []:
                got = self._read_one(files, spec, max(1000, budget))
                budget -= len(got.get("text") or "")
                out.append({"path": str(spec.get("path", "")), **got})
            await self._finish(rid, ok=True, data={"files": out})
        elif op == "fs.search":
            got = self._search(files, args)
            if "error" in got:
                await no(got["error"], got["code"])
            else:
                await self._finish(rid, ok=True, data=got)
        elif op in ("fs.write", "fs.edit"):
            if self._bad_path(path) or not path:
                await no("That is outside the folder.", "outside")
            elif path == ".git" or path.startswith(".git/"):
                await no("The project's .git folder can't be changed from here.", "protected")
            elif args.get("if_hash") and path in files and self.file_hash(files[path]) != args["if_hash"]:
                await no("The file has changed since it was read. Read it again first.", "changed")
            elif op == "fs.write":
                created = path not in files
                files[path] = str(args.get("text", ""))
                await self._finish(rid, ok=True, data={"bytes": len(files[path].encode()), "hash": self.file_hash(files[path]), "created": created})
            elif path not in files:
                await no("No such file.", "not_found")
            else:
                old, new = str(args.get("old", "")), str(args.get("new", ""))
                n = files[path].count(old) if old else 0
                if n == 0:
                    await no("The text to replace was not found in the file.", "no_match")
                elif n > 1 and not args.get("all"):
                    await no(f"The text to replace appears {n} times. Give more of the lines around it, or set all.", "many_matches")
                else:
                    files[path] = files[path].replace(old, new)
                    await self._finish(rid, ok=True, data={"replaced": n, "hash": self.file_hash(files[path])})
        elif op in ("proc.run", "check.run"):
            script = self.commands.get(str(args.get("command", "")))
            if script is None:
                said = "command not found"
                data: dict[str, Any] = {"exit": 127, "timed_out": False, "duration_ms": 1}
            else:
                how, said = await self._play(rid, script, gate, folder)
                if how == "cancelled":
                    await no("Stopped.", "cancelled")
                    return
                code = script.exit_from(files) if script.exit_from is not None else script.exit
                data = {"exit": None if script.times_out else code, "timed_out": script.times_out, "duration_ms": 5}
            if op == "proc.run":
                data.update(self.head_tail(said, int(args.get("head_chars") or 4000), int(args.get("tail_chars") or 12000)))
            else:
                data.update(tail=said[-int(args.get("tail_chars") or 6000) :], tree=self.tree_hash(files))
            await self._finish(rid, ok=True, data=data)
        elif op == "cp.take":
            cid = "cp_" + uuid.uuid4().hex[:24]
            cps[cid] = {"files": dict(files), "label": str(args.get("label", ""))[:120], "at": len(cps) + 1}
            await self._finish(rid, ok=True, data={"id": cid, "tree": self.tree_hash(files)})
        elif op == "cp.list":
            await self._finish(rid, ok=True, data={"checkpoints": [{"id": k, "label": v["label"], "tree": self.tree_hash(v["files"])} for k, v in cps.items()]})
        elif op == "cp.diff":
            a = cps.get(str(args.get("from")))
            b = cps.get(str(args.get("to"))) if args.get("to") else {"files": files}
            if a is None or b is None:
                await no("That saved point isn't on this computer any more.", "no_checkpoint")
            elif args.get("path"):
                if self._bad_path(path):
                    await no("That is outside the folder.", "outside")
                    return
                old, new = a["files"].get(path), b["files"].get(path)
                patch = "".join(difflib.unified_diff((old or "").splitlines(True), (new or "").splitlines(True), "before/" + path, "after/" + path))
                limit = int(args.get("max_chars") or 60_000)
                change = "same" if old == new else "added" if old is None else "deleted" if new is None else "modified"
                await self._finish(rid, ok=True, data={"path": path, "change": change, "patch": patch[:limit], "truncated": len(patch) > limit})
            else:
                changed = self._diff(a["files"], b["files"])
                limit = int(args.get("max_files") or 500)
                await self._finish(rid, ok=True, data={"files": changed[:limit], "truncated": len(changed) > limit})
        elif op == "cp.restore":
            cp = cps.get(str(args.get("id")))
            if cp is None:
                await no("That saved point isn't on this computer any more.", "no_checkpoint")
            else:
                n = len(self._diff(files, cp["files"]))
                files.clear()
                files.update(cp["files"])
                await self._finish(rid, ok=True, data={"restored": n, "tree": self.tree_hash(files), "not_restored": []})

    async def _copy(self, rid: str, op: str, args: dict[str, Any], folder: dict[str, Any], cps: dict[str, Any], copies: dict[str, Any], no: Any) -> None:
        """Copies of the project and landing (the contract's "Additions (2026-11-25, copies)")."""
        files: dict[str, str] = folder["files"]
        if op == "copy.create":
            cp = cps.get(str(args.get("from")))
            if cp is None:
                await no("That saved point isn't on this computer any more.", "no_checkpoint")
                return
            cid = "cpy_" + uuid.uuid4().hex[:20]
            copies[cid] = {"files": dict(cp["files"]), "base": dict(cp["files"]), "base_id": str(args.get("from"))}
            await self._finish(rid, ok=True, data={"copy": cid, "sandbox": "sandbox_c_" + cid, "base": str(args.get("from")), "tree": self.tree_hash(cp["files"])})
            return
        mine = copies.get(str(args.get("copy")))
        if mine is None:
            await no("That copy isn't on this computer any more.", "no_copy")
            return
        if op == "copy.drop":
            copies.pop(str(args.get("copy")), None)
            await self._finish(rid, ok=True, data={"dropped": True})
        elif op == "copy.save":
            # A saved point holding this copy as it is now (a head's copy, for its reports to start from and land onto).
            if "copy.save" in self.unknown_ops:
                await no("Unknown op.", "unknown_op")
                return
            cid = "cp_" + uuid.uuid4().hex[:24]
            cps[cid] = {"files": dict(mine["files"]), "label": str(args.get("label", ""))[:120], "at": len(cps) + 1}
            await self._finish(rid, ok=True, data={"id": cid, "tree": self.tree_hash(mine["files"])})
        elif op == "copy.land_in":
            # ``copy.land``, into another copy (a head's) instead of the folder. The folder is never touched.
            into = copies.get(str(args.get("into")))
            if into is None:
                await no("That copy isn't on this computer any more.", "no_copy")
            elif self.tree_hash(into["files"]) != args.get("onto_tree") or self.landing_trees_differ:
                await no("The copy it lands in changed while this was being landed. Nothing was written.", "changed")
            elif args.get("tree") and self.tree_hash(mine["files"]) != args["tree"]:
                await no("The copy changed after its check ran. Nothing was written.", "changed")
            else:
                n = len(self._diff(into["files"], mine["files"]))
                into["files"].clear()
                into["files"].update(mine["files"])
                cid = "cp_" + uuid.uuid4().hex[:24]
                cps[cid] = {"files": dict(into["files"]), "label": "Landed in a copy", "at": len(cps) + 1}
                self.landed_in.append((str(args.get("copy")), str(args.get("into"))))
                await self._finish(rid, ok=True, data={"tree": self.tree_hash(into["files"]), "checkpoint": cid, "files": n})
        elif op == "copy.diff":
            path = str(args.get("path") or "")
            if path:
                old, new = mine["base"].get(path), mine["files"].get(path)
                patch = "".join(difflib.unified_diff((old or "").splitlines(True), (new or "").splitlines(True), "before/" + path, "after/" + path))
                limit = int(args.get("max_chars") or 60_000)
                change = "same" if old == new else "added" if old is None else "deleted" if new is None else "modified"
                await self._finish(rid, ok=True, data={"path": path, "change": change, "patch": patch[:limit], "truncated": len(patch) > limit})
            else:
                changed = self._diff(mine["base"], mine["files"])
                limit = int(args.get("max_files") or 500)
                await self._finish(rid, ok=True, data={"files": changed[:limit], "truncated": len(changed) > limit})
        elif op == "copy.rebase":
            onto = cps.get(str(args.get("onto")))
            if onto is None:
                await no("That saved point isn't on this computer any more.", "no_checkpoint")
                return
            before = dict(mine["files"])
            out: dict[str, str] = {}
            conflicts = []
            for path in sorted(set(mine["base"]) | set(mine["files"]) | set(onto["files"])):
                clean, text = self.merge3(mine["base"].get(path), mine["files"].get(path), onto["files"].get(path))
                if not clean:
                    old, new = mine["base"].get(path), mine["files"].get(path)
                    patch = "".join(difflib.unified_diff((old or "").splitlines(True), (new or "").splitlines(True), "before/" + path, "after/" + path))
                    conflicts.append({"path": path, "patch": patch[:60_000]})
                if text is not None:
                    out[path] = text
            mine["files"].clear()
            mine["files"].update(out)
            mine["base"], mine["base_id"] = dict(onto["files"]), str(args.get("onto"))
            await self._finish(rid, ok=True, data={"tree": self.tree_hash(out), "base": mine["base_id"], "changed": out != before, "conflicts": conflicts})
        elif op == "copy.land":
            if self.tree_hash(files) != args.get("onto_tree") or self.landing_trees_differ:
                await no("The folder changed while this was being landed. Nothing was written.", "changed")
            elif args.get("tree") and self.tree_hash(mine["files"]) != args["tree"]:
                await no("The copy changed after its check ran. Nothing was written.", "changed")
            else:
                n = len(self._diff(files, mine["files"]))
                files.clear()
                files.update(mine["files"])
                cid = "cp_" + uuid.uuid4().hex[:24]
                cps[cid] = {"files": dict(files), "label": "Landed", "at": len(cps) + 1}
                self.landed.append(str(args.get("copy")))
                await self._finish(rid, ok=True, data={"tree": self.tree_hash(files), "checkpoint": cid, "files": n})

    async def _replay(self, rid: str, after: int) -> None:
        box = self.outbox[rid]
        for seq, stream, text in box["out"]:
            if seq > after:
                await self._emit({"t": "out", "id": rid, "seq": seq, "s": stream, "d": text})
        if box["res"] is not None:
            await self._emit(box["res"])

    async def _resume(self, msg: dict[str, Any]) -> None:
        heard = msg.get("seq") or {}
        for rid in msg.get("ids") or []:
            if rid in self.outbox:
                await self._replay(rid, after=int(heard.get(rid, 0)))
            else:
                await self._emit({"t": "res", "id": rid, "ok": False, "error": "This computer has no record of that.", "code": "unknown"})


async def stop_all() -> None:
    """End every fake runner made in this test (its tasks die with the test's loop otherwise)."""
    loop = asyncio.get_running_loop()
    mine, _RUNNERS[:] = list(_RUNNERS), []
    for runner in mine:
        tasks = [t for t in ([runner._reader] + [r.task for r in runner._running.values()]) if t is not None]
        if any(t.get_loop() is not loop for t in tasks):
            continue
        await runner.stop()
    lines, _LINES[:] = list(_LINES), []
    for line in lines:
        if line.task is not None and line.task.get_loop() is loop and not line.task.done():
            await line.hang_up()


# ------------------------------------------------------------------ what the tests share


@pytest.fixture
async def client(db):
    from app import rate_limit
    from app.main import app
    from app.projects import relay

    relay.reset()
    rate_limit._settings.RATE_LIMIT_ENABLED = False
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
            yield c
    finally:
        await stop_all()
        rate_limit._settings.RATE_LIMIT_ENABLED = True
        relay.reset()


def hdr(user) -> dict[str, str]:
    from app.auth.utils import create_access_token

    return {"Authorization": f"Bearer {create_access_token(user.id, token_version=user.token_version)}"}


async def person(db, role: str = "user"):
    from app.auth.models import User

    row = User(email=f"p-{uuid.uuid4().hex[:8]}@example.com", username=f"p{uuid.uuid4().hex[:6]}", password_hash="x", role=role, settings={})
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return row


async def turn_on(client, admin, on: bool = True) -> None:
    r = await client.patch("/api/admin/projects/settings", headers=hdr(admin), json={"enabled": on})
    assert r.status_code == 200 and r.json()["enabled"] is on, r.text


async def wait(pred, seconds: float = 3.0) -> None:
    for _ in range(int(seconds / 0.01)):
        if pred():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("timed out")


async def paired(client, owner, *, name: str = "Sam's PC", folders: dict[str, dict[str, str]] | None = None) -> FakeRunner:
    """A paired, connected computer of ``owner``'s that has named its folders."""
    from app.projects import relay

    runner = FakeRunner(name)
    await runner.pair(client, hdr(owner))
    for label, files in (folders or {}).items():
        runner.add_folder(label, files)
    await runner.connect()
    assert runner.welcome is not None and runner.welcome["t"] == "welcome", runner.welcome
    rid = uuid.UUID(runner.runner_id)
    await wait(lambda: relay.online(rid) and len(relay.folders(rid)) == len(runner.folders))
    return runner


async def project(client, owner, runner: FakeRunner, *, name: str = "Shop site", budget: int = 5_000_000) -> dict[str, Any]:
    """A project of ``owner``'s on a folder picked on ``runner``."""
    runner.picks.append((name.lower().replace(" ", "-"), {"README.md": "hello"}))
    r = await client.post(f"/api/projects/runners/{runner.runner_id}/pick-folder", headers=hdr(owner))
    assert r.status_code == 200 and r.json()["picked"] is True, r.text
    folder = r.json()["folder"]
    r = await client.post(
        "/api/projects", headers=hdr(owner), json={"name": name, "runner_id": runner.runner_id, "folder_id": folder["id"], "budget_micros": budget}
    )
    assert r.status_code == 201, r.text
    return r.json()
