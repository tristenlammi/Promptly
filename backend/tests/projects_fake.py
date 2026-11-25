"""A stand-in for the program on a paired computer (the "runner"), for tests.

It speaks protocol 2 to the real endpoint, ``/api/projects/runner/ws``, through
the app itself (ASGI, in the test's own event loop: no network, no thread).
Nothing in it touches a real disk or runs a real command:

* folders are dictionaries of ``path -> text`` held in memory;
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
import json
import uuid
from dataclasses import dataclass, field
from typing import Any

import httpx
import pytest

WS_PATH = "/api/projects/runner/ws"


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
        self.asked: list[dict[str, Any]] = []
        self.heard: list[dict[str, Any]] = []
        self._running: dict[str, _Running] = {}
        self._reader: asyncio.Task | None = None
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
            "engine": {"kind": "own", "version": "29.1", "wall": {"egress": True}},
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
        await self.line.say({"t": "folders", "folders": [{"id": fid, "name": f["name"], "git": f["git"]} for fid, f in self.folders.items()]})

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
        if rid in self.outbox:  # the same request again: done once, answered again
            await self._replay(rid, after=0)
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

    async def _do(self, msg: dict[str, Any], gate: asyncio.Event) -> None:
        rid, op, args = msg["id"], msg["op"], msg.get("args") or {}
        folder = self.folders.get(msg.get("folder") or "")
        if op == "folder.pick":
            choice = self.picks.pop(0) if self.picks else None
            if choice is None:
                await self._finish(rid, ok=False, error="No folder was chosen.", code="cancelled")
                return
            label, files = choice
            fid = self.add_folder(label, files)
            await self._finish(rid, ok=True, data={"id": fid, "name": label, "git": False})
        elif op in ("fs.read", "fs.write", "fs.list_tree"):
            if folder is None:
                await self._finish(rid, ok=False, error="No such folder on this computer.", code="no_folder")
                return
            files, path = folder["files"], str(args.get("path", ""))
            if op == "fs.list_tree":
                await self._finish(rid, ok=True, data={"paths": sorted(files)})
            elif path.startswith(("/", "\\")) or ".." in path.replace("\\", "/").split("/") or ":" in path:
                await self._finish(rid, ok=False, error="That is outside the folder.", code="outside")
            elif op == "fs.read":
                if path in files:
                    await self._finish(rid, ok=True, data={"text": files[path]})
                else:
                    await self._finish(rid, ok=False, error="No such file.", code="not_found")
            else:
                files[path] = str(args.get("text", ""))
                await self._finish(rid, ok=True, data={"bytes": len(files[path])})
        elif op == "proc.run":
            if folder is None:
                await self._finish(rid, ok=False, error="No such folder on this computer.", code="no_folder")
                return
            script = self.commands.get(str(args.get("command", "")))
            if script is None:
                await self._finish(rid, ok=True, data={"exit": 127, "tail": "command not found"})
                return
            run = self._running[rid]
            for i, (stream, text) in enumerate(script.out):
                if script.hold_after is not None and i == script.hold_after:
                    await gate.wait()
                if run.cancelled:
                    break
                seq = i + 1
                self.outbox[rid]["out"].append((seq, stream, text))
                await self._emit({"t": "out", "id": rid, "seq": seq, "s": stream, "d": text})
            if script.hold_after is not None and script.hold_after >= len(script.out):
                await gate.wait()
            if run.cancelled:
                await self._finish(rid, ok=False, error="Stopped.", code="cancelled")
            else:
                await self._finish(rid, ok=True, data={"exit": script.exit})
        else:
            await self._finish(rid, ok=False, error="This computer doesn't know how to do that.", code="unknown_op")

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
    assert r.status_code == 200 and r.json() == {"enabled": on}, r.text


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
