"""Projects: pairing a computer, and the line to it.

Everything here goes through the real endpoints with the fake runner
(``tests/projects_fake.py``): a code approved by a signed-in admin, a
credential kept only as a hash, hello and welcome, requests and answers,
streamed output, cancel, a dropped line that loses nothing, and a runner that
lies about who it is or what is its own.
"""
from __future__ import annotations

import asyncio
import json
import uuid

import pytest
from sqlalchemy import select

from tests.projects_fake import Command, FakeRunner, Line, client, hdr, paired, person, project, turn_on, wait  # noqa: F401

P = "/api/projects"


async def _runner_row(db, runner_id: str):
    from app.projects.models import ProjRunner

    return (await db.execute(select(ProjRunner).where(ProjRunner.id == uuid.UUID(runner_id)).execution_options(populate_existing=True))).scalar_one()


# ------------------------------------------------------------------ pairing


async def test_a_code_on_the_computer_approved_by_its_owner_gives_one_credential(user, client, db):
    await turn_on(client, user)
    pc = FakeRunner("Sam's PC")
    started = await pc.ask_to_pair(client)
    assert len(started["code"]) == 9 and started["code"][4] == "-"
    # Nothing to collect until someone says yes.
    assert await pc.collect(client, started) == {"status": "pending"}
    # However it's typed, the page shows what is asking.
    typed = started["code"].replace("-", " ").lower()
    seen = (await client.get(f"{P}/runners/connect/code/{typed}", headers=hdr(user))).json()
    assert seen == {"name": "Sam's PC", "platform": "windows", "status": "pending"}
    assert (await client.post(f"{P}/runners/connect/code/{typed}/approve", headers=hdr(user))).status_code == 200
    got = await pc.collect(client, started)
    assert got["status"] == "approved" and got["token"].startswith("prn_")
    # Only its hash is kept, and it belongs to whoever approved it.
    row = await _runner_row(db, got["runner_id"])
    assert row.user_id == user.id and len(row.token_hash) == 64 and got["token"] not in (row.token_hash, row.name)
    # Handed over once: asking again gets nothing, for anyone.
    assert (await pc.collect(client, started))["status"] == "http 404"
    assert (await client.get(f"{P}/runners/connect/code/{typed}", headers=hdr(user))).status_code == 404
    listed = (await client.get(f"{P}/runners", headers=hdr(user))).json()["runners"]
    assert [(r["name"], r["platform"], r["online"]) for r in listed] == [("Sam's PC", "windows", False)]
    assert "token" not in json.dumps(listed) and got["token"] not in json.dumps(listed)


async def test_a_wrong_code_a_wrong_secret_and_an_old_code_get_nothing(user, client, db):
    from app.projects.models import ProjConnect

    await turn_on(client, user)
    pc = FakeRunner()
    started = await pc.ask_to_pair(client)
    assert (await client.get(f"{P}/runners/connect/code/ZZZZ-ZZZZ", headers=hdr(user))).status_code == 404
    assert (await client.post(f"{P}/runners/connect/code/nonsense/approve", headers=hdr(user))).status_code == 404
    # Someone who saw the code but doesn't hold the computer's secret can't collect.
    await client.post(f"{P}/runners/connect/code/{started['code']}/approve", headers=hdr(user))
    r = await client.post(f"{P}/runners/connect/poll", json={"id": started["id"], "poll_secret": "y" * 43})
    assert r.status_code == 404
    # Ten minutes and it is gone.
    late = await FakeRunner().ask_to_pair(client)
    await db.execute(ProjConnect.__table__.update().where(ProjConnect.id == uuid.UUID(late["id"])).values(expires_at=ProjConnect.created_at))
    await db.commit()
    assert (await client.post(f"{P}/runners/connect/code/{late['code']}/approve", headers=hdr(user))).status_code == 404
    assert (await client.post(f"{P}/runners/connect/poll", json={"id": late["id"], "poll_secret": late["poll_secret"]})).status_code == 404
    # A kind of computer nobody has heard of.
    assert (await client.post(f"{P}/runners/connect/start", json={"name": "x", "platform": "toaster"})).status_code == 422


async def test_saying_no_and_a_code_someone_else_answered(user, client, db):
    await turn_on(client, user)
    other = await person(db, "admin")
    pc = FakeRunner()
    started = await pc.ask_to_pair(client)
    assert (await client.post(f"{P}/runners/connect/code/{started['code']}/deny", headers=hdr(user))).status_code == 200
    assert await pc.collect(client, started) == {"status": "denied"}
    assert (await client.post(f"{P}/runners/connect/code/{started['code']}/approve", headers=hdr(user))).status_code == 409
    # Once one admin has answered a code, another can't see or take it.
    assert (await client.get(f"{P}/runners/connect/code/{started['code']}", headers=hdr(other))).status_code == 404
    assert (await client.post(f"{P}/runners/connect/code/{started['code']}/approve", headers=hdr(other))).status_code == 404
    # A computer is paired to whoever approved it, not to whoever else is an admin.
    pc2 = FakeRunner("Other's PC")
    await pc2.pair(client, hdr(other))
    assert (await client.get(f"{P}/runners", headers=hdr(user))).json() == {"runners": []}
    assert [r["name"] for r in (await client.get(f"{P}/runners", headers=hdr(other))).json()["runners"]] == ["Other's PC"]


async def test_an_approval_does_not_outlive_signing_out_everywhere(user, client, db):
    await turn_on(client, user)
    pc = FakeRunner()
    started = await pc.ask_to_pair(client)
    await client.post(f"{P}/runners/connect/code/{started['code']}/approve", headers=hdr(user))
    user.token_version += 1
    await db.commit()
    assert (await pc.collect(client, started))["status"] == "http 404"
    assert (await client.get(f"{P}/runners", headers=hdr(user))).json() == {"runners": []}


async def test_only_so_many_computers_may_be_waiting_or_paired(user, client, db, monkeypatch):
    from app.projects import runner_router

    await turn_on(client, user)
    monkeypatch.setattr(runner_router, "MAX_RUNNERS", 1)
    await FakeRunner("One").pair(client, hdr(user))
    second = await FakeRunner("Two").ask_to_pair(client)
    r = await client.post(f"{P}/runners/connect/code/{second['code']}/approve", headers=hdr(user))
    assert r.status_code == 409 and "Remove one" in r.json()["detail"]
    monkeypatch.setattr(runner_router, "MAX_WAITING", 1)
    r = await client.post(f"{P}/runners/connect/start", json={"name": "Three", "platform": "windows"})
    assert r.status_code == 429


# ------------------------------------------------------------------ hello


async def test_hello_and_welcome(user, client, db):
    from app.projects import relay

    await turn_on(client, user)
    pc = await paired(client, user, folders={"shop-site": {"a.txt": "1"}})
    assert pc.welcome == {"t": "welcome", "ping": 25, "proto": 2, "min_proto": 2, "max_frame": relay.MAX_FRAME}
    row = await _runner_row(db, pc.runner_id)
    assert (row.version, row.proto, row.engine["kind"], row.engine["wall"]) == ("0.0.test", 2, "own", {"egress": True})
    assert row.last_seen_at is not None
    listed = (await client.get(f"{P}/runners", headers=hdr(user))).json()["runners"][0]
    assert listed["online"] is True and listed["engine"] == "own"
    got = (await client.get(f"{P}/runners/{pc.runner_id}/folders", headers=hdr(user))).json()
    assert got["online"] is True and [(f["name"], f["git"]) for f in got["folders"]] == [("shop-site", False)]
    # It goes away: the page is told the truth.
    await pc.drop()
    await wait(lambda: not relay.online(uuid.UUID(pc.runner_id)))
    assert (await client.get(f"{P}/runners", headers=hdr(user))).json()["runners"][0]["online"] is False
    assert (await client.get(f"{P}/runners/{pc.runner_id}/folders", headers=hdr(user))).json() == {"online": False, "folders": []}


async def test_a_wrong_or_missing_credential_is_turned_away(user, client, db):
    from app.projects import relay

    await turn_on(client, user)
    pc = FakeRunner()
    await pc.pair(client, hdr(user))
    for bad in (
        pc.hello(key="x" * 43),
        pc.hello(runner=str(uuid.uuid4())),
        pc.hello(runner="not-an-id"),
        {**pc.hello(), "t": "req"},
        {k: v for k, v in pc.hello().items() if k != "key"},
        "this is not json",
        "[1, 2, 3]",
    ):
        line = await Line().open()
        await line.say(bad)
        assert await line.hear() is None and line.closed == relay.CLOSE_BAD, bad
    assert not relay.online(uuid.UUID(pc.runner_id))


async def test_a_runner_too_old_to_talk_to_is_told_so(user, client, db):
    from app.projects import relay

    await turn_on(client, user)
    pc = FakeRunner()
    await pc.pair(client, hdr(user))
    line = await Line().open()
    await line.say(pc.hello(proto=1))
    assert await line.hear() == {"t": "bye", "reason": "proto", "min_proto": 2}
    assert await line.hear() is None and line.closed == relay.CLOSE_PROTO
    # One that speaks something newer is talked to in what this server speaks.
    await pc.connect(proto=3)
    assert pc.welcome["proto"] == 2


async def test_too_many_wrong_hellos_from_one_address_are_shut_out_for_a_while(user, client, db, monkeypatch):
    from app.projects import relay

    await turn_on(client, user)
    monkeypatch.setattr(relay, "MAX_BAD_HELLOS", 2)
    pc = FakeRunner()
    await pc.pair(client, hdr(user))
    for _ in range(2):
        line = await Line("198.51.100.7").open()
        await line.say(pc.hello(key="x" * 43))
        assert await line.ended() == relay.CLOSE_BAD
    # Even the right credential, from there, for now.
    await pc.connect(ip="198.51.100.7")
    assert pc.welcome is None and await pc.closed() == relay.CLOSE_BUSY
    # From anywhere else it is fine.
    await pc.connect(ip="198.51.100.8")
    assert pc.welcome["t"] == "welcome"


async def test_the_same_computer_dialling_again_replaces_its_old_line(user, client, db):
    from app.projects import relay

    await turn_on(client, user)
    pc = await paired(client, user)
    old = pc.line
    await pc.connect()
    assert pc.welcome["t"] == "welcome"
    assert await old.ended() == relay.CLOSE_REPLACED
    assert relay.online(uuid.UUID(pc.runner_id)) and relay.link(uuid.UUID(pc.runner_id)).ws is not None


# ------------------------------------------------------------------ requests, output, cancel


async def test_a_request_is_answered_and_its_output_arrives_in_order(user, client, db):
    from app.projects import relay

    await turn_on(client, user)
    pc = await paired(client, user, folders={"shop-site": {"README.md": "hello"}})
    rid, fid = uuid.UUID(pc.runner_id), next(iter(pc.folders))
    assert (await relay.request(rid, user.id, "fs.read", {"path": "README.md"}, folder=fid))["text"] == "hello"
    await relay.request(rid, user.id, "fs.write", {"path": "src/a.py", "text": "x = 1"}, folder=fid)
    assert [e["path"] for e in (await relay.request(rid, user.id, "fs.list_tree", folder=fid))["entries"]] == ["README.md", "src", "src/a.py"]
    # What the computer refuses comes back as its words and a short code.
    with pytest.raises(relay.RunnerSaidNo) as no:
        await relay.request(rid, user.id, "fs.read", {"path": "../../Users/sam/.ssh/id_rsa"}, folder=fid)
    assert no.value.code == "outside"
    # The request names the folder by the id the computer gave it: never a path.
    sent = pc.asked[-1]
    assert set(sent) == {"t", "id", "op", "args", "folder"} and sent["folder"] == fid

    pc.commands["npm test"] = Command(out=[("o", "> test\n"), ("o", "3 passed\n"), ("e", "1 warning\n")], exit=0)
    call = await relay.start(rid, user.id, "proc.run", {"command": "npm test"}, folder=fid)
    assert [chunk async for chunk in call.output()] == [(1, "o", "> test\n"), (2, "o", "3 passed\n"), (3, "e", "1 warning\n")]
    assert (await call.result())["exit"] == 0
    assert relay.in_flight(rid) == 0


async def test_the_same_request_id_is_done_once(user, client, db):
    from app.projects import relay

    await turn_on(client, user)
    pc = await paired(client, user, folders={"shop-site": {}})
    rid, fid = uuid.UUID(pc.runner_id), next(iter(pc.folders))
    first = await relay.start(rid, user.id, "fs.write", {"path": "n.txt", "text": "1"}, folder=fid, call_id="step-7")
    assert (await first.result())["bytes"] == 1
    pc.folders[fid]["files"]["n.txt"] = "changed since"
    again = await relay.start(rid, user.id, "fs.write", {"path": "n.txt", "text": "1"}, folder=fid, call_id="step-7")
    assert (await again.result())["bytes"] == 1
    assert pc.folders[fid]["files"]["n.txt"] == "changed since"


async def test_cancel_stops_it_and_a_slow_answer_times_out(user, client, db):
    from app.projects import relay

    await turn_on(client, user)
    pc = await paired(client, user, folders={"shop-site": {}})
    rid, fid = uuid.UUID(pc.runner_id), next(iter(pc.folders))
    pc.commands["npm run dev"] = Command(out=[("o", "ready\n"), ("o", "never\n")], hold_after=1)
    call = await relay.start(rid, user.id, "proc.run", {"command": "npm run dev"}, folder=fid)
    stream = call.output()
    assert await anext(stream) == (1, "o", "ready\n")
    await call.cancel()
    with pytest.raises(relay.RunnerSaidNo) as stopped:
        await call.result()
    assert stopped.value.code == "cancelled"
    assert [c async for c in stream] == []
    assert {"t": "cancel", "id": call.id} in pc.heard

    slow = await relay.start(rid, user.id, "proc.run", {"command": "npm run dev"}, folder=fid)
    with pytest.raises(relay.RunnerTimeout):
        await slow.result(timeout=0.05)
    await wait(lambda: {"t": "cancel", "id": slow.id} in pc.heard)
    assert relay.in_flight(rid) == 0


# ------------------------------------------------------------------ a dropped line


async def test_a_long_command_survives_the_line_dropping(user, client, db):
    from app.projects import relay

    await turn_on(client, user)
    pc = await paired(client, user, folders={"shop-site": {}})
    rid, fid = uuid.UUID(pc.runner_id), next(iter(pc.folders))
    pc.commands["npm test"] = Command(out=[("o", "one\n"), ("o", "two\n"), ("e", "three\n")], exit=1, hold_after=1)
    call = await relay.start(rid, user.id, "proc.run", {"command": "npm test"}, folder=fid, durable=True)
    quick = await relay.start(rid, user.id, "proc.run", {"command": "npm test"}, folder=fid)
    stream = call.output()
    assert await anext(stream) == (1, "o", "one\n")

    await pc.drop()
    await wait(lambda: not relay.online(rid))
    # A request that can't outlive its line fails now; the long one waits.
    with pytest.raises(relay.RunnerOffline):
        await quick.result()
    assert not call.fut.done()
    with pytest.raises(relay.RunnerOffline):
        await relay.start(rid, user.id, "fs.list_tree", folder=fid)

    # The command finishes while nobody is listening: the computer keeps it.
    pc.release()
    await wait(lambda: pc.outbox[call.id]["res"] is not None)
    assert not call.fut.done()

    await pc.connect()
    # Asked what became of it, and from where: nothing is heard twice.
    await wait(lambda: any(m["t"] == "resume" for m in pc.heard))
    resume = next(m for m in pc.heard if m["t"] == "resume")
    assert resume["ids"] == [call.id] and resume["seq"] == {call.id: 1}
    assert [c async for c in stream] == [(2, "o", "two\n"), (3, "e", "three\n")]
    assert (await call.result())["exit"] == 1
    assert relay.in_flight(rid) == 0


async def test_a_cancel_made_while_the_line_was_down_is_said_again(user, client, db):
    from app.projects import relay

    await turn_on(client, user)
    pc = await paired(client, user, folders={"shop-site": {}})
    rid, fid = uuid.UUID(pc.runner_id), next(iter(pc.folders))
    pc.commands["sleep"] = Command(out=[("o", "z\n")], hold_after=1)
    call = await relay.start(rid, user.id, "proc.run", {"command": "sleep"}, folder=fid, durable=True)
    await wait(lambda: len(pc.outbox.get(call.id, {}).get("out", [])) == 1)
    await pc.drop()
    await wait(lambda: not relay.online(rid))
    await call.cancel()
    await pc.connect()
    with pytest.raises(relay.RunnerSaidNo) as stopped:
        await call.result()
    assert stopped.value.code == "cancelled"


async def test_a_computer_that_never_comes_back_or_has_forgotten(user, client, db, monkeypatch):
    from app.projects import relay

    await turn_on(client, user)
    pc = await paired(client, user, folders={"shop-site": {}})
    rid, fid = uuid.UUID(pc.runner_id), next(iter(pc.folders))
    pc.commands["sleep"] = Command(out=[], hold_after=0)
    monkeypatch.setattr(relay, "RECONNECT_GRACE_S", 0.05)
    gone = await relay.start(rid, user.id, "proc.run", {"command": "sleep"}, folder=fid, durable=True)
    await pc.drop()
    with pytest.raises(relay.RunnerOffline):
        await gone.result()
    assert relay.in_flight(rid) == 0

    # It comes back having lost its memory (reinstalled, say): it says so.
    monkeypatch.setattr(relay, "RECONNECT_GRACE_S", 30.0)
    await pc.connect()
    await wait(lambda: relay.online(rid))
    lost = await relay.start(rid, user.id, "proc.run", {"command": "sleep"}, folder=fid, durable=True)
    await wait(lambda: lost.id in pc.outbox)
    await pc.drop()
    await wait(lambda: not relay.online(rid))
    pc.outbox.clear()
    await pc.connect()
    with pytest.raises(relay.RunnerSaidNo) as forgot:
        await lost.result()
    assert forgot.value.code == "unknown"


# ------------------------------------------------------------------ only its owner drives it


async def test_only_its_owner_can_send_a_computer_anything(user, client, db):
    from app.projects import relay

    await turn_on(client, user)
    other = await person(db, "admin")
    pc = await paired(client, user, folders={"shop-site": {"secret.txt": "mine"}})
    rid, fid = uuid.UUID(pc.runner_id), next(iter(pc.folders))
    asked = len(pc.asked)
    with pytest.raises(relay.NotYours):
        await relay.start(rid, other.id, "fs.read", {"path": "secret.txt"}, folder=fid)
    with pytest.raises(relay.NotYours):
        await relay.request(rid, other.id, "proc.run", {"command": "whoami"}, folder=fid)
    assert len(pc.asked) == asked and relay.in_flight(rid) == 0
    # Through the API it doesn't exist for them.
    assert (await client.post(f"{P}/runners/{pc.runner_id}/pick-folder", headers=hdr(other))).status_code == 404
    r = await client.post(P, headers=hdr(other), json={"name": "Theirs", "runner_id": pc.runner_id, "folder_id": fid, "budget_micros": 1_000_000})
    assert r.status_code == 404
    assert len(pc.asked) == asked
    # An op is a short dotted word, nothing else.
    for op in ("rm -rf /", "fs.read; reboot", "FS.READ", "", "a" * 80):
        with pytest.raises(ValueError):
            await relay.start(rid, user.id, op, folder=fid)


async def test_removing_a_computer_cuts_it_off_at_once(user, client, db):
    from app.projects import relay

    await turn_on(client, user)
    pc = await paired(client, user)
    proj = await project(client, user, pc)
    assert (await client.delete(f"{P}/runners/{pc.runner_id}", headers=hdr(user))).status_code == 200
    assert await pc.closed() == relay.CLOSE_REVOKED
    # Its credential is no good any more (a copy of it kept by someone is worthless).
    await pc.connect()
    assert pc.welcome is None and await pc.closed() == relay.CLOSE_REVOKED
    assert (await client.get(f"{P}/runners", headers=hdr(user))).json() == {"runners": []}
    # The project stays, with no computer.
    got = (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()
    assert got["computer"] is None
    assert (await client.get(f"{P}/{proj['id']}/status", headers=hdr(user))).json() == {"computer": None, "online": False, "folder_known": False}


# ------------------------------------------------------------------ limits


async def test_a_frame_that_is_too_big_ends_the_line(user, client, db):
    from app.projects import relay

    await turn_on(client, user)
    pc = await paired(client, user, folders={"shop-site": {}})
    rid, fid = uuid.UUID(pc.runner_id), next(iter(pc.folders))
    pc.commands["cat big"] = Command(out=[], hold_after=0)
    call = await relay.start(rid, user.id, "proc.run", {"command": "cat big"}, folder=fid)
    await pc.say({"t": "out", "id": call.id, "seq": 1, "s": "o", "d": "x" * (relay.MAX_FRAME + 1)})
    assert await pc.closed() == relay.CLOSE_TOO_BIG
    with pytest.raises(relay.RunnerOffline):
        await call.result()
    assert call.out_bytes == 0
    # A first frame that is too big to be a hello, too.
    line = await Line().open()
    await line.say(json.dumps({**pc.hello(), "pad": "x" * relay.MAX_HELLO}))
    assert await line.ended() == relay.CLOSE_BAD
    # And the server won't send a computer more than a frame's worth either.
    await pc.connect()
    with pytest.raises(ValueError):
        await relay.start(rid, user.id, "fs.write", {"path": "big", "text": "x" * relay.MAX_FRAME}, folder=fid)
    assert relay.in_flight(rid) == 0


async def test_output_past_the_cap_is_dropped_and_marked(user, client, db, monkeypatch):
    from app.projects import relay

    await turn_on(client, user)
    monkeypatch.setattr(relay, "MAX_CALL_OUTPUT", 10)
    pc = await paired(client, user, folders={"shop-site": {}})
    rid, fid = uuid.UUID(pc.runner_id), next(iter(pc.folders))
    pc.commands["yes"] = Command(out=[("o", "12345678"), ("o", "abcdefgh"), ("o", "more")])
    call = await relay.start(rid, user.id, "proc.run", {"command": "yes"}, folder=fid)
    assert (await call.result())["exit"] == 0
    assert [c async for c in call.output()] == [(1, "o", "12345678")]
    assert call.truncated is True


async def test_a_flood_of_frames_ends_the_line(user, client, db, monkeypatch):
    from app.projects import relay

    await turn_on(client, user)
    monkeypatch.setattr(relay, "FRAME_BURST", 5.0)
    monkeypatch.setattr(relay, "FRAMES_PER_S", 0.0)
    pc = await paired(client, user)
    for _ in range(10):
        await pc.say({"t": "pong"})
    assert await pc.closed() == relay.CLOSE_BUSY
    assert not relay.online(uuid.UUID(pc.runner_id))


async def test_the_server_answers_a_ping(user, client, db):
    await turn_on(client, user)
    pc = FakeRunner()
    await pc.pair(client, hdr(user))
    line = await Line().open()
    await line.say(pc.hello())
    assert (await line.hear())["t"] == "welcome"
    await line.say({"t": "ping"})
    assert await line.hear("pong") == {"t": "pong"}


async def test_a_silent_line_is_closed_and_a_live_one_is_pinged(user, client, db, monkeypatch):
    from app.projects import relay

    await turn_on(client, user)
    monkeypatch.setattr(relay, "PING_S", 0.03)
    monkeypatch.setattr(relay, "SILENT_S", 0.2)
    pc = FakeRunner()
    await pc.pair(client, hdr(user))
    line = await Line().open()
    await line.say(pc.hello())
    assert (await line.hear())["t"] == "welcome"
    assert await line.hear("ping") == {"t": "ping"}
    # It says nothing back: the server gives up on it.
    await line.ended()
    assert not relay.online(uuid.UUID(pc.runner_id))


# ------------------------------------------------------------------ a runner that lies


async def test_a_runner_cannot_be_someone_elses(user, client, db):
    """Its owner is whoever approved its pairing. Nothing it says changes that."""
    from app.projects import relay

    await turn_on(client, user)
    other = await person(db, "admin")
    mine = await paired(client, user)
    theirs = FakeRunner("Theirs")
    await theirs.pair(client, hdr(other))
    # Its own credential with my computer's id: no.
    line = await Line().open()
    await line.say(theirs.hello(runner=mine.runner_id))
    assert await line.ended() == relay.CLOSE_BAD
    # Claiming to be mine in the hello changes nothing about whose it is.
    await theirs.connect(user=str(user.id), user_id=str(user.id), owner=str(user.id))
    assert theirs.welcome["t"] == "welcome"
    live = relay.link(uuid.UUID(theirs.runner_id))
    assert live.user_id == other.id
    with pytest.raises(relay.NotYours):
        await relay.start(uuid.UUID(theirs.runner_id), user.id, "fs.list_tree")
    # My line is untouched by all of it.
    assert relay.link(uuid.UUID(mine.runner_id)).user_id == user.id


async def test_a_runner_cannot_answer_or_report_for_what_is_not_its_own(user, client, db, monkeypatch):
    from app.projects import events, relay

    await turn_on(client, user)
    other = await person(db, "admin")
    mine = await paired(client, user, folders={"shop-site": {}})
    proj = await project(client, user, mine)
    theirs = await paired(client, other, name="Theirs")
    their_project = await project(client, other, theirs, name="Their thing")
    rid, fid = uuid.UUID(mine.runner_id), next(iter(mine.folders))
    mine.commands["npm test"] = Command(out=[("o", "real\n")], exit=0, hold_after=0)
    call = await relay.start(rid, user.id, "proc.run", {"command": "npm test"}, folder=fid)
    await wait(lambda: call.id in mine.outbox)
    my_page, their_page = events.subscribe(user.id), events.subscribe(other.id)

    # Their runner tries to finish my request, feed it output, and report on my project.
    await theirs.say({"t": "res", "id": call.id, "ok": True, "data": {"exit": 0, "tail": "all good"}})
    await theirs.say({"t": "out", "id": call.id, "seq": 1, "s": "o", "d": "forged\n"})
    await theirs.say({"t": "evt", "kind": "land", "project": proj["id"], "data": {"landed": True}})
    await theirs.say({"t": "evt", "kind": "gate", "project": str(uuid.uuid4()), "data": {}})
    await theirs.say({"t": "evt", "kind": "made-up", "project": their_project["id"], "data": {}})
    their_live = relay.link(uuid.UUID(theirs.runner_id))
    await wait(lambda: their_live.strikes == 5)
    assert not call.fut.done() and call.seq == 0
    assert my_page.empty() and their_page.empty()

    # What is its own does get through, to its own owner only.
    await theirs.say({"t": "evt", "kind": "sandbox", "project": their_project["id"], "data": {"state": "ready"}})
    await wait(lambda: not their_page.empty())
    assert their_page.get_nowait() == {"type": "evt", "project": their_project["id"], "kind": "sandbox", "data": {"state": "ready"}}
    assert my_page.empty() and their_live.strikes == 5

    # My request ends the way my own computer says it did.
    mine.release()
    assert [c async for c in call.output()] == [(1, "o", "real\n")]
    assert (await call.result())["exit"] == 0

    # It keeps at it: the line is closed.
    monkeypatch.setattr(relay, "MAX_STRIKES", 8)
    for _ in range(3):
        await theirs.say({"t": "res", "id": "nope", "ok": True})
    assert await theirs.closed() == relay.CLOSE_MISBEHAVING


async def test_what_a_runner_says_about_folders_is_cleaned(user, client, db):
    from app.projects import relay

    await turn_on(client, user)
    pc = await paired(client, user)
    rid = uuid.UUID(pc.runner_id)
    await pc.say(
        {
            "t": "folders",
            "folders": [
                {"id": "f_goodgoodgood", "name": "C:\\Users\\sam\\Dev\\shop-site", "git": True},
                {"id": "f_unixunixunix", "name": "/home/sam/dev/blog/"},
                {"id": "../../etc", "name": "nope"},
                {"id": "short", "name": "nope"},
                {"id": "f_ctrlctrlctrl", "name": "evil\x00\x1b[2Jname"},
                "rubbish",
                {"name": "no id"},
            ],
        }
    )
    await wait(lambda: len(relay.folders(rid)) == 3)
    got = {f["id"]: (f["name"], f["git"]) for f in relay.folders(rid)}
    # Only the last part of a path is ever kept, and only ids that look like ids.
    assert got == {"f_goodgoodgood": ("shop-site", True), "f_unixunixunix": ("blog", False), "f_ctrlctrlctrl": ("evil[2Jname", False)}
    # A picked folder that comes back as a path is stored as its label too.
    pc.picks.append(("D:\\Work\\secret-client\\site", {}))
    picked = (await client.post(f"{P}/runners/{pc.runner_id}/pick-folder", headers=hdr(user))).json()
    assert picked["picked"] is True and picked["folder"]["name"] == "site"
    assert "secret-client" not in json.dumps(picked)


async def test_junk_frames_are_counted_not_obeyed(user, client, db, monkeypatch):
    from app.projects import relay

    await turn_on(client, user)
    monkeypatch.setattr(relay, "MAX_STRIKES", 4)
    pc = await paired(client, user)
    for junk in ("not json", "[]", json.dumps({"t": "req", "id": "x", "op": "fs.read"}), json.dumps({"t": "welcome"})):
        await pc.say(junk)
    assert await pc.closed() == relay.CLOSE_MISBEHAVING


# ------------------------------------------------------------------ the same computer, connected again


async def _pair_as(client, who, name: str, machine: str | None) -> tuple[FakeRunner, dict]:
    pc = FakeRunner(name)
    body = {"name": name, "platform": "windows"}
    if machine is not None:
        body["machine"] = machine
    r = await client.post(f"{P}/runners/connect/start", json=body)
    assert r.status_code == 201, r.text
    started = r.json()
    seen = (await client.get(f"{P}/runners/connect/code/{started['code']}", headers=hdr(who))).json()
    assert (await client.post(f"{P}/runners/connect/code/{started['code']}/approve", headers=hdr(who))).status_code == 200
    assert (await pc.collect(client, started))["status"] == "approved"
    return pc, seen


async def test_connecting_the_same_computer_again_keeps_it_the_same_computer(user, client, db):
    from app.projects import relay

    await turn_on(client, user)
    other = await person(db, "admin")
    machine = "ab12" * 8
    pc, seen = await _pair_as(client, user, "Sam's PC", machine)
    assert "again" not in seen
    await pc.connect()
    await wait(lambda: relay.folders_told(uuid.UUID(pc.runner_id)))
    proj = await project(client, user, pc)
    first_id, first_token = pc.runner_id, pc.token
    row = await _runner_row(db, first_id)
    assert row.machine == machine
    # The app lost its sign-in and asks to be connected afresh. The page says which computer this is.
    again, seen = await _pair_as(client, user, "Sam's PC (desk)", machine)
    assert seen["again"] == {"name": "Sam's PC", "removed": False}
    assert again.runner_id == first_id and again.token != first_token
    # One computer, renamed, and the line on the old sign-in was closed.
    listed = (await client.get(f"{P}/runners", headers=hdr(user))).json()["runners"]
    assert [(r["id"], r["name"]) for r in listed] == [(first_id, "Sam's PC (desk)")]
    assert await pc.closed() == relay.CLOSE_REPLACED
    # The old sign-in is worth nothing; the new one is this computer.
    await pc.connect()
    assert pc.welcome is None and await pc.closed() == relay.CLOSE_BAD
    again.folders = pc.folders
    await again.connect()
    assert again.welcome is not None
    await wait(lambda: relay.folder(uuid.UUID(first_id), proj["folder"]["id"]) is not None)
    # Its project carries on: same computer, connected, folder known.
    got = (await client.get(f"{P}/{proj['id']}", headers=hdr(user))).json()
    assert got["computer"]["id"] == first_id and got["computer"]["online"] is True
    assert (await client.get(f"{P}/{proj['id']}/status", headers=hdr(user))).json()["folder_known"] is True
    # Never across people: someone else sending the same value gets a computer of their own.
    theirs, seen = await _pair_as(client, other, "Not Sam's", machine)
    assert "again" not in seen and theirs.runner_id != first_id
    assert (await _runner_row(db, first_id)).user_id == user.id and (await _runner_row(db, theirs.runner_id)).user_id == other.id
    assert [r["id"] for r in (await client.get(f"{P}/runners", headers=hdr(user))).json()["runners"]] == [first_id]
    # No value, or a different one: a new computer, as before.
    plain, _ = await _pair_as(client, user, "Laptop", None)
    different, _ = await _pair_as(client, user, "Tower", "cd34" * 8)
    assert len({first_id, plain.runner_id, different.runner_id}) == 3
    assert (await _runner_row(db, plain.runner_id)).machine is None


async def test_a_removed_computer_connected_again_is_the_one_it_was(user, client, db, monkeypatch):
    from app.projects import relay, runner_router

    await turn_on(client, user)
    machine = "0f" * 16
    pc, _ = await _pair_as(client, user, "Sam's PC", machine)
    first_id = pc.runner_id
    assert (await client.delete(f"{P}/runners/{first_id}", headers=hdr(user))).status_code == 200
    assert (await _runner_row(db, first_id)).revoked_at is not None
    again, seen = await _pair_as(client, user, "Sam's PC", machine)
    assert seen["again"] == {"name": "Sam's PC", "removed": True}
    assert again.runner_id == first_id and (await _runner_row(db, first_id)).revoked_at is None
    await again.connect()
    assert again.welcome is not None and relay.online(uuid.UUID(first_id))
    # Connecting one you already have again takes no new place; a removed one coming back does.
    monkeypatch.setattr(runner_router, "MAX_RUNNERS", 1)
    once_more, _ = await _pair_as(client, user, "Sam's PC", machine)
    assert once_more.runner_id == first_id
    gone = "1e" * 16
    r = await client.post(f"{P}/runners/connect/start", json={"name": "Spare", "platform": "windows", "machine": gone})
    r = await client.post(f"{P}/runners/connect/code/{r.json()['code']}/approve", headers=hdr(user))
    assert r.status_code == 409 and "Remove one" in r.json()["detail"]


async def test_the_machine_value_must_look_like_one(user, client, db):
    await turn_on(client, user)
    for bad in ("short", "AB12" * 8, "zz" * 16, "ab12" * 17, "ab12 " * 4, 12345):
        r = await client.post(f"{P}/runners/connect/start", json={"name": "PC", "platform": "windows", "machine": bad})
        assert r.status_code == 422, bad
    for good in ("a" * 16, "0123456789abcdef" * 4):
        r = await client.post(f"{P}/runners/connect/start", json={"name": "PC", "platform": "windows", "machine": good})
        assert r.status_code == 201, good
