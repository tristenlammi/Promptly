"""The one Ask panel on the server: which chat it is, what the model is told
about the page, what it may do there, and taking changes back."""
from __future__ import annotations

import json
import uuid


import pytest
from sqlalchemy import select

from tests.test_chat_reliability import _clean_sessions  # noqa: F401
from tests.test_items_framework import _kind, _new, _other  # noqa: F401
from tests.test_notes_access import world  # noqa: F401
from tests.test_notes_core import H, client, get, live, pushes  # noqa: F401


class Model:
    """Plays the next hop each call; ``seen`` is what it was sent."""

    def __init__(self, *hops):
        self.hops, self.seen = list(hops), []

    async def stream(self, **kw):
        from app.models_config.provider import FinishEvent, TextDelta, ToolCallDelta, UsageEvent

        self.seen.append(kw)
        hop = self.hops.pop(0) if self.hops else {"text": "Done."}
        if hop.get("text"):
            yield TextDelta(text=hop["text"])
        for i, (name, args) in enumerate(hop.get("tools", [])):
            yield ToolCallDelta(index=i, id=f"c{len(self.seen)}{i}", name=name, arguments=json.dumps(args))
        yield UsageEvent(prompt_tokens=hop.get("size", 50), completion_tokens=3, cost_usd=0.0)
        yield FinishEvent(reason="tool_calls" if hop.get("tools") else "stop")


def _told(kw) -> str:
    return kw.get("system") or ""


def _names(kw) -> set[str]:
    return {t["function"]["name"] for t in kw.get("tools") or []}


@pytest.fixture
def ask(client, db, provider, monkeypatch):  # noqa: F811
    """Ask through the real endpoint, then write the reply here and now."""
    from app.chat import router as chat_router
    from app.chat.models import Message
    from tests.test_chat_streaming import _FakeRequest

    started: list = []

    async def _hold(stream_id, *_a, **_k):
        started.append(stream_id)

    monkeypatch.setattr(chat_router, "_start_generation", _hold)

    async def go(user, words, page=None, model=None, conv=None, files=()):
        model = model or Model()
        monkeypatch.setattr(chat_router.model_router, "stream_chat_events", model.stream, raising=True)
        if conv is None:
            conv = (await client.post("/api/chat/ask", headers=H(user))).json()["id"]
        r = await client.post(
            f"/api/chat/conversations/{conv}/messages", headers=H(user),
            json={
                "content": words, "tools_enabled": True, "provider_id": str(provider.id), "model_id": "test-model", "looking_at": page,
                "attachment_ids": [str(f) for f in files],
            },
        )
        assert r.status_code == 202, r.text
        sse = "".join([c async for c in chat_router._stream_generator(started[-1], user, _FakeRequest())])
        reply = (
            await db.execute(
                select(Message).where(Message.conversation_id == uuid.UUID(conv), Message.role == "assistant").order_by(Message.created_at.desc()).limit(1)
            )
        ).scalar_one()
        await db.refresh(reply)
        return model, reply, sse

    return go


# ------------------------------------------------------------ which chat


async def test_one_conversation_that_stays_out_of_the_chats(client, db, user, ask):  # noqa: F811
    first = (await client.post("/api/chat/ask", headers=H(user))).json()["id"]
    assert (await client.post("/api/chat/ask", headers=H(user))).json()["id"] == first  # another window
    assert (await client.get("/api/chat/ask", headers=H(user))).json()["id"] == first
    await ask(user, "What's the capital of Peru?")
    listed = (await client.get("/api/chat/conversations", headers=H(user))).json()
    assert first not in {c["id"] for c in listed}

    # Start fresh: the next question starts a new one, the old one is kept.
    assert (await client.post("/api/chat/ask/fresh", headers=H(user))).status_code == 204
    assert (await client.get("/api/chat/ask", headers=H(user))).json()["id"] is None
    second = (await client.post("/api/chat/ask", headers=H(user))).json()["id"]
    assert second != first
    earlier = (await client.get("/api/chat/ask/earlier", headers=H(user))).json()
    assert [e["id"] for e in earlier] == [first]
    # Go on with the earlier one; the new one had nothing in it.
    assert (await client.post(f"/api/chat/ask/{first}/carry-on", headers=H(user))).json()["id"] == first
    assert (await client.get("/api/chat/ask", headers=H(user))).json()["id"] == first
    assert (await client.get("/api/chat/ask/earlier", headers=H(user))).json() == []

    # Open in Chats: an ordinary chat from here on.
    r = await client.post(f"/api/chat/ask/{first}/to-chats", headers=H(user))
    assert r.status_code == 200 and r.json()["ask_state"] is None
    listed = (await client.get("/api/chat/conversations", headers=H(user))).json()
    assert first in {c["id"] for c in listed}


async def test_nobody_elses(client, db, user):  # noqa: F811
    mine = (await client.post("/api/chat/ask", headers=H(user))).json()["id"]
    other = await _other(db, role="admin")
    for path in ("carry-on", "to-chats"):
        assert (await client.post(f"/api/chat/ask/{mine}/{path}", headers=H(other))).status_code == 404
    assert (await client.get("/api/chat/ask", headers=H(other))).json()["id"] is None


# ------------------------------------------------------------ the page


async def test_the_model_is_told_whats_open_and_nothing_once_its_shut(client, db, world, provider, ask):  # noqa: F811
    from app.chat.models import Message

    ann, note = world["ann"], world["note"]["id"]
    page = {"app": "notes", "kind": "note", "id": note}
    model, reply, _ = await ask(ann, "what's left here?", page)
    told = _told(model.seen[0])
    assert "Ask panel" in told and "Shopping list" in told and "Oat milk" in told
    assert "add_to_note" in _names(model.seen[0])
    assert reply.read_outside_content is False
    kept = (await db.execute(select(Message.looking_at).where(Message.id == reply.parent_id))).scalar_one()
    assert kept == page

    # On to the calendar: the page is another, the note only a reference.
    model, _, _ = await ask(ann, "am I free tomorrow?", {"app": "calendar"})
    told = _told(model.seen[0])
    assert "their calendar" in told and note in told and "Oat milk" not in told

    # Taken off with a tap, or a page nobody describes: it can't see it.
    model, _, _ = await ask(ann, "hello", None)
    assert "can't see the page" in _told(model.seen[0])


async def test_a_note_taken_away_while_its_page_is_open(client, db, world, ask):  # noqa: F811
    bob, ann, note = world["bob"], world["ann"], world["note"]["id"]
    page = {"app": "notes", "kind": "note", "id": note}
    model, _, _ = await ask(bob, "what is this?", page)
    assert note in _told(model.seen[0]) and "Oat" not in _told(model.seen[0])
    assert (await client.delete(f"/api/notes/{note}/members/{bob.id}", headers=H(ann))).status_code == 200
    model, _, _ = await ask(bob, "and now?", page)
    told = _told(model.seen[0])
    assert "can't be opened any more" in told and "Shopping list" not in told


@pytest.mark.parametrize("app", ["rooms", "porch", "passwords"])
async def test_nothing_from_rooms_the_porch_or_passwords(client, db, user, ask, app):  # noqa: F811
    from app.chat.models import Message

    # Even a page that would send more than it may.
    conv = (await client.post("/api/chat/ask", headers=H(user))).json()["id"]
    r = await client.post(
        f"/api/chat/conversations/{conv}/messages", headers=H(user),
        json={"content": "hi", "looking_at": {"app": app, "kind": "room", "id": "1", "name": "Family"}},
    )
    assert r.status_code == 422
    model, reply, _ = await ask(user, "how do I boil an egg?", {"app": app, "kind": "room", "id": "the-family-room"})
    told = _told(model.seen[0])
    assert "the-family-room" not in told and "can't see the page" in told
    assert (await db.execute(select(Message.looking_at).where(Message.id == reply.parent_id))).scalar_one() is None


async def test_only_the_ask_conversation_looks(client, db, user, conversation, ask):  # noqa: F811
    model, reply, _ = await ask(user, "hello", {"app": "calendar"}, conv=str(conversation.id))
    assert "Ask panel" not in _told(model.seen[0]) and "their calendar" not in _told(model.seen[0])


async def test_a_journal_stays_out_of_memory_and_other_chats(client, db, user, ask):  # noqa: F811
    from app.chat.models import Conversation

    assert (await client.post("/api/items/store/journal", headers=H(user))).status_code == 200
    fid = (await client.post("/api/items", headers=H(user), json={"kind": "journal"})).json()["file_id"]
    _, reply, _ = await ask(user, "how was my month?", {"app": "journal", "kind": "item", "id": fid})
    conv = await db.get(Conversation, reply.conversation_id)
    await db.refresh(conv)
    assert conv.memory_private_until >= reply.created_at


# ------------------------------------------------------------ doing things


async def test_changes_an_open_app_and_takes_it_all_back(client, db, user, ask, _kind):  # noqa: F811
    item = await _new(client, user)
    fid = item["file_id"]
    model = Model(
        {"tools": [("use_item", {"file_id": fid, "action": "add_entry", "args": {"text": "bread"}}), ("use_item", {"file_id": fid, "action": "add_entry", "args": {"text": "jam"}})]},
        {"tools": [("change_item", {"file_id": fid, "ops": [{"op": "replace", "path": "/goal", "value": "Breakfast"}], "why": "Set the goal"})]},
        {"text": "Added bread and jam."},
    )
    model, reply, _ = await ask(user, "plan breakfast", {"app": "testtodo", "kind": "item", "id": fid}, model)
    assert "change_item" in _names(model.seen[0])

    async def data():
        return (await client.get(f"/api/items/{fid}", headers=H(user))).json()["data"]

    now = await data()
    assert [e["text"] for e in now["entries"]] == ["bread", "jam"] and now["goal"] == "Breakfast"
    assert all(c["meta"]["undo"] for c in reply.tool_calls)
    r = await client.post(f"/api/chat/messages/{reply.id}/undo", headers=H(user))
    assert r.status_code == 200, r.text
    assert all(c["meta"]["undone"] for c in r.json()["tool_calls"])
    now = await data()
    assert now["entries"] == [] and now["goal"] == ""
    # Twice does nothing more, and it's only theirs.
    assert (await client.post(f"/api/chat/messages/{reply.id}/undo", headers=H(user))).status_code == 200
    assert (await client.post(f"/api/chat/messages/{reply.id}/undo", headers=H(await _other(db, role="admin")))).status_code == 404


async def test_change_item_is_only_for_the_open_app(client, db, user, ask, _kind):  # noqa: F811
    item = await _new(client, user)
    fid = item["file_id"]
    change = {"tools": [("change_item", {"file_id": fid, "ops": [{"op": "replace", "path": "/goal", "value": "x"}], "why": "y"})]}
    model, reply, _ = await ask(user, "change it", {"app": "calendar"}, Model(change))
    assert "change_item" not in _names(model.seen[0])
    assert (await client.get(f"/api/items/{fid}", headers=H(user))).json()["data"]["goal"] == ""


async def test_undo_of_notes_ticks_and_events(client, db, world, ask):  # noqa: F811
    ann, note = world["ann"], world["note"]["id"]
    model = Model(
        {
            "tools": [
                ("tick_note_items", {"note": note, "items": ["Oat milk"]}),
                ("add_to_note", {"note": note, "items": ["Tea"]}),
                ("create_note", {"title": "Packing", "items": ["Socks"]}),
                ("calendar_add_event", {"title": "Dentist", "start": "2030-05-01T09:00"}),
            ]
        }
    )
    _, reply, _ = await ask(ann, "do these", {"app": "notes", "kind": "note", "id": note}, model)
    assert [c["ok"] for c in reply.tool_calls] == [True] * 4, reply.tool_calls
    r = await client.post(f"/api/chat/messages/{reply.id}/undo", headers=H(ann))
    assert r.status_code == 200, r.text
    got = await get(client, ann, note)
    assert {i["text"]: i["checked"] for i in got["items"]} == {"Oat milk": False, "Eggs": False, "Bread": False}
    made = next(c["meta"]["note"] for c in reply.tool_calls if c["name"] == "create_note")
    from app.notes.models import Note

    gone = await db.get(Note, uuid.UUID(made))
    await db.refresh(gone)
    assert gone.trashed_at is not None
    ev = next(c["meta"]["event"] for c in reply.tool_calls if c["name"] == "calendar_add_event")
    from app.calendars.models import CalEvent

    assert await db.scalar(select(CalEvent.id).where(CalEvent.id == uuid.UUID(ev))) is None


async def test_a_held_change_keeps_its_undo(client, db, user, ask, _kind, monkeypatch):  # noqa: F811
    """Something was read from outside: the change waits for a yes, and can
    be answered later, from another page."""
    from app.chat.tools.base import TurnState
    from app.chat import router as chat_router

    item = await _new(client, user)
    fid = item["file_id"]
    real = TurnState
    monkeypatch.setattr(chat_router, "TurnState", lambda **kw: real(**{**kw, "untrusted": True}))
    model = Model({"tools": [("change_item", {"file_id": fid, "ops": [{"op": "replace", "path": "/goal", "value": "Bake"}], "why": "Set the goal"})]}, {"text": "Shall I?"})
    _, reply, _ = await ask(user, "set the goal from that page", {"app": "testtodo", "kind": "item", "id": fid}, model)
    call = reply.tool_calls[0]
    assert call["meta"]["approval"] == "pending", call
    r = await client.post(f"/api/chat/messages/{reply.id}/tool-calls/{call['id']}/approval", headers=H(user), json={"approve": True})
    assert r.status_code == 200, r.text
    meta = r.json()["tool_call"]["meta"]
    assert meta["approval"] == "approved" and meta["undo"] and meta["item"] == fid
    assert (await client.get(f"/api/items/{fid}", headers=H(user))).json()["data"]["goal"] == "Bake"
    assert (await client.post(f"/api/chat/messages/{reply.id}/undo", headers=H(user))).status_code == 200
    assert (await client.get(f"/api/items/{fid}", headers=H(user))).json()["data"]["goal"] == ""


# ------------------------------------------------------------ a long one


async def test_a_long_conversation_is_condensed_by_itself(client, db, user, provider, ask, monkeypatch):  # noqa: F811
    from app.chat import ask_panel
    from app.chat import compaction
    from app.chat.models import Message

    assert ask_panel.too_long({"parts": {"history": 60_001}}, provider, "test-model")
    assert not ask_panel.too_long({"parts": {"history": 59_000}}, provider, "test-model")
    assert not ask_panel.too_long(None, provider, "test-model")

    async def short(**_kw):
        yield "They planned a party."

    monkeypatch.setattr(compaction.model_router, "stream_chat", short, raising=True)
    conv = None
    for i in range(6):
        _, reply, _ = await ask(user, f"question {i} " + "x" * 6000)
        conv = reply.conversation_id
    assert await ask_panel.condense(conv) is True
    rows = (await db.execute(select(Message).where(Message.conversation_id == conv).order_by(Message.created_at))).scalars().all()
    assert len(rows) < 12 and any(compaction.is_compaction_summary(m) for m in rows)
    # And it goes on.
    model, _, _ = await ask(user, "and now?")
    assert "party" in json.dumps([getattr(m, "content", m) for m in model.seen[0]["messages"]], default=str)


async def test_no_model_set_up_says_so(client, db, user):  # noqa: F811
    conv = (await client.post("/api/chat/ask", headers=H(user))).json()["id"]
    r = await client.post(f"/api/chat/conversations/{conv}/messages", headers=H(user), json={"content": "hi"})
    assert r.status_code == 400 and "model" in r.json()["detail"].lower()


async def test_a_small_model_condenses_what_no_longer_fits(client, db, user, provider, ask, monkeypatch):  # noqa: F811
    """There the history is cut to fit before it's measured, so it never
    looks long: leaving a part out is the sign."""
    import asyncio

    from app.chat import ask_panel, context_fit

    done = []

    async def condense(conversation_id):
        done.append(conversation_id)
        return True

    monkeypatch.setattr(ask_panel, "condense", condense)
    monkeypatch.setattr(context_fit, "window_for", lambda *_a: 8_192)
    await ask(user, "first " + "x" * 6000)
    await asyncio.sleep(0)
    assert done == []
    for i in range(5):
        _, reply, _ = await ask(user, f"question {i} " + "x" * 6000)
    await asyncio.sleep(0)
    assert reply.conversation_id in done


async def test_two_windows_asking_at_once_take_turns(client, db, user, provider, ask, monkeypatch):  # noqa: F811
    """The second question would push the first one's answer out of sight."""
    from app.chat import ask_panel

    _, reply, _ = await ask(user, "first")
    conv = reply.conversation_id
    body = {"content": "second", "provider_id": str(provider.id), "model_id": "test-model"}
    assert ask_panel.claim(conv)
    r = await client.post(f"/api/chat/conversations/{conv}/messages", headers=H(user), json=body)
    assert r.status_code == 425
    ask_panel.sent(conv)
    assert (await client.post(f"/api/chat/conversations/{conv}/messages", headers=H(user), json=body)).status_code == 202
    # The place is given back, and an ordinary chat never waits.
    assert ask_panel.claim(conv)
    await client.post(f"/api/chat/ask/{conv}/to-chats", headers=H(user))
    assert (await client.post(f"/api/chat/conversations/{conv}/messages", headers=H(user), json=body)).status_code == 202
    ask_panel.sent(conv)
