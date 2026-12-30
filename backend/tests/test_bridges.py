"""Chats of other apps in Rooms, against a pretend bridge (``pretend_bridge``):
both directions, whose they are, nothing lost and nothing twice."""
from __future__ import annotations

import asyncio
import dataclasses
import io
import socket
import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import func, select, text, update

from tests.pretend_bridge import Pretend, now_ms, picture
from tests.test_rooms import H, _quiet_background, client, mk_user, nobody_welcomed, people, say  # noqa: F401

APP = "messenger"


@pytest.fixture
def later(monkeypatch):
    """What inbound would do in the background, for a test to run or not."""
    from app.bridges import inbound

    held: dict[str, object] = {}

    def hold(coro, name=None):
        if name in held:
            held.pop(name).close()
        held[name] = coro

    monkeypatch.setattr(inbound, "spawn", hold)
    yield held
    for c in held.values():
        c.close()


@pytest.fixture
async def bridge(db, client, later, monkeypatch):  # noqa: F811
    import uvicorn

    from app.bridges import kinds, outbound, setup
    from app.config import get_settings
    from app.main import app
    from app.rooms import settings

    monkeypatch.setattr(get_settings(), "PROMPTLY_PROFILES", "bridges")
    await settings.save(db, {"other_apps": True})
    await db.commit()
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    kind = dataclasses.replace(kinds.KINDS[APP], url=f"http://127.0.0.1:{port}")
    monkeypatch.setitem(kinds.KINDS, APP, kind)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
        conf = setup.config(kind)
        conf["homeserver"]["address"] = f"http://test/api/internal/bridges/{APP}"
        p = Pretend(conf, http=http)
        server = uvicorn.Server(uvicorn.Config(p.app, host="127.0.0.1", port=port, log_level="error"))
        task = asyncio.create_task(server.serve())
        while not server.started:
            await asyncio.sleep(0.01)

        async def go() -> str:
            """Everything in line crosses, and its answers come back."""
            did = "went"
            while did == "went":
                did = await outbound.step(APP)
                await p.settled()
            return did

        p.go = go
        yield p
        server.should_exit = True
        await task


def me(u) -> str:
    return f"@u_{u.id.hex}:promptly"


async def signed_in(client, bridge, u, name="Ann"):  # noqa: F811
    r = await client.post(f"/api/rooms/apps/{APP}/login", headers=H(u), json={"way": "messenger-lite-android"})
    assert r.status_code == 200, r.text
    r = await client.post(f"/api/rooms/apps/{APP}/login/step", headers=H(u), json={"username": f"{name}@example.com", "password": "any-secret"})
    assert r.json() == {"type": "complete", "words": ""}, r.text
    await bridge.status(me(u), "CONNECTED")


@pytest.fixture
async def chat(client, bridge, people):  # noqa: F811
    """Ann is signed in and has a chat with Sam. (room handle, room id, Sam)"""
    await signed_in(client, bridge, people[0])
    sam = await bridge.person(7, "Sam Whitlock", phone="+61 491 570 156", face=picture(1, 200, 200, face=True))
    room = await bridge.chat(me(people[0]), "t7", [sam])
    return room, str(uuid.UUID(room[1:33])), sam


async def seen(client, u, rid) -> list[dict]:  # noqa: F811
    r = await client.get(f"/api/rooms/rooms/{rid}/messages", headers=H(u))
    assert r.status_code == 200, r.text
    return r.json()["messages"]


async def boot(client, u) -> dict:  # noqa: F811
    r = await client.get("/api/rooms/bootstrap", headers=H(u))
    assert r.status_code == 200, r.text
    return r.json()


async def attach(client, u, rid, data: bytes, name: str, mime: str) -> str:  # noqa: F811
    r = await client.post(f"/api/rooms/rooms/{rid}/attachments", headers=H(u), files={"file": (name, data, mime)})
    assert r.status_code == 201, r.text
    return r.json()["id"]


# ------------------------------------------------------------------ in


async def test_what_they_say_arrives_as_a_chat(client, bridge, chat, people):  # noqa: F811
    ann = people[0]
    room, rid, sam = chat
    await bridge.says(room, sam, "Can I borrow your drill?")
    b = await boot(client, ann)
    r = next(d for d in b["dms"] if d["id"] == rid)
    assert (r["kind"], r["app"], r["group"], r["mode"], r["unread"]) == ("bridge", APP, False, "show", 1)
    assert r["preview"]["body"] == "Can I borrow your drill?"
    them = b["users"][r["preview"]["author_id"]]
    assert them["name"] == "Sam Whitlock" and them["outside"] == APP
    assert (await client.get(them["avatar_url"])).headers["content-type"] == "image/webp"
    assert (await client.get(them["avatar_url"].replace("sig=", "sig=0"))).status_code == 404
    assert b["apps"]["apps"][0]["account"]["state"] == "on"
    # And they never become somebody of this server.
    from app.auth.models import User

    assert await seen(client, ann, rid)
    async with __import__("app.database", fromlist=["x"]).SessionLocal() as s:
        assert not await s.scalar(select(func.count()).select_from(User).where(User.username.ilike("%whitlock%")))


async def test_the_same_thing_twice_is_one_thing(client, bridge, chat, people):  # noqa: F811
    room, rid, sam = chat
    t = now_ms()
    a = await bridge.says(room, sam, "hello", ts=t, txn="x1")
    assert await bridge.says(room, sam, "hello", ts=t, txn="x1") == a  # it didn't hear our answer
    assert await bridge.says(room, sam, "hello", ts=t, txn="x2") == a  # it started over and tells it again
    await bridge.says(room, sam, "hello", ts=t + 60_000)  # said again a minute later: said twice
    assert [m["body"] for m in await seen(client, people[0], rid)] == ["hello", "hello"]


async def test_an_edit_a_reaction_and_taking_back(client, bridge, chat, people):  # noqa: F811
    ann = people[0]
    room, rid, sam = chat
    a = await bridge.says(room, sam, "see you at sux")
    b = await bridge.says(room, sam, "oops", reply=a)
    await bridge.edits(room, sam, a, "see you at six")
    await bridge.reacts(room, sam, a, "👍")
    heart = await bridge.reacts(room, sam, a, "❤️")  # Messenger: one each, the last counts
    m, n = await seen(client, ann, rid)
    assert m["body"] == "see you at six" and m["edited_at"]
    assert [r["emoji"] for r in m["reactions"]] == ["❤️"]
    assert n["reply_to"]["body"] == "see you at six"
    await bridge.takes_back(room, sam, heart)
    await bridge.takes_back(room, sam, b)
    m, n = await seen(client, ann, rid)
    assert m["reactions"] == [] and n["deleted"] and n["body"] == ""


async def test_photos_files_and_a_voice_message_come_in(client, bridge, chat, people):  # noqa: F811
    from tests.pretend_bridge import sound

    ann = people[0]
    room, rid, sam = chat
    t = now_ms()
    # Two photos sent as one arrive one after the other with the same time.
    for i in range(2):
        await bridge.event(room, sam, await bridge.file(picture(i, 640, 480), f"IMG_{i}.jpg", "image/jpeg", w=640, h=480), ts=t)
    await bridge.event(room, sam, await bridge.file(b"%PDF-1.4 x", "form.pdf", "application/pdf", words="Please sign"), ts=t + 1)
    await bridge.event(room, sam, await bridge.file(sound(2), "voice.wav", "audio/wav", voice_ms=2000), ts=t + 2)
    album, pdf, voice = await seen(client, ann, rid)
    assert [a["filename"] for a in album["attachments"]] == ["IMG_0.jpg", "IMG_1.jpg"]
    r = await client.get(album["attachments"][0]["url"])
    assert r.status_code == 200 and r.content[:2] == b"\xff\xd8"
    assert pdf["body"] == "Please sign" and pdf["attachments"][0]["mime"] == "application/pdf"
    assert voice["meta"]["voice"]["duration_ms"] == 2000 and len(voice["meta"]["voice"]["peaks"]) > 10


async def test_what_i_wrote_in_the_other_app_is_mine_and_read(client, bridge, chat, people):  # noqa: F811
    ann = people[0]
    room, rid, sam = chat
    await bridge.says(room, sam, "are you there?")
    await bridge.says(room, me(ann), "yes!")
    ms = await seen(client, ann, rid)
    assert [m["author_id"] == str(ann.id) for m in ms] == [False, True]
    d = next(d for d in (await boot(client, ann))["dms"] if d["id"] == rid)
    assert d["unread"] == 0


async def test_older_messages_go_before_the_ones_here(client, bridge, chat, people):  # noqa: F811
    ann = people[0]
    room, rid, sam = chat
    t = now_ms() - 10_000_000
    ev = [bridge.old(room, i, sam if i % 2 else me(ann), bridge.text(f"line {i}"), t + i * 1000) for i in range(40)]
    await bridge.history(room, ev[30:], read=True)
    await bridge.history(room, ev[30:], read=True)  # told again
    bridge.rooms[room]["older"] = ev[:30]
    bridge.c["backfill"]["queue"]["batch_size"] = 20
    assert [m["body"] for m in await seen(client, ann, rid)] == [f"line {i}" for i in range(30, 40)]
    before = (await boot(client, ann))["dms"][0]
    r = await client.post(f"/api/rooms/rooms/{rid}/older", headers=H(ann))
    assert r.json() == {"came": True, "no_older": False}, r.text
    assert [m["body"] for m in await seen(client, ann, rid)] == [f"line {i}" for i in range(10, 40)]
    assert (await client.post(f"/api/rooms/rooms/{rid}/older", headers=H(ann))).json()["came"]
    assert (await client.post(f"/api/rooms/rooms/{rid}/older", headers=H(ann))).json() == {"came": False, "no_older": True}
    assert [m["body"] for m in await seen(client, ann, rid)] == [f"line {i}" for i in range(40)]
    after = (await boot(client, ann))["dms"][0]
    assert before["unread"] == after["unread"] == 0 and before["preview"] == after["preview"]
    assert not bridge.events and not bridge.ephemeral


async def test_asking_for_older_ends_only_when_there_is_nothing_more(client, bridge, chat, people):  # noqa: F811
    ann = people[0]
    room, rid, _sam = chat

    async def ask():
        r = await client.post(f"/api/rooms/rooms/{rid}/older", headers=H(ann))
        return r.status_code, r.json()

    # A page without anything in it, and trouble: it can be asked again.
    bridge.backfill_says = (200, "")
    assert await ask() == (200, {"came": False, "no_older": False})
    for code in (404, 500, 504):
        bridge.backfill_says = (code, "M_UNKNOWN")
        status, said = await ask()
        assert status == 503 and "Try again" in said["detail"] and "inner" not in str(said)
    bridge.backfill_says = None
    assert await ask() == (200, {"came": False, "no_older": True})
    # Signing in again may open what was closed.
    await signed_in(client, bridge, ann)
    assert next(d for d in (await boot(client, ann))["dms"] if d["id"] == rid)["no_older"] is False
    await bridge.status(me(ann), "BAD_CREDENTIALS", error="x")
    status, said = await ask()
    assert status == 409 and "isn't connected" in said["detail"]


async def test_an_empty_chat_is_filled_from_the_past(client, bridge, chat, people):  # noqa: F811
    ann = people[0]
    room, rid, sam = chat
    t = now_ms() - 10_000_000
    assert (await boot(client, ann))["dms"][0]["last_message_at"] is None
    bridge.rooms[room]["older"] = [bridge.old(room, i, sam, bridge.text(f"line {i}"), t + i * 1000) for i in range(3)]
    assert (await client.post(f"/api/rooms/rooms/{rid}/older", headers=H(ann))).json()["came"]
    d = (await boot(client, ann))["dms"][0]
    assert d["preview"]["body"] == "line 2" and d["last_message_at"] and d["unread"] == 0
    await bridge.says(room, sam, "and now")
    assert [m["body"] for m in await seen(client, ann, rid)] == ["line 0", "line 1", "line 2", "and now"]


async def test_typing_and_seen_come_in(client, bridge, chat, people, monkeypatch):  # noqa: F811
    from app.rooms import core

    ann = people[0]
    room, rid, sam = chat
    out = []

    async def note(users, event):
        out.append((list(users), event))

    monkeypatch.setattr(core, "publish", note)
    await bridge.writes(room, sam)
    m = await say(client, ann, rid, "hi")
    await bridge.go()
    await bridge.reads(room, sam, bridge.events[0]["event_id"])
    kinds = {e["type"]: (u, e) for u, e in out}
    assert kinds["typing"][0] == [ann.id]
    assert kinds["receipt"][1]["read"] == m["seq"]
    d = (await boot(client, ann))["dms"][0]
    assert [v["read"] for v in d["receipts"].values()] == [m["seq"]]


# ------------------------------------------------------------------ out


async def test_a_message_goes_across_once_and_says_so(client, bridge, chat, people):  # noqa: F811
    ann = people[0]
    room, rid, sam = chat
    a = await bridge.says(room, sam, "hello?")
    ref = (await seen(client, ann, rid))[0]["id"]
    m = await say(client, ann, rid, "@promptly what do you think?", reply_to_id=ref, client_id="c1")
    assert m["meta"]["out"]["state"] == "sending" and m["mentions"] == []
    again = await client.post(f"/api/rooms/rooms/{rid}/messages", headers=H(ann), json={"body": "@promptly what do you think?", "client_id": "c1"})
    assert again.json()["id"] == m["id"]  # the page's own second try
    await bridge.go()
    await bridge.go()
    (e,) = bridge.events
    assert e["sender"] == me(ann) and e["content"]["body"] == "@promptly what do you think?"
    assert e["content"]["m.relates_to"] == {"m.in_reply_to": {"event_id": a}}
    assert (await seen(client, ann, rid))[-1]["meta"]["out"]["state"] == "sent"


async def test_edit_unsend_and_reactions_go_across(client, bridge, chat, people):  # noqa: F811
    ann = people[0]
    room, rid, sam = chat
    theirs = await bridge.says(room, sam, "look")
    tid = (await seen(client, ann, rid))[0]["id"]
    m = await say(client, ann, rid, "nice")
    assert (await client.patch(f"/api/rooms/messages/{m['id']}", headers=H(ann), json={"body": "very nice"})).status_code == 200
    for emoji in ("👍", "❤️"):
        r = await client.put(f"/api/rooms/messages/{tid}/reactions", headers=H(ann), json={"emoji": emoji})
        assert r.status_code == 200, r.text
        await bridge.go()
    assert [r["emoji"] for r in (await seen(client, ann, rid))[0]["reactions"]] == ["❤️"]
    assert (await client.delete(f"/api/rooms/messages/{m['id']}", headers=H(ann))).status_code == 204
    await bridge.go()
    kinds = [(e["type"], (e["content"].get("m.relates_to") or {}).get("rel_type")) for e in bridge.events]
    assert kinds[:2] == [("m.room.message", None), ("m.room.message", "m.replace")]
    first = bridge.events[0]["event_id"]
    assert bridge.events[1]["content"]["m.relates_to"]["event_id"] == first
    assert bridge.events[1]["content"]["m.new_content"]["body"] == "very nice"
    assert [e["content"]["m.relates_to"] for e in bridge.events if e["type"] == "m.reaction"][0] == {"rel_type": "m.annotation", "event_id": theirs, "key": "👍"}
    assert bridge.events[-1]["type"] == "m.room.redaction" and bridge.events[-1]["redacts"] == first
    # No Undo for something taken back over there.
    assert (await client.post(f"/api/rooms/messages/{m['id']}/restore", headers=H(ann))).status_code == 409


async def test_files_go_across_as_they_are(client, bridge, chat, people):  # noqa: F811
    ann = people[0]
    room, rid, sam = chat
    jpg = picture(3, 300, 200)
    ids = [await attach(client, ann, rid, jpg, "a.jpg", "image/jpeg"), await attach(client, ann, rid, b"%PDF-1.4 hello", "b.pdf", "application/pdf")]
    await say(client, ann, rid, "for you", attachment_ids=ids)
    await bridge.go()
    a, b = [e["content"] for e in bridge.events]
    assert (a["msgtype"], a["body"], a["filename"], a["info"]["w"]) == ("m.image", "for you", "a.jpg", 300)
    assert (b["msgtype"], b["body"]) == ("m.file", "b.pdf")
    assert bridge.files[b["url"]] == b"%PDF-1.4 hello" and bridge.files[a["url"]][:2] == b"\xff\xd8"


async def test_a_file_only_leaves_if_it_was_sent_there(client, bridge, chat, people):  # noqa: F811
    """The bridge can fetch what was sent to its app, and nothing else."""
    ann, bob, *_ = people
    dm = (await client.post("/api/rooms/dms", headers=H(ann), json={"user_ids": [str(bob.id)]})).json()["id"]
    secret = await attach(client, ann, dm, b"for bob only", "s.txt", "text/plain")
    await say(client, ann, dm, "here", attachment_ids=[secret])
    unsent = await attach(client, ann, chat[1], b"changed my mind", "u.txt", "text/plain")
    for i in (secret, unsent):
        r = await bridge.call("GET", f"/_matrix/client/v1/media/download/promptly/a{uuid.UUID(i).hex}")
        assert r.status_code == 404


async def test_what_cannot_go_across_is_refused_with_words(client, bridge, chat, people):  # noqa: F811
    ann = people[0]
    _room, rid, _sam = chat
    for body in (
        {"poll": {"question": "Pizza?", "options": ["yes", "no"]}},
        {"place": {"name": "Home", "lat": -33.8, "lon": 151.2}},
        {"body": "x" * 20_001},
    ):
        r = await client.post(f"/api/rooms/rooms/{rid}/messages", headers=H(ann), json=body)
        assert r.status_code in (400, 422), r.text
    assert not await seen(client, ann, rid)
    assert await bridge.go() == "idle" and not bridge.events


async def test_not_reached_waits_and_goes_when_it_is_back(client, bridge, chat, people):  # noqa: F811
    ann = people[0]
    _r, rid, _s = chat
    bridge.mode = "down"
    await say(client, ann, rid, "one")
    await say(client, ann, rid, "two")
    assert await bridge.go() == "wait"
    assert {m["meta"]["out"]["state"] for m in await seen(client, ann, rid)} == {"sending"}
    bridge.mode = ""
    await bridge.go()
    assert [e["content"]["body"] for e in bridge.events] == ["one", "two"]
    assert {m["meta"]["out"]["state"] for m in await seen(client, ann, rid)} == {"sent"}


async def test_maybe_arrived_is_never_sent_again_by_itself(client, bridge, chat, people, db):  # noqa: F811
    from app.bridges import outbound
    from app.bridges.models import BridgeOutbox

    ann = people[0]
    _r, rid, _s = chat
    bridge.mode, bridge.say_of = "deaf", {}
    m = await say(client, ann, rid, "did you get this?")
    await bridge.go()
    bridge.mode = ""
    await bridge.go()  # it's back: nothing goes by itself
    assert len(bridge.events) == 1
    await db.execute(update(BridgeOutbox).values(handed_at=datetime.now(UTC) - timedelta(minutes=5)))
    await db.commit()
    assert await outbound.unheard(APP) == 1
    await bridge.go()
    assert len(bridge.events) == 1
    assert (await seen(client, ann, rid))[0]["meta"]["out"]["state"] == "unsure"
    # The person says: send it again.
    bridge.say_of = {"status": "SUCCESS"}
    r = await client.post(f"/api/rooms/messages/{m['id']}/again", headers=H(ann))
    assert r.json()["meta"]["out"]["state"] == "sending", r.text
    await bridge.go()
    assert len(bridge.events) == 2 and bridge.events[0]["event_id"] != bridge.events[1]["event_id"]
    assert (await seen(client, ann, rid))[0]["meta"]["out"]["state"] == "sent"
    assert (await client.post(f"/api/rooms/messages/{m['id']}/again", headers=H(ann))).status_code in (400, 409)


async def test_a_restart_half_way_does_not_send_twice(client, bridge, chat, people, db):  # noqa: F811
    """Written down as handed over, then the server stopped: after the start it
    counts as "may have arrived"."""
    from app.bridges.models import BridgeOutbox

    ann = people[0]
    _r, rid, _s = chat
    await say(client, ann, rid, "hm")
    await db.execute(update(BridgeOutbox).values(state="handed", handed_at=datetime.now(UTC)))
    await db.commit()
    assert await bridge.go() == "idle" and not bridge.events


async def test_it_comes_back_from_over_there_so_it_did_arrive(client, bridge, chat, people):  # noqa: F811
    ann = people[0]
    room, rid, _s = chat
    bridge.say_of = {}
    await say(client, ann, rid, "on my way")
    await bridge.go()
    await bridge.says(room, me(ann), "on my way")
    (m,) = await seen(client, ann, rid)
    assert m["meta"]["out"]["state"] == "sent"


async def test_refused_over_there_is_said_on_the_message(client, bridge, chat, people):  # noqa: F811
    ann = people[0]
    _r, rid, _s = chat
    bridge.say_of = {"status": "FAIL_PERMANENT", "reason": "m.no_permission", "error": "(#10) inner words"}
    await say(client, ann, rid, "hello")
    await bridge.go()
    out = (await seen(client, ann, rid))[0]["meta"]["out"]
    assert out["state"] == "failed" and "Messenger" in out["why"] and "#10" not in str(out)


# ------------------------------------------------------------------ nothing goes out by itself


async def test_connecting_syncing_and_mark_all_read_say_nothing_over_there(client, bridge, chat, people):  # noqa: F811
    ann = people[0]
    room, rid, sam = chat
    await bridge.says(room, sam, "one")
    d = next(d for d in (await boot(client, ann))["dms"] if d["id"] == rid)
    await client.post(f"/api/rooms/rooms/{rid}/delivered", headers=H(ann), json={"seq": d["last_seq"]})
    r = await client.post("/api/rooms/apps/read", headers=H(ann), json={"room_ids": [rid]})
    assert r.status_code == 204, r.text
    assert (await boot(client, ann))["dms"][0]["unread"] == 0
    await bridge.says(room, sam, "two")
    await client.post(f"/api/rooms/rooms/{rid}/read", headers=H(ann), json={"seq": d["last_seq"] + 1})
    await bridge.go()
    await bridge.status(me(ann), "CONNECTED")
    assert not bridge.transactions


async def test_opening_a_chat_sends_the_read_mark_unless_switched_off(client, bridge, chat, people, monkeypatch):  # noqa: F811
    import app.rooms.router as r

    ann = people[0]
    room, rid, sam = chat
    ran = []
    monkeypatch.setattr(r, "spawn", lambda coro, name=None: ran.append(coro) if name.startswith("bridge-read") else coro.close())
    a = await bridge.says(room, sam, "one")
    seq = (await seen(client, ann, rid))[-1]["seq"]
    for _ in range(2):
        await client.post(f"/api/rooms/rooms/{rid}/read", headers=H(ann), json={"seq": seq, "opened": True})
    for c in ran:
        await c
    (e,) = bridge.ephemeral  # once
    assert e["type"] == "m.receipt" and list(e["content"]) == [a] and list(e["content"][a]["m.read"]) == [me(ann)]
    assert (await client.patch(f"/api/rooms/apps/{APP}", headers=H(ann), json={"read_marks": False})).status_code == 200
    await bridge.says(room, sam, "two")
    ran.clear()
    await client.post(f"/api/rooms/rooms/{rid}/read", headers=H(ann), json={"seq": seq + 1, "opened": True})
    await client.post(f"/api/rooms/rooms/{rid}/typing", headers=H(ann))
    for c in ran:
        await c
    await asyncio.sleep(0.05)
    assert len(bridge.ephemeral) == 1


# ------------------------------------------------------------------ whose


async def test_nobody_else_can_reach_it(client, bridge, chat, people, db):  # noqa: F811
    from app.auth.models import User

    ann, bob, *_ = people
    boss = await mk_user(db, "boss")
    await db.execute(update(User).where(User.id == boss.id).values(role="admin"))
    await db.commit()
    room, rid, sam = chat
    await bridge.says(room, sam, "Our xylophone secret")
    await bridge.event(room, sam, await bridge.file(picture(1, 300, 200), "x.jpg", "image/jpeg", w=300, h=200))
    mine = await seen(client, ann, rid)
    mid = mine[0]["id"]
    pid = mine[0]["author_id"]
    for u in (bob, boss):
        for method, path, body in (
            ("GET", f"/rooms/{rid}/messages", None), ("POST", f"/rooms/{rid}/messages", {"body": "hi"}), ("POST", f"/rooms/{rid}/read", {"seq": 1}), ("POST", f"/rooms/{rid}/typing", None),
            ("PATCH", f"/rooms/{rid}/me", {"notify": "none"}), ("GET", f"/rooms/{rid}/pins", None), ("GET", f"/rooms/{rid}/media?kind=media", None), ("POST", f"/rooms/{rid}/older", None),
            ("PUT", f"/rooms/{rid}/mode", {"mode": "hide"}), ("GET", f"/rooms/{rid}/contact-card", None), ("POST", f"/rooms/{rid}/contact", {"name": "x"}), ("PATCH", f"/messages/{mid}", {"body": "x"}),
            ("DELETE", f"/messages/{mid}", None), ("PUT", f"/messages/{mid}/reactions", {"emoji": "👍"}), ("POST", f"/messages/{mid}/again", None), ("POST", f"/messages/{mid}/forward", {"room_ids": [rid]}),
            ("POST", f"/messages/{mid}/remind", {"when": (datetime.now(UTC) + timedelta(hours=2)).isoformat()}), ("GET", f"/rooms/{rid}/events", None), ("POST", f"/rooms/{rid}/live", {"lat": 1, "lon": 1, "minutes": 15}),
        ):
            r = await client.request(method, f"/api/rooms{path}", headers=H(u), json=body)
            assert r.status_code in (403, 404, 405, 422), (method, path, r.status_code, r.text)
            assert "xylophone" not in r.text and "Whitlock" not in r.text
        got = await boot(client, u)
        assert rid not in str(got) and pid not in str(got) and "Whitlock" not in str(got)
        for q in ("xylophone", "whitlock", "sam"):
            for path in ("/api/rooms/search", "/api/rooms/find"):
                r = await client.get(path, headers=H(u), params={"q": q})
                assert "xylophone" not in r.text and "Whitlock" not in r.text
        await client.post("/api/rooms/apps/joins", headers=H(u), json={"room_ids": [rid, rid]})
        assert (await client.post("/api/rooms/apps/read", headers=H(u), json={"room_ids": [rid]})).status_code == 204
    assert (await boot(client, ann))["dms"][0]["unread"] == 2  # nobody read it for her
    # Nothing an admin has lists it.
    for path in ("/api/admin/users", "/api/admin/rooms/settings", "/api/admin/analytics/summary"):
        r = await client.get(path, headers=H(boss))
        assert "Whitlock" not in r.text and "xylophone" not in r.text
    # Not hers either through what the AI and other apps use.
    from app.rooms import core

    assert uuid.UUID(rid) not in await core.visible_room_ids(db, ann.id)
    with pytest.raises(Exception, match="404"):
        await core.load_room(db, uuid.UUID(rid), ann)


async def test_two_of_us_in_one_group_have_two_chats(client, bridge, people):  # noqa: F811
    ann, bob, *_ = people
    await signed_in(client, bridge, ann, "Ann")
    await signed_in(client, bridge, bob, "Bob")
    sam = await bridge.person(7, "Sam")
    a = await bridge.chat(me(ann), "g1", [sam], name="Soccer", group=True)
    b = await bridge.chat(me(bob), "g1", [sam], name="Soccer", group=True)
    assert a != b
    await bridge.says(a, sam, "kick-off at ten")
    da, dbob = (await boot(client, ann))["dms"], (await boot(client, bob))["dms"]
    assert len(da) == len(dbob) == 1 and da[0]["id"] != dbob[0]["id"]
    assert da[0]["unread"] == 1 and dbob[0]["unread"] == 0 and dbob[0].get("preview") is None
    # The bridge can't write into one as the other.
    r = await bridge.call("PUT", f"/_matrix/client/v3/rooms/{a}/send/m.room.message/t1", bridge.text("hm"), as_=me(bob))
    assert r.status_code == 403


async def test_only_the_bridge_with_its_token_gets_in(client, bridge, chat):  # noqa: F811
    r = await bridge.call("GET", "/_matrix/client/v3/account/whoami", token="nope")
    assert r.status_code == 401
    r = await bridge.call("GET", "/_matrix/client/v3/account/whoami", as_="@someone:elsewhere")
    assert r.status_code == 403


async def test_switched_off_it_is_as_if_it_never_was(client, bridge, chat, people, db, later):  # noqa: F811
    from app.rooms import settings

    ann = people[0]
    room, rid, sam = chat
    await bridge.says(room, sam, "hello")
    later.clear()
    await settings.save(db, {"other_apps": False})
    await db.commit()
    b = await boot(client, ann)
    assert b["apps"] is None and b["dms"] == [] and "Whitlock" not in str(b)
    assert (await client.get("/api/rooms/apps", headers=H(ann))).status_code == 404
    assert (await client.get(f"/api/rooms/rooms/{rid}/messages", headers=H(ann))).status_code == 404
    # What still comes in is kept, and nobody is told.
    await bridge.says(room, sam, "still there?")
    assert not [n for n in later if n.startswith("rooms-push")]
    await settings.save(db, {"other_apps": True})
    await db.commit()
    assert len(await seen(client, ann, rid)) == 2


# ------------------------------------------------------------------ how loud


@pytest.fixture
def pushed(monkeypatch):
    from app.notifications import dispatch

    out = []

    async def fake(**kw):
        out.append(kw)

    monkeypatch.setattr(dispatch, "notify_user", fake)
    return out


async def test_notifications_and_show_quiet_hide(client, bridge, chat, people, later, pushed, db):  # noqa: F811
    from app.rooms import core

    ann = people[0]
    room, rid, sam = chat

    async def news(r, who, words, **kw) -> list[tuple[str, str]]:
        pushed.clear()
        await bridge.says(r, who, words, **kw)
        for n in [n for n in later if n.startswith("rooms-push")]:
            await later.pop(n)
        return [(p["title"], p["body"]) for p in pushed]

    assert await news(room, sam, "hi") == [("Sam Whitlock", "hi")]
    assert pushed[0]["user_id"] == ann.id and "/pictures/" in pushed[0]["extra"]["icon"]
    assert await news(room, sam, "from last week", ts=now_ms() - 7 * 86_400_000) == []
    # A group is in the list like anybody, and says who. In Quiet, nothing.
    group = await bridge.chat(me(ann), "g1", [sam], name="Soccer", group=True)
    gid = str(uuid.UUID(group[1:33]))
    assert await news(group, sam, "kick-off") == [("Soccer", "Sam Whitlock: kick-off")]
    d = {d["id"]: d for d in (await boot(client, ann))["dms"]}
    assert (d[gid]["mode"], d[gid]["own_mode"]) == ("show", None)
    await client.put(f"/api/rooms/rooms/{gid}/mode", headers=H(ann), json={"mode": "quiet"})
    assert await news(group, sam, "who's in?") == []
    r = await client.put(f"/api/rooms/rooms/{gid}/mode", headers=H(ann), json={"mode": "show"})
    assert r.json()["mode"] == "show"
    assert await news(group, sam, "ten sharp") == [("Soccer", "Sam Whitlock: ten sharp")]
    # The whole app to Quiet: the chat's own choice still counts.
    r = await client.put("/api/rooms/apps/modes", headers=H(ann), json={"modes": {APP: "quiet"}})
    assert r.json()["apps"][0]["account"]["mode"] == "quiet"
    assert await news(room, sam, "psst") == [] and len(await news(group, sam, "psst")) == 1
    assert (await core.unread_total(db, ann.id)) == 4
    # Hidden: nothing of it counts or tells, and it all comes back.
    await client.put("/api/rooms/apps/modes", headers=H(ann), json={"modes": {APP: "hide"}})
    assert await news(group, sam, "hello?") == []
    await db.commit()
    assert await core.unread_total(db, ann.id) == 0
    assert {d["mode"] for d in (await boot(client, ann))["dms"]} == {"hide"}
    await client.put("/api/rooms/apps/modes", headers=H(ann), json={"modes": {APP: "show"}})
    assert {d["id"]: d["mode"] for d in (await boot(client, ann))["dms"]} == {rid: "show", gid: "show"}


async def test_rooms_own_chats_can_be_quiet_too(client, bridge, chat, people, pushed):  # noqa: F811
    from app.rooms.push import fan_out

    ann, bob, *_ = people
    dm = (await client.post("/api/rooms/dms", headers=H(ann), json={"user_ids": [str(bob.id)]})).json()["id"]
    await client.put("/api/rooms/apps/modes", headers=H(ann), json={"modes": {"rooms": "quiet"}})
    m = await say(client, bob, dm, "hi ann")
    await fan_out(uuid.UUID(m["id"]))
    assert pushed == []
    m = await say(client, ann, dm, "hi bob")  # and it's hers alone
    await fan_out(uuid.UUID(m["id"]))
    assert [p["user_id"] for p in pushed] == [bob.id]


async def test_when_it_needs_you_you_hear_it_once(client, bridge, chat, people, later, pushed):  # noqa: F811
    ann = people[0]
    for _ in range(3):
        await bridge.status(me(ann), "BAD_CREDENTIALS", error="meta-checkpoint", message="…")
    asks = [n for n in later if n.startswith("bridge-asks")]
    assert len(asks) == 1
    await later.pop(asks[0])
    assert [p["title"] for p in pushed] == ["Messenger needs you"]
    b = await boot(client, ann)
    assert b["apps"]["apps"][0]["account"]["state"] == "asks" and b["dms"][0]["can_send"] is False
    r = await client.post(f"/api/rooms/rooms/{chat[1]}/messages", headers=H(ann), json={"body": "x"})
    assert r.status_code == 409


# ------------------------------------------------------------------ in and out


async def test_signing_in_keeps_nothing_of_what_was_typed(client, bridge, people, db, caplog):  # noqa: F811
    ann = people[0]
    r = await client.get(f"/api/rooms/apps/{APP}/ways", headers=H(ann))
    assert [w["id"] for w in r.json()["ways"]] == ["messenger-lite-android"] and r.json()["program"]["licence"] == "AGPL-3.0"
    s = await client.post(f"/api/rooms/apps/{APP}/login", headers=H(ann), json={"way": "messenger-lite-android"})
    assert [f["kind"] for f in s.json()["fields"]] == ["username", "password"]
    r = await client.post(f"/api/rooms/apps/{APP}/login/step", headers=H(ann), json={"username": "zebra-name", "password": "code"})
    assert r.json()["fields"][0]["kind"] == "code"
    r = await client.post(f"/api/rooms/apps/{APP}/login/step", headers=H(ann), json={"totp_code": "424242"})
    assert r.json()["type"] == "complete"
    # A refusal ends it. It's never tried again by itself.
    n = bridge.sign_ins
    await client.post(f"/api/rooms/apps/{APP}/login", headers=H(ann), json={"way": "messenger-lite-android"})
    r = await client.post(f"/api/rooms/apps/{APP}/login/step", headers=H(ann), json={"username": "zebra-name", "password": "check"})
    assert r.status_code == 422 and "zebra" not in r.text and "know it's really you" in r.json()["detail"]
    await bridge.go()
    assert bridge.sign_ins == n + 1
    assert (await client.post(f"/api/rooms/apps/{APP}/login/step", headers=H(ann), json={"password": "zebra-pass"})).status_code == 410
    r = await client.post(f"/api/rooms/apps/{APP}/login/step", headers=H(ann), json={"password": {"zebra-pass": 1}})
    assert r.status_code == 400 and "zebra" not in r.text
    assert "zebra" not in caplog.text and "424242" not in caplog.text
    from app.redis_client import redis

    for k in await redis.keys("*bridge-login*"):
        assert "zebra" not in str(await redis.get(k))
    for t in ("bridge_accounts", "bridge_prefs"):
        assert "zebra" not in str((await db.execute(text(f"SELECT to_jsonb(x) - 'remote_name' FROM {t} x"))).all())  # noqa: S608


async def _try(client, u, password: str, name: str = "ann@example.com"):  # noqa: F811
    await client.post(f"/api/rooms/apps/{APP}/login", headers=H(u), json={"way": "messenger-lite-android"})
    return await client.post(f"/api/rooms/apps/{APP}/login/step", headers=H(u), json={"username": name, "password": password})


async def test_muted_over_there_is_shown_without_notifications(client, bridge, chat, people, later, pushed):  # noqa: F811
    ann = people[0]
    room, rid, sam = chat

    async def news(words):
        pushed.clear()
        await bridge.says(room, sam, words)
        for n in [n for n in later if n.startswith("rooms-push")]:
            await later.pop(n)
        return len(pushed)

    async def now():
        return next((d["mode"], d["own_mode"], d["muted"]) for d in (await boot(client, ann))["dms"] if d["id"] == rid)

    await bridge.mutes(room)
    assert await now() == ("show", None, True) and await news("one") == 0
    await bridge.mutes(room, False)
    assert await now() == ("show", None, False) and await news("two") == 1
    # What they say here wins over what they said there.
    await bridge.mutes(room)
    await client.put(f"/api/rooms/rooms/{rid}/mode", headers=H(ann), json={"mode": "show"})
    assert await now() == ("show", "show", False) and await news("three") == 1


# ------------------------------------------------------------------ only real chats


async def _nowhere(client, u, *words):  # noqa: F811
    """Nothing of it, in any place that shows chats."""
    b = await boot(client, u)
    assert not any(w in str(b) for w in words), b["dms"]
    for w in words:
        r = await client.get("/api/rooms/find", headers=H(u), params={"q": w})
        assert r.json() == {"messages": [], "photos": [], "files": []}, r.text
    same = (await client.get("/api/rooms/apps/suggestions", headers=H(u))).text
    assert not any(w in same for w in words)


@pytest.mark.parametrize("what", ["asks", "market"])
async def test_requests_and_marketplace_never_come_in(client, bridge, people, db, later, pushed, what):  # noqa: F811
    from app.bridges.models import BridgeChat
    from app.rooms import core

    ann = people[0]
    await signed_in(client, bridge, ann)
    girl = await bridge.person(9900, "Chatgirl")
    assert await bridge.chat(me(ann), "s1", [girl], **{what: True}) == ""
    assert not await db.scalar(select(func.count()).select_from(BridgeChat))
    assert not [n for n in later if n.startswith("rooms-push")]
    await _nowhere(client, ann, "Chatgirl")
    assert await core.unread_total(db, ann.id) == 0
    # Accepted over there: with the next thing said it is a chat like any other.
    room = await bridge.chat(me(ann), "s1", [girl])
    await bridge.says(room, girl, "thanks for answering")
    (d,) = (await boot(client, ann))["dms"]
    assert d["unread"] == 1 and d["mode"] == "show" and d["preview"]["body"] == "thanks for answering"
    assert not bridge.events and not bridge.ephemeral  # nothing said, read or declined over there


@pytest.mark.parametrize("what", ["asks", "market"])
async def test_one_that_is_here_already_leaves_and_can_come_back(client, bridge, chat, people, db, later, what):  # noqa: F811
    from app.bridges.models import BridgeMedia
    from app.rooms.models import RoomAttachment, RoomMessage
    from app.rooms.tidy import run

    ann = people[0]
    await bridge.says(chat[0], chat[2], "this one stays")
    girl = await bridge.person(9900, "Chatgirl")
    room = await bridge.chat(me(ann), "s1", [girl])
    rid = uuid.UUID(room[1:33])
    await bridge.says(room, girl, "zebra crossing")
    await bridge.event(room, girl, await bridge.file(picture(3, 640, 480), "z.jpg", "image/jpeg", w=640, h=480))
    await bridge.turns(room, **{what: True})
    await _nowhere(client, ann, "Chatgirl", "zebra")
    assert (await client.get(f"/api/rooms/rooms/{rid}/messages", headers=H(ann))).status_code == 404
    # What still comes for it isn't taken in, and leaves nothing behind.
    late = await bridge.file(picture(4, 640, 480), "late.jpg", "image/jpeg", w=640, h=480)
    r = await bridge.call("PUT", f"/_matrix/client/v3/rooms/{room}/send/m.room.message/{bridge.txn()}", late, as_=girl)
    assert r.status_code == 403
    assert not await db.scalar(select(func.count()).select_from(BridgeMedia))
    await run()
    for t in (RoomMessage, RoomAttachment):
        assert not await db.scalar(select(func.count()).select_from(t).where(t.room_id == rid))
    assert len(await seen(client, ann, chat[1])) == 1
    # It becomes a real one: back, from here on.
    await bridge.turns(room)
    await bridge.says(room, girl, "hello properly")
    assert [m["body"] for m in await seen(client, ann, str(rid))] == ["hello properly"]
    assert "Chatgirl" in str(await boot(client, ann)) and not bridge.events


async def test_where_i_wrote_myself_is_hidden_but_not_emptied(client, bridge, chat, people, db):  # noqa: F811
    from app.rooms.models import RoomMessage
    from app.rooms.tidy import run

    room, rid, sam = chat
    await bridge.says(room, sam, "hi")
    await bridge.says(room, me(people[0]), "hi yourself")
    await bridge.turns(room, asks=True)
    await run()
    assert (await boot(client, people[0]))["dms"] == []
    assert await db.scalar(select(func.count()).select_from(RoomMessage).where(RoomMessage.room_id == uuid.UUID(rid))) == 2


async def test_the_update_takes_requests_out_and_groups_out_of_quiet(client, bridge, chat, people, db):  # noqa: F811
    from tests.test_home_upgrade import _alembic

    ann = people[0]
    room, rid, sam = chat
    await bridge.says(room, sam, "hi")
    made = {}
    for key in ("bydefault", "chosen", "stranger"):
        made[key] = str(uuid.UUID((await bridge.chat(me(ann), key, [sam], name=key, group=key != "stranger"))[1:33]))
    await client.put(f"/api/rooms/rooms/{made['chosen']}/mode", headers=H(ann), json={"mode": "quiet"})
    await db.commit()
    db.expunge_all()
    await _alembic("downgrade", "0661_no_reply")
    try:
        # As it was: groups quiet without anybody having said so.
        await db.execute(text("UPDATE room_members SET notify = 'none' WHERE room_id = ANY(CAST(:r AS uuid[]))"), {"r": [made["bydefault"], made["stranger"]]})
        await db.execute(text("UPDATE bridge_chats SET asks = true WHERE room_id = CAST(:r AS uuid)"), {"r": made["stranger"]})
        await db.commit()
    finally:
        await _alembic("upgrade", "head")
    q = text("SELECT m.notify FROM room_members m WHERE m.room_id = CAST(:r AS uuid)")
    assert (await db.execute(q, {"r": made["bydefault"]})).scalar_one() is None
    assert (await db.execute(q, {"r": made["chosen"]})).scalar_one() == "none"
    here = {d["id"]: d["mode"] for d in (await boot(client, ann))["dms"]}
    assert here == {rid: "show", made["bydefault"]: "show", made["chosen"]: "quiet"}


async def test_folders_and_power_levels_are_answered(client, bridge, chat, people):  # noqa: F811
    r = await bridge.call("POST", "/_matrix/client/v3/createRoom", {"creation_content": {"type": "m.space"}, "invite": [me(people[0])], "name": "Marketplace"})
    assert r.status_code == 403
    assert "Marketplace" not in str((await boot(client, people[0]))["dms"])
    r = await bridge.call("GET", f"/_matrix/client/v3/rooms/{chat[0]}/state/m.room.power_levels/")
    assert r.status_code == 200 and r.json()["users"] == {bridge.bot: 9001}
    # It asks for this one whole, right after, and gives up on who is in the
    # chat when there is none.
    r = await bridge.call("GET", f"/_matrix/client/v3/rooms/{chat[0]}/state/m.room.create/?format=event")
    assert r.status_code == 200 and r.json()["type"] == "m.room.create" and r.json()["state_key"] == ""
    assert r.json()["sender"] == r.json()["content"]["creator"] == bridge.bot
    r = await bridge.call("GET", f"/_matrix/client/v3/rooms/{chat[0]}/state/m.room.nothing/?format=event")
    assert r.status_code == 404


# ------------------------------------------------------------------ what couldn't come


CANT = "Sent something Promptly can't show. Open it in Messenger."


async def test_what_cannot_be_shown_leaves_a_quiet_line(client, bridge, chat, people):  # noqa: F811
    ann = people[0]
    room, rid, sam = chat
    await bridge.cannot(room, sam)
    await bridge.cannot(room, sam, "This photo can only be viewed once in the app")
    await bridge.cannot(room, sam, "whatever it says", **{"fi.mau.unsupported": True})
    lost = await bridge.cannot(room, sam, "Decrypting message failed, waiting for sender to re-send...", **{"fi.mau.meta.undecryptable": True})
    await bridge.event(room, sam, {"msgtype": "m.image", "body": "x.jpg", "url": "mxc://promptly/never-was", "info": {"mimetype": "image/jpeg"}})
    await bridge.cannot(room, sam, "Failed to transfer attachment", **{"fi.mau.unsupported": True, "external_url": "https://example.com/p/1", "com.beeper.meta.full_post_title": "A house by the sea"})
    await bridge.cannot(room, sam, "Sam named the group Soccer")
    got = await seen(client, ann, rid)
    assert [m["body"] for m in got] == [CANT] * 5 + ["A house by the sea\nhttps://example.com/p/1", "Sam named the group Soccer"]
    assert [bool(m["meta"].get("lost")) for m in got] == [True] * 5 + [False] * 2
    # Our words, not theirs: a search doesn't find them.
    assert (await client.get("/api/rooms/find", headers=H(ann), params={"q": "something"})).json()["messages"] == []
    assert len((await client.get("/api/rooms/find", headers=H(ann), params={"q": "house"})).json()["messages"]) == 1
    # The sender's phone sends it again, and it takes the place of its line.
    photo = await bridge.file(picture(2, 640, 480), "beach.jpg", "image/jpeg", w=640, h=480)
    await bridge.event(room, sam, {**photo, "body": "* beach.jpg", "m.new_content": photo, "m.relates_to": {"rel_type": "m.replace", "event_id": lost}})
    m = (await seen(client, ann, rid))[3]
    assert m["body"] == "" and len(m["attachments"]) == 1 and not m["meta"].get("lost") and not m["edited_at"]


async def test_half_connected_is_said_once_it_lasts(client, bridge, chat, people, later, db):  # noqa: F811
    from app.bridges.models import BridgeAccount

    ann = people[0]

    async def said():
        return (await boot(client, ann))["apps"]["apps"][0]["account"]["partly"]

    await bridge.status(me(ann), "CONNECTED", error="meta-e2ee-connect-error", message="inner words")
    assert await said() is None and any(n.startswith("bridge-partly") for n in later)
    await db.execute(update(BridgeAccount).values(partly_at=datetime.now(UTC) - timedelta(minutes=4)))
    await db.commit()
    assert "Encrypted chats" in await said()
    await bridge.status(me(ann), "CONNECTED")
    assert await said() is None


def _runs(tmp_path, program: str) -> tuple[int, str]:
    import subprocess

    from app.bridges import setup
    from app.bridges.kinds import KINDS

    (tmp_path / "config.yaml").write_text(__import__("json").dumps(setup.config(KINDS[APP]), indent=1))
    (tmp_path / "start.sh").write_text(setup.START, newline="\n")
    (tmp_path / "t").mkdir()
    fake = tmp_path / "fake"
    fake.write_text(program)
    fake.chmod(0o755)
    r = subprocess.run(["/bin/sh", str(tmp_path / "start.sh")], env={"PATH": "/usr/bin:/bin", "DATA": str(tmp_path), "TMP_DIR": str(tmp_path / "t"), "BRIDGE": str(fake)}, capture_output=True, text=True, timeout=20)
    return r.returncode, r.stdout + r.stderr


def test_of_a_warning_only_what_kind_it_is_is_written_down(tmp_path):
    lines = [
        '{"level":"warn","component":"whatsmeow","message":"Error decrypting message 3EB0 from 61491570156:3@msgr: failed to decrypt: no session for zebra"}',
        '{"level":"warn","message":"No transactions found","response":"zebra said hi"}',
        '{"level":"info","message":"zebra"}',
        '{"level":"debug","message":"zebra"}',
        '{"time":"now","message":"zebra"}',
        '{"level":"warn","message":"Handler for *events.FBMessage zebra took too long"}',
        '{"level":"error","message":"Failed to connect"}',
        "panic: something",
    ]
    code, out = _runs(tmp_path, "#!/bin/sh\ngrep -c '\"min_level\": \"warn\"' \"$3\"\ncat <<'X'\n" + "\n".join(lines) + "\nX\nexit 7\n")
    assert code == 7
    assert out.splitlines() == [
        "1",
        '{"level":"warn","logger":"encrypted","code":"no-session"}',
        '{"level":"warn","logger":"encrypted","code":"not-stored"}',
        '{"level":"error","message":"Failed to connect"}',
        "panic: something",
    ]


def test_stopping_the_container_stops_the_bridge_properly(tmp_path):
    # The signal goes to the script; the bridge puts its things away and is waited for.
    code, out = _runs(tmp_path, "#!/bin/sh\ntrap 'sleep 1; echo put away; exit 0' TERM\nkill -TERM $PPID\nwhile :; do sleep 0.1; done\n")
    assert code == 0 and out.splitlines() == ["put away"]


async def test_the_bridge_waits_until_it_is_stored_here():
    from app.bridges import setup
    from app.bridges.kinds import KINDS

    c = setup.config(KINDS[APP])
    assert c["bridge"]["portal_event_buffer"] == 0 and c["network"]["marketplace_space"] is True
    assert c["bridge"]["bridge_mute"] is True and c["bridge"]["mute_only_on_create"] is False


async def test_the_bridge_writes_down_only_errors():
    from app.bridges import setup
    from app.bridges.kinds import KINDS

    for kind in KINDS.values():
        c = setup.config(kind)
        # A warning of its own can hold a whole answer with messages in it.
        assert c["logging"]["min_level"] == "error" and not c["network"].get("log_redacted_login_responses")


async def test_a_sign_in_that_cant_work_never_reaches_the_other_app(client, bridge, people):  # noqa: F811
    r = await _try(client, people[0], "any-secret", name="+61 491 570 156")
    assert r.status_code == 200 and "email address" in r.json()["wrong"] and "491" not in r.text
    assert [f["id"] for f in r.json()["fields"]] == ["username", "password"] and bridge.sign_ins == 0
    # It is still the same try: the right thing goes on from here.
    r = await client.post(f"/api/rooms/apps/{APP}/login/step", headers=H(people[0]), json={"username": "ann@example.com", "password": "any-secret"})
    assert r.json()["type"] == "complete" and bridge.sign_ins == 1


async def test_a_wrong_password_asks_again_and_trouble_is_said_plainly(client, bridge, people):  # noqa: F811
    r = await _try(client, people[0], "wrong")
    assert r.json()["type"] == "user_input" and "Incorrect" in r.json()["words"]
    r = await _try(client, people[0], "odd")
    assert r.status_code == 422 and "goroutine" not in r.text and "didn't accept" in r.json()["detail"]
    # Only in a web page of theirs: said, and not left half open.
    r = await _try(client, people[0], "site")
    assert r.status_code == 422 and "web page" in r.json()["detail"]
    await bridge.settled()
    assert not bridge.attempts
    assert (await client.post(f"/api/rooms/apps/{APP}/login/wait", headers=H(people[0]))).status_code == 410


async def test_a_yes_on_the_phone_outlives_a_lost_connection(client, bridge, people, monkeypatch):  # noqa: F811
    from app.bridges import provision

    ann = people[0]
    monkeypatch.setattr(provision, "WAIT_S", 0.3)
    r = await _try(client, ann, "phone")
    assert r.json()["type"] == "display_and_wait" and r.json()["back"] is True
    n = bridge.sign_ins
    # Nobody has answered yet: the same step again, and nothing was sent twice.
    for _ in range(2):
        r = await client.post(f"/api/rooms/apps/{APP}/login/wait", headers=H(ann))
        assert r.status_code == 200 and r.json()["type"] == "display_and_wait"
    # What a step like this one could be mistaken for: an empty form.
    r = await client.post(f"/api/rooms/apps/{APP}/login/step", headers=H(ann), json={})
    assert r.json()["type"] == "display_and_wait" and bridge.sign_ins == n and bridge.waits == 2
    monkeypatch.setattr(provision, "WAIT_S", 5)
    going = asyncio.create_task(client.post(f"/api/rooms/apps/{APP}/login/wait", headers=H(ann)))
    await asyncio.sleep(0.2)
    next(iter(bridge.attempts.values()))["yes"].set()
    assert (await going).json()["type"] == "complete"
    # The page that lost its line hears the end of it too.
    r = await client.post(f"/api/rooms/apps/{APP}/login/wait", headers=H(ann))
    assert r.json() == {"type": "complete", "words": ""}


async def test_another_way_of_proving_who_you_are(client, bridge, people):  # noqa: F811
    ann = people[0]
    r = await _try(client, ann, "phone")
    r = await client.post(f"/api/rooms/apps/{APP}/login/back", headers=H(ann))
    f = r.json()["fields"][0]
    assert f["kind"] == "select" and f["first"] == "Authentication app" and [o["value"] for o in f["options"]] == ["Notification on another device", "Authentication app"]
    r = await client.post(f"/api/rooms/apps/{APP}/login/step", headers=H(ann), json={"mfatype": "Authentication app"})
    assert r.json()["fields"][0]["kind"] == "code"
    r = await client.post(f"/api/rooms/apps/{APP}/login/step", headers=H(ann), json={"totp_code": "123456"})
    assert r.json()["type"] == "complete"
    # A no on the phone ends it, in words that say so.
    await _try(client, ann, "phone")
    at = next(iter(bridge.attempts.values()))
    at["said_no"] = True
    at["yes"].set()
    r = await client.post(f"/api/rooms/apps/{APP}/login/wait", headers=H(ann))
    assert r.status_code == 422 and "answered with no" in r.json()["detail"]


async def test_disconnecting_signs_the_bridge_out(client, bridge, chat, people):  # noqa: F811
    ann = people[0]
    room, rid, sam = chat
    await bridge.says(room, sam, "keep me")
    # It says yes and doesn't do it: then it isn't done, and we say so.
    bridge.mode = "stuck"
    r = await client.post(f"/api/rooms/apps/{APP}/disconnect", headers=H(ann), json={"forget": False})
    assert r.status_code == 503 and (await boot(client, ann))["apps"]["apps"][0]["account"]["state"] == "on"
    bridge.mode = ""
    r = await client.post(f"/api/rooms/apps/{APP}/disconnect", headers=H(ann), json={"forget": False})
    assert r.status_code == 200 and bridge.logins == {}
    b = await boot(client, ann)
    assert b["apps"]["apps"][0]["account"]["state"] == "off" and b["dms"][0]["can_send"] is False
    assert [m["body"] for m in await seen(client, ann, rid)] == ["keep me"]
    # Signing in again: the same chat goes on, and what it retells isn't new.
    t = now_ms() - 60_000
    await signed_in(client, bridge, ann)
    again = await bridge.chat(me(ann), "t7", [sam])
    assert again == room
    await bridge.history(room, [bridge.old(room, 1, sam, bridge.text("and hello again"), t)])
    assert [m["body"] for m in await seen(client, ann, rid)] == ["keep me", "and hello again"]
    r = await client.post(f"/api/rooms/apps/{APP}/disconnect", headers=H(ann), json={"forget": True})
    b = await boot(client, ann)
    assert b["dms"] == [] and b["apps"]["apps"][0]["account"] is None


async def test_what_i_wrote_here_is_not_doubled_after_signing_in_again(client, bridge, chat, people):  # noqa: F811
    ann = people[0]
    room, rid, sam = chat
    await say(client, ann, rid, "written here")
    await bridge.go()
    await client.post(f"/api/rooms/apps/{APP}/disconnect", headers=H(ann), json={"forget": False})
    await signed_in(client, bridge, ann)
    await bridge.chat(me(ann), "t7", [sam])
    await bridge.history(room, [bridge.old(room, 5, me(ann), bridge.text("written here"), now_ms()), bridge.old(room, 6, sam, bridge.text("got it"), now_ms())])
    assert [m["body"] for m in await seen(client, ann, rid)] == ["written here", "got it"]


async def test_deleting_the_account_signs_out_and_takes_the_chats(client, bridge, chat, people, db):  # noqa: F811
    from app.bridges import kinds, provision
    from app.rooms.models import Room
    from app.tasks.deletion import purge_user

    ann = people[0]
    room, rid, sam = chat
    await bridge.says(room, sam, "hi")
    await purge_user(db, ann, actor=None)
    assert await db.get(Room, uuid.UUID(rid), populate_existing=True) is None
    assert bridge.logins
    await provision.finish_leaving(kinds.KINDS[APP])
    assert not bridge.logins


# ------------------------------------------------------------------ people


async def test_one_person_joined_and_split(client, bridge, chat, people, db):  # noqa: F811
    from app.auth.models import User

    ann, bob, *_ = people
    room, rid, sam = chat
    await db.execute(update(User).where(User.id == bob.id).values(username="Sam Whitlock"))
    await db.commit()
    dm = (await client.post("/api/rooms/dms", headers=H(ann), json={"user_ids": [str(bob.id)]})).json()["id"]
    (s,) = (await client.get("/api/rooms/apps/suggestions", headers=H(ann))).json()
    assert set(s["rooms"]) == {dm, rid} and s["why"] == "name"
    r = await client.post("/api/rooms/apps/joins", headers=H(ann), json={"room_ids": [dm, rid]})
    j = r.json()["joins"]
    assert set(j) == {dm, rid} and len(set(j.values())) == 1
    assert (await client.get("/api/rooms/apps/suggestions", headers=H(ann))).json() == []
    assert (await boot(client, bob))["apps"]["joins"] == {}
    # Two chats of one app aren't one person.
    other = await bridge.chat(me(ann), "t8", [await bridge.person(8, "Sam Whitlock")])
    r = await client.post("/api/rooms/apps/joins", headers=H(ann), json={"room_ids": [dm, str(uuid.UUID(other[1:33]))]})
    assert r.status_code == 409
    r = await client.delete(f"/api/rooms/apps/joins/{rid}", headers=H(ann))
    assert r.json()["joins"] == {}
    # Said no once: not asked again.
    assert all(set(s["rooms"]) != {dm, rid} for s in (await client.get("/api/rooms/apps/suggestions", headers=H(ann))).json())


async def test_one_person_s_chats_are_read_side_by_side(client, bridge, chat, people, db):  # noqa: F811
    """The messages around a moment, in each of the two; and a chat somebody hid
    in Rooms still belongs to the person."""
    from app.rooms.models import RoomMessage

    ann, bob, *_ = people
    room, rid, sam = chat
    for i in range(6):
        await bridge.says(room, sam, f"line {i}")
    rows = {m["body"]: m for m in await seen(client, ann, rid)}
    t0 = datetime(2026, 5, 1, 9, 0, tzinfo=UTC)
    for i in range(6):
        await db.execute(update(RoomMessage).where(RoomMessage.id == uuid.UUID(rows[f"line {i}"]["id"])).values(created_at=t0 + timedelta(hours=i)))
    await db.commit()

    async def near(at: datetime) -> list[str]:
        r = await client.get(f"/api/rooms/rooms/{rid}/messages", headers=H(ann), params={"near": at.isoformat(), "limit": 4})
        assert r.status_code == 200, r.text
        return [m["body"] for m in r.json()["messages"]]

    assert await near(t0 + timedelta(hours=2, minutes=30)) == ["line 1", "line 2", "line 3", "line 4"]
    assert await near(t0 + timedelta(days=2)) == ["line 4", "line 5"]
    assert (await client.get(f"/api/rooms/rooms/{rid}/messages", headers=H(bob), params={"near": t0.isoformat()})).status_code == 404

    dm = (await client.post("/api/rooms/dms", headers=H(ann), json={"user_ids": [str(bob.id)]})).json()["id"]
    assert (await client.patch(f"/api/rooms/rooms/{dm}/me", headers=H(ann), json={"hidden": True})).status_code == 200
    assert dm not in {d["id"] for d in (await boot(client, ann))["dms"]}
    await client.post("/api/rooms/apps/joins", headers=H(ann), json={"room_ids": [dm, rid]})
    assert dm in {d["id"] for d in (await boot(client, ann))["dms"]}


async def test_the_same_number_is_a_better_hint_than_a_name(client, bridge, chat, people, db):  # noqa: F811
    from app.mail.apps import _run_app_action

    ann, bob, *_ = people
    dm = (await client.post("/api/rooms/dms", headers=H(ann), json={"user_ids": [str(bob.id)]})).json()["id"]
    await _run_app_action(db, ann, "contacts", "add_contacts", {"contacts": [{"full_name": "Sammy", "phones": [{"label": "mobile", "value": "+61491570156"}], "emails": [{"value": bob.email}]}]})
    (s,) = (await client.get("/api/rooms/apps/suggestions", headers=H(ann))).json()
    assert set(s["rooms"]) == {dm, chat[1]} and s["why"] == "number"


async def _contacts(client, u, file_id) -> list[dict]:  # noqa: F811
    r = await client.get(f"/api/items/{file_id}", headers=H(u))
    assert r.status_code == 200, r.text
    return r.json()["data"]["contacts"]


async def test_save_as_contact(client, bridge, chat, people):  # noqa: F811
    ann = people[0]
    _room, rid, _sam = chat
    card = (await client.get(f"/api/rooms/rooms/{rid}/contact-card", headers=H(ann))).json()
    assert card["name"] == "Sam Whitlock" and card["phones"] == ["+61491570156"] and card["link"].endswith("/7") and card["already"] == []
    assert await _contacts(client, ann, card["file_id"]) == []  # only looked
    r = await client.post(f"/api/rooms/rooms/{rid}/contact", headers=H(ann), json={"name": "Sam W", "phones": card["phones"]})
    assert r.status_code == 201, r.text
    (c,) = await _contacts(client, ann, card["file_id"])
    assert (c["first"], c["last"], c["phones"][0]["value"], c["websites"][0]["value"]) == ("Sam", "W", "+61491570156", card["link"])
    assert c["photo"].startswith("data:image/webp;base64,")
    card = (await client.get(f"/api/rooms/rooms/{rid}/contact-card", headers=H(ann))).json()
    assert [(a["id"], a["why"]) for a in card["already"]] == [(c["id"], "link")]


async def test_details_are_added_to_a_contact_and_their_photo_stays(client, bridge, chat, people, db):  # noqa: F811
    from PIL import Image

    from app.mail.apps import _run_app_action

    ann = people[0]
    _room, rid, _sam = chat
    buf = io.BytesIO()
    Image.new("RGB", (40, 40), "red").save(buf, "PNG")
    import base64

    own = f"data:image/png;base64,{base64.b64encode(buf.getvalue()).decode()}"
    await _run_app_action(db, ann, "contacts", "add_contacts", {"contacts": [{"full_name": "Sam Whitlock", "photo": own, "notes": "plumber"}]})
    card = (await client.get(f"/api/rooms/rooms/{rid}/contact-card", headers=H(ann))).json()
    ((hit),) = card["already"]
    assert hit["why"] == "name"
    r = await client.post(f"/api/rooms/rooms/{rid}/contact", headers=H(ann), json={"name": "Someone else", "phones": card["phones"], "into": hit["id"]})
    assert r.status_code == 201 and r.json()["added_to"] is True, r.text
    (c,) = await _contacts(client, ann, card["file_id"])
    assert c["photo"] == own and c["first"] == "Sam" and c["notes"] == "plumber" and c["phones"][0]["value"] == "+61491570156"


async def test_how_to_call_somebody(client, bridge, chat, people, db):  # noqa: F811
    """By a name alone it only asks; once it's surely them, their numbers and
    their account here. Nobody else can ask about your chats."""
    from sqlalchemy import select

    from app.bridges.models import BridgePerson
    from app.mail.apps import _run_app_action

    ann, bob, *_ = people
    _room, rid, _sam = chat

    async def reach(room: str = rid, who=ann) -> dict:  # noqa: ANN001
        r = await client.get(f"/api/rooms/rooms/{room}/reach", headers=H(who))
        assert r.status_code == 200, r.text
        return r.json()

    # Messenger tells no numbers.
    p = (await db.execute(select(BridgePerson).where(BridgePerson.name == "Sam Whitlock"))).scalar_one()
    p.idents = []
    await db.commit()
    assert (await reach())["phones"] == [] and (await reach())["maybe"] is None
    await _run_app_action(db, ann, "contacts", "add_contacts", {"contacts": [{"full_name": "Sam Whitlock", "phones": [{"label": "mobile", "value": "0491 570 156"}, {"label": "work fax", "value": "08 5550 1907"}], "emails": [{"value": bob.email}]}]})
    got = await reach()
    assert got["phones"] == [] and got["account"] is None and got["maybe"]["name"] == "Sam Whitlock"
    # "Yes, it's them": their profile goes on the contact, and it's sure from then on.
    r = await client.post(f"/api/rooms/rooms/{rid}/contact", headers=H(ann), json={"name": "Sam Whitlock", "into": got["maybe"]["id"]})
    assert r.status_code == 201, r.text
    got = await reach()
    assert got["phones"] == [{"label": "mobile", "value": "0491 570 156"}] and got["account"] == str(bob.id) and got["maybe"] is None
    # A number saved from Messenger's card rings their phone, not Messenger.
    r = await client.post(f"/api/rooms/rooms/{rid}/contact", headers=H(ann), json={"name": "Sam Whitlock", "phones": ["0491 570 157"], "into": (await client.get(f"/api/rooms/rooms/{rid}/contact-card", headers=H(ann))).json()["already"][0]["id"]})
    assert r.status_code == 201, r.text
    assert {"label": "", "value": "0491 570 157"} in (await reach())["phones"]
    # Your own chat with them says the same; a stranger's chat isn't there.
    dm = (await client.post("/api/rooms/dms", headers=H(ann), json={"user_ids": [str(bob.id)]})).json()["id"]
    assert (await reach(dm))["phones"][0]["value"] == "0491 570 156" and (await reach(dm))["account"] == str(bob.id)
    assert (await reach(dm, bob))["phones"] == []
    assert (await client.get(f"/api/rooms/rooms/{rid}/reach", headers=H(bob))).status_code == 404


async def test_somebody_from_house_is_linked_with_a_contact_of_your_own(client, bridge, chat, people, db):  # noqa: F811
    from sqlalchemy import select

    from app.bridges.models import BridgePerson
    from app.people.house import HouseContact

    ann = people[0]
    _room, rid, _sam = chat
    p = (await db.execute(select(BridgePerson).where(BridgePerson.name == "Sam Whitlock"))).scalar_one()
    p.idents = []
    row = HouseContact(data={"first": "Sam", "last": "Whitlock", "phones": [{"id": "p1", "label": "mobile", "value": "0491 570 156"}]}, added_by=ann.id)
    db.add(row)
    await db.commit()
    # Contacts has been opened once, as in life.
    card = (await client.get(f"/api/rooms/rooms/{rid}/contact-card", headers=H(ann))).json()
    assert [x["why"] for x in card["already"]] == ["name"]
    got = (await client.get(f"/api/rooms/rooms/{rid}/reach", headers=H(ann))).json()
    assert got["phones"] == [] and got["maybe"]["id"].startswith("house-"), got
    r = await client.post(f"/api/rooms/rooms/{rid}/contact", headers=H(ann), json={"name": "Sam Whitlock", "into": got["maybe"]["id"]})
    assert r.status_code == 201, r.text
    got = (await client.get(f"/api/rooms/rooms/{rid}/reach", headers=H(ann))).json()
    assert [x["value"] for x in got["phones"]] == ["0491 570 156"] and got["maybe"] is None


# ------------------------------------------------------------------ beside the rest


async def test_find_reminders_and_forwarding(client, bridge, chat, people, db):  # noqa: F811
    from app.items.service import open_app

    ann, bob, *_ = people
    room, rid, sam = chat
    await bridge.says(room, sam, "the quince tree is blooming")
    (m,) = await seen(client, ann, rid)
    r = await client.get("/api/rooms/find", headers=H(ann), params={"q": "quince"})
    assert rid in r.text
    # A reminder doesn't carry their words: AI reads Tasks.
    r = await client.post(f"/api/rooms/messages/{m['id']}/remind", headers=H(ann), json={"when": "hour"})
    assert r.status_code in (200, 201), r.text
    row, _ = await open_app(db, ann, "tasks")
    r = await client.get(f"/api/items/{row.id}", headers=H(ann))
    assert "Sam Whitlock" in r.text and "quince" not in r.text
    # Out of it and into it.
    dm = (await client.post("/api/rooms/dms", headers=H(ann), json={"user_ids": [str(bob.id)]})).json()["id"]
    assert (await client.post(f"/api/rooms/messages/{m['id']}/forward", headers=H(ann), json={"room_ids": [dm]})).status_code in (200, 201)
    x = await say(client, ann, dm, "", poll={"question": "Pizza?", "options": ["yes", "no"]})
    assert (await client.post(f"/api/rooms/messages/{x['id']}/forward", headers=H(ann), json={"room_ids": [rid]})).status_code == 400
    y = await say(client, ann, dm, "lunch at one")
    assert (await client.post(f"/api/rooms/messages/{y['id']}/forward", headers=H(ann), json={"room_ids": [rid]})).status_code in (200, 201)
    await bridge.go()
    assert [e["content"]["body"] for e in bridge.events] == ["lunch at one"]


async def test_the_bell_has_it_and_no_ai_does(client, bridge, chat, people, db):  # noqa: F811
    from app.bell.live import rooms as bell_rooms
    from app.today.core import rooms_unread

    ann = people[0]
    room, _rid, sam = chat
    await bridge.says(room, sam, "ring ring")
    (line,) = await bell_rooms(db, ann)
    assert line["title"] == "Sam Whitlock" and line["body"] == "ring ring"
    assert "Whitlock" not in str(await rooms_unread(db, ann))


async def test_tidying_up(client, bridge, chat, people, db):  # noqa: F811
    from app.bridges.models import BridgeMedia, BridgePerson
    from app.rooms.models import Room
    from app.rooms.tidy import run

    room, rid, sam = chat
    await bridge.says(room, sam, "hi")
    await bridge.upload(b"never used", "x.bin", "application/octet-stream")
    await bridge.person(99, "Nobody we know")
    old = datetime.now(UTC) - timedelta(days=40)
    await db.execute(update(BridgeMedia).values(created_at=old))
    await db.execute(update(BridgePerson).values(created_at=old))
    await db.commit()
    await run()
    names = set((await db.execute(select(BridgePerson.name))).scalars())
    assert "Sam Whitlock" in names and "Nobody we know" not in names
    assert not await db.scalar(select(func.count()).select_from(BridgeMedia))
    # A chat deleted over there leaves the list at once, and this server after a month.
    await bridge.call("POST", f"/_matrix/client/unstable/com.beeper.yeet/rooms/{room}/delete", {})
    assert (await boot(client, people[0]))["dms"] == []
    await run()
    assert await db.get(Room, uuid.UUID(rid), populate_existing=True) is not None
    await db.execute(update(Room).values(archived_at=old))
    await db.commit()
    await run()
    assert await db.scalar(select(func.count()).select_from(Room).where(Room.id == uuid.UUID(rid))) == 0


async def test_the_store_is_in_the_backups_until_somebody_signs_out(bridge, tmp_path, monkeypatch):
    import sqlite3

    from app.bridges import backup, setup

    monkeypatch.setattr(setup, "FOLDER", tmp_path / "in")
    monkeypatch.setattr(backup, "COPIES", tmp_path / "out")
    (tmp_path / "in" / APP).mkdir(parents=True)
    con = sqlite3.connect(tmp_path / "in" / APP / "bridge.db")
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("CREATE TABLE t (x)")
    con.execute("INSERT INTO t VALUES (1)")
    con.commit()  # still open: only in the log beside it
    (made,) = backup.snapshot()
    assert sqlite3.connect(made).execute("SELECT x FROM t").fetchall() == [(1,)]
    assert made.stat().st_mode & 0o077 == 0
    backup.forget(APP)
    assert not made.exists()
    con.close()
