""""Log my usual breakfast" in a chat, in the Ask panel and by voice: done by
rule, at once, without a model; undone by "undo that"."""
from __future__ import annotations

import json
import uuid

import pytest
from sqlalchemy import select

from app.items import service
from tests.talk_fakes import Model as TalkModel
from tests.test_ask_panel import Model, ask  # noqa: F401
from tests.test_chat_reliability import _clean_sessions  # noqa: F401
from tests.test_notes_core import H, client, live, pushes  # noqa: F401
from tests.test_talk_instant import PHONE
from tests.test_talk_lock import phone_user  # noqa: F401
from tests.test_talk_turns import finish, open_talk, sidecars, talk_app, use_model  # noqa: F401

MEALS = [
    {"id": "m_b", "name": "Usual breakfast", "slot": "breakfast", "items": [{"name": "Eggs", "n": {"kcal": 150}}, {"name": "Toast", "n": {"kcal": 90}}]},
    {"id": "m_c", "name": "Chicken bowl", "slot": "lunch", "items": [{"name": "Chicken and rice", "n": {"kcal": 500}}]},
    {"id": "m_g", "name": "Green smoothie", "items": [{"name": "Spinach and banana", "n": {"kcal": 210}}]},
    {"id": "m_p", "name": "Protein smoothie", "items": [{"name": "Whey and milk", "n": {"kcal": 300}}]},
]


async def macros(db, user) -> uuid.UUID:
    row, _ = await service.open_app(db, user, "meals")
    row, doc, _ = await service.load(db, user, row.id, need="edit", lock=True)
    data = json.loads(json.dumps(doc.data))
    data["meals"] = MEALS
    await service.save_data(db, user, row, doc, data, base_revision=None)
    await db.commit()
    return row.id


async def eaten(db, user, fid) -> list[tuple[str, float]]:
    from app.database import SessionLocal

    async with SessionLocal() as fresh:
        _, doc, _ = await service.load(fresh, user, fid)
    return [(e["name"], e["n"]["kcal"]) for d in doc.data["days"].values() for e in d.get("entries", [])]


async def test_in_a_chat_it_is_logged_at_once_and_taken_back(db, user, ask):  # noqa: F811
    fid = await macros(db, user)
    model, reply, sse = await ask(user, "Log my usual breakfast please", model=Model({"text": "From the model."}))
    assert model.seen == []
    assert reply.content == "Logged Usual breakfast to Breakfast today: 240 calories."
    [call] = reply.tool_calls
    assert call["name"] == "use_item" and call["ok"] and call["meta"]["undo"]["kind"] == "item" and call["meta"]["kind"] == "meals"
    assert '"done": true' in sse and '"tool_finished"' in sse
    assert await eaten(db, user, fid) == [("Eggs", 150), ("Toast", 90)]

    conv = str(reply.conversation_id)
    model, reply, _ = await ask(user, "half a chicken bowl", conv=conv)
    assert model.seen == [] and reply.content == "Logged Chicken bowl (half) to Lunch today: 250 calories."
    model, reply, _ = await ask(user, "undo that", conv=conv)
    assert model.seen == [] and reply.content == "Taken back: Chicken bowl (half) to Lunch today: 250 calories."
    assert await eaten(db, user, fid) == [("Eggs", 150), ("Toast", 90)]  # only its own change
    model, reply, _ = await ask(user, "undo that", conv=conv)
    assert model.seen  # nothing of its own just before: not breakfast by surprise


async def test_two_that_could_be_meant_are_asked_about(db, user, ask):  # noqa: F811
    fid = await macros(db, user)
    model, reply, _ = await ask(user, "log my smoothie")
    assert model.seen == [] and reply.content == "Which one: Green smoothie or Protein smoothie?" and await eaten(db, user, fid) == []
    model, reply, _ = await ask(user, "the protein one", conv=str(reply.conversation_id))
    assert model.seen == [] and "Logged Protein smoothie" in reply.content and await eaten(db, user, fid) == [("Whey and milk", 300)]


async def test_with_macros_open_the_name_is_enough(db, user, ask):  # noqa: F811
    fid = await macros(db, user)
    model, reply, _ = await ask(user, "half a chicken bowl", {"app": "macros", "kind": "item", "id": str(fid)})
    assert model.seen == [] and "Chicken bowl (half)" in reply.content


@pytest.mark.parametrize("words", ["What's in my usual breakfast?", "Log my usual curry", "Is a chicken bowl healthy?", "undo that", "Don't log my usual breakfast"])
async def test_anything_else_is_the_models(db, user, ask, words):  # noqa: F811
    fid = await macros(db, user)
    model, _, _ = await ask(user, words)
    assert model.seen and await eaten(db, user, fid) == []


async def test_nobody_without_macros_gets_it(db, user, ask):  # noqa: F811
    model, _, _ = await ask(user, "Log my usual breakfast")
    assert model.seen
    assert await service.primary_file(db, user, "meals") is None


async def test_a_file_that_isnt_macros_is_left_alone(db, user, ask):  # noqa: F811
    fid = await macros(db, user)
    tasks, _ = await service.open_app(db, user, "tasks")
    await db.commit()
    model, _, _ = await ask(user, "half a chicken bowl", {"app": "tasks", "kind": "item", "id": str(tasks.id)})
    assert model.seen == [] and await eaten(db, user, fid) == [("Chicken and rice", 250)]  # into Macros, whatever is open
    _, doc, _ = await service.load(db, user, tasks.id)
    assert "days" not in doc.data


async def test_by_voice(db, user, conversation, sidecars, talk_app, monkeypatch):  # noqa: F811
    fid = await macros(db, user)
    model = use_model(monkeypatch, TalkModel(["Unused."]))
    c = await open_talk(talk_app, user, conversation, **PHONE)
    mic = await sidecars.live()
    await mic.say(1, "Log my usual breakfast.")
    await c.expect("state", state="listening", timeout=15)
    assert "Logged Usual breakfast to Breakfast today: 240 calories." in " ".join(sidecars.spoken)
    await mic.say(2, "Log my smoothie.")
    await c.expect("state", state="listening", timeout=15)
    await mic.say(3, "The green one.")
    await c.expect("state", state="listening", timeout=15)
    assert ("Spinach and banana", 210) in await eaten(db, user, fid)
    await mic.say(4, "Undo that.")
    await c.expect("state", state="listening", timeout=15)
    assert "Taken back" in " ".join(sidecars.spoken) and await eaten(db, user, fid) == [("Eggs", 150), ("Toast", 90)]
    assert model.calls == []
    await finish(c)


async def test_a_locked_phone_asks_first(db, phone_user, sidecars, talk_app, monkeypatch):  # noqa: F811
    from app.talk import lock

    fid = await macros(db, phone_user)
    model = use_model(monkeypatch, TalkModel(["Unused."]))
    c = await open_talk(talk_app, phone_user, **PHONE, locked=True)
    mic = await sidecars.live()
    await mic.say(1, "Log my usual breakfast.")
    await c.expect("unlock", timeout=15)
    assert await eaten(db, phone_user, fid) == [] and lock.UNLOCK in " ".join(sidecars.spoken) and model.calls == []
    await finish(c)
