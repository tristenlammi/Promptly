"""Rooms: spaces, rooms, DMs, messages, reactions, read state, pins,
attachments, search, push rules and @promptly's privacy rules."""
from __future__ import annotations

import io
import uuid

import httpx
import pytest
from sqlalchemy import select


@pytest.fixture
async def client(db):
    from app import rate_limit
    from app.main import app

    rate_limit._settings.RATE_LIMIT_ENABLED = False
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
            yield c
    finally:
        rate_limit._settings.RATE_LIMIT_ENABLED = True


@pytest.fixture(autouse=True)
def _quiet_background(monkeypatch):
    """Endpoints spawn push fan-out and @promptly; tests call those directly."""
    import app.rooms.router as r

    monkeypatch.setattr(r, "spawn", lambda coro, name=None: coro.close())


@pytest.fixture(autouse=True)
def nobody_welcomed(monkeypatch):
    """"You're in a group now" is a push of its own; most tests are about the others."""
    import app.rooms.groups as g

    monkeypatch.setattr(g, "spawn", lambda coro, name=None: coro.close())


async def mk_user(db, name: str):
    from app.auth.models import User

    u = User(email=f"{name}-{uuid.uuid4().hex[:6]}@example.com", username=f"{name}{uuid.uuid4().hex[:4]}", password_hash="x", role="user")
    db.add(u)
    await db.commit()
    await db.refresh(u)
    return u


def H(u) -> dict:
    from app.auth.utils import create_access_token

    return {"Authorization": f"Bearer {create_access_token(u.id, token_version=u.token_version)}"}


@pytest.fixture
async def people(db):
    return [await mk_user(db, n) for n in ("ann", "bob", "cat", "dan")]


async def make_space(client, owner, *members, name="Family"):
    r = await client.post("/api/rooms/spaces", headers=H(owner), json={"name": name, "emoji": "🏡"})
    assert r.status_code == 201, r.text
    sid, rid = r.json()["id"], r.json()["room_id"]
    if members:
        r = await client.post(f"/api/rooms/spaces/{sid}/members", headers=H(owner), json={"user_ids": [str(m.id) for m in members]})
        assert r.status_code == 200, r.text
        for m in members:  # they've seen the "Ann added Bob" line
            await client.post(f"/api/rooms/rooms/{rid}/read", headers=H(m), json={"seq": 10_000})
    return sid, rid


async def say(client, u, room_id, body, **kw):
    r = await client.post(f"/api/rooms/rooms/{room_id}/messages", headers=H(u), json={"body": body, **kw})
    assert r.status_code == 201, r.text
    return r.json()


# ------------------------------------------------------------------ spaces & access


async def test_who_adds_somebody_says_whether_they_see_earlier_messages(client, people):
    ann, bob, cat, _ = people
    sid, rid = await make_space(client, ann)
    old = await say(client, ann, rid, "before anybody came")
    say_all = lambda r: [m["body"] for m in r.json()["messages"]]  # noqa: E731
    for who, history in ((bob, None), (cat, True)):
        r = await client.post(f"/api/rooms/spaces/{sid}/members", headers=H(ann), json={"user_ids": [str(who.id)], **({} if history is None else {"history": history})})
        assert r.json()["added"] == [str(who.id)]
    seen = {w.username: say_all(await client.get(f"/api/rooms/rooms/{rid}/messages", headers=H(w))) for w in (ann, bob, cat)}
    assert old["body"] not in seen[bob.username] and old["body"] in seen[cat.username]
    # Everybody in it is told, and it's no news to the one who came.
    assert f"{ann.username} added {cat.username}, who can see earlier messages" in seen[ann.username]
    assert f"{ann.username} added {bob.username}" in seen[ann.username]
    room = (await client.get("/api/rooms/bootstrap", headers=H(cat))).json()["spaces"][0]["rooms"][0]
    assert room["unread"] == 1


async def test_space_lifecycle_and_access(client, people):
    ann, bob, cat, _ = people
    sid, general = await make_space(client, ann, bob)
    boot = (await client.get("/api/rooms/bootstrap", headers=H(bob))).json()
    assert [s["name"] for s in boot["spaces"]] == ["Family"]
    assert boot["spaces"][0]["role"] == "member" and boot["spaces"][0]["rooms"][0]["name"] == "general"
    assert str(ann.id) in boot["users"] and boot["users"][str(ann.id)]["username"] == ann.username
    assert boot["spaces"][0]["member_roles"] == {str(ann.id): "owner", str(bob.id): "member"}
    # Outsiders see nothing — and get 404s, not 403s.
    assert (await client.get("/api/rooms/bootstrap", headers=H(cat))).json()["spaces"] == []
    assert (await client.get(f"/api/rooms/rooms/{general}/messages", headers=H(cat))).status_code == 404
    assert (await client.post(f"/api/rooms/rooms/{general}/messages", headers=H(cat), json={"body": "hi"})).status_code == 404
    # Members can't manage; admins can.
    assert (await client.post(f"/api/rooms/spaces/{sid}/rooms", headers=H(bob), json={"name": "x"})).status_code == 403
    r = await client.post(f"/api/rooms/spaces/{sid}/rooms", headers=H(ann), json={"name": "Trip Planning", "topic": "Bali"})
    assert r.status_code == 201 and r.json()["name"] == "Trip Planning"
    assert (await client.patch(f"/api/rooms/spaces/{sid}/members/{bob.id}", headers=H(ann), json={"role": "admin"})).status_code == 200
    assert (await client.post(f"/api/rooms/spaces/{sid}/rooms", headers=H(bob), json={"name": "photos"})).status_code == 201
    # Whoever helps to manage it can't put out the one who started it.
    assert (await client.delete(f"/api/rooms/spaces/{sid}/members/{ann.id}", headers=H(bob))).status_code == 403
    # Handing over ownership.
    assert (await client.patch(f"/api/rooms/spaces/{sid}/members/{bob.id}", headers=H(bob), json={"role": "owner"})).status_code == 403
    assert (await client.patch(f"/api/rooms/spaces/{sid}/members/{bob.id}", headers=H(ann), json={"role": "owner"})).status_code == 200
    roles = {s["role"] for s in (await client.get("/api/rooms/bootstrap", headers=H(ann))).json()["spaces"]}
    assert roles == {"admin"}
    assert (await client.delete(f"/api/rooms/spaces/{sid}/members/{ann.id}", headers=H(ann))).status_code == 204
    assert (await client.get(f"/api/rooms/rooms/{general}/messages", headers=H(ann))).status_code == 404
    assert (await client.delete(f"/api/rooms/spaces/{sid}", headers=H(bob))).status_code == 204
    assert (await client.get("/api/rooms/bootstrap", headers=H(bob))).json()["spaces"] == []


# ------------------------------------------------------------------ messages


async def test_messages_seq_pagination_edit_delete(client, people):
    ann, bob, *_ = people
    _sid, room = await make_space(client, ann, bob)
    for i in range(2, 9):  # (1 is the line that says Bob was added)
        m = await say(client, ann if i % 2 else bob, room, f"message {i}", client_id=f"c{i}")
        assert m["seq"] == i and m["meta"]["client_id"] == f"c{i}"
    page = (await client.get(f"/api/rooms/rooms/{room}/messages?limit=3", headers=H(bob))).json()
    assert [m["seq"] for m in page["messages"]] == [6, 7, 8] and page["has_more_before"] and not page["has_more_after"]
    page = (await client.get(f"/api/rooms/rooms/{room}/messages?before=6&limit=3", headers=H(bob))).json()
    assert [m["seq"] for m in page["messages"]] == [3, 4, 5] and page["has_more_before"]
    page = (await client.get(f"/api/rooms/rooms/{room}/messages?after=6", headers=H(bob))).json()
    assert [m["seq"] for m in page["messages"]] == [7, 8]
    page = (await client.get(f"/api/rooms/rooms/{room}/messages?around=5&limit=4", headers=H(bob))).json()
    assert [m["seq"] for m in page["messages"]] == [3, 4, 5, 6] and page["has_more_after"]

    first = page["messages"][0]
    reply = await say(client, bob, room, "replying", reply_to_id=first["id"])
    assert reply["reply_to"]["seq"] == 3 and reply["reply_to"]["body"] == "message 3"
    # Only the author edits; edits are marked.
    assert (await client.patch(f"/api/rooms/messages/{reply['id']}", headers=H(ann), json={"body": "x"})).status_code == 403
    r = await client.patch(f"/api/rooms/messages/{reply['id']}", headers=H(bob), json={"body": "replying (edited)"})
    assert r.status_code == 200 and r.json()["edited_at"] and r.json()["body"] == "replying (edited)"
    # Anyone pins; deleting clears the body and the pin.
    r = await client.patch(f"/api/rooms/messages/{reply['id']}", headers=H(ann), json={"pinned": True})
    assert r.json()["pinned"] is True
    assert [m["id"] for m in (await client.get(f"/api/rooms/rooms/{room}/pins", headers=H(ann))).json()] == [reply["id"]]
    assert (await client.delete(f"/api/rooms/messages/{reply['id']}", headers=H(bob))).status_code == 204
    gone = (await client.get(f"/api/rooms/rooms/{room}/messages?around=9&limit=2", headers=H(ann))).json()["messages"]
    deleted = next(m for m in gone if m["id"] == reply["id"])
    assert deleted["deleted"] and deleted["body"] == "" and not deleted["pinned"]
    assert (await client.get(f"/api/rooms/rooms/{room}/pins", headers=H(ann))).json() == []
    # Empty / oversized messages are refused.
    assert (await client.post(f"/api/rooms/rooms/{room}/messages", headers=H(ann), json={"body": "  "})).status_code == 400
    assert (await client.post(f"/api/rooms/rooms/{room}/messages", headers=H(ann), json={"body": "x" * 9000})).status_code == 422


async def test_admin_can_delete_others_messages(client, people):
    ann, bob, *_ = people
    _sid, room = await make_space(client, ann, bob)
    m = await say(client, bob, room, "oops")
    assert (await client.delete(f"/api/rooms/messages/{m['id']}", headers=H(ann))).status_code == 204


async def test_reactions(client, people):
    ann, bob, *_ = people
    _sid, room = await make_space(client, ann, bob)
    m = await say(client, ann, room, "dinner at 6?")
    r = await client.put(f"/api/rooms/messages/{m['id']}/reactions", headers=H(bob), json={"emoji": "👍"})
    assert r.json()["reactions"] == [{"emoji": "👍", "user_ids": [str(bob.id)]}]
    await client.put(f"/api/rooms/messages/{m['id']}/reactions", headers=H(ann), json={"emoji": "👍"})
    await client.put(f"/api/rooms/messages/{m['id']}/reactions", headers=H(ann), json={"emoji": "👍"})  # idempotent
    r = await client.delete(f"/api/rooms/messages/{m['id']}/reactions", headers=H(bob), params={"emoji": "👍"})
    assert r.json()["reactions"] == [{"emoji": "👍", "user_ids": [str(ann.id)]}]


async def test_read_state_unread_and_mentions(client, people):
    ann, bob, *_ = people
    _sid, room = await make_space(client, ann, bob)
    await say(client, ann, room, "hello all")
    await say(client, ann, room, f"@{bob.username} can you grab milk?")
    await say(client, ann, room, "@everyone dinner's ready")
    rb = (await client.get("/api/rooms/bootstrap", headers=H(bob))).json()["spaces"][0]["rooms"][0]
    assert (rb["unread"], rb["mentions"]) == (3, 2)
    ra = (await client.get("/api/rooms/bootstrap", headers=H(ann))).json()["spaces"][0]["rooms"][0]
    assert (ra["unread"], ra["mentions"]) == (0, 0)  # your own messages are read
    r = await client.post(f"/api/rooms/rooms/{room}/read", headers=H(bob), json={"seq": 3})
    assert r.json()["last_read_seq"] == 3
    rb = (await client.get("/api/rooms/bootstrap", headers=H(bob))).json()["spaces"][0]["rooms"][0]
    assert (rb["unread"], rb["mentions"]) == (1, 1)
    # Reading never goes backwards or past the end.
    assert (await client.post(f"/api/rooms/rooms/{room}/read", headers=H(bob), json={"seq": 2})).json()["last_read_seq"] == 3
    assert (await client.post(f"/api/rooms/rooms/{room}/read", headers=H(bob), json={"seq": 99})).json()["last_read_seq"] == 4


# ------------------------------------------------------------------ DMs


async def test_dms(client, people):
    ann, bob, cat, _ = people
    r = await client.post("/api/rooms/dms", headers=H(ann), json={"user_ids": [str(bob.id)]})
    dm = r.json()
    assert dm["kind"] == "dm" and set(dm["members"]) == {str(ann.id), str(bob.id)}
    # The same 1:1 every time, from either side.
    assert (await client.post("/api/rooms/dms", headers=H(bob), json={"user_ids": [str(ann.id)]})).json()["id"] == dm["id"]
    # Bob doesn't see an empty conversation Ann opened… until she writes.
    assert (await client.get("/api/rooms/bootstrap", headers=H(cat))).json()["dms"] == []
    await say(client, ann, dm["id"], "hey")
    bdms = (await client.get("/api/rooms/bootstrap", headers=H(bob))).json()["dms"]
    assert [d["id"] for d in bdms] == [dm["id"]] and bdms[0]["preview"]["body"] == "hey" and bdms[0]["unread"] == 1
    # Private: a third person can't read it.
    assert (await client.get(f"/api/rooms/rooms/{dm['id']}/messages", headers=H(cat))).status_code == 404
    # Closing hides it; a new message brings it back.
    await client.patch(f"/api/rooms/rooms/{dm['id']}/me", headers=H(bob), json={"hidden": True})
    assert (await client.get("/api/rooms/bootstrap", headers=H(bob))).json()["dms"] == []
    await say(client, ann, dm["id"], "you there?")
    assert len((await client.get("/api/rooms/bootstrap", headers=H(bob))).json()["dms"]) == 1
    # Several people at once is a group (an old app still asks it this way),
    # and asking again opens the same one.
    g = (await client.post("/api/rooms/dms", headers=H(ann), json={"user_ids": [str(bob.id), str(cat.id)]})).json()
    assert g["kind"] == "text" and g["space_id"]
    again = (await client.post("/api/rooms/dms", headers=H(cat), json={"user_ids": [str(bob.id), str(ann.id)]})).json()
    assert again["id"] == g["id"]
    mine = (await client.get("/api/rooms/bootstrap", headers=H(ann))).json()["spaces"]
    assert [s["main_room_id"] for s in mine] == [g["id"]] and len(mine[0]["member_ids"]) == 3
    # A chat between two goes by their names; nobody can call it something.
    assert (await client.patch(f"/api/rooms/rooms/{dm['id']}", headers=H(ann), json={"name": "Us"})).status_code == 403
    assert (await client.post("/api/rooms/dms", headers=H(ann), json={"user_ids": [str(ann.id)]})).status_code == 400





# ------------------------------------------------------------------ attachments


def _png() -> bytes:
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (1200, 800), "#336699").save(buf, format="PNG")
    return buf.getvalue()


async def test_attachments(client, people):
    ann, bob, cat, _ = people
    _sid, room = await make_space(client, ann, bob)
    r = await client.post(f"/api/rooms/rooms/{room}/attachments", headers=H(ann), files={"file": ("beach.png", _png(), "image/png")})
    assert r.status_code == 201, r.text
    att = r.json()
    assert (att["width"], att["height"]) == (1200, 800) and att["thumb_url"]
    # Someone else can't send your upload; outsiders can't upload.
    assert (await client.post(f"/api/rooms/rooms/{room}/messages", headers=H(bob), json={"attachment_ids": [att["id"]]})).status_code == 400
    assert (await client.post(f"/api/rooms/rooms/{room}/attachments", headers=H(cat), files={"file": ("x.txt", b"x", "text/plain")})).status_code == 404
    m = await say(client, ann, room, "", attachment_ids=[att["id"]])
    assert m["attachments"][0]["id"] == att["id"]
    # Can't be attached twice.
    assert (await client.post(f"/api/rooms/rooms/{room}/messages", headers=H(ann), json={"attachment_ids": [att["id"]]})).status_code == 400
    # The signed URL serves it without a bearer; a bad signature is a 404.
    r = await client.get(att["url"])
    assert r.status_code == 200 and r.headers["content-type"] == "image/png" and r.headers["x-content-type-options"] == "nosniff"
    t = await client.get(att["thumb_url"])
    assert t.status_code == 200 and t.headers["content-type"] == "image/webp"
    assert (await client.get(att["url"].replace("sig=", "sig=0"))).status_code == 404
    # Risky types download rather than render.
    r = await client.post(f"/api/rooms/rooms/{room}/attachments", headers=H(ann), files={"file": ("page.html", b"<script>alert(1)</script>", "text/html")})
    h = await client.get(r.json()["url"])
    assert h.headers["content-type"] == "application/octet-stream" and h.headers["content-disposition"].startswith("attachment")
    # Deleting the message removes the file.
    await client.delete(f"/api/rooms/messages/{m['id']}", headers=H(ann))
    assert (await client.get(att["url"])).status_code == 404


async def test_a_photo_sent_without_a_type_is_still_a_picture(client, people):
    """A phone's file picker (and Windows, for HEIC) often sends a photo as
    "some file": it was shown as a download instead of a picture."""
    ann, bob, _cat, _ = people
    _sid, room = await make_space(client, ann, bob)
    # No type at all, and a name that says nothing: what it is decides.
    r = await client.post(f"/api/rooms/rooms/{room}/attachments", headers=H(ann), files={"file": ("IMG_0001", _png(), "application/octet-stream")})
    att = r.json()
    assert r.status_code == 201 and att["mime"] == "image/png" and att["thumb_url"] and att["width"] == 1200
    got = await client.get(att["url"])
    assert got.headers["content-type"] == "image/png" and got.headers["content-disposition"].startswith("inline")
    # No type, but the name says: the name is believed.
    r = await client.post(f"/api/rooms/rooms/{room}/attachments", headers=H(ann), files={"file": ("beach.png", _png(), "application/octet-stream")})
    assert r.json()["mime"] == "image/png" and r.json()["thumb_url"]
    # Something that isn't a picture stays a file.
    r = await client.post(f"/api/rooms/rooms/{room}/attachments", headers=H(ann), files={"file": ("notes.bin", b"not a picture at all", "application/octet-stream")})
    assert r.json()["mime"] == "application/octet-stream" and r.json()["thumb_url"] is None
    # A page dressed up as "some file" still downloads rather than renders.
    r = await client.post(f"/api/rooms/rooms/{room}/attachments", headers=H(ann), files={"file": ("page.html", b"<script>alert(1)</script>", "application/octet-stream")})
    h = await client.get(r.json()["url"])
    assert h.headers["content-type"] == "application/octet-stream" and h.headers["content-disposition"].startswith("attachment")


async def test_attachments_never_reach_files(client, db, people):
    from app.files.models import UserFile

    ann, bob, *_ = people
    _sid, room = await make_space(client, ann, bob)
    await client.post(f"/api/rooms/rooms/{room}/attachments", headers=H(ann), files={"file": ("doc.txt", b"secret plans", "text/plain")})
    assert (await db.execute(select(UserFile))).scalars().all() == []


async def test_a_file_attached_and_never_sent_does_not_stay(client, db, people, monkeypatch):
    """Attached then thought better of: wiped after a day, sent files left
    alone. And one person can only have so many waiting."""
    from datetime import timedelta

    from app.files.storage import absolute_path
    from app.rooms import service
    from app.rooms.models import RoomAttachment

    ann, bob, *_ = people
    _sid, room = await make_space(client, ann, bob)

    async def attach(name: str) -> dict:
        r = await client.post(f"/api/rooms/rooms/{room}/attachments", headers=H(ann), files={"file": (name, b"private", "text/plain")})
        assert r.status_code == 201, r.text
        return r.json()

    sent, unsent = await attach("sent.txt"), await attach("changed-my-mind.txt")
    await say(client, ann, room, "", attachment_ids=[sent["id"]])
    kept = absolute_path(service.att_path(await db.get(RoomAttachment, uuid.UUID(sent["id"]))))
    left = absolute_path(service.att_path(await db.get(RoomAttachment, uuid.UUID(unsent["id"]))))
    assert kept.exists() and left.exists()

    assert await service.purge_unsent(db) == 0  # still fresh: the message may yet be sent
    assert await service.purge_unsent(db, older_than=timedelta(seconds=-5)) == 1
    assert kept.exists() and not left.exists()
    assert (await client.get(unsent["url"])).status_code == 404
    assert (await client.get(sent["url"])).status_code == 200

    monkeypatch.setattr(service, "MAX_UNSENT", 2)
    await attach("one.txt")
    await attach("two.txt")
    r = await client.post(f"/api/rooms/rooms/{room}/attachments", headers=H(ann), files={"file": ("three.txt", b"x", "text/plain")})
    assert r.status_code == 429
    # Someone else's waiting files aren't counted against you.
    r = await client.post(f"/api/rooms/rooms/{room}/attachments", headers=H(bob), files={"file": ("mine.txt", b"x", "text/plain")})
    assert r.status_code == 201


# ------------------------------------------------------------------ search


async def test_search_scope(client, people):
    ann, bob, cat, _ = people
    _sid, room = await make_space(client, ann, bob)
    _sid2, other = await make_space(client, cat, name="Work")
    await say(client, ann, room, "The Bunnings trip is on Saturday")
    await say(client, cat, other, "Saturday standup moved")
    hits = (await client.get("/api/rooms/search", headers=H(bob), params={"q": "saturday"})).json()
    assert [h["message"]["body"] for h in hits] == ["The Bunnings trip is on Saturday"]
    assert (await client.get("/api/rooms/search", headers=H(bob), params={"q": "saturday", "room_id": other})).status_code == 404
    assert (await client.get("/api/rooms/search", headers=H(bob), params={"q": "bunnings saturday"})).json()[0]["room_id"] == room


async def test_people_picker(client, db, people, monkeypatch):
    ann, bob, cat, _ = people
    away = await mk_user(db, "aaron")
    away.disabled = True
    await db.commit()
    await make_space(client, ann, bob)

    async def blank(limit: int) -> list[str]:
        monkeypatch.setattr("app.people.router.EVERYONE_LIMIT", limit)
        return [p["username"] for p in (await client.get("/api/rooms/people", headers=H(ann))).json()]

    # Who you know first; then, as in the people picker, a few of who else is
    # here, so that somebody new doesn't find an empty list. Never everybody.
    assert await blank(1) == [bob.username]
    assert (await blank(3))[0] == bob.username and len(await blank(3)) == 3
    assert away.username not in await blank(1000) and ann.username not in await blank(1000)
    found = {p["username"] for p in (await client.get("/api/rooms/people", headers=H(ann), params={"q": cat.username[:3]})).json()}
    assert cat.username in found


# ------------------------------------------------------------------ push


async def test_push_rules(client, db, people, monkeypatch):
    import app.notifications.dispatch as dispatch
    from app.rooms import core
    from app.rooms.models import RoomMessage
    from app.rooms.push import fan_out

    ann, bob, cat, dan = people
    sid, room = await make_space(client, ann, bob, cat, dan)
    sent: list[dict] = []

    async def fake_notify(**kw):
        sent.append(kw)

    monkeypatch.setattr(dispatch, "notify_user", fake_notify)
    await client.patch(f"/api/rooms/spaces/{sid}/me", headers=H(cat), json={"notify": "mentions"})
    await client.patch(f"/api/rooms/rooms/{room}/me", headers=H(dan), json={"notify": "none"})
    await core.set_presence(bob.id, uuid.UUID(room))  # bob is looking at it
    m = await say(client, ann, room, "Who's in for Saturday?")
    await fan_out(uuid.UUID(m["id"]))
    assert sent == []  # bob's looking, cat wants mentions, dan muted it
    await core.set_presence(bob.id, None)
    m = await say(client, ann, room, f"@{cat.username} you in?")
    await fan_out(uuid.UUID(m["id"]))
    who = {s["user_id"] for s in sent}
    assert who == {bob.id, cat.id}
    push = next(s for s in sent if s["user_id"] == cat.id)
    assert push["category"] == "room_message" and push["inbox"] is False
    assert push["title"] == "Family" and push["body"].startswith(f"{ann.username}: @{cat.username}")
    assert push["url"] == f"/rooms/r/{room}" and push["tag"] == f"room:{room}"
    # Stacked in the tray with the sender's picture; the badge is cat's unread total.
    extra = push["extra"]
    assert extra["stack"] is True and extra["line"] == push["body"] and extra["icon"] == "/item-icons/rooms-192.png"
    # cat hears only mentions here: two unread, one of them a mention of her,
    # so her badge is 1 (the same number the Rooms app shows).
    assert extra["app_badge"] == 1
    sent.clear()
    reply = await say(client, bob, room, "sure", reply_to_id=m["id"])
    await fan_out(uuid.UUID(reply["id"]))
    assert {s["user_id"] for s in sent} == {ann.id}  # cat: not a mention of her
    msg = await db.get(RoomMessage, uuid.UUID(reply["id"]))
    assert msg is not None


async def test_unread_total_skips_muted(client, db, people):
    from app.rooms.core import unread_total

    ann, bob, *_ = people
    sid, room = await make_space(client, ann, bob)
    dm = (await client.post("/api/rooms/dms", headers=H(ann), json={"user_ids": [str(bob.id)]})).json()
    await say(client, ann, room, "one")
    await say(client, ann, room, "two")
    await say(client, ann, dm["id"], "psst")
    assert await unread_total(db, bob.id) == 3 and await unread_total(db, ann.id) == 0
    await client.patch(f"/api/rooms/spaces/{sid}/me", headers=H(bob), json={"notify": "none"})
    bob_id = bob.id
    db.expire_all()
    assert await unread_total(db, bob_id) == 1


async def test_dm_push_and_no_inbox(client, db, people, monkeypatch):
    from app.notifications.models import Notification
    from app.rooms.push import fan_out

    ann, bob, *_ = people
    dm = (await client.post("/api/rooms/dms", headers=H(ann), json={"user_ids": [str(bob.id)]})).json()
    m = await say(client, ann, dm["id"], "**hey** you")
    await fan_out(uuid.UUID(m["id"]))
    assert (await db.execute(select(Notification))).scalars().all() == []


# ------------------------------------------------------------------ @promptly


@pytest.fixture
def fake_model(monkeypatch):
    import app.files.editor_ai as editor_ai
    import app.rooms.promptly as promptly

    calls: list[dict] = []

    async def model_for(db, user):
        return object(), "test-model"

    async def complete(provider, model_id, *, system, messages, **kw):
        calls.append({"system": system, "messages": messages})
        return "Bunnings closes at 9pm."

    monkeypatch.setattr(promptly, "model_for", model_for)
    monkeypatch.setattr(editor_ai, "complete", complete)
    return calls


async def test_promptly_sees_only_the_ask_by_default(client, people, fake_model):
    from app.rooms.promptly import answer

    ann, bob, *_ = people
    _sid, room = await make_space(client, ann, bob)
    await say(client, bob, room, "my secret: the surprise party is Friday")
    q = await say(client, ann, room, "@promptly when does Bunnings close?")
    assert "promptly" in q["mentions"]
    reply_id = await answer(uuid.UUID(q["id"]))
    seen = fake_model[0]["messages"][0]["content"]
    assert "Bunnings" in seen and "surprise party" not in seen
    assert "can only see the one message that mentions you" in fake_model[0]["system"]
    assert seen == f"{ann.username}: @promptly when does Bunnings close?"
    msgs = (await client.get(f"/api/rooms/rooms/{room}/messages", headers=H(bob))).json()["messages"]
    last = msgs[-1]
    assert last["id"] == str(reply_id) and last["kind"] == "promptly" and last["body"] == "Bunnings closes at 9pm."
    assert last["reply_to"]["id"] == q["id"] and last["meta"]["asked_by"] == str(ann.id) and last["author_id"] is None
    # The asker may delete Promptly's answer to them; others may not.
    assert (await client.delete(f"/api/rooms/messages/{reply_id}", headers=H(bob))).status_code == 403
    assert (await client.delete(f"/api/rooms/messages/{reply_id}", headers=H(ann))).status_code == 204


async def test_promptly_sees_the_one_message_you_replied_to(client, people, fake_model):
    """A reply that mentions it: the quoted message and the ask, nothing else."""
    from app.rooms.promptly import answer

    ann, bob, *_ = people
    _sid, room = await make_space(client, ann, bob)
    await say(client, bob, room, "unrelated chatter about the surprise party")
    parent = await say(client, bob, room, "The recipe says 250g flour, 3 eggs")
    await say(client, bob, room, "more chatter after it")
    q = await say(client, ann, room, "@promptly double this", reply_to_id=parent["id"])
    reply_id = await answer(uuid.UUID(q["id"]))
    [msg] = fake_model[0]["messages"]
    assert msg["content"] == (
        f"{ann.username} is replying to this message from {bob.username}:\n<quoted>\nThe recipe says 250g flour, 3 eggs\n</quoted>\n\n"
        f"{ann.username}: @promptly double this"
    )
    everything = msg["content"] + fake_model[0]["system"]
    assert "chatter" not in everything and "surprise party" not in everything
    assert "the one message it was written in reply to" in fake_model[0]["system"]

    # A follow-up: replying to its own answer gives it that answer, and only that.
    q2 = await say(client, ann, room, "@promptly and in cups?", reply_to_id=str(reply_id))
    await answer(uuid.UUID(q2["id"]))
    [msg2] = fake_model[1]["messages"]
    assert msg2["content"] == (
        f"{ann.username} is replying to this message from you (Promptly), earlier:\n<quoted>\nBunnings closes at 9pm.\n</quoted>\n\n"
        f"{ann.username}: @promptly and in cups?"
    )
    assert "250g flour" not in msg2["content"] + fake_model[1]["system"]


async def test_a_replied_to_file_or_deleted_message_gives_promptly_no_content(client, db, people, fake_model):
    from app.rooms.models import RoomMessage
    from app.rooms.promptly import answer

    ann, bob, *_ = people
    _sid, room = await make_space(client, ann, bob)
    # A message with a file: its words only, never the file.
    att = (await client.post(f"/api/rooms/rooms/{room}/attachments", headers=H(bob), files={"file": ("secret-plans.txt", b"the launch codes", "text/plain")})).json()
    withfile = await say(client, bob, room, "", attachment_ids=[att["id"]])
    q = await say(client, ann, room, "@promptly what is this?", reply_to_id=withfile["id"])
    await answer(uuid.UUID(q["id"]))
    seen = fake_model[0]["messages"][0]["content"] + fake_model[0]["system"]
    assert "launch codes" not in seen and "secret-plans" not in seen
    assert "a file or a picture, which you can't see" in seen

    # A voice message: its transcript if there is one, else just that it's one.
    voice = await say(client, bob, room, "placeholder")
    row = await db.get(RoomMessage, uuid.UUID(voice["id"]))
    row.meta = {**row.meta, "voice": {"att": att["id"], "duration_ms": 4000, "transcript": "running ten minutes late"}}
    await db.commit()
    q = await say(client, ann, room, "@promptly what did he say?", reply_to_id=voice["id"])
    await answer(uuid.UUID(q["id"]))
    assert "(a voice message) running ten minutes late" in fake_model[1]["messages"][0]["content"]
    row = await db.get(RoomMessage, uuid.UUID(voice["id"]), populate_existing=True)
    row.meta = {**row.meta, "voice": {"att": att["id"], "duration_ms": 4000}}
    await db.commit()
    q = await say(client, ann, room, "@promptly and now?", reply_to_id=voice["id"])
    await answer(uuid.UUID(q["id"]))
    assert "its words haven't been written out" in fake_model[2]["messages"][0]["content"]

    # A deleted message is gone for it too.
    gone = await say(client, bob, room, "the surprise is a puppy")
    q = await say(client, ann, room, "@promptly what was that?", reply_to_id=gone["id"])
    assert (await client.delete(f"/api/rooms/messages/{gone['id']}", headers=H(bob))).status_code == 204
    await answer(uuid.UUID(q["id"]))
    assert fake_model[3]["messages"][0]["content"] == f"{ann.username}: @promptly what was that?"
    assert "puppy" not in fake_model[3]["system"]


async def test_no_switch_lets_promptly_read_a_room(client, people, fake_model):
    from app.rooms.promptly import answer

    ann, bob, *_ = people
    sid, room = await make_space(client, ann, bob)
    # The old switches are gone: sending them changes nothing and nothing comes back.
    r = await client.patch(f"/api/rooms/rooms/{room}", headers=H(ann), json={"ai_context": True})
    assert "ai_context" not in (r.json() or {})
    dm = (await client.post("/api/rooms/dms", headers=H(ann), json={"user_ids": [str(bob.id)]})).json()
    assert "ai_ok" not in dm and "ai_context" not in dm
    for who in (ann, bob):
        r = await client.patch(f"/api/rooms/rooms/{dm['id']}/me", headers=H(who), json={"ai_ok": True})
        assert "ai_ok" not in r.json() and "ai_context" not in r.json()
    await say(client, bob, room, "Let's do the beach on Sunday")
    await say(client, bob, dm["id"], "gift idea: kayak")
    for where, ask in ((room, "@promptly what did we decide?"), (dm["id"], "@promptly anything about gifts?")):
        q = await say(client, ann, where, ask)
        await answer(uuid.UUID(q["id"]))
    told = " ".join(c["system"] + " " + " ".join(m["content"] for m in c["messages"]) for c in fake_model)
    assert "beach on Sunday" not in told and "kayak" not in told
    assert [c["messages"][0]["content"] for c in fake_model] == [
        f"{ann.username}: @promptly what did we decide?",
        f"{ann.username}: @promptly anything about gifts?",
    ]
    # Promptly's own earlier answer isn't carried into the next ask either.
    assert all(len(c["messages"]) == 1 for c in fake_model)


async def test_promptly_without_a_model(client, people, monkeypatch):
    import app.rooms.promptly as promptly

    async def no_model(db, user):
        raise LookupError("no model")

    monkeypatch.setattr(promptly, "model_for", no_model)
    ann, bob, *_ = people
    _sid, room = await make_space(client, ann, bob)
    q = await say(client, ann, room, "@promptly hi")
    await promptly.answer(uuid.UUID(q["id"]))
    last = (await client.get(f"/api/rooms/rooms/{room}/messages", headers=H(ann))).json()["messages"][-1]
    # Only the one who asked is told, on their own message: nothing is posted.
    assert last["id"] == q["id"] and "AI isn't set up yet" in last["meta"]["unanswered"]
    theirs = (await client.get(f"/api/rooms/rooms/{room}/messages", headers=H(bob))).json()["messages"][-1]
    assert theirs["id"] == q["id"] and "unanswered" not in theirs["meta"]


async def test_rooms_stay_out_of_drive_search(client, people):
    ann, bob, *_ = people
    _sid, room = await make_space(client, ann, bob)
    await say(client, ann, room, "zebracornflakes")
    r = await client.get("/api/files/search", headers=H(ann), params={"q": "zebracornflakes"})
    assert r.status_code == 200 and r.json()["hits"] == []


async def test_open_dm_helper_refuses_a_new_one_to_one_across_a_block(client, db, people):
    """``service.open_dm`` (what Porch's "Reply privately" uses, WP-P1.6):
    the same 1:1 every time; a block either way refuses a new one."""
    from fastapi import HTTPException

    from app.people import blocks
    from app.rooms import service

    ann, bob, cat, dan = people
    room = await service.open_dm(db, ann, [bob.id])
    assert (await service.open_dm(db, ann, [bob.id])).id == room.id
    assert (await service.open_dm(db, bob, [ann.id])).id == room.id
    await blocks.block(db, dan.id, cat.id)
    await db.commit()
    for a, b in ((cat, dan), (dan, cat)):
        with pytest.raises(HTTPException) as e:
            await service.open_dm(db, a, [b.id])
        assert e.value.status_code == 403
    # An existing conversation still opens (to read); sending is what's refused.
    await blocks.block(db, ann.id, bob.id)
    await db.commit()
    assert (await service.open_dm(db, bob, [ann.id])).id == room.id
    assert await service.dm_refusal(db, room, bob.id)
    with pytest.raises(HTTPException):
        await service.open_dm(db, ann, [ann.id])


async def test_undo_a_delete_brings_everything_back(client, db, people):
    """A deleted message is gone for everyone at once, comes back exactly on
    Undo, and is only wiped once Undo has run out."""
    from datetime import timedelta

    from app.rooms import service
    from app.rooms.models import RoomAttachment, RoomMessage, RoomReaction

    ann, bob, cat, _ = people
    _sid, room = await make_space(client, ann, bob)
    att = (await client.post(f"/api/rooms/rooms/{room}/attachments", headers=H(bob), files={"file": ("beach.png", _png(), "image/png")})).json()
    m = await say(client, bob, room, "see you at six", attachment_ids=[att["id"]])
    await client.put(f"/api/rooms/messages/{m['id']}/reactions", headers=H(ann), json={"emoji": "👍"})
    await client.patch(f"/api/rooms/messages/{m['id']}", headers=H(ann), json={"pinned": True})

    assert (await client.delete(f"/api/rooms/messages/{m['id']}", headers=H(bob))).status_code == 204
    got = (await client.get(f"/api/rooms/rooms/{room}/messages", headers=H(ann))).json()["messages"][-1]
    assert got["deleted"] and got["body"] == "" and got["attachments"] == [] and got["reactions"] == []
    assert (await client.get(att["url"])).status_code == 404
    assert (await client.get(f"/api/rooms/rooms/{room}/pins", headers=H(ann))).json() == []
    # Still inside the Undo time: the cleaner leaves it alone.
    assert await service.purge_deleted(db) == 0

    # Not just anyone can bring it back.
    assert (await client.post(f"/api/rooms/messages/{m['id']}/restore", headers=H(cat))).status_code == 404
    r = await client.post(f"/api/rooms/messages/{m['id']}/restore", headers=H(bob))
    assert r.status_code == 200, r.text
    back = r.json()
    assert not back["deleted"] and back["body"] == "see you at six" and back["pinned"]
    assert [a["id"] for a in back["attachments"]] == [att["id"]] and back["reactions"][0]["emoji"] == "👍"
    assert (await client.get(att["url"])).status_code == 200
    # Restoring a message that isn't deleted changes nothing.
    assert (await client.post(f"/api/rooms/messages/{m['id']}/restore", headers=H(bob))).status_code == 200

    # Deleted for good: too late to undo, and the cleaner wipes it.
    await client.delete(f"/api/rooms/messages/{m['id']}", headers=H(bob))
    row = await db.get(RoomMessage, uuid.UUID(m["id"]))
    await db.refresh(row)
    row.deleted_at = row.deleted_at - timedelta(minutes=5)
    await db.commit()
    assert (await client.post(f"/api/rooms/messages/{m['id']}/restore", headers=H(bob))).status_code == 409
    assert await service.purge_deleted(db) == 1
    await db.refresh(row)
    assert row.body == "" and row.pinned_at is None and row.deleted_at is not None
    assert (await db.execute(select(RoomAttachment).where(RoomAttachment.message_id == row.id))).scalars().all() == []
    assert (await db.execute(select(RoomReaction).where(RoomReaction.message_id == row.id))).scalars().all() == []
    assert await service.purge_deleted(db) == 0
