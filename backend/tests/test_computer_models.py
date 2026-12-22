"""Models on your computer: allowing one, its line, and who may use it."""
from __future__ import annotations

import asyncio
import json
import uuid

import httpx
import pytest
from fastapi import WebSocketDisconnect
from sqlalchemy import select

AGENTS = [
    {"id": "claude", "name": "Claude Code", "tools": True, "models": [{"id": "opus", "name": "Opus", "effort": True}]},
    {"id": "antigravity", "name": "Antigravity CLI", "models": [{"id": "gemini-3.1-pro[low]", "name": "Gemini 3.1 Pro", "effort": False}]},
]


@pytest.fixture(autouse=True)
def _clean():
    from app.computer_models import core, link

    link.reset()
    core.reset()
    yield
    link.reset()
    core.reset()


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


@pytest.fixture
async def other(db):
    from app.auth.models import User

    row = User(email=f"o-{uuid.uuid4().hex[:8]}@example.com", username=f"other{uuid.uuid4().hex[:6]}", password_hash="x", role="admin")
    db.add(row)
    await db.commit()
    return row


def _auth(user):
    from app.auth.utils import create_access_token

    return {"Authorization": f"Bearer {create_access_token(user.id, token_version=user.token_version)}"}


class Computer:
    """The app's end of the line, in place of a real socket."""

    client = None
    headers: dict = {}

    def __init__(self, pieces=("Hel", "lo"), end=None):
        self.up: asyncio.Queue = asyncio.Queue()  # what the computer says
        self.got: list[dict] = []
        self.closed: int | None = None
        self.pieces, self.end = pieces, end or {"ok": True, "in": 12, "out": 3}
        self.answers = True
        self.calls: list[dict] = []  # tools it calls, all at once, before it answers

    async def accept(self): ...

    async def close(self, code=1000):
        if self.closed is None:
            self.closed = code
            self.up.put_nowait(None)

    async def receive_text(self):
        raw = await self.up.get()
        if raw is None:
            raise WebSocketDisconnect(self.closed or 1006)
        return raw

    def say(self, msg):
        self.up.put_nowait(json.dumps(msg))

    async def send_text(self, raw):
        msg = json.loads(raw)
        self.got.append(msg)
        if msg["t"] == "ask" and self.calls and msg.get("tools"):
            self.waits_for = {c["call"] for c in self.calls}
            for c in self.calls:
                self.say({"t": "call", "id": msg["id"], **c})
            return
        if msg["t"] == "result":
            self.waits_for.discard(msg["call"])
            if self.waits_for:
                return
        if msg["t"] in ("ask", "result") and self.answers:
            self.say({"t": "think", "id": msg["id"], "s": "hm"})
            for p in self.pieces:
                self.say({"t": "text", "id": msg["id"], "s": p})
            self.say({"t": "end", "id": msg["id"], **self.end})

    def asks(self):
        return [m for m in self.got if m["t"] == "ask"]


async def _until(ok):
    for _ in range(300):
        if ok():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("it never happened")


async def _allow(client, user):
    started = (await client.post("/api/computer-models/link/start", json={"name": "STUDY-PC", "platform": "windows"})).json()
    assert (await client.post("/api/computer-models/link/collect", json={"secret": started["secret"]})).json() == {"state": "waiting"}
    r = await client.post("/api/computer-models/link/look", headers=_auth(user), json={"code": started["code"].lower()})
    assert r.json() == {"name": "STUDY-PC", "platform": "windows"}
    assert (await client.post("/api/computer-models/link/allow", headers=_auth(user), json={"code": started["code"]})).status_code == 200
    got = (await client.post("/api/computer-models/link/collect", json={"secret": started["secret"]})).json()
    assert got["state"] == "linked" and got["username"] == user.username
    return started, got


async def _dial(got, pc=None):
    from app.computer_models import link

    pc = pc or Computer()
    pc.say({"t": "hello", "id": got["id"], "key": got["key"]})
    pc.say({"t": "models", "agents": AGENTS})
    task = asyncio.create_task(link.serve(pc))
    await _until(lambda: pc.closed is not None or (link.online(uuid.UUID(got["id"])) and link.online(uuid.UUID(got["id"])).agents))
    return pc, task


async def _row(db, user):
    from app.computer_models.service import my_row

    for _ in range(300):
        out = await my_row(db, user.id)
        if out is not None:
            return out
        await db.commit()  # look again with fresh eyes
        await asyncio.sleep(0.01)
    raise AssertionError("no row was made")


async def _turn(row, person, model="computer/claude/opus", **kw):
    from app.models_config.provider import model_router

    return [ev async for ev in model_router.stream_chat_events(
        provider=row, model_id=model, messages=[{"role": "user", "content": "Hi there"}], system="Be brief.", include_usage=True, person_turn=person, **kw)]


async def test_a_code_works_once_and_only_after_a_yes(client, user, other):
    started, got = await _allow(client, user)
    assert (await client.post("/api/computer-models/link/collect", json={"secret": started["secret"]})).json() == {"state": "expired"}
    assert (await client.post("/api/computer-models/link/allow", headers=_auth(other), json={"code": started["code"]})).status_code == 404
    # A no is a no, and the app hears it.
    again = (await client.post("/api/computer-models/link/start", json={"name": "X"})).json()
    assert (await client.post("/api/computer-models/link/deny", headers=_auth(user), json={"code": again["code"]})).status_code == 200
    assert (await client.post("/api/computer-models/link/collect", json={"secret": again["secret"]})).json() == {"state": "denied"}
    # Nobody signed in, nobody to ask.
    assert (await client.post("/api/computer-models/link/look", json={"code": again["code"]})).status_code == 401


async def test_the_key_is_not_kept_and_opens_nothing_else(client, db, user):
    from app.computer_models.models import ComputerLink

    _started, got = await _allow(client, user)
    row = await db.get(ComputerLink, uuid.UUID(got["id"]))
    assert got["key"] not in (row.key_hash, row.name)
    r = await client.get("/api/computer-models", headers={"Authorization": f"Bearer {got['key']}"})
    assert r.status_code == 401


async def test_a_turn_goes_to_the_computer_and_comes_back(client, db, user):
    from app.models_config.provider import FinishEvent, ReasoningDelta, TextDelta, UsageEvent

    _s, got = await _allow(client, user)
    pc, task = await _dial(got)
    events = await _turn(await _row(db, user), user.id, reasoning_effort="high")
    assert [e.text for e in events if isinstance(e, TextDelta)] == ["Hel", "lo"]
    assert [e.text for e in events if isinstance(e, ReasoningDelta)] == ["hm"]
    assert isinstance(events[-2], FinishEvent) and isinstance(events[-1], UsageEvent) and events[-1].total_tokens == 15
    [ask] = pc.asks()
    assert (ask["agent"], ask["model"], ask["effort"], ask["prompt"], ask["system"]) == ("claude", "opus", "high", "Hi there", "Be brief.")
    # A model id with a slash or brackets in it survives the trip.
    await _turn(await _row(db, user), user.id, model="computer/antigravity/gemini-3.1-pro[low]")
    assert (pc.asks()[-1]["agent"], pc.asks()[-1]["model"]) == ("antigravity", "gemini-3.1-pro[low]")
    await pc.close()
    await task


async def test_only_its_owners_own_message_is_answered(client, db, user, other):
    from app.models_config.provider import ProviderError

    _s, got = await _allow(client, user)
    pc, task = await _dial(got)
    row = await _row(db, user)
    for person in (None, other.id):
        with pytest.raises(ProviderError):
            await _turn(row, person)
    assert pc.asks() == []
    await pc.close()
    await task


async def test_nobody_else_sees_it_and_no_setting_can_point_at_it(client, db, user, other):
    _s, got = await _allow(client, user)
    pc, task = await _dial(got)
    row = await _row(db, user)

    async def models(who):
        return [m for m in (await client.get("/api/models/available", headers=_auth(who))).json() if m["provider_type"] == "computer"]

    mine = await models(user)
    assert [(m["display_name"], m["note"]) for m in mine] == [("Opus", "Claude Code on STUDY-PC"), ("Gemini 3.1 Pro", "Antigravity CLI on STUDY-PC")]
    assert await models(other) == []
    assert (await client.get("/api/computer-models", headers=_auth(other))).json()["computers"] == []
    # Not in what an admin manages, theirs or anyone's.
    for who in (user, other):
        assert all(p["type"] != "computer" for p in (await client.get("/api/models", headers=_auth(who))).json())
        assert str(row.id) not in (await client.get("/api/admin/model-pool", headers=_auth(who))).text
        r = await client.patch("/api/admin/app-settings", headers=_auth(who), json={"default_chat_provider_id": str(row.id), "default_chat_model_id": "computer/claude/opus"})
        assert r.status_code == 400, r.text
        assert (await client.delete(f"/api/models/{row.id}", headers=_auth(who))).status_code == 404
    # Someone else naming it in a chat is told it doesn't exist.
    conv = (await client.post("/api/chat/conversations", headers=_auth(other), json={})).json()
    r = await client.post(f"/api/chat/conversations/{conv['id']}/messages", headers=_auth(other),
                          json={"content": "hi", "provider_id": str(row.id), "model_id": "computer/claude/opus"})
    assert r.status_code == 400 and "Unknown provider" in r.text
    assert (await client.delete(f"/api/computer-models/{got['id']}", headers=_auth(other))).status_code == 404
    await pc.close()
    await task
    assert await models(user) == []  # gone from the list with the computer


async def test_removing_a_computer_ends_its_line_for_good(client, user):
    _s, got = await _allow(client, user)
    pc, task = await _dial(got)
    assert (await client.delete(f"/api/computer-models/{got['id']}", headers=_auth(user))).status_code == 200
    await task
    assert pc.closed == 4403
    again, task = await _dial(got)
    await task
    assert again.closed == 4403


async def test_a_computer_can_take_itself_off(client, user):
    _s, got = await _allow(client, user)
    pc, task = await _dial(got)
    assert [c["online"] for c in (await client.get("/api/computer-models", headers=_auth(user))).json()["computers"]] == [True]
    pc.say({"t": "forget"})
    await task
    assert (await client.get("/api/computer-models", headers=_auth(user))).json()["computers"] == []


async def test_stop_and_a_lost_line(client, db, user):
    from app.models_config.provider import ProviderError, TextDelta, model_router

    _s, got = await _allow(client, user)
    pc = Computer()
    pc.answers = False
    pc, task = await _dial(got, pc)
    row = await _row(db, user)
    stream = model_router.stream_chat_events(provider=row, model_id="computer/claude/opus", messages=[{"role": "user", "content": "x"}], person_turn=user.id)
    first = asyncio.ensure_future(anext(stream))
    await _until(lambda: pc.asks())
    pc.say({"t": "text", "id": pc.asks()[0]["id"], "s": "a"})
    assert (await first) == TextDelta("a")
    await stream.aclose()
    assert pc.got[-1] == {"t": "stop", "id": pc.asks()[0]["id"]}
    # The next one is waiting when the computer goes away.
    waiting = asyncio.ensure_future(_turn(row, user.id))
    await _until(lambda: len(pc.asks()) == 2)
    await pc.close()
    await task
    with pytest.raises(ProviderError, match="went offline"):
        await waiting
    with pytest.raises(ProviderError, match="isn't connected"):
        await _turn(row, user.id)


async def test_what_a_computer_sends_is_cut_to_size(client):
    from app.computer_models.link import clean_agents

    assert clean_agents("x") == [] and clean_agents([{"id": "claude", "models": []}, {"id": "../x", "models": [{"id": "a"}]}, 3]) == []
    got = clean_agents([{"id": "a", "name": "n" * 500, "models": [{"id": "m"}, {"id": "--bad"}, {"id": "x y"}, {"id": "m"}] + [{"id": f"m{i}"} for i in range(200)]}])
    assert len(got[0]["name"]) == 40 and [m["id"] for m in got[0]["models"]][:2] == ["m", "m0"] and len(got[0]["models"]) <= 60


async def test_wrong_keys_are_turned_away_and_then_not_listened_to(client):
    codes = []
    for _ in range(12):
        pc, task = await _dial({"id": str(uuid.uuid4()), "key": "k" * 40})
        await task
        codes.append(pc.closed)
    assert codes[0] == 4403 and codes[-1] == 4429


async def test_side_jobs_use_the_servers_model(client, db, user, provider):
    from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings
    from app.computer_models import service

    _s, got = await _allow(client, user)
    pc, task = await _dial(got)
    row = await _row(db, user)
    assert (await service.helper_model(db, user, row, "computer/claude/opus"))[0].id == row.id  # nothing better: refused later
    settings = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID) or AppSettings(id=SINGLETON_APP_SETTINGS_ID)
    settings.default_chat_provider_id, settings.default_chat_model_id = provider.id, "test-model"
    db.add(settings)
    await db.commit()
    helper, model = await service.helper_model(db, user, row, "computer/claude/opus")
    assert (helper.id, model) == (provider.id, "test-model")
    await pc.close()
    await task


async def test_a_chat_message_is_answered_and_its_title_is_not(client, db, user, conversation):
    """The whole way through the chat: the computer gets the person's message
    and nothing Promptly does around it."""
    from app.chat import router as chat_router
    from app.chat.models import Message
    from app.chat.service import enqueue_stream
    from tests.test_chat_streaming import _FakeRequest, _seed_turn

    _s, got = await _allow(client, user)
    pc, task = await _dial(got)
    row = await _row(db, user)
    msg = await _seed_turn(db, conversation)
    stream_id = uuid.uuid4()
    await enqueue_stream(stream_id, {
        "conversation_id": str(conversation.id), "user_message_id": str(msg.id), "provider_id": str(row.id),
        "model_id": "computer/claude/opus", "web_search_mode": "off", "temperature": 0.7, "max_tokens": None,
        "tools_enabled": True, "reasoning_effort": None,
    })
    said = "".join([c async for c in chat_router._stream_generator(stream_id, user, _FakeRequest())])
    assert '"error"' not in said, said
    replies = (await db.execute(select(Message).where(Message.conversation_id == conversation.id, Message.role == "assistant"))).scalars().all()
    assert [r.content for r in replies] == ["Hello"]
    assert len(pc.asks()) == 1 and pc.asks()[0]["prompt"].endswith("Hello there")
    await pc.close()
    await task


TOOLS = [{"type": "function", "function": {"name": "web_search", "description": "Look", "parameters": {"type": "object"}}}]
CALLS = [{"call": "1", "name": "web_search", "args": {"query": "perth"}}, {"call": "2", "name": "web_search", "args": {"query": "oslo"}}]


def _asked_for(events):
    from app.models_config.provider import FinishEvent, ToolCallDelta

    calls = [e for e in events if isinstance(e, ToolCallDelta)]
    assert events[-1] == FinishEvent("tool_calls")
    return calls, [
        {"role": "user", "content": "Hi there"},
        {"role": "assistant", "content": None, "tool_calls": [{"id": c.id, "type": "function", "function": {"name": c.name, "arguments": c.arguments}} for c in calls]},
        *[{"role": "tool", "tool_call_id": c.id, "name": c.name, "content": f"found {json.loads(c.arguments)['query']}"} for c in calls],
    ]


async def _again(row, person, messages, **kw):
    from app.models_config.provider import model_router

    return [ev async for ev in model_router.stream_chat_events(provider=row, model_id="computer/claude/opus", messages=messages, include_usage=True, person_turn=person, **kw)]


async def test_a_tool_runs_here_and_the_same_answer_goes_on(client, db, user):
    from app.computer_models import core
    from app.models_config.provider import TextDelta

    _s, got = await _allow(client, user)
    pc = Computer()
    pc.calls = CALLS
    pc, task = await _dial(got, pc)
    row = await _row(db, user)
    calls, messages = _asked_for(await _turn(row, user.id, tools=TOOLS))
    assert pc.asks()[0]["tools"] == [{"name": "web_search", "description": "Look", "parameters": {"type": "object"}}]
    assert [(c.index, c.name) for c in calls] == [(0, "web_search"), (1, "web_search")] and core.busy(user.id)
    # Another message of theirs waits until this whole turn is over.
    other = asyncio.ensure_future(_turn(row, user.id))
    await asyncio.sleep(0.05)
    assert len(pc.asks()) == 1
    events = await _again(row, user.id, messages, tools=TOOLS)
    assert [e.text for e in events if isinstance(e, TextDelta)] == ["Hel", "lo"]
    assert [(m["call"], m["s"]) for m in pc.got if m["t"] == "result"] == [("1", "found perth"), ("2", "found oslo")]
    await other
    assert len(pc.asks()) == 2 and not core.busy(user.id)
    # An agent that can't take tools is not told of any.
    await _turn(row, user.id, model="computer/antigravity/gemini-3.1-pro[low]", tools=TOOLS)
    assert "tools" not in pc.asks()[-1]
    await pc.close()
    await task


async def test_a_turn_that_ends_while_tools_run_stops_the_computer(client, db, user):
    from app.computer_models import core

    _s, got = await _allow(client, user)
    pc = Computer()
    pc.calls = CALLS
    pc, task = await _dial(got, pc)
    row = await _row(db, user)
    _calls, messages = _asked_for(await _turn(row, user.id, tools=TOOLS))
    await core.let_go(user.id, [{"role": "user", "content": "another chat's"}])
    assert core.busy(user.id)
    await core.let_go(user.id, messages)
    assert pc.got[-1]["t"] == "stop" and not core.busy(user.id)
    # Asked for its last word without tools, it starts afresh with what was found.
    _calls, messages = _asked_for(await _turn(row, user.id, tools=TOOLS))
    await _again(row, user.id, messages)
    assert pc.got[-1]["t"] == "ask" and "tools" not in pc.got[-1] and "found oslo" in pc.got[-1]["prompt"]
    assert not core.busy(user.id)
    # Nobody comes back at all.
    core.HOLD_S, was = 0.05, core.HOLD_S
    try:
        _asked_for(await _turn(row, user.id, tools=TOOLS))
        await _until(lambda: not core.busy(user.id))
        assert pc.got[-1]["t"] == "stop"
    finally:
        core.HOLD_S = was
    await pc.close()
    await task


async def test_a_chat_uses_promptlys_tools_with_the_computers_model(client, db, user, conversation):
    from app.chat import router as chat_router
    from app.chat.models import Message
    from app.chat.service import enqueue_stream
    from tests.test_chat_streaming import _FakeRequest, _seed_turn

    _s, got = await _allow(client, user)
    pc = Computer()
    pc.calls = [{"call": "1", "name": "my_day", "args": {}}]
    pc, task = await _dial(got, pc)
    row = await _row(db, user)
    msg = await _seed_turn(db, conversation)
    stream_id = uuid.uuid4()
    await enqueue_stream(stream_id, {
        "conversation_id": str(conversation.id), "user_message_id": str(msg.id), "provider_id": str(row.id),
        "model_id": "computer/claude/opus", "web_search_mode": "off", "temperature": 0.7, "max_tokens": None,
        "tools_enabled": True, "reasoning_effort": None,
    })
    said = "".join([c async for c in chat_router._stream_generator(stream_id, user, _FakeRequest())])
    assert '"error"' not in said, said
    [ask] = pc.asks()
    assert "my_day" in {t["name"] for t in ask["tools"]}
    [result] = [m for m in pc.got if m["t"] == "result"]
    assert result["s"]
    replies = (await db.execute(select(Message).where(Message.conversation_id == conversation.id, Message.role == "assistant"))).scalars().all()
    assert [r.content for r in replies] == ["Hello"] and replies[0].tool_calls
    await pc.close()
    await task


async def test_what_it_answers_is_counted_as_free_and_never_priced(client, db, user):
    """The usage ledger has the call under the person, at no cost; the admin's
    price list never shows anyone's computer."""
    from fastapi import HTTPException

    from app.billing import ledger
    from app.billing.models import UsageLedger
    from app.billing.prices_router import ManualPriceIn, list_prices, set_manual_price

    _s, got = await _allow(client, user)
    pc, task = await _dial(got)
    row = await _row(db, user)
    await _turn(row, user.id, source="chat", bill_to=user.id)
    await ledger.drain()
    kept = (await db.execute(select(UsageLedger).where(UsageLedger.provider_id == row.id))).scalars().all()
    assert [(k.user_id, k.input_tokens, k.output_tokens, k.cost_micros, k.cost_kind) for k in kept] == [(user.id, 12, 3, 0, "free")]

    prices = await list_prices(db=db, _=user)
    assert all(r.provider_id != row.id for r in prices.rows)
    with pytest.raises(HTTPException) as no:
        await set_manual_price(ManualPriceIn(provider_id=row.id, model_id="*", input_usd_per_mtok=1, output_usd_per_mtok=1), db=db, admin=user)
    assert no.value.status_code == 404
    await pc.close()
    await task
