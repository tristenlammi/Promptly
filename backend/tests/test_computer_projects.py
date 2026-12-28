"""Projects from away: a page of the owner's reaches their computer, and nobody else's does."""
from __future__ import annotations

import asyncio
import base64
import gzip
import json
import uuid

import pytest
from fastapi import WebSocketDisconnect

from tests.test_computer_models import Computer, _allow, _auth, _clean, _dial, _until, client, other  # noqa: F401

BUILD = "0123456789abcdef"


@pytest.fixture(autouse=True)
def _no_files():
    from app.computer_models import projects

    projects.reset()


class PageWs:
    """The page's end of its socket."""

    headers: dict = {}

    def __init__(self):
        self.up: asyncio.Queue = asyncio.Queue()
        self.got: list[dict] = []
        self.closed: int | None = None

    async def accept(self): ...

    async def close(self, code=1000):
        if self.closed is None:
            self.closed = code

    async def receive_text(self):
        raw = await self.up.get()
        if raw is None:
            raise WebSocketDisconnect(1006)
        return raw

    def say(self, msg):
        self.up.put_nowait(json.dumps(msg))

    async def send_text(self, raw):
        self.got.append(json.loads(raw))

    def said(self, t):
        return [m for m in self.got if m["t"] == t]


def _token(user):
    return _auth(user)["Authorization"].split()[1]


async def _ready(client, user, on=True):
    from app.computer_models import link

    _, got = await _allow(client, user)
    pc, task = await _dial(got)
    if on:
        pc.say({"t": "projects", "on": True, "build": BUILD})
        await _until(lambda: link.online(uuid.UUID(got["id"])).projects)
    return got, pc, task


async def _open(got, user, pc):
    from app.computer_models import projects

    ws = PageWs()
    ws.say({"token": _token(user), "computer": got["id"]})
    task = asyncio.create_task(projects.page_socket(ws))
    await _until(lambda: ws.closed is not None or any(m["t"] == "open" for m in pc.got))
    return ws, task


async def test_a_page_and_the_computer_talk(client, user):
    got, pc, _ = await _ready(client, user)
    ws, task = await _open(got, user, pc)
    page = pc.got[-1]["id"]
    pc.say({"t": "data", "id": page, "s": "hal", "more": True})
    pc.say({"t": "data", "id": page, "s": "lo"})
    await _until(lambda: len(ws.said("data")) == 2)
    assert ws.said("data") == [{"t": "data", "s": "hal", "more": True}, {"t": "data", "s": "lo"}]
    ws.say({"t": "data", "s": "yes"})
    await _until(lambda: pc.got[-1]["t"] == "data")
    assert pc.got[-1] == {"t": "data", "id": page, "s": "yes"}
    # The page goes: the computer is told. The computer's own yes to end works too.
    ws.up.put_nowait(None)
    await asyncio.wait_for(task, 5)
    assert pc.got[-1] == {"t": "close", "id": page}
    pc.got.clear()
    ws, task = await _open(got, user, pc)
    pc.say({"t": "close", "id": pc.got[-1]["id"], "why": "denied"})
    await asyncio.wait_for(task, 5)
    assert ws.got[-1] == {"t": "close", "why": "denied"} and ws.closed == 1000


async def test_only_the_owner_and_only_while_it_is_on(client, user, other):
    got, pc, _ = await _ready(client, user, on=False)

    async def refused(token, computer=None):
        from app.computer_models import projects

        ws = PageWs()
        ws.say({"token": token, "computer": computer or got["id"]})
        await asyncio.wait_for(projects.page_socket(ws), 5)
        assert not any(m["t"] == "open" for m in pc.got) and ws.got == []
        return ws.closed

    assert await refused(_token(user)) == 4404  # not turned on there
    assert (await client.get("/api/computer-models/projects", headers=_auth(user))).json()["computers"] == []
    pc.say({"t": "projects", "on": True, "build": BUILD})
    from app.computer_models import link

    line = link.online(uuid.UUID(got["id"]))
    await _until(lambda: line.projects)
    assert await refused(_token(other)) == 4404
    assert await refused("nonsense") == 4401
    assert await refused(_token(user), str(uuid.uuid4())) == 4404
    assert (await client.get("/api/computer-models/projects", headers=_auth(other))).json()["computers"] == []
    listed = (await client.get("/api/computer-models/projects", headers=_auth(user))).json()["computers"]
    assert [c["name"] for c in listed] == ["STUDY-PC"]
    ws, task = await _open(got, user, pc)
    pc.say({"t": "projects", "on": False})
    await asyncio.wait_for(task, 5)
    assert ws.closed == 4404


async def test_signing_out_and_a_lost_line_end_the_page(client, db, user, monkeypatch):
    from app.computer_models import link, projects

    monkeypatch.setattr(projects, "RECHECK_S", 0.0)
    monkeypatch.setattr(link, "PING_S", 0.05)
    got, pc, line_task = await _ready(client, user)
    ws, task = await _open(got, user, pc)
    await asyncio.sleep(0.2)
    assert ws.closed is None
    user.token_version += 1
    await db.commit()
    await asyncio.wait_for(task, 5)
    assert ws.closed == 4401
    pc.got.clear()
    ws, task = await _open(got, user, pc)
    pc.up.put_nowait(None)
    await asyncio.wait_for(task, 5)
    assert ws.closed == 4404


async def test_a_page_too_slow_to_keep_up_is_ended(client, user, monkeypatch):
    from app.computer_models import projects

    monkeypatch.setattr(projects, "MAX_WAITING", 1000)
    got, pc, _ = await _ready(client, user)
    ws, task = await _open(got, user, pc)
    page, hold = pc.got[-1]["id"], asyncio.Event()

    async def slow(raw):
        await hold.wait()
        ws.got.append(json.loads(raw))

    ws.send_text = slow
    for _ in range(5):
        pc.say({"t": "data", "id": page, "s": "x" * 400})
    await _until(lambda: {"t": "close", "id": page} in pc.got)
    hold.set()
    await asyncio.wait_for(task, 5)
    assert ws.got[-1] == {"t": "close", "why": "slow"}


async def test_the_apps_files_come_from_the_computer_and_run_as_a_guest(client, user):
    got, pc, _ = await _ready(client, user)
    page = (await client.get("/api/computer-models/projects", headers=_auth(user))).json()["computers"][0]["page"]
    body = base64.b64encode(gzip.compress(b"<p>hi</p>")).decode()

    async def ask(url, **headers):
        before = len([m for m in pc.got if m["t"] == "file"])
        task = asyncio.create_task(client.get(url, headers=headers))
        await _until(lambda: task.done() or len([m for m in pc.got if m["t"] == "file"]) > before)
        if not task.done():
            a = pc.got[-1]
            if a["path"] == "assets/none.js":
                pc.say({"t": "file", "id": a["id"], "ok": False})
            else:
                pc.say({"t": "file", "id": a["id"], "ok": True, "s": body[:8], "more": True})
                pc.say({"t": "file", "id": a["id"], "ok": True, "s": body[8:]})
        return await asyncio.wait_for(task, 5)

    r = await ask(page)
    assert r.status_code == 200 and r.text == "<p>hi</p>"
    policy = r.headers["content-security-policy"]
    assert policy.startswith("sandbox ") and "allow-same-origin" not in policy and "connect-src 'none'" in policy
    assert "frame-ancestors 'self'" in policy and "https://test" in policy
    # Asked for once: the second opening isn't the home's upload.
    count = len(pc.got)
    assert (await ask(page)).status_code == 200 and len(pc.got) == count
    base = page.rsplit("/", 1)[0]
    script = await ask(f"{base}/assets/index-a1.js")
    assert script.headers["content-type"].startswith("text/javascript") and "immutable" in script.headers["cache-control"]
    assert (await ask(f"{base}/assets/none.js")).status_code == 404
    count = len(pc.got)
    for bad in (
        page.replace(got["id"], str(uuid.uuid4())),
        page.replace(BUILD, "f" * 16),
        f"{base}/index.html",
        f"{base}/assets/..%2f..%2fsecret",
        f"{base}/assets/a/b.js",
    ):
        assert (await client.get(bad)).status_code == 404, bad
    assert (await client.get(page, headers={"Sec-Fetch-Dest": "document"})).status_code == 404
    assert len(pc.got) == count


async def test_news_reaches_the_phone_unless_they_are_looking(client, user, monkeypatch):
    from app.computer_models import link, projects
    from app.notifications import dispatch

    sent = []

    async def note(**kw):
        sent.append(kw)

    monkeypatch.setattr(dispatch, "notify_user", note)
    got, pc, _ = await _ready(client, user)
    news = {"t": "news", "kind": "needs_you", "title": "Fix the\nlogin", "project": "Shop", "thread": "t-1"}
    pc.say({**news, "kind": "made up"})
    pc.say({**news, "thread": "../x"})
    pc.say(news)
    await _until(lambda: sent)
    assert len(sent) == 1
    assert sent[0]["title"] == "Fix the login" and sent[0]["body"] == "Shop: an agent is waiting for your answer."
    assert sent[0]["user_id"] == user.id and sent[0]["url"] == f"/projects?computer={got['id']}&thread=t-1"
    ws, _task = await _open(got, user, pc)
    ws.say({"t": "seen", "on": True})
    line = link.online(uuid.UUID(got["id"]))
    await _until(lambda: any(p.seen for p in line.pages.values()))
    pc.say(news)
    pc.say({"t": "ping"})
    await _until(lambda: pc.got[-1] == {"t": "pong"})
    assert len(sent) == 1
    ws.say({"t": "seen", "on": False})
    await _until(lambda: not any(p.seen for p in line.pages.values()))
    monkeypatch.setattr(projects, "NEWS_MOST", 3)
    for _ in range(5):
        pc.say(news)
    pc.say({"t": "ping"})
    await _until(lambda: pc.got[-1] == {"t": "pong"} and len(sent) >= 3)
    assert len(sent) == 3


async def test_a_file_that_trickles_in_or_never_ends_is_given_up(monkeypatch):
    from fastapi import HTTPException

    from app.computer_models import projects

    class Line:
        def __init__(self, gap):
            self.files, self.gap = {}, gap

        async def send(self, msg):
            async def trickle():
                while msg["id"] in self.files:
                    self.files[msg["id"]].put_nowait({"ok": True, "s": "x" * 100, "more": True})
                    await asyncio.sleep(self.gap)

            self.task = asyncio.create_task(trickle())

    monkeypatch.setattr(projects, "FILE_S", 0.2)
    with pytest.raises(HTTPException) as late:
        await projects._fetch(Line(0.02), "away.html")
    assert late.value.status_code == 504
    monkeypatch.setattr(projects, "MAX_COMING", 1000)
    assert await projects._fetch(Line(0), "away.html") is None
    assert projects._held.files == 0


async def test_a_computer_that_is_off_is_still_listed(client, user, other):
    async def listed(who):
        return (await client.get("/api/computer-models/projects", headers=_auth(who))).json()

    got, pc, task = await _ready(client, user)
    assert [c["id"] for c in (await listed(user))["computers"]] == [got["id"]]
    assert (await listed(user))["asleep"] == []
    pc.say({"t": "projects", "on": False})
    await asyncio.sleep(0.05)
    # Connected, but it lets nobody open them: not gone since any time.
    assert await listed(user) == {"computers": [], "asleep": [{"id": got["id"], "name": "STUDY-PC", "seen": None}]}
    pc.up.put_nowait(None)
    await asyncio.wait_for(task, 5)
    [off] = (await listed(user))["asleep"]
    assert off["seen"] and await listed(other) == {"computers": [], "asleep": []}


async def test_a_device_that_asks_is_told_of_but_not_over_and_over(client, user, monkeypatch):
    from app.computer_models import projects

    sent = []

    async def notify(**kw):
        sent.append(kw)

    monkeypatch.setattr("app.notifications.dispatch.notify_user", notify)
    got, pc, _ = await _ready(client, user)
    for _ in range(projects.ASKS_MOST + 3):
        pc.say({"t": "asks", "name": "OFFICE\n\n" + "x" * 200})
    await _until(lambda: len(sent) == projects.ASKS_MOST)
    await asyncio.sleep(0.05)
    assert len(sent) == projects.ASKS_MOST
    first = sent[0]
    assert first["user_id"] == user.id and first["url"] == "/projects" and first["urgency"] == "high"
    assert first["title"].startswith("OFFICE xxx") and "STUDY-PC" in first["body"] and len(first["title"]) < 100
