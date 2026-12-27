"""Using the agents on one's other computer (``computer_models/borrow.py``)."""
from __future__ import annotations

import asyncio

import pytest

from tests.test_computer_models import Computer, _allow, _auth, _dial, _until, client, other  # noqa: F401
from tests.test_computer_projects import PageWs


class Borrower(PageWs):
    client = None


@pytest.fixture(autouse=True)
def _fresh():
    from app.computer_models import borrow, core, link

    for m in (borrow, core, link):
        m.reset()
    yield
    for m in (borrow, core, link):
        m.reset()


TOOLS = [
    {"name": "read", "description": "What the page says", "parameters": {"type": "object", "properties": {}}},
    {"name": "no good"},
]


async def _ticket(client, user):
    r = await client.post("/api/computer-models/borrow", headers=_auth(user))
    assert r.status_code == 200, r.text
    return r.json()["ticket"]


async def _borrow(ticket, own=None):
    from app.computer_models import borrow

    ws = Borrower()
    ws.say({"t": "hello", "ticket": ticket, **({"link": own} if own else {})})
    task = asyncio.create_task(borrow.serve(ws))
    await _until(lambda: ws.closed is not None or ws.said("offers"))
    return ws, task


def _ask(got, **kw):
    return {"t": "ask", "id": "a1", "computer": got["id"], "agent": "claude", "model": "opus", "effort": "high", "system": "Be brief.", "prompt": "What is this page?", "tools": TOOLS, **kw}


async def _over(*pairs):
    for ws, task in pairs:
        ws.up.put_nowait(None)
        await asyncio.wait_for(task, 5)


async def test_the_other_computer_answers_with_this_ones_tools(client, user):
    _, got = await _allow(client, user)
    pc = Computer()
    pc.calls = [{"call": "1", "name": "read", "args": {"tab": 2}}]
    pc, line = await _dial(got, pc)
    ws, task = await _borrow(await _ticket(client, user))
    [c] = ws.said("offers")[-1]["computers"]
    # Only an agent that takes tools is any use there.
    assert (c["id"], c["name"], [a["id"] for a in c["agents"]]) == (got["id"], "STUDY-PC", ["claude"])

    ws.say(_ask(got))
    await _until(lambda: ws.said("call"))
    asked = pc.asks()[0]
    assert (asked["system"], asked["prompt"], asked["effort"]) == ("Be brief.", "What is this page?", "high")
    assert [t["name"] for t in asked["tools"]] == ["read"]
    call = ws.said("call")[0]
    assert (call["id"], call["name"], call["args"]) == ("a1", "read", {"tab": 2})
    ws.say({"t": "result", "id": "a1", "call": call["call"], "s": "A page about ponds."})
    await _until(lambda: ws.said("end"))
    assert [m["s"] for m in pc.got if m["t"] == "result"] == ["A page about ponds."]
    assert "".join(m["s"] for m in ws.said("text")) == "Hello"
    assert ws.said("end") == [{"t": "end", "id": "a1", "ok": True, "in": 12, "out": 3}]
    await _over((ws, task), (pc, line))


async def test_a_ticket_is_for_one_person_and_one_connection(client, user, other):
    _, got = await _allow(client, user)
    pc, line = await _dial(got)
    ticket = await _ticket(client, other)
    ws, task = await _borrow(ticket)
    # Somebody else's computer isn't there, whatever is asked for, admins included.
    assert ws.said("offers")[-1]["computers"] == []
    ws.say(_ask(got))
    await _until(lambda: ws.said("end"))
    assert ws.said("end")[0]["ok"] is False and not pc.asks()
    for t in (ticket, "made up"):
        again, done = await _borrow(t)
        await done
        assert again.closed == 4401
    assert (await client.post("/api/computer-models/borrow")).status_code in (401, 403)
    await _over((ws, task), (pc, line))


async def test_a_computer_does_not_borrow_from_itself(client, user):
    _, got = await _allow(client, user)
    pc, line = await _dial(got)
    ws, task = await _borrow(await _ticket(client, user), own=got["id"])
    assert ws.said("offers")[-1]["computers"] == []
    ws.say(_ask(got))
    await _until(lambda: ws.said("end"))
    assert not pc.asks()
    await _over((ws, task), (pc, line))


async def test_stopping_and_losing_either_end(client, user):
    _, got = await _allow(client, user)
    pc, line = await _dial(got)
    pc.answers = False
    ws, task = await _borrow(await _ticket(client, user))
    ws.say(_ask(got))
    await _until(lambda: pc.asks())
    ws.say({"t": "stop", "id": "a1"})
    await _until(lambda: ws.said("end"))
    assert [m["t"] for m in pc.got if m["t"] == "stop"] == ["stop"]
    # This end goes away in the middle: the other computer stops working on it.
    ws.say(_ask(got, id="a2"))
    await _until(lambda: len(pc.asks()) == 2)
    await _over((ws, task))
    await _until(lambda: len([m for m in pc.got if m["t"] == "stop"]) == 2)
    # The other one goes away: the person is told.
    ws, task = await _borrow(await _ticket(client, user))
    ws.say(_ask(got, id="a3"))
    await _until(lambda: len(pc.asks()) == 3)
    await _over((pc, line))
    await _until(lambda: ws.said("end"))
    assert "isn't connected" in ws.said("end")[0]["error"]
    await _over((ws, task))


async def test_signing_out_ends_it(client, db, user, monkeypatch):
    from app.computer_models import borrow

    monkeypatch.setattr(borrow, "LOOK_S", 0.02)
    monkeypatch.setattr(borrow, "ALLOWED_S", 0.02)
    ws, task = await _borrow(await _ticket(client, user))
    assert ws.closed is None
    user.token_version = (user.token_version or 0) + 1
    await db.commit()
    await _until(lambda: ws.closed is not None)
    assert ws.closed == 4403
    await _over((ws, task))


async def test_it_may_open_the_other_computers_projects(client, user, other):
    """The desktop app's list of them, and a ticket for each connection to one."""
    from app.computer_models import link, projects
    from tests.test_computer_projects import BUILD

    _, got = await _allow(client, user)
    pc, line = await _dial(got)
    _, mine = await _allow(client, user)
    ws, task = await _borrow(await _ticket(client, user), own=mine["id"])
    await _until(lambda: ws.said("places"))
    assert ws.said("places")[-1]["computers"] == [] and [c["id"] for c in ws.said("places")[-1]["asleep"]] == [got["id"]]
    link.online(__import__("uuid").UUID(got["id"])).projects = BUILD
    ws2, task2 = await _borrow(await _ticket(client, user), own=mine["id"])
    await _until(lambda: ws2.said("places"))
    [c] = ws2.said("places")[-1]["computers"]
    assert c["id"] == got["id"] and c["page"].endswith(f"/{BUILD}/away.html")

    ws2.say({"t": "ticket", "id": "n1"})
    await _until(lambda: ws2.said("ticket"))
    ticket = ws2.said("ticket")[0]["ticket"]
    for _ in range(2):  # good for one connection
        page = PageWs()
        page.say({"ticket": ticket, "computer": got["id"]})
        opened = asyncio.create_task(projects.page_socket(page))
        await _until(lambda: page.closed is not None or any(m["t"] == "open" for m in pc.got))
        if _ == 0:
            assert page.closed is None
            page.up.put_nowait(None)
        await asyncio.wait_for(opened, 5)
        pc.got.clear()
    assert page.closed == link.CLOSE_BAD

    # Somebody else's ticket opens nothing of this person's.
    page = PageWs()
    page.say({"ticket": await _ticket(client, other), "computer": got["id"]})
    await asyncio.wait_for(projects.page_socket(page), 5)
    assert page.closed == projects.CLOSE_OFFLINE
    await _over((ws, task), (ws2, task2), (pc, line))
