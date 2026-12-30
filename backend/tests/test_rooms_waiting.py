"""Who waits for an answer from you ("Waiting for you" on the board):
``rooms/waiting.py`` and ``today/day.py::who_waits``."""
from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text

from app.rooms import waiting
from app.today import briefing, day

from tests.test_bridges import APP, boot, bridge, chat, later, me  # noqa: F401
from tests.test_mail import mk_account
from tests.test_rooms import H, _quiet_background, client, make_space, mk_user, nobody_welcomed, people, say  # noqa: F401


@pytest.mark.parametrize("words", ["ok", "OK!", "Okay, thanks", "thanks!!", "Thank you so much ❤️", "haha", "Hahaha", "lol", "👍", "👍🏽👍🏽", "❤️", "Sounds good, see you then", "You're welcome :)", "yep", "…", "Good night x"])
def test_these_words_close_a_conversation(words):
    assert waiting.closes(words)


@pytest.mark.parametrize("words", ["ok?", "Thanks, but can you come at 5", "Are you there", "ok so when", "haha that's Sam", "No idea, ask Kate", "Call me", "42", "thanks. Which door", ""])
def test_these_do_not(words):
    assert not waiting.closes(words)


async def ago(db, message_id: str, **age) -> None:
    await db.execute(text("UPDATE room_messages SET created_at = :t WHERE id = :i"), {"t": datetime.now(UTC) - timedelta(**age), "i": message_id})
    await db.commit()


async def dm(client, a, b) -> str:  # noqa: F811
    return (await client.post("/api/rooms/dms", headers=H(a), json={"user_ids": [str(b.id)]})).json()["id"]


async def who(db, u) -> list[str]:
    return [w["name"] for w in await waiting.people(db, u)]


async def board(client, u) -> dict | None:  # noqa: F811
    r = await client.get("/api/today", headers=H(u))
    assert r.status_code == 200, r.text
    assert not {"waiting", "mail"} & set(r.json()["failed"])
    return r.json()["sections"].get("waiting")


async def test_a_chat_of_two_waits_until_you_answer(client, people, db):  # noqa: F811
    ann, bob, *_ = people
    rid = await dm(client, ann, bob)
    m = await say(client, bob, rid, "Can you pick Leo up on Friday?")
    assert await who(db, ann) == []  # not an hour yet
    await ago(db, m["id"], hours=2)
    (w,) = await waiting.people(db, ann)
    assert w["name"] == bob.username and w["app"] == "rooms" and w["url"] == f"/rooms/r/{rid}?write=1" and w["where"] is None
    assert "Leo" not in str(w)
    assert await who(db, bob) == []
    # Read or not makes no difference.
    await client.post(f"/api/rooms/rooms/{rid}/read", headers=H(ann), json={"seq": m["seq"], "opened": True})
    assert await who(db, ann) == [bob.username]
    await ago(db, m["id"], days=8)
    assert await who(db, ann) == []
    await ago(db, m["id"], days=6)
    await say(client, ann, rid, "I will")
    assert await who(db, ann) == []


async def test_closing_words_a_heart_and_a_removed_message_ask_for_nothing(client, people, db):  # noqa: F811
    ann, bob, *_ = people
    rid = await dm(client, ann, bob)
    m = await say(client, bob, rid, "Shall we go?")
    await ago(db, m["id"], hours=5)
    assert await who(db, ann) == [bob.username]
    await client.put(f"/api/rooms/messages/{m['id']}/reactions", headers=H(ann), json={"emoji": "❤️"})
    assert await who(db, ann) == []
    n = await say(client, bob, rid, "Ok thanks 👍")
    await ago(db, n["id"], hours=4)
    assert await who(db, ann) == []
    n = await say(client, bob, rid, "One more thing")
    await ago(db, n["id"], hours=3)
    assert await who(db, ann) == [bob.username]
    await client.delete(f"/api/rooms/messages/{n['id']}", headers=H(bob))
    assert await who(db, ann) == []


@pytest.mark.parametrize("put", [{"notify": "none"}, {"hidden": True}, {"muted_until": (datetime.now(UTC) + timedelta(hours=5)).isoformat()}])
async def test_never_from_a_quiet_or_hidden_chat(client, people, db, put):  # noqa: F811
    ann, bob, *_ = people
    rid = await dm(client, ann, bob)
    m = await say(client, bob, rid, "Hello?")
    await ago(db, m["id"], hours=2)
    await client.patch(f"/api/rooms/rooms/{rid}/me", headers=H(ann), json=put)
    assert await who(db, ann) == []


async def test_no_reply_needed_until_they_write_again(client, people, db):  # noqa: F811
    ann, bob, *_ = people
    rid = await dm(client, ann, bob)
    m = await say(client, bob, rid, "FYI the shop is shut")
    await ago(db, m["id"], hours=2)
    (w,) = (await board(client, ann))["people"]
    assert w["key"] == f"room:{rid}"
    r = await client.post("/api/today/waiting/no-reply", headers=H(ann), json={"key": w["key"]})
    assert r.json() == {"was": []}
    assert await board(client, ann) is None
    r = await client.post("/api/today/waiting/undo", headers=H(ann), json={"key": w["key"]})
    assert r.status_code == 204 and (await board(client, ann))["total"] == 1
    await client.post("/api/today/waiting/no-reply", headers=H(ann), json={"key": w["key"]})
    m = await say(client, bob, rid, "And the other one too")
    await ago(db, m["id"], hours=1, minutes=1)
    assert await who(db, ann) == [bob.username]


async def test_no_reply_needed_is_not_asked_again_by_the_bell(client, people, db):  # noqa: F811
    from app.bell import live

    ann, bob, *_ = people
    rid = await dm(client, ann, bob)
    await say(client, bob, rid, "FYI the shop is shut")

    async def rank():  # noqa: ANN202
        return [x["rank"] for x in await live.rooms(db, ann) if x["key"] == f"room:{rid}"]

    assert await rank() == [50]
    await client.post("/api/today/waiting/no-reply", headers=H(ann), json={"key": f"room:{rid}"})
    # Still there as something unread, but not under "Needs you".
    assert await rank() == [None]
    await say(client, bob, rid, "And the other one too?")
    assert await rank() == [50]


async def test_only_your_own_chats_can_be_put_away(client, people, db):  # noqa: F811
    ann, bob, carol, *_ = people
    rid = await dm(client, ann, bob)
    for key in (f"room:{rid}", "room:nonsense", f"room:{uuid.uuid4()}", f"mail:{uuid.uuid4()}/x", "mail:", "what"):
        r = await client.post("/api/today/waiting/no-reply", headers=H(carol), json={"key": key})
        assert r.status_code == 404, key


async def test_a_group_only_when_it_is_about_you(client, people, db):  # noqa: F811
    ann, bob, carol, *_ = people
    _sid, rid = await make_space(client, ann, bob, carol)
    m = await say(client, bob, rid, "Who has the ladder?")
    await ago(db, m["id"], hours=3)
    assert await who(db, ann) == []
    m = await say(client, bob, rid, f"@{ann.username} do you have it?")
    await ago(db, m["id"], hours=2)
    (w,) = await waiting.people(db, ann)
    assert w["name"] == bob.username and w["where"] == "Family"
    assert await who(db, carol) == []
    # Something everybody was called for isn't about you.
    mine = await say(client, ann, rid, "In the shed")
    assert await who(db, ann) == []
    m = await say(client, carol, rid, "@everyone dinner?")
    await ago(db, m["id"], hours=2)
    assert await who(db, ann) == []
    m = await say(client, carol, rid, "Which shed?", reply_to_id=mine["id"])
    await ago(db, m["id"], hours=2)
    assert await who(db, ann) == [carol.username]


async def test_somebody_at_another_app(client, bridge, chat, people, db):  # noqa: F811
    ann = people[0]
    room, rid, sam = chat
    old = int((datetime.now(UTC) - timedelta(hours=3)).timestamp() * 1000)
    await bridge.says(room, sam, "Can I borrow your drill?", ts=old)
    (w,) = (await board(client, ann))["people"]
    assert (w["name"], w["app"], w["app_name"]) == ("Sam Whitlock", APP, "Messenger") and w["avatar_url"]
    assert "drill" not in json.dumps(w)
    for u in people[1:]:
        assert await board(client, u) is None
    await client.put("/api/rooms/apps/modes", headers=H(ann), json={"modes": {APP: "quiet"}})
    assert await who(db, ann) == []
    await client.put("/api/rooms/apps/modes", headers=H(ann), json={"modes": {APP: "show"}})
    assert await who(db, ann) == ["Sam Whitlock"]
    # Answered in the other app.
    await bridge.says(room, me(ann), "Of course", ts=old + 60_000)
    assert await who(db, ann) == []


async def test_an_answer_that_did_not_arrive_is_none(client, bridge, chat, people, db):  # noqa: F811
    ann = people[0]
    room, rid, sam = chat
    await bridge.says(room, sam, "Are you coming?", ts=int((datetime.now(UTC) - timedelta(hours=3)).timestamp() * 1000))
    m = await say(client, ann, rid, "Yes, at six")
    assert await who(db, ann) == []
    await db.execute(text("UPDATE bridge_outbox SET state = 'failed' WHERE message_id = :i"), {"i": m["id"]})
    await db.commit()
    assert await who(db, ann) == ["Sam Whitlock"]


async def test_one_person_in_two_apps_is_one_line(client, bridge, chat, people, db):  # noqa: F811
    ann, bob, *_ = people
    room, rid, sam = chat
    own = await dm(client, ann, bob)
    m = await say(client, bob, own, "Did you see my message?")
    await ago(db, m["id"], hours=2)
    await bridge.says(room, sam, "Hello there, are you in?", ts=int((datetime.now(UTC) - timedelta(hours=3)).timestamp() * 1000))
    assert set(await who(db, ann)) == {bob.username, "Sam Whitlock"}
    await client.post("/api/rooms/apps/joins", headers=H(ann), json={"room_ids": [own, rid]})
    (w,) = await waiting.people(db, ann)
    assert w["name"] == bob.username and w["app"] == "rooms"
    # An answer in either is an answer to the person.
    r = await client.post("/api/today/waiting/no-reply", headers=H(ann), json={"key": w["key"]})
    assert r.status_code == 200 and await who(db, ann) == []
    await client.post("/api/today/waiting/undo", headers=H(ann), json={"key": w["key"]})
    assert len(await who(db, ann)) == 1
    await say(client, ann, rid, "Yes, in the garden")
    assert await who(db, ann) == []


async def test_mail_and_chats_are_one_list_the_longest_first(client, people, db):  # noqa: F811
    from tests.test_today_day import mail

    ann, bob, *_ = people
    account = await mk_account(db, ann, email="ann@example.com")
    ann.settings = {**(ann.settings or {}), "mail_triage": {"provider_id": str(uuid.uuid4()), "model_id": "small"}}
    m = await mail(db, account, addr="lee@example.com", name="Dr Lee", when=datetime.now(UTC) - timedelta(days=2))
    await db.execute(text("UPDATE mail_messages SET needs_reply = true, waiting = true WHERE id = :i"), {"i": m.id})
    await db.commit()
    rid = await dm(client, ann, bob)
    s = await say(client, bob, rid, "Hello?")
    await ago(db, s["id"], days=3)
    got = await board(client, ann)
    assert [(p["name"], p["app"]) for p in got["people"]] == [(bob.username, "rooms"), ("Dr Lee", "mail")] and got["total"] == 2
    key = got["people"][1]["key"]
    was = (await client.post("/api/today/waiting/no-reply", headers=H(ann), json={"key": key})).json()["was"]
    assert [p["app"] for p in (await board(client, ann))["people"]] == ["rooms"]
    await client.post("/api/today/waiting/undo", headers=H(ann), json={"key": key, "was": was})
    assert (await board(client, ann))["total"] == 2


async def test_the_brief_names_one_after_a_day_and_no_model_hears_it(client, people, db):  # noqa: F811
    from app.today import brief as B
    from app.today import core, hub

    ann, bob, carol, *_ = people
    m = await say(client, bob, await dm(client, ann, bob), "Hello?")
    n = await say(client, carol, await dm(client, ann, carol), "Hi, are you there?")
    await ago(db, m["id"], hours=3)

    async def got():  # noqa: ANN202
        out = await core.build(db, ann)
        await hub.extend(db, ann, out)
        said = await day.for_today(db, ann, out, button=False)
        return (said or {}).get("text") or "", out

    assert bob.username not in (await got())[0]
    await ago(db, m["id"], days=2)
    await ago(db, n["id"], days=4)
    words, out = await got()
    assert f"{carol.username} has been waiting for a reply since".casefold() in words.casefold() and bob.username not in words.casefold()
    chosen = B.choose(B.facts(out["raw"]))
    assert [f.local for f in chosen if f.kind == "waiting"] == [True]
    told = day.for_model(chosen, {"mail": True})
    assert carol.username not in " ".join(f.text for f in told)
    # Read aloud, it would be kept in a conversation.
    spoken = await briefing.build(db, ann)
    assert carol.username not in spoken["script"] and bob.username not in spoken["script"]


async def test_the_tile_keeps_the_place_somebody_gave_it(client, people, db):  # noqa: F811
    a = await mk_user(db, f"grid{uuid.uuid4().hex[:6]}")
    r = await client.patch("/api/auth/me/preferences", headers=H(a), json={"today_grid": {"wide": {"waiting": [0, 2, 3, 3]}}, "today_hidden": ["waiting"]})
    assert r.status_code == 200, r.text
    assert r.json()["settings"]["today_grid"]["wide"]["waiting"] == [0, 2, 3, 3]
    assert r.json()["settings"]["today_hidden"] == ["waiting"]
