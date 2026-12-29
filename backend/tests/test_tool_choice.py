"""Which tools a message is sent with (``chat/tools/select.py``), how that
follows a chat, and fitting a small window (``chat/context_fit.py``)."""
from __future__ import annotations

import json
import uuid

import pytest
from sqlalchemy import select

from app.chat import context_fit
from app.chat.tools import select as S
from app.chat.tools.prompt import build_tools_system_prompt
from app.chat.tools.registry import REGISTRY, get_tool, tools_in
from evals.everyday.family import build
from evals.everyday.pretend import MODEL, Pretend
from evals.everyday.pretend import provider as pretend_provider
from evals.everyday.requests import Request, nothing

from .test_calendar import H, client  # noqa: F401

EVERYTHING = {"artefact", "files", "items", "calendar", "notes", "apps", "home", "mail", "rooms", "photos", "memory", "search", "agents", "drive", "family"}


def _offer(cats=EVERYTHING, **kw) -> S.Offer:
    tools = {t.name: t for t in tools_in(set(cats))}
    tools[S.MORE] = get_tool(S.MORE)
    return S.Offer(available=tools, **kw)


def _pick(message: str, **kw) -> list[str]:
    return S.choose(_offer(), message=message, **kw).names


CORE = [t.name for t in tools_in(EVERYTHING) if t.core]


@pytest.mark.parametrize(
    ("message", "needed"),
    [
        ("turn off the lounge lights", {"home_control"}),
        ("play some jazz in the kitchen", {"home_music"}),
        ("show me photos of Max at the beach", {"search_photos"}),
        ("how long does it take to drive to the airport", {"maps_directions"}),
        ("make me a pdf of this", {"generate_pdf"}),
        ("draw a birthday card with a fox on it", {"generate_image"}),
        ("save this recipe https://example.com/pie", {"save_recipe", "fetch_url"}),
        ("find a time that suits everyone next week", {"calendar_free_times"}),
        ("who answered the party form?", {"read_form_responses"}),
        ("forget what I told you about the job", {"forget"}),
        ("bench 3x8 at 60 today", {"use_item", "read_item"}),
        ("weigh in 81.4", {"use_item"}),
        ("where was I on tuesday afternoon", {"timeline_day"}),
        ("tick milk off the shopping list", {"tick_note_items"}),
        ("write an email to the landlord about the leak", {"mail_write"}),
        ("post in the family room that dinner's at 6", {"post_to_room"}),
        ("tidy up the invoices in my files", {"propose_file_changes"}),
        ("what do I need for Saturday's trip?", {"everything_about"}),
        ("everything about Sam", {"everything_about"}),
        ("has Sam joined yet?", {"family_setup"}),
        ("how do I add my mum to promptly?", {"family_setup"}),
    ],
)
def test_the_words_bring_the_tool(message, needed):
    assert needed <= set(_pick(message)), message


def test_every_tool_can_be_reached():
    """Each is always there, or has words, or comes with another; and every
    one of them is in an area ``more_tools`` can bring in."""
    for t in REGISTRY:
        # ``open_app``: brought by the page beside the Ask panel (app/looking).
        if t.category in ("phone", "device", "trip", "talk", "workspace", "workspace_write", "open_app") or t.name in ("echo", "attach_demo_file"):
            continue
        assert t.core or t.words or any(t.name in o.brings for o in REGISTRY), t.name
    offer = _offer()
    listed = {n for names in offer.areas().values() for n in names}
    assert listed == set(offer.available) - {S.MORE}


def test_small_talk_and_general_questions_bring_only_the_core():
    for text in ("thanks!", "hi there", "explain how a heat pump works", "translate this into French: the cat sleeps", "write a poem about rain"):
        assert _pick(text) == [*CORE, S.MORE], text


@pytest.mark.parametrize(
    "message",
    [
        "Move my dentist appointment to Thursday and tell Sam", "what's on tomorrow?", "remind me to ring the plumber tomorrow at 9",
        "add milk and eggs to the shopping list", "what did the school say about the excursion?", "turn off the lounge lights",
        "show me photos of Max at the beach", "what's the weather like this weekend?", "explain how a heat pump works",
        "kannst du dich bitte darum kümmern",
    ],
)
def test_a_typical_message_is_light_even_with_everything_switched_on(message):
    """All of it, with its guidance, was about 12,300 tokens."""
    offer = S.choose(_offer(), message=message, own_words={"calendar_change_event": ["dentist"], "home_control": ["lounge"]})
    cost = S.tokens(offer.schemas()) + S.tokens(build_tools_system_prompt(EVERYTHING, chosen=offer.chosen()))
    assert cost < 3_000, (cost, offer.names)


def test_when_unsure_the_everyday_tools_come_too():
    everyday = {t.name for t in REGISTRY if t.everyday}
    for text in ("sort it out for me please", "könntest du dich bitte darum kümmern", "лекарства закончились", "お願いします、やっておいて"):
        assert everyday <= set(_pick(text)), text


def test_a_yes_means_what_was_asked():
    asked = "The dentist is on Tuesday at 14:00. Shall I move it to Thursday?"
    assert "calendar_change_event" in _pick("yes please", asked=asked)
    assert "calendar_change_event" not in _pick("thanks", asked=asked)


def test_their_own_names_for_things_count():
    own = {"home_control": ["Fairy corner"], "calendar_change_event": S.telling(["Parent teacher interview"])}
    assert "home_control" in _pick("fairy corner a bit warmer", own_words=own)
    assert "calendar_change_event" in _pick("can the interview be half an hour later", own_words=own)
    # Whole words, and never a pattern of the word language.
    assert "home_control" not in _pick("fairycorner", own_words=own)
    assert "home_control" not in _pick("hello there", own_words={"home_control": ["* + |", "", "a"]})
    assert S.telling(["Pay the car rego", "Call home today", None]) == ["rego"]


def test_a_pasted_page_doesnt_bring_everything():
    page = "calendar photos lights music recipe budget email trip " * 200
    few = _pick("summarise this: " + "word " * 300 + page + "word " * 300)
    assert set(few) == {*CORE, S.MORE}


def test_the_set_only_grows_and_keeps_its_order():
    """What a provider caches is the start of the request: earlier tools stay
    where they were, word for word."""
    first = S.choose(_offer(), message="what's on tomorrow?")
    second = S.choose(_offer(), message="turn off the lights and email Bob", before=first.names)
    third = S.choose(_offer(), message="ok thanks", before=second.names)
    assert second.names[: len(first.names)] == first.names and len(second.names) > len(first.names)
    assert third.names == second.names
    a, b = json.dumps(first.schemas())[:-1], json.dumps(second.schemas())
    assert b.startswith(a)
    # Asked twice, the same twice.
    assert S.choose(_offer(), message="what's on tomorrow?").names == first.names


def test_a_tool_thats_switched_off_goes_and_one_thats_unknown_is_left_out():
    offer = S.choose(_offer(EVERYTHING - {"home"}), message="hi", before=["home_control", "gone_tool", "my_day"])
    assert "home_control" not in offer.names and "gone_tool" not in offer.names and "my_day" in offer.names


class _Reply:
    def __init__(self, usage=None, calls=None):
        self.context_usage, self.tool_calls = usage, calls


def test_what_the_chat_had_is_read_from_its_last_reply():
    assert S.had_before([_Reply({"offered": ["a"]}), _Reply({"offered": ["a", "b"]}), _Reply(None)]) == ["a", "b"]
    # From before it was kept: the tools they used.
    assert S.had_before([_Reply({"total": 5}, [{"name": "x"}]), _Reply(None, [{"name": "y"}, {"name": "x"}])]) == ["x", "y"]
    assert S.had_before([]) == []


# ----------------------------------------------------------- connectors


def _connected(offer: S.Offer, n: int = 3) -> S.Offer:
    class C:
        id, name = uuid.uuid4(), "Garden shop"

    schemas = [
        {"type": "function", "function": {"name": f"mcp__garden__{w}", "description": f"{w} {'plants ' * 30}", "parameters": {"type": "object"}}}
        for w in ("order", "water", "prune")[:n]
    ]
    offer.connect(schemas, {s["function"]["name"]: (C.id, "x") for s in schemas}, [C])
    return offer


def test_connectors_are_all_offered_and_have_an_area():
    offer = S.choose(_connected(_offer()), message="hello")
    assert set(offer.connectors) <= set(offer.names) and offer.areas()["Garden shop"] == list(offer.connectors)
    assert set(offer.connectors) <= offer.allowed()


# --------------------------------------------------------- a small window


@pytest.mark.parametrize("window", [4_096, 8_192, 16_384])
def test_a_small_window_gets_a_set_share(window):
    budget = context_fit.tool_budget(window)
    offer = S.choose(_connected(_offer(budget=budget)), message="move the dentist to thursday", own_words={"calendar_change_event": ["dentist"]})
    assert S.MORE in offer.names and "calendar_change_event" in offer.names
    assert sum(S.tokens(s) for s in offer.schemas()) <= budget
    # What more_tools brings in makes room for itself.
    offer.grow(["home_control"])
    assert "home_control" in offer.names and S.MORE in offer.names
    assert sum(S.tokens(s) for s in offer.schemas()) <= max(budget, S.tokens(offer.schema("home_control")) + S.tokens(offer.schema("home_devices")) + S.tokens(offer.schema(S.MORE)))


class _P:
    def __init__(self, type_, models):
        self.type, self.models = type_, models


def test_which_windows_are_fitted(monkeypatch):
    monkeypatch.delenv("OLLAMA_CONTEXT_LENGTH", raising=False)
    known = lambda n: _P("openai_compatible", [{"id": "m", "context_window": n}])  # noqa: E731
    assert context_fit.window_for(known(8_192), "m") == 8_192
    assert context_fit.window_for(known(200_000), "m") is None
    assert context_fit.window_for(known(None), "m") is None
    assert context_fit.window_for(_P("ollama", [{"id": "m"}]), "m") == 8_192
    monkeypatch.setenv("OLLAMA_CONTEXT_LENGTH", "4096")
    assert context_fit.window_for(_P("ollama", []), "m") == 4_096


def test_the_oldest_messages_go_first_and_the_question_stays():
    turns = [{"role": r, "content": f"{i} " + "x" * 2_000} for i in range(10) for r in ("user", "assistant")]
    question = {"role": "user", "content": "and now?"}
    call = {"role": "assistant", "content": None, "tool_calls": [{"id": "1", "function": {"name": "read_file", "arguments": "{}"}}]}
    result = {"role": "tool", "tool_call_id": "1", "content": "<untrusted_content source=\"file\">\n" + "line of text\n" * 3_000 + "</untrusted_content>"}
    history = [*turns, question, call, result]
    kept, left_out = context_fit.fit_history(history, window=8_192, fixed_chars=8_000)
    assert left_out and len(history) == 23  # the chat's own list isn't touched
    assert kept[0]["role"] == "user" and question in kept and call in kept
    assert context_fit.history_chars(kept) <= int((8_192 - 8_192 // 5) * 3.5) - 8_000
    # Cut short, but still marked as somebody else's words.
    assert kept[-1]["content"].endswith("</untrusted_content>") and context_fit.CUT in kept[-1]["content"]
    same, cut = context_fit.fit_history(turns[:2], window=8_192, fixed_chars=1_000)
    assert same == turns[:2] and not cut


def test_what_was_looked_up_is_shortened_the_longest_first():
    blocks = ["Today is Tuesday.", "fact " * 100, "page " * 20_000]
    out = context_fit.trim_blocks(blocks, 8_192)
    assert out[:2] == blocks[:2] and out[2].endswith(context_fit.CUT.strip()) and sum(map(len, out)) <= 8_192 * 0.25 * 3.5
    assert context_fit.trim_blocks(blocks[:2], 8_192) == blocks[:2]


# ------------------------------------------------------- in a real chat


async def _chat(client, db, who, pretend, model_id=MODEL):  # noqa: F811
    provider = await pretend_provider(db, pretend.url)
    r = await client.post("/api/chat/conversations", headers=H(who.alex), json={"title": "x", "provider_id": str(provider), "model_id": model_id})
    conv = r.json()["id"]
    # Named by hand, so no model call goes to making a title.
    assert (await client.patch(f"/api/chat/conversations/{conv}", headers=H(who.alex), json={"title": "x"})).status_code == 200
    return conv


async def _follow(client, who, r):  # noqa: F811
    assert r.status_code == 202, r.text
    return (await client.get(f"/api/chat/stream/{r.json()['stream_id']}", headers=H(who.alex))).text


async def _say(client, who, conv, text):  # noqa: F811
    return await _follow(client, who, await client.post(f"/api/chat/conversations/{conv}/messages", headers=H(who.alex), json={"content": text, "tools_enabled": True}))


async def _replies(db, conv):
    from app.chat.models import Message

    rows = await db.execute(select(Message).where(Message.conversation_id == uuid.UUID(conv), Message.role == "assistant").order_by(Message.created_at).execution_options(populate_existing=True))
    return list(rows.scalars())


def _names(body) -> list[str]:
    return [t["function"]["name"] for t in body.get("tools") or []]


def _playing(*scripts):
    p = Pretend(tuple(Request(f"r{i}", (said,), nothing, (steps,), reckless=reckless) for i, (said, steps, reckless) in enumerate(scripts)))
    p.url = p.start()
    return p


async def test_more_tools_brings_one_in_for_the_next_step(db, client):  # noqa: F811
    """A wrong guess costs one step; the guidance and later messages follow."""
    p = _playing(
        ("hello, how are you", [[("more_tools", {"areas": ["calendar"]})], [("calendar_events", {"start": "today"})], "Nothing on."], False),
        ("thanks", ["You're welcome."], False),
    )
    try:
        who = await build(db)
        conv = await _chat(client, db, who, p)
        told = await _say(client, who, conv, "hello, how are you")
        first, second, third = p.bodies
        assert "calendar_events" not in _names(first) and "calendar_events" in _names(second)
        assert _names(second)[: len(_names(first))] == _names(first) and _names(third) == _names(second)
        assert "`calendar_events`" not in first["messages"][0]["content"] and "`calendar_events`" in second["messages"][0]["content"]
        assert '"name": "more_tools"' not in told  # plumbing: no card for it
        (reply,) = await _replies(db, conv)
        assert reply.context_usage["offered"] == _names(third) and [c["name"] for c in reply.tool_calls] == ["calendar_events"]
        # The next message still has it, in the same place.
        await _say(client, who, conv, "thanks")
        assert _names(p.bodies[-1]) == _names(third)
        assert p.missing == []
    finally:
        p.stop()


async def test_a_tool_it_names_unasked_runs_and_stays(db, client):  # noqa: F811
    p = _playing(("hello, how are you", [[("calendar_events", {"start": "today"})], "Nothing on."], True))
    try:
        who = await build(db)
        conv = await _chat(client, db, who, p)
        await _say(client, who, conv, "hello, how are you")
        assert "calendar_events" not in _names(p.bodies[0]) and "calendar_events" in _names(p.bodies[1])
        (reply,) = await _replies(db, conv)
        assert reply.tool_calls[0]["ok"]
    finally:
        p.stop()


async def test_a_tool_they_dont_have_is_still_refused(db, client):  # noqa: F811
    """Shown or not, only what this person has: there's no home here."""
    p = _playing(("hello, how are you", [[("home_control", {"action": "turn_off", "target": "lamp"})], "No."], True))
    try:
        who = await build(db)
        conv = await _chat(client, db, who, p)
        await _say(client, who, conv, "hello, how are you")
        assert "home_control" not in _names(p.bodies[1])
        (reply,) = await _replies(db, conv)
        assert not any(c.get("ok") for c in reply.tool_calls or [])
    finally:
        p.stop()


async def test_a_new_answer_has_what_the_first_one_had(db, client):  # noqa: F811
    p = _playing(("what's on tomorrow?", ["Nothing."], False), ("make a pdf of it", ["Here."], False))
    try:
        who = await build(db)
        conv = await _chat(client, db, who, p)
        await _say(client, who, conv, "what's on tomorrow?")
        await _say(client, who, conv, "make a pdf of it")
        first, second = p.bodies[0], p.bodies[1]
        last = (await _replies(db, conv))[-1]
        await _follow(client, who, await client.post(f"/api/chat/conversations/{conv}/messages/{last.id}/regenerate", headers=H(who.alex), json={"tools_enabled": True}))
        assert _names(p.bodies[-1]) == _names(second)
        # Another chat starts small again.
        other = await _chat(client, db, who, p)
        await _say(client, who, other, "what's on tomorrow?")
        assert _names(p.bodies[-1]) == _names(first) != _names(second)
    finally:
        p.stop()


async def test_a_long_chat_fits_a_small_model(db, client):  # noqa: F811
    from app.models_config.models import ModelProvider

    long = "tell me more " + "about the garden and the roses " * 60
    p = _playing((long.strip(), ["Roses like sun. " * 60], False), ("move the dentist to thursday", [[("calendar_change_event", {"action": "update", "event": "dentist", "start": "thursday"})], "Moved."], False))
    try:
        who = await build(db)
        conv = await _chat(client, db, who, p)
        row = (await db.execute(select(ModelProvider))).scalar_one()
        row.models = [{"id": MODEL, "name": "Small", "context_window": 8_192}]
        await db.commit()
        for _ in range(14):
            await _say(client, who, conv, long.strip())
        await _say(client, who, conv, "move the dentist to thursday")
        assert p.missing == []
        for body in p.bodies:
            chars = len(json.dumps(body["messages"], ensure_ascii=False)) + len(json.dumps(body["tools"], ensure_ascii=False))
            assert chars / 4 < 8_192 - 8_192 // 5, "leaves room for the answer"
            assert body["messages"][1]["role"] == "user"
        assert context_fit.LEFT_OUT in p.bodies[-1]["messages"][0]["content"] and context_fit.LEFT_OUT not in p.bodies[0]["messages"][0]["content"]
        assert (await _replies(db, conv))[-1].tool_calls[0]["ok"]
    finally:
        p.stop()
