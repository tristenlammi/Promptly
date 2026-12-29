"""Rooms as one list: groups and who looks after them, what somebody added
later may see, each reader's own names, where somebody is, taking a photo or a
message elsewhere, one search, and a poll that becomes a plan."""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select, text

from tests.test_rooms import H, _png, _quiet_background, client, make_space, mk_user, nobody_welcomed, people, say  # noqa: F401

UTC = timezone.utc


async def boot(client, u) -> dict:  # noqa: F811
    return (await client.get("/api/rooms/bootstrap", headers=H(u))).json()


async def group(client, owner, *others, name="", **kw):  # noqa: F811
    r = await client.post("/api/rooms/spaces", headers=H(owner), json={"name": name, "user_ids": [str(o.id) for o in others], **kw})
    assert r.status_code == 201, r.text
    return r.json()["id"], r.json()["room_id"]


async def words(client, u, room) -> list[str]:  # noqa: F811
    r = await client.get(f"/api/rooms/rooms/{room}/messages", headers=H(u))
    assert r.status_code == 200, r.text
    return [m["body"] for m in r.json()["messages"] if m["kind"] == "user"]


async def contacts(db, viewer, *known):
    """``viewer``'s own Contacts: ``(user, first, last, nickname)`` each."""
    from app.items import service as items

    f, _ = await items.create_item(db, viewer, "contacts", installed_check=False, data={
        "contacts": [
            {"id": f"c{i}", "first": first, "last": last, "nickname": nick, "emails": [{"label": "home", "value": u.email}]}
            for i, (u, first, last, nick) in enumerate(known)
        ],
    })
    await db.commit()
    return f


@pytest.fixture
def events(monkeypatch):
    from app.rooms import core

    out: list[tuple[str, dict]] = []

    async def spy(user_ids, event):
        for u in set(str(x) for x in user_ids):
            out.append((u, json.loads(json.dumps(event, default=str))))

    monkeypatch.setattr(core, "publish", spy)
    return out


@pytest.fixture
def pushes(monkeypatch):
    import app.notifications.dispatch as dispatch

    sent: list[dict] = []

    async def fake_notify(**kw):
        sent.append(kw)

    monkeypatch.setattr(dispatch, "notify_user", fake_notify)
    return sent


# ------------------------------------------------------------------ a group and its people


async def test_starting_a_group_with_the_same_people_offers_the_one_there_is(client, people):  # noqa: F811
    ann, bob, cat, dan = people
    sid, room = await group(client, ann, bob, cat, name="Weekend")
    who = [str(ann.id), str(bob.id)]
    r = await client.post("/api/rooms/spaces", headers=H(cat), json={"name": "", "user_ids": who})
    assert r.status_code == 200 and r.json() == {"same": [{"id": sid, "room_id": room, "name": "Weekend"}]}
    # One more, or one less, is another group; and "a new one anyway" is allowed.
    assert (await client.post("/api/rooms/spaces", headers=H(cat), json={"user_ids": [*who, str(dan.id)]})).status_code == 201
    assert (await client.post("/api/rooms/spaces", headers=H(cat), json={"user_ids": who, "again": True})).status_code == 201
    # Somebody who isn't in it is never told it's there.
    assert (await client.post("/api/rooms/spaces", headers=H(dan), json={"user_ids": who})).status_code == 201


async def test_somebody_added_later_sees_nothing_of_before(client, db, people, events, pushes):  # noqa: F811
    """Everywhere a message can surface, not only in the chat itself."""
    ann, bob, cat, _dan = people
    sid, room = await group(client, ann, bob, name="Family")
    topic = (await client.post(f"/api/rooms/spaces/{sid}/rooms", headers=H(ann), json={"name": "Presents"})).json()["id"]
    att = (await client.post(f"/api/rooms/rooms/{room}/attachments", headers=H(ann), files={"file": ("surprise.png", _png(), "image/png")})).json()
    doc = (await client.post(f"/api/rooms/rooms/{room}/attachments", headers=H(ann), files={"file": ("surprise-list.txt", b"x", "text/plain")})).json()
    old = await say(client, ann, room, "the surprise is a bike", attachment_ids=[att["id"], doc["id"]])
    await say(client, ann, topic, "surprise budget")
    await client.patch(f"/api/rooms/messages/{old['id']}", headers=H(ann), json={"pinned": True})
    poll = (await client.post(f"/api/rooms/rooms/{room}/messages", headers=H(ann), json={"poll": {"question": "Which surprise?", "options": ["red", "blue"]}})).json()

    r = await client.post(f"/api/rooms/spaces/{sid}/members", headers=H(ann), json={"user_ids": [str(cat.id)]})
    assert r.json() == {"added": [str(cat.id)], "skipped": []}
    new = await say(client, bob, room, "hello Cat")

    b = await boot(client, cat)
    mine = b["spaces"][0]
    assert {x["id"] for x in mine["rooms"]} == {room, topic}
    main = next(x for x in mine["rooms"] if x["id"] == room)
    side = next(x for x in mine["rooms"] if x["id"] == topic)
    assert main["unread"] == 2 and main["preview"]["body"] == "hello Cat"  # that she's in, and Bob's
    assert side["unread"] == 0 and side.get("preview") is None
    assert "surprise" not in json.dumps(b)

    assert await words(client, cat, room) == ["hello Cat"] and await words(client, cat, topic) == []
    for q in ("before=99", "around=1", "after=0", "limit=200"):
        got = await client.get(f"/api/rooms/rooms/{room}/messages?{q}", headers=H(cat))
        assert got.status_code == 200 and "surprise" not in got.text
    for path in (f"/api/rooms/rooms/{room}/pins", f"/api/rooms/rooms/{room}/media", f"/api/rooms/rooms/{room}/media?kind=files", "/api/rooms/find?q=surprise", f"/api/rooms/find?q=surprise&room_id={room}", "/api/rooms/find?q=red", "/api/rooms/search?q=surprise", "/api/rooms/next"):
        got = await client.get(path, headers=H(cat))
        assert got.status_code == 200 and "surprise" not in got.text.replace("q=surprise", ""), path
    # By its id, nothing can be done with it either.
    mid = old["id"]
    tries = [
        ("put", f"/api/rooms/messages/{mid}/reactions", {"emoji": "❤️"}),
        ("patch", f"/api/rooms/messages/{mid}", {"pinned": False}),
        ("post", f"/api/rooms/messages/{mid}/remind", {"when": "tomorrow"}),
        ("post", f"/api/rooms/messages/{mid}/forward", {"room_ids": [topic]}),
        ("put", f"/api/rooms/messages/{poll['id']}/poll/vote", {"options": ["a"]}),
        ("post", f"/api/rooms/attachments/{att['id']}/save", None),
        ("get", f"/api/rooms/messages/{mid}/live", None),
    ]
    for method, path, body in tries:
        r = await getattr(client, method)(path, headers=H(cat), **({"json": body} if body is not None else {}))
        assert r.status_code == 404, (path, r.status_code, r.text)
    # Quoting it isn't a way in, and an answer to it doesn't show her what it said.
    r = await client.post(f"/api/rooms/rooms/{room}/messages", headers=H(cat), json={"body": "what?", "reply_to_id": mid})
    assert r.status_code in (400, 404)
    events.clear()
    await say(client, bob, room, "love it", reply_to_id=mid)
    assert events and not [e for u, e in events if u == str(cat.id) and "bike" in json.dumps(e)]
    assert [e for u, e in events if u == str(ann.id) and "bike" in json.dumps(e)]
    got = (await client.get(f"/api/rooms/rooms/{room}/messages", headers=H(cat))).text
    assert "bike" not in got and new["id"] in got
    # Something that happens to an old message now isn't told to her.
    events.clear()
    await client.put(f"/api/rooms/messages/{mid}/reactions", headers=H(bob), json={"emoji": "❤️"})
    await client.patch(f"/api/rooms/messages/{mid}", headers=H(ann), json={"body": "the surprise is a boat"})
    assert {u for u, e in events if e["type"] in ("message_edit", "reactions", "reaction")} == {str(ann.id), str(bob.id)}


async def test_leaving_and_coming_back(client, people):  # noqa: F811
    ann, bob, cat, _dan = people
    sid, room = await group(client, ann, bob, cat, name="Family")
    await say(client, ann, room, "one")
    assert (await client.delete(f"/api/rooms/spaces/{sid}/members/{bob.id}", headers=H(bob))).status_code == 204
    assert (await client.get(f"/api/rooms/rooms/{room}/messages", headers=H(bob))).status_code == 404
    assert (await boot(client, bob))["spaces"] == []
    await say(client, ann, room, "two, without Bob")
    await client.post(f"/api/rooms/spaces/{sid}/members", headers=H(ann), json={"user_ids": [str(bob.id)]})
    await say(client, ann, room, "three")
    assert await words(client, bob, room) == ["three"]
    assert await words(client, cat, room) == ["one", "two, without Bob", "three"]


async def test_there_is_always_somebody_who_can_manage_a_group(client, db, people):  # noqa: F811
    from app.auth.models import User

    ann, bob, cat, dan = people
    sid, room = await group(client, ann, bob, cat, dan, name="Family")

    async def role(u):
        return next((s["role"] for s in (await boot(client, u))["spaces"] if s["id"] == sid), None)

    # Ordinary people can't add, take out, rename or make topics.
    for method, path, body in (
        ("post", f"/api/rooms/spaces/{sid}/members", {"user_ids": [str(dan.id)]}),
        ("patch", f"/api/rooms/spaces/{sid}", {"name": "Mine"}),
        ("post", f"/api/rooms/spaces/{sid}/rooms", {"name": "x"}),
        ("patch", f"/api/rooms/spaces/{sid}/members/{cat.id}", {"role": "admin"}),
    ):
        assert (await getattr(client, method)(path, headers=H(cat), json=body)).status_code == 403, path
    assert (await client.delete(f"/api/rooms/spaces/{sid}/members/{dan.id}", headers=H(cat))).status_code == 403
    assert (await client.delete(f"/api/rooms/spaces/{sid}", headers=H(cat))).status_code == 403
    # Ann picks Dan to help; then leaves: Dan, not Bob who's been there as long, takes over.
    assert (await client.patch(f"/api/rooms/spaces/{sid}/members/{dan.id}", headers=H(ann), json={"role": "admin"})).status_code == 200
    assert (await client.delete(f"/api/rooms/spaces/{sid}/members/{ann.id}", headers=H(ann))).status_code == 204
    assert (await role(dan), await role(bob), await role(cat)) == ("owner", "member", "member")
    # Dan leaves and says who: Cat.
    assert (await client.delete(f"/api/rooms/spaces/{sid}/members/{dan.id}?next={cat.id}", headers=H(dan))).status_code == 204
    assert (await role(cat), await role(bob)) == ("owner", "member")
    # Cat's account is switched off: Bob can manage it from then on.
    (await db.get(User, cat.id)).disabled = True
    await db.commit()
    assert await role(bob) == "owner"
    assert (await client.patch(f"/api/rooms/spaces/{sid}", headers=H(bob), json={"name": "Us"})).status_code == 200


async def test_a_deleted_group_can_come_back_for_a_moment_and_is_out_of_sight_at_once(client, db, people):  # noqa: F811
    from app.rooms import groups
    from app.rooms.models import RoomMessage, RoomSpace

    ann, bob, *_ = people
    sid, room = await group(client, ann, bob, name="Family")
    await say(client, bob, room, "keep me")
    await client.patch(f"/api/rooms/spaces/{sid}/me", headers=H(bob), json={"notify": "mentions"})
    assert (await client.delete(f"/api/rooms/spaces/{sid}", headers=H(ann))).status_code == 204
    for u in (ann, bob):
        assert (await boot(client, u))["spaces"] == []
        assert (await client.get(f"/api/rooms/rooms/{room}/messages", headers=H(u))).status_code == 404
        assert (await client.get("/api/rooms/find?q=keep", headers=H(u))).json()["messages"] == []
    assert (await client.post(f"/api/rooms/spaces/{sid}/restore", headers=H(bob))).status_code == 404  # not his to undo
    r = await client.post(f"/api/rooms/spaces/{sid}/restore", headers=H(ann))
    assert r.status_code == 200 and r.json()["room_id"] == room
    assert await words(client, ann, room) == ["keep me"]
    mine = (await boot(client, bob))["spaces"][0]
    assert mine["role"] == "member" and mine["notify"] == "mentions"

    assert (await client.delete(f"/api/rooms/spaces/{sid}", headers=H(ann))).status_code == 204
    assert await groups.purge_gone(db) == 0
    assert await groups.purge_gone(db, older_than=timedelta(0)) == 1
    db.expire_all()
    assert await db.get(RoomSpace, uuid.UUID(sid)) is None
    assert (await db.execute(select(RoomMessage).where(RoomMessage.room_id == uuid.UUID(room)))).first() is None


async def test_topics_are_the_groups_people_and_nobody_elses(client, people):  # noqa: F811
    ann, bob, cat, _dan = people
    sid, room = await group(client, ann, bob, name="Family")
    r = await client.post(f"/api/rooms/spaces/{sid}/rooms", headers=H(ann), json={"name": "Holidays"})
    topic = r.json()["id"]
    assert (await client.post(f"/api/rooms/spaces/{sid}/rooms", headers=H(ann), json={"name": "holidays"})).status_code == 409
    await say(client, bob, topic, "Cornwall?")
    assert (await client.get(f"/api/rooms/rooms/{topic}/messages", headers=H(cat))).status_code == 404
    # It isn't put away or pinned by itself, the group's own chat can't be removed, and a removed topic can come back.
    assert (await client.patch(f"/api/rooms/rooms/{topic}/me", headers=H(bob), json={"pinned": True})).status_code == 403
    assert (await client.delete(f"/api/rooms/rooms/{room}", headers=H(ann))).status_code == 403
    assert (await client.delete(f"/api/rooms/rooms/{topic}", headers=H(bob))).status_code == 403
    assert (await client.delete(f"/api/rooms/rooms/{topic}", headers=H(ann))).status_code == 204
    assert (await client.get("/api/rooms/find?q=Cornwall", headers=H(bob))).json()["messages"] == []
    assert (await client.post(f"/api/rooms/rooms/{topic}/restore", headers=H(ann))).status_code == 200
    assert await words(client, ann, topic) == ["Cornwall?"]


async def test_three_chats_at_the_top_and_no_more(client, people):  # noqa: F811
    ann, bob, cat, dan = people
    rooms = [(await group(client, ann, *who, name=f"g{i}"))[1] for i, who in enumerate(((bob,), (cat,), (dan,), (bob, cat)))]
    for rid in rooms[:3]:
        assert (await client.patch(f"/api/rooms/rooms/{rid}/me", headers=H(ann), json={"pinned": True})).json()["pinned_at"]
    r = await client.patch(f"/api/rooms/rooms/{rooms[3]}/me", headers=H(ann), json={"pinned": True})
    assert r.status_code == 409 and "3 chats" in r.json()["detail"]
    # Yours alone: Bob's list has nothing at the top.
    assert not any(x["pinned_at"] for s in (await boot(client, bob))["spaces"] for x in s["rooms"])


async def test_a_groups_picture_only_opens_with_its_own_link(client, people):  # noqa: F811
    ann, bob, _cat, _dan = people
    sid, _room = await group(client, ann, bob, name="Family")
    assert (await client.put(f"/api/rooms/spaces/{sid}/picture", headers=H(bob), files={"file": ("p.png", _png(), "image/png")})).status_code == 403
    r = await client.put(f"/api/rooms/spaces/{sid}/picture", headers=H(ann), files={"file": ("p.png", _png(), "image/png")})
    assert r.status_code == 200, r.text
    url = (await boot(client, bob))["spaces"][0]["picture_url"]
    got = await client.get(url)
    assert got.status_code == 200 and got.headers["content-type"] == "image/webp"
    assert (await client.get(url.replace("sig=", "sig=0"))).status_code == 404
    assert (await client.put(f"/api/rooms/spaces/{sid}/picture", headers=H(ann), files={"file": ("p.png", b"nope", "image/png")})).status_code == 415


# ------------------------------------------------------------------ names


async def test_everyone_reads_their_own_names_and_nobody_learns_anothers(client, db, people, events, pushes):  # noqa: F811
    from app.rooms.push import fan_out

    ann, bob, cat, _dan = people
    await contacts(db, ann, (bob, "Robert", "Hughes", "Dad"), (cat, "Catherine", "Hughes", ""))
    await contacts(db, cat, (bob, "Robert", "Hughes", "The Boss"))
    sid, room = await group(client, ann, bob, cat)  # no name: it goes by its people
    await say(client, bob, room, f"@{cat.username} dinner?")

    a, c, b = await boot(client, ann), await boot(client, cat), await boot(client, bob)
    assert a["users"][str(bob.id)]["name"] == "Dad" and a["users"][str(cat.id)]["name"] == "Catherine Hughes" and a["users"][str(cat.id)]["short"] == "Catherine"
    assert c["users"][str(bob.id)]["name"] == "The Boss" and c["users"][str(ann.id)].get("name", ann.username) == ann.username
    assert b["users"][str(ann.id)].get("name", ann.username) == ann.username
    # (No name of your own for somebody: just the sign-in name.)
    for who, not_theirs in ((c, "Dad"), (b, "Dad"), (b, "The Boss"), (a, "The Boss"), (b, "Catherine")):
        assert f'"{not_theirs}' not in json.dumps(who)
    # In a notification: the chat and the sender as each of them knows them.
    m = await say(client, bob, room, "hello")
    await fan_out(uuid.UUID(m["id"]))
    got = {p["user_id"]: (p["title"], p["body"]) for p in pushes}
    assert got[ann.id][0] in ("Dad and Catherine", "Catherine and Dad") and got[ann.id][1] == "Dad: hello"
    assert got[cat.id][0] in (f"{ann.username} and The Boss", f"The Boss and {ann.username}") and got[cat.id][1] == "The Boss: hello"
    # What goes to several people at once has no name of anybody's in it.
    shared = json.dumps([e for _u, e in events if e["type"] == "message"])
    assert shared != "[]" and not [n for n in ("Dad", "The Boss", "Catherine") if n in shared]
    # Finding people and photos goes by your own names.
    assert [p["name"] for p in (await client.get("/api/rooms/people?q=dad", headers=H(ann))).json()] == ["Dad"]
    assert (await client.get("/api/rooms/people?q=dad", headers=H(cat))).json() == []
    att = (await client.post(f"/api/rooms/rooms/{room}/attachments", headers=H(bob), files={"file": ("a.png", _png(), "image/png")})).json()
    await say(client, bob, room, "", attachment_ids=[att["id"]])
    assert len((await client.get("/api/rooms/find?q=photos from dad", headers=H(ann))).json()["photos"]) == 1
    assert (await client.get("/api/rooms/find?q=photos from dad", headers=H(cat))).json()["photos"] == []


@pytest.mark.parametrize(
    ("mimes", "words"),
    [
        (["video/mp4"], "sent a video"),
        (["image/jpeg"], "sent a photo"),
        (["image/jpeg", "image/png"], "sent 2 photos"),
        (["video/mp4", "image/png"], "sent 2 photos and videos"),
        (["application/pdf"], "sent a file"),
    ],
)
def test_a_notification_says_what_was_sent(mimes, words):
    from app.rooms.models import RoomMessage
    from app.rooms.push import said

    assert said(RoomMessage(body="", meta={}), mimes) == (words, True)
    assert said(RoomMessage(body="at the beach", meta={}), mimes) == ("at the beach", False)


# ------------------------------------------------------------------ taking something along


async def test_a_photo_saved_is_a_copy_of_your_own(client, db, people):  # noqa: F811
    ann, bob, cat, _dan = people
    dm = (await client.post("/api/rooms/dms", headers=H(ann), json={"user_ids": [str(bob.id)]})).json()["id"]
    att = (await client.post(f"/api/rooms/rooms/{dm}/attachments", headers=H(ann), files={"file": ("beach.png", _png(), "image/png")})).json()
    m = await say(client, ann, dm, "", attachment_ids=[att["id"]])
    assert (await client.post(f"/api/rooms/attachments/{att['id']}/save", headers=H(cat))).status_code == 404
    r = await client.post(f"/api/rooms/attachments/{att['id']}/save", headers=H(bob))
    assert r.status_code == 201, r.text
    fid = r.json()["file_id"]
    # Ann deletes the message, and can't open Bob's copy; Bob still has it.
    assert (await client.delete(f"/api/rooms/messages/{m['id']}", headers=H(ann))).status_code == 204
    mine = (await db.execute(text("SELECT user_id FROM files WHERE id = :f"), {"f": fid})).scalar_one()
    assert mine == bob.id
    assert (await client.get(f"/api/files/{fid}/download", headers=H(bob))).status_code == 200
    assert (await client.get(f"/api/files/{fid}/download", headers=H(ann))).status_code in (403, 404)
    # And it's gone from the chat.
    assert (await client.post(f"/api/rooms/attachments/{att['id']}/save", headers=H(bob))).status_code == 404


async def test_a_photo_of_your_own_goes_into_a_chat_as_a_copy(client, db, people):  # noqa: F811
    ann, bob, _cat, _dan = people
    dm = (await client.post("/api/rooms/dms", headers=H(ann), json={"user_ids": [str(bob.id)]})).json()["id"]
    att = (await client.post(f"/api/rooms/rooms/{dm}/attachments", headers=H(ann), files={"file": ("beach.png", _png(), "image/png")})).json()
    await say(client, ann, dm, "", attachment_ids=[att["id"]])
    fid = (await client.post(f"/api/rooms/attachments/{att['id']}/save", headers=H(ann))).json()["file_id"]
    r = await client.post(f"/api/rooms/rooms/{dm}/attachments/photo/{fid}", headers=H(ann))
    assert r.status_code == 201, r.text
    assert r.json()["mime"] == "image/png" and r.json()["thumb_url"]
    sent = await say(client, ann, dm, "look", attachment_ids=[r.json()["id"]])
    assert (await client.get(sent["attachments"][0]["url"])).status_code == 200
    # Somebody else's photo, also one they can guess the number of, isn't yours to send.
    assert (await client.post(f"/api/rooms/rooms/{dm}/attachments/photo/{fid}", headers=H(bob))).status_code == 404
    # Nor one in your Trash.
    await db.execute(text("UPDATE files SET trashed_at = now() WHERE id = :f"), {"f": fid})
    await db.commit()
    assert (await client.post(f"/api/rooms/rooms/{dm}/attachments/photo/{fid}", headers=H(ann))).status_code == 404


async def test_a_message_sent_on(client, people):  # noqa: F811
    ann, bob, cat, dan = people
    _sid, room = await group(client, ann, bob, name="Family")
    dm = (await client.post("/api/rooms/dms", headers=H(bob), json={"user_ids": [str(cat.id)]})).json()["id"]
    _s2, theirs = await group(client, cat, dan, name="Not Bob's")
    att = (await client.post(f"/api/rooms/rooms/{room}/attachments", headers=H(ann), files={"file": ("beach.png", _png(), "image/png")})).json()
    m = await say(client, ann, room, f"@{bob.username} look", attachment_ids=[att["id"]])
    url = f"/api/rooms/messages/{m['id']}/forward"
    # Only to chats you're in; one that isn't yours and nothing goes anywhere.
    assert (await client.post(url, headers=H(bob), json={"room_ids": [dm, theirs]})).status_code == 404
    assert await words(client, cat, dm) == []
    assert (await client.post(url, headers=H(cat), json={"room_ids": [dm]})).status_code == 404
    r = await client.post(url, headers=H(bob), json={"room_ids": [dm]})
    assert r.status_code == 201, r.text
    [sent] = r.json()["messages"]
    assert sent["author_id"] == str(bob.id) and sent["meta"]["forwarded"] is True and sent["reply_to"] is None and sent["mentions"] == []
    [copy] = sent["attachments"]
    assert copy["id"] != att["id"] and str(ann.id) not in json.dumps(sent)
    # A copy: Ann taking hers back leaves it.
    await client.delete(f"/api/rooms/messages/{m['id']}", headers=H(ann))
    assert (await client.get(copy["url"])).status_code == 200


async def test_one_search_finds_every_kind_and_only_yours(client, people):  # noqa: F811
    ann, bob, cat, _dan = people
    _sid, room = await group(client, ann, bob, name="Family")
    dm = (await client.post("/api/rooms/dms", headers=H(ann), json={"user_ids": [str(cat.id)]})).json()["id"]
    await say(client, ann, dm, "the pizza is a secret")
    await say(client, bob, room, "Pizza on friday?")
    await client.post(f"/api/rooms/rooms/{room}/messages", headers=H(bob), json={"poll": {"question": "Dinner?", "options": ["Pizza", "Soup"]}})
    doc = (await client.post(f"/api/rooms/rooms/{room}/attachments", headers=H(bob), files={"file": ("Pizza menu.pdf", b"%PDF-1.4", "application/pdf")})).json()
    await say(client, bob, room, "", attachment_ids=[doc["id"]])
    got = (await client.get("/api/rooms/find?q=pizza", headers=H(ann))).json()
    assert len(got["messages"]) == 3 and [f["filename"] for f in got["files"]] == ["Pizza menu.pdf"]
    assert {x["room_id"] for x in got["messages"]} == {room, dm}
    his = (await client.get("/api/rooms/find?q=pizza", headers=H(bob))).json()
    assert len(his["messages"]) == 2 and "secret" not in json.dumps(his)
    here = (await client.get(f"/api/rooms/find?q=pizza&room_id={dm}", headers=H(ann))).json()
    assert [x["message"]["body"] for x in here["messages"]] == ["the pizza is a secret"]
    assert (await client.get(f"/api/rooms/find?q=pizza&room_id={dm}", headers=H(bob))).status_code == 404
    assert (await client.get("/api/rooms/find?q=100%25", headers=H(ann))).json()["messages"] == []


# ------------------------------------------------------------------ from a poll to a plan


async def test_a_poll_becomes_a_plan(client, people):  # noqa: F811
    ann, bob, cat, _dan = people
    _sid, room = await group(client, ann, bob, name="Family")
    _s2, other = await group(client, ann, cat, name="Others")
    poll = (await client.post(f"/api/rooms/rooms/{room}/messages", headers=H(ann), json={"poll": {"question": "When?", "options": ["Saturday", "Sunday"]}})).json()
    url = f"/api/rooms/messages/{poll['id']}/poll/planned"

    async def plan(where):
        r = await client.post("/api/calendar/events", headers=H(ann), json={"title": "Pizza", "start": "2027-01-02T18:00:00Z", "end": "2027-01-02T20:00:00Z", "room_id": where})
        assert r.status_code == 201, r.text
        return r.json()["event"]["event_id"]

    elsewhere, here = await plan(other), await plan(room)
    assert (await client.put(url, headers=H(ann), json={"event_id": elsewhere})).status_code == 404
    assert (await client.put(url, headers=H(bob), json={"event_id": here})).status_code == 404  # not his plan
    r = await client.put(url, headers=H(ann), json={"event_id": here})
    assert r.status_code == 200 and r.json()["meta"]["poll"]["planned"]["event_id"] == here
    seen = (await client.get(f"/api/rooms/rooms/{room}/messages", headers=H(bob))).json()["messages"]
    assert next(m for m in seen if m["id"] == poll["id"])["meta"]["poll"]["planned"]["start"].startswith("2027-01-02")
    # The vote is over.
    options = r.json()["meta"]["poll"]["options"]
    assert (await client.put(f"/api/rooms/messages/{poll['id']}/poll/vote", headers=H(bob), json={"options": [options[0]["id"]]})).status_code in (400, 409)


# ------------------------------------------------------------------ where somebody is


async def test_where_i_am_for_an_hour(client, db, people, pushes):  # noqa: F811
    from app.maps.models import MapLiveLocation, MapShare
    from app.rooms import live
    from app.rooms.models import RoomLive

    ann, bob, cat, dan = people
    sid, room = await group(client, ann, bob, cat, name="Family")
    m = (await client.post(f"/api/rooms/rooms/{room}/live", headers=H(ann), json={"minutes": 60, "lat": 50.1, "lon": -5.2})).json()
    assert m["meta"]["live"]["to"] is None and "50.1" not in json.dumps(m)  # the message holds no position
    url = f"/api/rooms/messages/{m['id']}/live"
    # Any page of yours can say it's on, and stop it; nobody else's does.
    assert [x["message_id"] for x in (await client.get("/api/rooms/live", headers=H(ann))).json()] == [m["id"]]
    assert (await client.get("/api/rooms/live", headers=H(bob))).json() == []
    got = (await client.get(url, headers=H(bob))).json()
    assert got["live"] and got["at"]["lat"] == 50.1
    assert (await client.get(url, headers=H(dan))).status_code == 404
    # P Maps has it too: same people, same end.
    shared = {s.viewer_id: s.expires_at for s in (await db.execute(select(MapShare).where(MapShare.owner_id == ann.id))).scalars()}
    assert set(shared) == {bob.id, cat.id} and all(timedelta(minutes=59) < e - datetime.now(UTC) <= timedelta(hours=1) for e in shared.values())
    # Cat leaves the group: she stops seeing it, Bob doesn't.
    await client.delete(f"/api/rooms/spaces/{sid}/members/{cat.id}", headers=H(cat))
    assert (await client.get(url, headers=H(cat))).status_code == 404
    assert {s.viewer_id for s in (await db.execute(select(MapShare).where(MapShare.owner_id == ann.id))).scalars()} == {bob.id}
    # Nobody else can stop it; Ann can, and then nothing is left of where she was.
    assert (await client.post(f"{url}/stop", headers=H(bob))).status_code == 404
    r = await client.post(f"{url}/stop", headers=H(ann))
    assert r.status_code == 200 and r.json()["meta"]["live"]["ended_at"]
    assert (await db.execute(select(MapShare.id).where(MapShare.owner_id == ann.id))).first() is None
    assert (await db.execute(select(MapLiveLocation.user_id).where(MapLiveLocation.user_id == ann.id))).first() is None
    assert (await client.get(url, headers=H(bob))).json() == {"live": False, "until": m["meta"]["live"]["until"], "at": None}
    # Over by itself.
    m2 = (await client.post(f"/api/rooms/rooms/{room}/live", headers=H(ann), json={"minutes": 15, "lat": 1, "lon": 1})).json()
    row = await db.get(RoomLive, uuid.UUID(m2["id"]))
    row.until = datetime.now(UTC) - timedelta(seconds=1)
    await db.commit()
    assert await live.finish(db) == 1 and await live.finish(db) == 0


async def test_until_i_get_there_and_what_was_shared_before_stays(client, db, people, pushes):  # noqa: F811
    from app.maps.models import MapShare

    ann, bob, cat, _dan = people
    _sid, room = await group(client, ann, bob, cat, name="Family")
    # Ann already shares with Bob for good, chosen in P Maps.
    r = await client.post("/api/maps/shares", headers=H(ann), json={"user_id": str(bob.id), "hours": None})
    if r.status_code >= 400:
        db.add(MapShare(id=uuid.uuid4(), owner_id=ann.id, viewer_id=bob.id, expires_at=None, trip=False, created_at=datetime.now(UTC)))
        await db.commit()
    m = (await client.post(f"/api/rooms/rooms/{room}/live", headers=H(ann), json={"to": {"name": "Nan's", "lat": 50.0, "lon": -5.0}, "lat": 50.2, "lon": -5.0})).json()
    assert m["meta"]["live"]["to"] == "Nan's"
    got = (await client.get(f"/api/rooms/messages/{m['id']}/live", headers=H(cat))).json()
    assert 21_000 < got["to_go_m"] < 23_000
    assert (await client.post("/api/maps/live", headers=H(ann), json={"lat": 50.1, "lon": -5.0})).status_code == 200
    assert (await client.get(f"/api/rooms/messages/{m['id']}/live", headers=H(cat))).json()["live"] is True
    # There.
    assert (await client.post("/api/maps/live", headers=H(ann), json={"lat": 50.0005, "lon": -5.0})).status_code == 200
    seen = (await client.get(f"/api/rooms/rooms/{room}/messages", headers=H(cat))).json()["messages"][-1]
    assert seen["meta"]["live"]["arrived"] is True and seen["meta"]["live"]["ended_at"]
    assert (await client.get(f"/api/rooms/messages/{m['id']}/live", headers=H(cat))).json()["live"] is False
    left = (await db.execute(select(MapShare.viewer_id, MapShare.expires_at).where(MapShare.owner_id == ann.id))).all()
    assert [tuple(x) for x in left] == [(bob.id, None)]


# ------------------------------------------------------------------ @promptly


async def test_only_you_are_told_when_promptly_cant_answer(client, db, people, events, monkeypatch):  # noqa: F811
    import app.rooms.promptly as promptly

    async def no_model(db, user):
        raise LookupError("no model")

    monkeypatch.setattr(promptly, "model_for", no_model)
    ann, bob, *_ = people
    _sid, room = await group(client, ann, bob, name="Family")
    q = await say(client, ann, room, "@promptly when is the shop open?")
    events.clear()
    await promptly.answer(uuid.UUID(q["id"]))
    told = [(u, e) for u, e in events if "unanswered" in json.dumps(e)]
    assert told and {u for u, _e in told} == {str(ann.id)}
    assert len(await words(client, bob, room)) == 1
    assert "unanswered" not in (await client.get(f"/api/rooms/rooms/{room}/messages", headers=H(bob))).text
    assert "unanswered" not in json.dumps(await boot(client, bob))
    # Asking again is for the one who asked.
    assert (await client.post(f"/api/rooms/messages/{q['id']}/ask-again", headers=H(bob))).status_code == 404
    assert (await client.post(f"/api/rooms/messages/{q['id']}/ask-again", headers=H(ann))).status_code == 202
