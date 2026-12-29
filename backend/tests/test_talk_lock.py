"""Talk on a locked phone (``app/talk/lock.py``), through Talk's socket.

What's checked: only what's listed as open runs, whatever the model calls, and
a tool added later is closed until someone lists it; what they asked is
answered by itself after an unlock; locking halfway through counts, also for a
yes to a question asked before; a locked turn gets no memory, no instructions
and nothing from before the lock; commands and the briefing wait too; timers
and the shopping list don't.
"""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select

from app.talk import lock, tools as voice_tools

from .talk_fakes import Model
from .test_talk_turns import finish, open_talk, sidecars, talk_app, use_model  # noqa: F401

PHONE = {"device": "android", "caps": ["timer", "alarm", "dial", "message", "open_app"], "tz": "Australia/Brisbane"}
ON_TODAY = {"tool": "my_day", "args": {}}


@pytest.fixture
async def phone_user(db, user, provider):
    user.settings = {
        "default_provider_id": str(provider.id),
        "default_model_id": "test-model",
        "custom_system_prompt": "Their dog is called PRIVATE-DOG.",
    }
    await db.commit()
    return user


@pytest.fixture
async def sam(db):
    from app.auth.models import User

    row = User(email=f"sam-{uuid.uuid4().hex[:6]}@example.com", username=f"sam{uuid.uuid4().hex[:5]}", password_hash="x", role="user", settings={"display_name": "Sam"})
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return row


async def sent_messages(db) -> int:
    from app.rooms.models import RoomMessage

    db.expire_all()
    return len((await db.execute(select(RoomMessage))).scalars().all())


def text_of(model: Model, call: int = -1) -> str:
    return model.system(call) + " " + str(model.calls[call])


async def quiet(c) -> None:
    await c.expect("state", state="listening", timeout=15)


async def lock_it(c, on: bool) -> None:
    await c.send({"type": "lock", "locked": on})


def test_everything_not_listed_is_closed():
    every = voice_tools.voice_tool_names(["timer", "alarm", "dial", "message", "open_app", "navigate"], trip=False)
    closed = {n for n in every if not lock.allows(n, {})}
    assert {"my_day", "calendar_events", "my_tasks", "tell_person", "post_to_room", "mail_read", "recall", "find_person", "read_note", "maps_search", "home_devices", "dial", "send_to_phone"} <= closed
    assert not lock.allows("a_tool_added_next_year") and not lock.allows(None)
    assert lock.allows("set_timer") and lock.allows("set_alarm") and lock.allows("home_control")
    assert lock.allows("add_to_note", {"note": "shopping list"}) and not lock.allows("add_to_note", {"note": "Gift ideas"})


@pytest.mark.parametrize(
    "words, call",
    [
        ("How's my day looking?", ON_TODAY),
        ("Tell sam hi", {"tool": "tell_person", "args": {"who": "sam", "message": "hi"}}),
        ("What's on my calendar this week?", {"tool": "calendar_events", "args": {}}),
        ("What do you remember about my dog?", {"tool": "recall", "args": {"query": "dog"}}),
        ("Find my note about the wifi", {"tool": "find_notes", "args": {"query": "wifi"}}),
        ("Add a bike to my note Gift ideas", {"tool": "add_to_note", "args": {"note": "Gift ideas", "items": ["bike"]}}),
        ("Who am I married to?", "Unlock your phone for that."),
    ],
    ids=["my_day", "tell_person", "calendar", "recall", "find_notes", "add_to_note", "said by itself"],
)
async def test_private_things_ask_for_an_unlock(db, phone_user, sam, sidecars, talk_app, monkeypatch, words, call):
    model = use_model(monkeypatch, Model([call, "Leaked."]))
    c = await open_talk(talk_app, phone_user, **PHONE, locked=True)
    await c.send({"type": "text", "words": words})
    waits = await c.expect("unlock", timeout=10)
    assert waits["wait_s"] == 60
    await quiet(c)
    assert lock.UNLOCK in sidecars.spoken and "Leaked." not in sidecars.spoken
    assert not [e for e in c.events if e["type"] in ("ask", "card", "action")]
    assert await sent_messages(db) == 0 and len(model.calls) == 1
    await finish(c)


async def test_money_waits_for_an_unlock(db, phone_user, sidecars, talk_app, monkeypatch):
    """What's free to spend is worked out without a model, and just as private."""
    from datetime import date, timedelta

    from app.items import service

    await service.install(db, phone_user, "budget")
    await service.create_item(db, phone_user, "budget", data={
        "pays": [{"id": "p", "name": "Pay", "amount_cents": 200_000, "frequency": "fortnightly", "next": (date.today() + timedelta(days=9)).isoformat()}]})
    await db.commit()
    model = use_model(monkeypatch, Model(["Leaked."]))
    c = await open_talk(talk_app, phone_user, **PHONE, locked=True)
    await c.send({"type": "text", "words": "How much can I spend?"})
    await c.expect("unlock", timeout=10)
    await quiet(c)
    assert lock.UNLOCK in sidecars.spoken and "free to spend" not in str(sidecars.spoken) and not model.calls
    await lock_it(c, False)
    await c.drain(1.0)
    assert "free to spend until payday" in str(sidecars.spoken) and not model.calls
    await finish(c)


async def test_unlocking_answers_what_was_asked(db, phone_user, sidecars, talk_app, monkeypatch):
    model = use_model(monkeypatch, Model([ON_TODAY, ON_TODAY, "Nothing on today."]))
    c = await open_talk(talk_app, phone_user, **PHONE, locked=True)
    await c.send({"type": "text", "words": "What have I got on, anything big?"})
    await c.expect("unlock", timeout=10)
    await quiet(c)
    await lock_it(c, False)
    heard = await c.expect("heard", timeout=10)
    assert heard["text"] == "What have I got on, anything big?"
    await c.expect("reply", done=True, text="Nothing on today.")
    assert lock.UNLOCK not in str(model.calls[-1])  # the refusal was taken back
    await finish(c)


async def test_an_unlock_for_something_else_answers_nothing(db, phone_user, sidecars, talk_app, monkeypatch):
    model = use_model(monkeypatch, Model([ON_TODAY, "Paris."]))
    c = await open_talk(talk_app, phone_user, **PHONE, locked=True)
    await c.send({"type": "text", "words": "What have I got on, anything big?"})
    await c.expect("unlock", timeout=10)
    await quiet(c)
    await c.send({"type": "text", "words": "Never mind, capital of France?"})
    await c.expect("reply", done=True, text="Paris.")
    await quiet(c)
    await lock_it(c, False)
    await c.drain(0.6)
    assert len(model.calls) == 2
    await finish(c)


async def test_locking_halfway_counts_and_forgets(db, phone_user, sidecars, talk_app, monkeypatch):
    from app.memory.models import UserMemory

    db.add(UserMemory(user_id=phone_user.id, content="The safe is PRIVATE-SAFE."))
    await db.commit()
    model = use_model(monkeypatch, Model(["You see the PRIVATE-DENTIST at nine.", "I can't say.", "Yes."]))
    c = await open_talk(talk_app, phone_user, **PHONE)
    await c.send({"type": "text", "words": "Tell me about the safe."})
    await c.expect("reply", done=True)
    await quiet(c)
    assert "PRIVATE-DOG" in text_of(model) and "PRIVATE-SAFE" in text_of(model)
    await lock_it(c, True)
    await c.send({"type": "text", "words": "What did you just say?"})
    await c.expect("reply", done=True)
    await quiet(c)
    locked = text_of(model)
    assert "phone is locked" in locked and "What did you just say?" in locked
    for secret in ("PRIVATE-DOG", "PRIVATE-SAFE", "PRIVATE-DENTIST", "Tell me about the safe"):
        assert secret not in locked, secret
    # Unlocked again, it's the same conversation.
    await lock_it(c, False)
    await c.send({"type": "text", "words": "And now?"})
    await c.expect("reply", done=True)
    assert "PRIVATE-DENTIST" in text_of(model)
    await finish(c)


@pytest.mark.parametrize("by", ["voice", "button"])
async def test_a_yes_after_it_locked_sends_nothing(db, phone_user, sam, sidecars, talk_app, monkeypatch, by):
    tell = {"tool": "tell_person", "args": {"who": "sam", "message": "running late"}}
    use_model(monkeypatch, Model([tell, tell, "Unused."]))
    c = await open_talk(talk_app, phone_user, **PHONE)
    await c.send({"type": "text", "words": "Tell sam running late"})
    first = await c.expect("ask", timeout=10)
    await quiet(c)
    await lock_it(c, True)
    await c.send({"type": "confirm", "answer": "yes"} if by == "button" else {"type": "text", "words": "yes"})
    done = await c.expect("ask_done", timeout=10)
    assert done["outcome"] == "declined"
    await c.expect("unlock", timeout=10)
    await quiet(c)
    assert await sent_messages(db) == 0
    # Unlocked, it asks again, and that yes sends it once.
    await lock_it(c, False)
    again = await c.expect("ask", timeout=10)
    assert again["approval_id"] != first["approval_id"] and again["card"]["text"] == "running late"
    await quiet(c)
    await c.send({"type": "confirm", "answer": "yes"})
    assert (await c.expect("ask_done", timeout=10))["outcome"] == "approved"
    assert await sent_messages(db) == 1
    await finish(c)


async def test_timers_and_alarms_work_locked(db, phone_user, sidecars, talk_app, monkeypatch):
    use_model(monkeypatch, Model([{"tool": "set_timer", "args": {"seconds": 600}}, {"tool": "set_alarm", "args": {"hour": 6, "minute": 30}}, "Unused."]))
    c = await open_talk(talk_app, phone_user, **PHONE, locked=True)
    await c.send({"type": "text", "words": "Time ten minutes for the pasta and tell me."})
    assert (await c.expect("action", timeout=10))["action"]["type"] == "set_timer"
    await quiet(c)
    await c.send({"type": "text", "words": "And an alarm for half six."})
    await c.expect("ask", timeout=10)
    await quiet(c)
    await c.send({"type": "confirm", "answer": "yes"})
    assert (await c.expect("action", timeout=10))["action"]["type"] == "set_alarm"
    assert not [e for e in c.events if e["type"] == "unlock"]
    await finish(c)


async def test_the_briefing_and_your_own_commands_wait(db, phone_user, sidecars, talk_app, monkeypatch):
    from app.talk import fastpath

    ran = []

    async def match(user, words):
        return fastpath.Hit(uuid.uuid4(), "Email the boss", "automation", suggestion="maybe" in words, ask_first="maybe" in words) if "boss" in words else None

    async def run(*a, **k):
        ran.append(a)
        return fastpath.Ran(True, "Sent.")

    monkeypatch.setattr(fastpath, "match", match)
    monkeypatch.setattr(fastpath, "run", run)
    use_model(monkeypatch, Model(["I'm not sure."]))
    c = await open_talk(talk_app, phone_user, **PHONE, locked=True)
    for words in ("Read me my day", "email the boss"):
        await c.send({"type": "text", "words": words})
        await c.expect("unlock", timeout=10)
        await quiet(c)
    # A near miss doesn't say what their command is called.
    await c.send({"type": "text", "words": "maybe boss"})
    await c.expect("reply", done=True, text="I'm not sure.")
    await quiet(c)
    assert ran == [] and "Email the boss" not in " ".join(sidecars.spoken)
    await finish(c)


async def test_tools_are_told_the_phone_is_locked(db, phone_user, sidecars, talk_app, monkeypatch):
    """What a tool guards itself with (a door never opens on a locked phone)."""
    from app.chat.tools.registry import get_tool

    seen = []
    timer = type(get_tool("set_timer"))
    real = timer.run

    async def run(self, ctx, args):
        seen.append(bool(ctx.turn["talk"]["locked"]))
        return await real(self, ctx, args)

    monkeypatch.setattr(timer, "run", run)
    use_model(monkeypatch, Model([{"tool": "set_timer", "args": {"seconds": 60}}]))
    c = await open_talk(talk_app, phone_user, **PHONE, locked=True)
    await c.send({"type": "text", "words": "Count down a minute for me and say when."})
    await c.expect("action", timeout=10)
    await quiet(c)
    await lock_it(c, False)
    await c.send({"type": "text", "words": "And another minute."})
    await c.expect("action", timeout=10)
    assert seen == [True, False]
    await finish(c)


async def test_the_cars_screen_isnt_a_locked_phone(db, phone_user, sidecars, talk_app, monkeypatch):
    model = use_model(monkeypatch, Model([ON_TODAY, "Nothing on."]))
    c = await open_talk(talk_app, phone_user, device="car", caps=["timer"], tz="Australia/Brisbane")
    await lock_it(c, True)
    await c.send({"type": "text", "words": "What's my afternoon like?"})
    await c.expect("reply", done=True, text="Nothing on.")
    assert "phone is locked" not in model.system()
    await finish(c)
