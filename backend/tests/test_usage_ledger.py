"""The usage ledger (migration 0487): one row per AI call, a rollup that
always adds up to it, a cost that says what kind of figure it is, prices,
and a budget check that holds money for calls in flight.

What these tests pin down, in the owner's words: nothing an AI call costs
goes unrecorded; a cost is the provider's own figure, an estimate, free,
or UNKNOWN (never a silent zero); the per-day totals and the per-call rows
never disagree; parallel calls can't all slip under a limit.
"""
from __future__ import annotations

import ast
import asyncio
import random
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from sqlalchemy import func, select

from app.billing import pricing
from app.billing.pricing import Price, PriceBook, cost_of, parse_catalog_pricing, worst_case_micros


@pytest.fixture(autouse=True)
def _fresh_prices():
    pricing.invalidate_price_cache()
    yield
    pricing.invalidate_price_cache()


def _book(rows: dict) -> PriceBook:
    book = PriceBook()
    book._rows.update(rows)
    return book


P = uuid.uuid4()


# --------------------------------------------------------------------
# The cost function
# --------------------------------------------------------------------
def test_a_reported_cost_is_used_as_is():
    c = cost_of(PriceBook(), provider_id=P, provider_type="openrouter", model_id="m",
                input_tokens=1000, output_tokens=500, reported_cost_usd=0.0123)
    assert (c.micros, c.kind) == (12_300, "reported")


def test_a_reported_zero_is_still_reported_not_unknown():
    c = cost_of(PriceBook(), provider_id=P, provider_type="openrouter", model_id="m:free",
                input_tokens=10, output_tokens=5, reported_cost_usd=0.0)
    assert (c.micros, c.kind) == (0, "reported")


def test_no_price_and_no_reported_cost_is_unknown_never_zero():
    c = cost_of(PriceBook(), provider_id=P, provider_type="openai", model_id="gpt-x",
                input_tokens=1000, output_tokens=500)
    assert c.micros is None and c.kind == "unknown"


def test_an_estimate_multiplies_tokens_by_the_price_with_the_cached_rate():
    book = _book({(P, "m", "catalog"): Price(input=3_000_000, output=15_000_000, cached_input=300_000, source="catalog")})
    # 1000 input of which 400 cached, 200 output:
    # 600 x $3/M + 400 x $0.30/M + 200 x $15/M = 0.0018 + 0.00012 + 0.003 = $0.00492
    c = cost_of(book, provider_id=P, provider_type="openai", model_id="m",
                input_tokens=1000, output_tokens=200, cached_tokens=400)
    assert (c.micros, c.kind) == (4_920, "estimated")
    # No cached rate: cached tokens are charged as plain input.
    book2 = _book({(P, "m", "catalog"): Price(input=3_000_000, output=15_000_000, cached_input=None, source="catalog")})
    c2 = cost_of(book2, provider_id=P, provider_type="openai", model_id="m",
                 input_tokens=1000, output_tokens=200, cached_tokens=400)
    assert c2.micros == 6_000


def test_a_manual_price_beats_the_catalog_and_a_wildcard_covers_the_provider():
    book = _book({
        (P, "m", "catalog"): Price(1_000_000, 1_000_000, None, "catalog"),
        (P, "m", "manual"): Price(2_000_000, 2_000_000, None, "manual"),
        (P, "*", "manual"): Price(5_000_000, 5_000_000, None, "manual"),
    })
    assert cost_of(book, provider_id=P, provider_type="openai", model_id="m",
                   input_tokens=1_000_000, output_tokens=0).micros == 2_000_000
    other = cost_of(book, provider_id=P, provider_type="openai", model_id="other",
                    input_tokens=1_000_000, output_tokens=0)
    assert (other.micros, other.kind) == (5_000_000, "estimated")


def test_local_models_are_free_which_is_not_unknown():
    c = cost_of(PriceBook(), provider_id=P, provider_type="ollama", model_id="qwen", input_tokens=9, output_tokens=9)
    assert (c.micros, c.kind) == (0, "free")
    # Unless an admin priced it (a paid host behind an Ollama-type provider).
    book = _book({(P, "qwen", "manual"): Price(1_000_000, 1_000_000, None, "manual")})
    assert cost_of(book, provider_id=P, provider_type="ollama", model_id="qwen",
                   input_tokens=1_000_000, output_tokens=0).kind == "estimated"
    # And a price of zero is "free", not an estimate of $0.
    zero = _book({(P, "z", "manual"): Price(0, 0, None, "manual")})
    assert cost_of(zero, provider_id=P, provider_type="openai", model_id="z", input_tokens=5, output_tokens=5).kind == "free"


def test_guessed_token_counts_never_give_a_reported_cost():
    book = _book({(P, "m", "catalog"): Price(1_000_000, 1_000_000, None, "catalog")})
    c = cost_of(book, provider_id=P, provider_type="openrouter", model_id="m", input_tokens=1000,
                output_tokens=0, reported_cost_usd=0.5, tokens_estimated=True)
    assert c.kind == "estimated" and c.micros == 1_000


def test_worst_case_is_all_input_plus_the_whole_output_allowance():
    book = _book({(P, "m", "manual"): Price(10_000_000, 30_000_000, 1_000_000, "manual")})
    # 2000 x $10/M + 4000 x $30/M = 0.02 + 0.12
    assert worst_case_micros(book, provider_id=P, provider_type="openai", model_id="m",
                             input_tokens=2000, max_output_tokens=4000) == 140_000
    assert worst_case_micros(book, provider_id=P, provider_type="openai", model_id="none",
                             input_tokens=1, max_output_tokens=1) is None
    assert worst_case_micros(PriceBook(), provider_id=P, provider_type="ollama", model_id="x",
                             input_tokens=1, max_output_tokens=1) == 0


def test_catalog_prices_are_read_per_token_and_odd_ones_are_skipped():
    assert parse_catalog_pricing({"prompt": "0.000003", "completion": "0.000015", "input_cache_read": "0.0000003"}) == (
        3_000_000, 15_000_000, 300_000)
    assert parse_catalog_pricing({"prompt": "0", "completion": "0"}) == (0, 0, None)
    # OpenRouter's "it varies" marker, a missing side, a shape we don't know.
    assert parse_catalog_pricing({"prompt": "-1", "completion": "-1"}) is None
    assert parse_catalog_pricing({"prompt": "0.000001"}) is None
    assert parse_catalog_pricing({"input": 3, "output": 15}) is None
    assert parse_catalog_pricing(None) is None


# --------------------------------------------------------------------
# One recording function; ledger and rollup always add up
# --------------------------------------------------------------------
async def _rows(db, user_id=None):
    from app.billing.models import UsageLedger

    stmt = select(UsageLedger).order_by(UsageLedger.created_at)
    if user_id is not None:
        stmt = stmt.where(UsageLedger.user_id == user_id)
    return list((await db.execute(stmt.execution_options(populate_existing=True))).scalars())


async def _second_user(db):
    from app.auth.models import User

    u = User(email=f"o-{uuid.uuid4().hex[:8]}@example.com", username=f"other{uuid.uuid4().hex[:6]}",
             password_hash="x", role="user")
    db.add(u)
    await db.commit()
    await db.refresh(u)
    return u


async def _manual_price(db, provider, model="test-model", inp=3_000_000, out=15_000_000, cached=None):
    from app.billing.models import ModelPrice

    db.add(ModelPrice(provider_id=provider.id, model_id=model, source="manual",
                      input_micros_per_mtok=inp, output_micros_per_mtok=out, cached_input_micros_per_mtok=cached))
    await db.commit()
    pricing.invalidate_price_cache()


async def test_a_call_is_one_ledger_row_and_lands_in_the_days_rollup(db, user, provider):
    from app.billing.ledger import record_call
    from app.billing.models import UsageDaily

    out = await record_call(db, user_id=user.id, source="chat", provider_id=provider.id,
                            provider_type=provider.type, model_id="test-model", input_tokens=100,
                            output_tokens=40, cached_tokens=30, reasoning_tokens=10,
                            reported_cost_usd=0.002, count_message=True)
    await db.commit()
    assert out.cost.kind == "reported"

    (row,) = await _rows(db, user.id)
    assert (row.source, row.input_tokens, row.output_tokens, row.cached_tokens, row.reasoning_tokens) == (
        "chat", 100, 40, 30, 10)
    assert (row.cost_micros, row.cost_kind, row.messages, row.project_id) == (2000, "reported", 1, None)
    day = (await db.execute(select(UsageDaily).where(UsageDaily.user_id == user.id))).scalar_one()
    assert (day.prompt_tokens, day.completion_tokens, day.messages_sent, day.cost_usd_micros) == (100, 40, 1, 2000)
    assert (day.embedding_tokens, day.estimated_cost_micros, day.unknown_cost_calls) == (0, 0, 0)


async def test_unknown_cost_is_stored_as_null_and_counted_not_zeroed(db, user, provider):
    from app.billing.ledger import record_call
    from app.billing.models import UsageDaily

    await record_call(db, user_id=user.id, source="chat", provider_id=provider.id, provider_type="openai",
                      model_id="no-price", input_tokens=10, output_tokens=5)
    await db.commit()
    (row,) = await _rows(db, user.id)
    assert row.cost_micros is None and row.cost_kind == "unknown"
    day = (await db.execute(select(UsageDaily).where(UsageDaily.user_id == user.id))).scalar_one()
    assert (day.cost_usd_micros, day.unknown_cost_calls) == (0, 1)


async def test_the_ledger_and_the_rollup_reconcile(db, user, provider):
    """The reconciliation test: after a mixed bag of calls (every kind of
    cost, embeddings, calls for no one, two people, two days), the rollup
    equals the ledger under the documented rule, exactly."""
    from app.billing.ledger import record_call
    from app.billing.models import UsageDaily, UsageLedger

    other = await _second_user(db)
    await _manual_price(db, provider, "priced")
    rng = random.Random(487)
    today = datetime.now(timezone.utc).date()
    days = [today, today - timedelta(days=1)]
    sources = ["chat", "agent", "title", "memory", "embedding", "search", "image", "item_ai", "voice_stt"]
    for _ in range(120):
        src = rng.choice(sources)
        kind = rng.choice(["reported", "priced", "unknown", "free"])
        await record_call(
            db,
            user_id=rng.choice([user.id, other.id, None]),
            source=src,
            provider_id=provider.id,
            provider_type="ollama" if kind == "free" else provider.type,
            model_id="priced" if kind == "priced" else "mystery",
            input_tokens=rng.randint(0, 5000),
            output_tokens=0 if src == "embedding" else rng.randint(0, 2000),
            cached_tokens=rng.choice([None, 0, 50]),
            reported_cost_usd=rng.random() / 50 if kind == "reported" else None,
            count_message=src == "chat" and rng.random() < 0.5,
            day=rng.choice(days),
        )
    await db.commit()

    L = UsageLedger
    not_emb = L.source != "embedding"
    ledger = {
        (r[0], r[1]): tuple(int(v or 0) for v in r[2:])
        for r in (
            await db.execute(
                select(
                    L.user_id,
                    L.day,
                    func.sum(L.input_tokens).filter(not_emb),
                    func.sum(L.output_tokens).filter(not_emb),
                    func.sum(L.input_tokens).filter(L.source == "embedding"),
                    func.sum(L.cost_micros),
                    func.sum(L.cost_micros).filter(L.cost_kind == "estimated"),
                    func.count().filter(L.cost_kind == "unknown"),
                    func.sum(L.messages),
                )
                .where(L.user_id.is_not(None))
                .group_by(L.user_id, L.day)
            )
        ).all()
    }
    rollup = {
        (d.user_id, d.day): (d.prompt_tokens, d.completion_tokens, d.embedding_tokens, d.cost_usd_micros,
                             d.estimated_cost_micros, d.unknown_cost_calls, d.messages_sent)
        for d in (await db.execute(select(UsageDaily))).scalars()
    }
    assert rollup == ledger
    assert len(rollup) == 4  # two people x two days; calls for no one reach no rollup
    # Unknown is NULL exactly when the kind says so.
    bad = await db.scalar(
        select(func.count()).select_from(L).where((L.cost_micros.is_(None)) != (L.cost_kind == "unknown"))
    )
    assert bad == 0


async def test_embedding_tokens_stay_out_of_the_token_limits(db, user, provider):
    from app.billing.ledger import record_call
    from app.billing.usage import check_budget

    user.daily_token_budget = 1000
    await db.commit()
    await record_call(db, user_id=user.id, source="embedding", provider_id=provider.id, provider_type=provider.type,
                      model_id="embed", input_tokens=50_000)
    await record_call(db, user_id=user.id, source="chat", provider_id=provider.id, provider_type=provider.type,
                      model_id="test-model", input_tokens=300, output_tokens=100)
    await db.commit()
    snap = await check_budget(db, user)
    assert (snap.daily_used, snap.verdict) == (400, "ok")


# --------------------------------------------------------------------
# The model router records every call itself
# --------------------------------------------------------------------
def _script(events, *, fail_first=None):
    async def _stream(**kw):
        if fail_first is not None:
            raise fail_first
        for ev in events:
            yield ev

    return _stream


async def test_every_stream_is_recorded_whether_or_not_the_caller_asks_for_usage(db, user, provider, monkeypatch):
    from app.billing.usage_context import bill_usage_to
    from app.models_config import provider as prov

    events = [
        prov.TextDelta(text="hello"),
        prov.FinishEvent(reason="stop"),
        # A provider repeating a running total on two chunks: the last one counts, once.
        prov.UsageEvent(prompt_tokens=50, completion_tokens=2),
        prov.UsageEvent(prompt_tokens=120, completion_tokens=8, cost_usd=0.0004, cached_tokens=20, reasoning_tokens=3),
    ]
    monkeypatch.setattr(prov.model_router, "_provider_stream", _script(events))
    bill_usage_to(user.id)

    # The caller that used to pass include_usage=False (Item Store AI, the
    # chat retry pass) and so was never recorded.
    seen = [ev async for ev in prov.model_router.stream_chat_events(
        provider=provider, model_id="test-model", messages=[], source="item_ai")]
    assert not any(isinstance(e, prov.UsageEvent) for e in seen)
    # One that asks gets exactly one usage event, last.
    seen = [ev async for ev in prov.model_router.stream_chat_events(
        provider=provider, model_id="test-model", messages=[], include_usage=True, source="chat", count_message=True)]
    assert [type(e).__name__ for e in seen] == ["TextDelta", "FinishEvent", "UsageEvent"]
    assert seen[-1].prompt_tokens == 120

    rows = await _rows(db, user.id)
    assert [(r.source, r.input_tokens, r.output_tokens, r.cached_tokens, r.reasoning_tokens, r.cost_micros,
             r.cost_kind, r.messages, r.tokens_estimated) for r in rows] == [
        ("item_ai", 120, 8, 20, 3, 400, "reported", 0, False),
        ("chat", 120, 8, 20, 3, 400, "reported", 1, False),
    ]
    assert rows[0].provider_id == provider.id and rows[0].model_id == "test-model"


async def test_a_stopped_stream_is_recorded_as_an_estimate(db, user, provider, monkeypatch):
    from app.billing import ledger
    from app.models_config import provider as prov

    async def _slow(**kw):
        yield prov.TextDelta(text="x" * 400)
        await asyncio.sleep(30)  # the reply is still coming when Stop is pressed
        yield prov.UsageEvent(prompt_tokens=1, completion_tokens=1)

    monkeypatch.setattr(prov.model_router, "_provider_stream", _slow)
    gen = prov.model_router.stream_chat_events(
        provider=provider, model_id="test-model", source="chat", bill_to=user.id,
        messages=[prov.ChatMessage(role="user", content="y" * 800)], system="z" * 200)
    first = await gen.__anext__()
    assert isinstance(first, prov.TextDelta)
    await gen.aclose()
    await ledger.drain()

    (row,) = await _rows(db, user.id)
    # 1000 characters in, 400 out, about four to a token; marked as a guess.
    assert (row.input_tokens, row.output_tokens, row.tokens_estimated) == (250, 100, True)
    assert row.cost_kind == "unknown" and row.cost_micros is None


async def test_a_stop_during_the_final_write_does_not_lose_a_finished_call(db, user, provider, monkeypatch):
    """The call ran to its end and was paid for. If the caller is cancelled
    (Stop, a timeout round the call) while the row is being written, the
    row is still written."""
    from app.billing import ledger
    from app.models_config import provider as prov

    monkeypatch.setattr(prov.model_router, "_provider_stream", _script([
        prov.TextDelta(text="done"), prov.UsageEvent(prompt_tokens=90, completion_tokens=9)]))
    real = ledger.record_call_safely
    writing = asyncio.Event()

    async def _slow_write(**kw):
        writing.set()
        await asyncio.sleep(0.2)
        return await real(**kw)

    monkeypatch.setattr(ledger, "record_call_safely", _slow_write)

    async def _consume():
        return [ev async for ev in prov.model_router.stream_chat_events(
            provider=provider, model_id="test-model", messages=[], source="chat", bill_to=user.id)]

    task = asyncio.create_task(_consume())
    await writing.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    await ledger.drain()

    (row,) = await _rows(db, user.id)
    assert (row.input_tokens, row.output_tokens, row.tokens_estimated) == (90, 9, False)


async def test_a_token_price_never_prices_a_call_with_no_tokens(db, user, provider, monkeypatch):
    """An image made through an API that reports no tokens and no cost, on
    a provider with a token price: the cost is unknown, not "about $0"."""
    from app.models_config import provider as prov

    await _manual_price(db, provider, model="*")

    async def _image(**kw):
        return prov.GeneratedImage(content=b"png", mime_type="image/png")

    monkeypatch.setattr(prov.model_router, "_generate_image_raw", _image)
    await prov.model_router.generate_image(provider=provider, model_id="img", prompt="a cat", bill_to=user.id)
    (row,) = await _rows(db, user.id)
    assert (row.cost_micros, row.cost_kind, row.quantity, row.unit) == (None, "unknown", 1, "images")


async def test_a_call_that_never_reached_the_model_is_not_recorded(db, user, provider, monkeypatch):
    from app.billing import ledger
    from app.models_config import provider as prov

    monkeypatch.setattr(prov.model_router, "_provider_stream", _script([], fail_first=prov.ProviderError("401")))
    with pytest.raises(prov.ProviderError):
        [ev async for ev in prov.model_router.stream_chat_events(
            provider=provider, model_id="test-model", messages=[], source="chat", bill_to=user.id)]
    await ledger.drain()
    assert await _rows(db) == []


async def test_a_call_for_no_one_is_kept_but_reaches_nobodys_totals(db, user, provider, monkeypatch):
    from app.billing.models import UsageDaily
    from app.billing.usage_context import bill_fallback_to, bill_usage_to
    from app.models_config import provider as prov

    monkeypatch.setattr(prov.model_router, "_provider_stream", _script([
        prov.TextDelta(text="hi"), prov.UsageEvent(prompt_tokens=7, completion_tokens=3)]))
    bill_usage_to(None)
    bill_fallback_to(None)
    [ev async for ev in prov.model_router.stream_chat_events(provider=provider, model_id="m", messages=[], source="bench")]
    (row,) = await _rows(db)
    assert row.user_id is None and row.input_tokens == 7
    assert (await db.execute(select(UsageDaily))).scalars().all() == []

    # A background job names the owner of what it is working on.
    bill_fallback_to(user.id)
    [ev async for ev in prov.model_router.stream_chat_events(provider=provider, model_id="m", messages=[], source="memory")]
    assert [r.user_id for r in await _rows(db)] == [None, user.id]


async def test_helper_agents_side_calls_and_image_generation_are_recorded(db, user, provider, monkeypatch):
    """The fan-out the audit found missing: a chat hop, three helper-agent
    hops in parallel, a title, and an image, each its own row."""
    from app.billing.usage_context import bill_usage_to
    from app.models_config import provider as prov

    monkeypatch.setattr(prov.model_router, "_provider_stream", _script([
        prov.TextDelta(text="ok"), prov.UsageEvent(prompt_tokens=100, completion_tokens=10)]))

    async def _image(**kw):
        return prov.GeneratedImage(content=b"png", mime_type="image/png", prompt_tokens=20, completion_tokens=1290,
                                   total_tokens=1310, cost_usd=0.039)

    monkeypatch.setattr(prov.model_router, "_generate_image_raw", _image)
    bill_usage_to(user.id)

    async def hop(source, **kw):
        return [ev async for ev in prov.model_router.stream_chat_events(
            provider=provider, model_id="test-model", messages=[], include_usage=True, source=source, **kw)]

    await hop("chat", count_message=True)
    await asyncio.gather(*(hop("agent", bill_to=user.id) for _ in range(3)))
    assert [t async for t in prov.model_router.stream_chat(provider=provider, model_id="test-model", messages=[],
                                                           source="title")] == ["ok"]
    await prov.model_router.generate_image(provider=provider, model_id="img", prompt="a cat")

    rows = await _rows(db, user.id)
    assert sorted(r.source for r in rows) == ["agent", "agent", "agent", "chat", "image", "title"]
    image = next(r for r in rows if r.source == "image")
    assert (image.cost_micros, image.cost_kind, image.quantity, image.unit) == (39_000, "reported", 1, "images")
    # Helper agents' TOKENS are there now (only their cost used to survive).
    assert sum(r.input_tokens for r in rows if r.source == "agent") == 300


async def test_a_chat_turn_records_its_hop_and_counts_one_message(db, user, conversation, monkeypatch):
    """Through the real chat generator: the reply's model call is in the
    ledger under ``chat`` with the message counted once, and the per-day
    rollup matches (the chat code no longer writes usage itself)."""
    from app.billing.models import UsageDaily
    from app.models_config import provider as prov
    from tests.test_chat_streaming import _run_stream, _seed_turn

    user_msg = await _seed_turn(db, conversation)

    async def _stream(**kw):
        yield prov.TextDelta(text="hi there")
        yield prov.FinishEvent(reason="stop")
        yield prov.UsageEvent(prompt_tokens=11, completion_tokens=7, cost_usd=0.001)

    await _run_stream(monkeypatch, user, conversation, user_msg, _stream)

    rows = await _rows(db, user.id)
    chat = [r for r in rows if r.source == "chat"]
    assert [(r.input_tokens, r.output_tokens, r.cost_micros, r.cost_kind, r.messages) for r in chat] == [
        (11, 7, 1000, "reported", 1)]
    day = (await db.execute(select(UsageDaily).where(UsageDaily.user_id == user.id))).scalar_one()
    assert day.messages_sent == 1
    assert day.prompt_tokens == sum(r.input_tokens for r in rows)
    assert day.cost_usd_micros == sum(r.cost_micros or 0 for r in rows)


def test_every_model_call_in_the_app_names_its_feature():
    """A new call site that forgets ``source=`` would be filed as "other".
    Every ``stream_chat`` / ``stream_chat_events`` call in the app passes
    one, and it is one the ledger knows."""
    from app.billing.ledger import SOURCES

    root = Path(__file__).resolve().parent.parent / "app"
    missing, unknown, found = [], [], 0
    for path in root.rglob("*.py"):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if not (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)):
                continue
            if node.func.attr not in ("stream_chat", "stream_chat_events"):
                continue
            # The router's own inner hop: stream_chat -> stream_chat_events passes it on.
            where = f"{path.relative_to(root)}:{node.lineno}"
            kw = {k.arg: k.value for k in node.keywords}
            found += 1
            if "source" not in kw:
                # ``**kw`` callers (the automation copilot) pass it explicitly too.
                missing.append(where)
            elif isinstance(kw["source"], ast.Constant) and kw["source"].value not in SOURCES:
                unknown.append(f"{where} {kw['source'].value!r}")
    assert found >= 30
    assert missing == [] and unknown == []


def test_nothing_writes_the_usage_tables_but_the_recording_function():
    root = Path(__file__).resolve().parent.parent / "app"
    writers = []
    for path in root.rglob("*.py"):
        text = path.read_text(encoding="utf-8")
        if "insert(UsageDaily)" in text or "insert(UsageLedger)" in text or "UsageLedger(" in text.replace(
            "class UsageLedger(", ""
        ):
            writers.append(path.relative_to(root).as_posix())
    assert writers == ["billing/ledger.py"]


# --------------------------------------------------------------------
# Embeddings, search and speech
# --------------------------------------------------------------------
async def test_embeddings_are_recorded_and_a_mixed_batch_is_shared_out(db, user, provider):
    from app.billing import ledger
    from app.billing.models import UsageDaily
    from app.custom_models.embedding import _record_embedding

    other = await _second_user(db)
    await _manual_price(db, provider, "embed-small", inp=100_000, out=0)
    resp = SimpleNamespace(usage=SimpleNamespace(prompt_tokens=1000, total_tokens=1000))
    texts = ["a" * 300, "b" * 100, "c" * 600]
    _record_embedding(provider, "embed-small", resp, texts, [user.id, other.id, user.id])
    # A provider that reports nothing: guessed from the length, and marked.
    _record_embedding(provider, "embed-small", SimpleNamespace(usage=None), ["d" * 400], user.id)
    await ledger.drain()

    mine = await _rows(db, user.id)
    theirs = await _rows(db, other.id)
    assert sorted((r.input_tokens, r.tokens_estimated) for r in mine) == [(100, True), (900, False)]
    assert [(r.input_tokens, r.source, r.cost_kind) for r in theirs] == [(100, "embedding", "estimated")]
    assert sum(r.input_tokens for r in mine + theirs) == 1100
    day = (await db.execute(select(UsageDaily).where(UsageDaily.user_id == user.id))).scalar_one()
    assert (day.embedding_tokens, day.prompt_tokens) == (1000, 0)
    assert day.cost_usd_micros == sum(r.cost_micros for r in mine) == 100  # 1000 tokens at $0.10/M


async def test_searches_and_speech_are_recorded_without_what_was_asked(db, user):
    from app.billing import ledger
    from app.billing.usage_context import bill_usage_to
    from app.search import providers as sp
    from app.voice.service import _record_voice

    bill_usage_to(user.id)

    async def _fake(provider, query, n):
        if provider.type == "openrouter":
            sp.usage_slot.set({"prompt_tokens": 900, "completion_tokens": 120, "cost": 0.0061, "model": "or/search"})
        return []

    for kind in ("openrouter", "brave", "searxng"):
        sp._ADAPTERS, saved = {**sp._ADAPTERS, kind: _fake}, sp._ADAPTERS
        try:
            await sp.run_search(SimpleNamespace(type=kind, name=kind, config={}), "a very private question", 3)
        finally:
            sp._ADAPTERS = saved
    _record_voice("voice_stt", provider_type="local", model="whisper", quantity=32_000, unit="bytes", free=True)
    _record_voice("voice_stt", provider_type="openai", model="whisper-1", quantity=32_000, unit="bytes", free=False)
    await ledger.drain()

    rows = {(r.source, r.provider_type): r for r in await _rows(db, user.id)}
    assert (rows[("search", "openrouter")].cost_micros, rows[("search", "openrouter")].cost_kind) == (6100, "reported")
    assert rows[("search", "openrouter")].input_tokens == 900
    assert rows[("search", "brave")].cost_kind == "unknown" and rows[("search", "brave")].cost_micros is None
    assert rows[("search", "searxng")].cost_kind == "free"
    assert rows[("voice_stt", "local")].cost_kind == "free"
    assert rows[("voice_stt", "openai")].cost_kind == "unknown"
    # Nothing typed anywhere in a row.
    from app.billing.models import UsageLedger

    text_columns = [c.name for c in UsageLedger.__table__.columns if c.type.python_type is str]
    assert sorted(text_columns) == ["cost_kind", "model_id", "provider_type", "source", "unit"]
    for r in rows.values():
        assert "private" not in " ".join(str(getattr(r, c) or "") for c in text_columns)


# --------------------------------------------------------------------
# Prices
# --------------------------------------------------------------------
async def test_catalog_prices_are_copied_refreshed_and_dropped_when_gone(db, provider):
    from app.billing.models import ModelPrice

    await _manual_price(db, provider, "kept-manual", inp=1, out=1)
    catalog = [
        {"id": "a", "pricing": {"prompt": "0.000001", "completion": "0.000002"}},
        {"id": "b", "pricing": {"prompt": "0.000005", "completion": "0.00001", "input_cache_read": "0.0000005"}},
        {"id": "no-price"},
    ]
    assert await pricing.sync_catalog_prices(db, provider, catalog) == 2
    await db.commit()
    book = await pricing.load_price_book(db, fresh=True)
    assert (book.catalog(provider.id, "a").input, book.catalog(provider.id, "b").cached_input) == (1_000_000, 500_000)
    assert book.catalog(provider.id, "no-price") is None

    # Next day: "a" changed price, "b" is gone from the catalog.
    assert await pricing.sync_catalog_prices(db, provider, [{"id": "a", "pricing": {"prompt": "0.000003", "completion": "0.000002"}}]) == 1
    await db.commit()
    book = await pricing.load_price_book(db, fresh=True)
    assert book.catalog(provider.id, "a").input == 3_000_000
    assert book.catalog(provider.id, "b") is None
    left = {(r.model_id, r.source) for r in (await db.execute(select(ModelPrice))).scalars()}
    assert left == {("a", "catalog"), ("kept-manual", "manual")}


async def test_the_daily_refresh_reads_each_provider_and_survives_a_dead_one(db, provider, monkeypatch):
    from app.models_config import provider as prov
    from app.models_config.models import ModelProvider

    dead = ModelProvider(user_id=None, name="Dead", type="openai", base_url=None, api_key=None, enabled=True, models=[])
    local = ModelProvider(user_id=None, name="Local", type="ollama", base_url=None, api_key=None, enabled=True, models=[])
    db.add_all([dead, local])
    await db.commit()
    asked = []

    async def _list(p):
        asked.append(p.name)
        if p.name == "Dead":
            raise prov.ProviderError("down")
        return [{"id": "m", "pricing": {"prompt": "0.000002", "completion": "0.000004"}}]

    monkeypatch.setattr(prov.model_router, "list_models", _list)
    out = await pricing.refresh_all_catalog_prices()
    assert out == {"providers": 1, "prices": 1, "failed": 1}
    assert sorted(asked) == ["Dead", "Test provider"]  # the local one is never asked: it's free
    book = await pricing.load_price_book(db, fresh=True)
    assert book.catalog(provider.id, "m").output == 4_000_000


def test_the_price_refresh_is_on_the_workers_daily_schedule():
    from app.tasks.worker import WorkerSettings, refresh_model_prices

    assert any(getattr(j, "coroutine", None) is refresh_model_prices for j in WorkerSettings.cron_jobs)


# --------------------------------------------------------------------
# The budget check with a hold
# --------------------------------------------------------------------
async def test_parallel_calls_cannot_all_slip_under_a_dollar_limit(db, user, provider):
    """Five calls start together against a $1.00 limit; each could cost up
    to $0.40. Without holds all five pass (each sees $0 spent). With them
    exactly two do."""
    from app.billing.budget import BudgetExceeded, reserve_call
    from app.billing.models import UsageReservation

    await _manual_price(db, provider, "test-model", inp=10_000_000, out=10_000_000)
    user.monthly_cost_budget_micros = 1_000_000
    await db.commit()

    async def one():
        try:
            return await reserve_call(user=user, provider=provider, model_id="test-model",
                                      input_tokens=10_000, max_output_tokens=30_000)
        except BudgetExceeded as e:
            return e

    got = await asyncio.gather(*(one() for _ in range(5)))
    held = [g for g in got if not isinstance(g, BudgetExceeded)]
    refused = [g for g in got if isinstance(g, BudgetExceeded)]
    assert len(held) == 2 and len(refused) == 3
    assert all(h.amount_micros == 400_000 for h in held)
    assert {e.reason for e in refused} == {"monthly_dollars"}
    assert await db.scalar(select(func.sum(UsageReservation.amount_micros))) == 800_000


async def test_a_hold_is_settled_by_the_ledger_write_and_the_real_cost_counts(db, user, provider):
    from app.billing.budget import BudgetExceeded, reserve_call
    from app.billing.ledger import record_call
    from app.billing.models import UsageReservation

    await _manual_price(db, provider, "test-model", inp=10_000_000, out=10_000_000)
    user.monthly_cost_budget_micros = 1_000_000
    await db.commit()
    hold = await reserve_call(user=user, provider=provider, model_id="test-model",
                              input_tokens=10_000, max_output_tokens=60_000)  # worst case $0.70
    with pytest.raises(BudgetExceeded):
        await reserve_call(user=user, provider=provider, model_id="test-model",
                           input_tokens=10_000, max_output_tokens=60_000)
    # The call comes in far under its worst case: 10k in, 1k out = $0.11.
    await record_call(None, user_id=user.id, source="chat", provider_id=provider.id, provider_type=provider.type,
                      model_id="test-model", input_tokens=10_000, output_tokens=1_000, reservation_id=hold.id)
    assert await db.scalar(select(func.count()).select_from(UsageReservation)) == 0
    again = await reserve_call(user=user, provider=provider, model_id="test-model",
                               input_tokens=10_000, max_output_tokens=60_000)
    assert again.id is not None  # $0.11 spent + $0.70 held fits under $1.00


async def test_a_call_that_settles_in_the_middle_of_another_calls_check_is_still_counted(db, user, provider):
    """The overshoot three agents at once could make. A finished call writes
    its ledger row and removes its hold in one transaction, without waiting
    for the lock a check holds. The check used to read what the project had
    spent and then, in a second statement, what was held: a call that settled
    between the two was in neither, so the check passed with a whole call
    missing. Here that moment is forced: the first call settles right after
    the second call's check has read the project's spending."""
    from app.billing.budget import BudgetExceeded, project_spent_micros, reserve_call
    from app.billing.ledger import record_call
    from app.billing.models import UsageReservation
    from app.database import SessionLocal

    await _manual_price(db, provider, "test-model", inp=10_000_000, out=10_000_000)
    project = uuid.uuid4()
    # $1.00 for the project; each call is held at, and costs, $0.60: a second one never fits.
    kw = dict(user=user, provider=provider, model_id="test-model", input_tokens=0, max_output_tokens=60_000,
              project_id=project, project_limit_micros=1_000_000)
    first = await reserve_call(**kw)

    class Racing:
        """A session whose first read of the project's spending is followed, before anything
        else happens, by the first call settling (on a connection of its own, as it does)."""

        def __init__(self, real):
            self._real, self.settled = real, False

        def __getattr__(self, name):
            return getattr(self._real, name)

        async def execute(self, statement, *a, **k):
            result = await self._real.execute(statement, *a, **k)
            said = str(statement)
            if not self.settled and "usage_ledger" in said and "project_id" in said:
                self.settled = True
                await record_call(None, user_id=user.id, source="project", provider_id=provider.id, provider_type=provider.type,
                                  model_id="test-model", input_tokens=0, output_tokens=60_000, project_id=project,
                                  reservation_id=first.id)
            return result

    async with SessionLocal() as own:
        racing = Racing(own)
        with pytest.raises(BudgetExceeded) as e:
            await reserve_call(racing, **kw)
        assert racing.settled  # the moment really was hit
    # Refused: the first call was seen (as held or as spent), not as neither.
    assert e.value.reason == "project_dollars" and e.value.used + e.value.held >= 600_000
    async with SessionLocal() as fresh:
        assert await project_spent_micros(fresh, project) == 600_000
        assert await fresh.scalar(select(func.count()).select_from(UsageReservation)) == 0


async def test_a_stopped_calls_hold_is_not_dropped_before_its_ledger_row_lands(db, user, provider, monkeypatch):
    """A call cut short (Stop, a pause) is recorded in the background, and its
    caller drops the hold on the way out. If the hold went first, there was a
    moment when the call was neither held nor in the ledger, and another call
    of the same project passed a check it should have failed: with several
    agents at once a project went past its budget by a whole call that way.
    ``release`` now waits for the write that settles the hold."""
    from app.billing import ledger
    from app.billing.budget import BudgetExceeded, project_spent_micros, release, reserve_call
    from app.billing.models import UsageReservation
    from app.database import SessionLocal

    async def now():
        """(spent, holds) as anyone else sees them this moment."""
        async with SessionLocal() as fresh:
            return await project_spent_micros(fresh, project), await fresh.scalar(select(func.count()).select_from(UsageReservation))

    await _manual_price(db, provider, "test-model", inp=10_000_000, out=10_000_000)
    project = uuid.uuid4()
    # $1.00 for the project; a call could cost $0.60, so a second one never fits.
    kw = dict(user=user, provider=provider, model_id="test-model", input_tokens=0, max_output_tokens=60_000,
              project_id=project, project_limit_micros=1_000_000)
    first = await reserve_call(**kw)

    # The first call is stopped part-way. Its row is written in the background, slowly.
    writing, go = asyncio.Event(), asyncio.Event()
    real = ledger.record_call

    async def slow(db_=None, **row):
        if db_ is None:
            writing.set()
            await go.wait()
        return await real(db_, **row)

    monkeypatch.setattr(ledger, "record_call", slow)
    ledger.record_call_soon(user_id=user.id, source="project", provider_id=provider.id, provider_type=provider.type,
                            model_id="test-model", input_tokens=0, output_tokens=60_000, project_id=project,
                            reservation_id=first.id)
    dropping = asyncio.ensure_future(release(first))
    await asyncio.wait_for(writing.wait(), 5)
    for _ in range(5):
        await asyncio.sleep(0.02)
    # The row is not written yet, and the hold is still there: nothing was dropped early.
    try:
        assert not dropping.done()
        assert await now() == (0, 1)
        # So a second call started in that moment is refused, as it must be.
        with pytest.raises(BudgetExceeded) as e:
            await reserve_call(**kw)
        assert e.value.reason == "project_dollars" and e.value.held == 600_000
    finally:
        go.set()
    # The write lands: the cost is in the ledger and the hold is gone, in one step.
    await asyncio.wait_for(dropping, 5)
    assert await now() == (600_000, 0)
    with pytest.raises(BudgetExceeded) as e:
        await reserve_call(**kw)
    assert e.value.used == 600_000 and e.value.held == 0
    # A hold with no write on its way is dropped at once, as before.
    spare = await reserve_call(**{**kw, "max_output_tokens": 10_000})
    await asyncio.wait_for(release(spare), 5)
    assert await now() == (600_000, 0)
    assert ledger._settling == {}


async def test_reservation_edges(db, user, provider):
    from app.billing.budget import BudgetExceeded, release, reserve_call, reserved_call
    from app.billing.models import UsageReservation

    # No limits at all: nothing is held, nothing is asked of the price table.
    free = await reserve_call(user=user, provider=provider, model_id="unpriced", input_tokens=1, max_output_tokens=1)
    assert free.id is None

    # A dollar limit and a model with no price: refused rather than run uncounted…
    user.monthly_cost_budget_micros = 5_000_000
    await db.commit()
    with pytest.raises(BudgetExceeded) as e:
        await reserve_call(user=user, provider=provider, model_id="unpriced", input_tokens=1, max_output_tokens=1)
    assert e.value.reason == "unpriced"
    # …unless the caller says an unpriced call may run.
    ok = await reserve_call(user=user, provider=provider, model_id="unpriced", input_tokens=1, max_output_tokens=1,
                            on_unknown="allow")
    assert ok.amount_micros == 0
    await release(ok)
    await release(ok)  # twice is fine

    # A hold left behind by a crash stops counting once it expires.
    await _manual_price(db, provider, "test-model", inp=10_000_000, out=10_000_000)
    stale = await reserve_call(user=user, provider=provider, model_id="test-model",
                               input_tokens=0, max_output_tokens=450_000)  # $4.50
    with pytest.raises(BudgetExceeded):
        await reserve_call(user=user, provider=provider, model_id="test-model", input_tokens=0, max_output_tokens=100_000)
    row = await db.get(UsageReservation, stale.id)
    row.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    await db.commit()
    async with reserved_call(user=user, provider=provider, model_id="test-model",
                             input_tokens=0, max_output_tokens=100_000) as hold:
        assert hold.amount_micros == 1_000_000
    assert await db.scalar(select(func.count()).select_from(UsageReservation)) == 0


async def test_a_project_limit_is_checked_against_the_projects_own_rows(db, user, provider):
    from app.billing.budget import BudgetExceeded, project_spent_micros, reserve_call
    from app.billing.ledger import record_call

    await _manual_price(db, provider, "test-model", inp=10_000_000, out=10_000_000)
    project, other = uuid.uuid4(), uuid.uuid4()
    for pid, tokens in ((project, 60_000), (other, 500_000), (None, 900_000)):
        await record_call(db, user_id=user.id, source="chat", provider_id=provider.id, provider_type=provider.type,
                          model_id="test-model", input_tokens=tokens, output_tokens=0, project_id=pid)
    await db.commit()
    assert await project_spent_micros(db, project) == 600_000
    # $0.60 spent of $1.00; a call that could cost $0.30 fits, a second one doesn't.
    kw = dict(user=user, provider=provider, model_id="test-model", input_tokens=0, max_output_tokens=30_000,
              project_id=project, project_limit_micros=1_000_000)
    first = await reserve_call(**kw)
    assert first.project_id == project
    with pytest.raises(BudgetExceeded) as e:
        await reserve_call(**kw)
    assert (e.value.reason, e.value.used, e.value.held) == ("project_dollars", 600_000, 300_000)


async def test_token_limits_work_as_before_and_holds_count_towards_them(db, user, provider):
    from app.billing.budget import BudgetExceeded, reserve_call
    from app.billing.ledger import record_call
    from app.billing.usage import check_budget

    user.daily_token_budget = 1000
    user.monthly_token_budget = 10_000
    await db.commit()
    await record_call(db, user_id=user.id, source="chat", provider_id=provider.id, provider_type=provider.type,
                      model_id="test-model", input_tokens=600, output_tokens=399)
    await db.commit()
    snap = await check_budget(db, user)
    assert (snap.daily_used, snap.verdict) == (999, "ok")  # one under the cap still goes, as it always did

    # Tokens need no price: the hold works for an unpriced model.
    hold = await reserve_call(user=user, provider=provider, model_id="unpriced", input_tokens=100, max_output_tokens=400)
    assert (hold.tokens, hold.amount_micros) == (500, 0)
    with pytest.raises(BudgetExceeded) as e:  # 999 used + 500 held is over 1000
        await reserve_call(user=user, provider=provider, model_id="unpriced", input_tokens=1, max_output_tokens=1)
    assert e.value.reason == "daily_tokens"

    await record_call(db, user_id=user.id, source="chat", provider_id=provider.id, provider_type=provider.type,
                      model_id="test-model", input_tokens=1, output_tokens=0, reservation_id=hold.id)
    await db.commit()
    snap = await check_budget(db, user)
    assert (snap.verdict, snap.blocking_window, snap.blocking_unit) == ("blocked", "daily", "tokens")


async def test_a_dollar_limit_blocks_the_pre_send_check_and_leaves_token_verdicts_alone(db, user, provider):
    from app.billing.ledger import record_call
    from app.billing.usage import check_budget

    snap = await check_budget(db, user)
    assert (snap.verdict, snap.monthly_cost_cap_micros, snap.blocking_unit) == ("ok", None, None)

    user.monthly_cost_budget_micros = 2_000_000
    await db.commit()
    await record_call(db, user_id=user.id, source="chat", provider_id=provider.id, provider_type=provider.type,
                      model_id="test-model", input_tokens=10, output_tokens=10, reported_cost_usd=1.7)
    await db.commit()
    snap = await check_budget(db, user)
    assert (snap.verdict, snap.blocking_unit, snap.monthly_cost_micros) == ("warn", "dollars", 1_700_000)
    await record_call(db, user_id=user.id, source="chat", provider_id=provider.id, provider_type=provider.type,
                      model_id="test-model", input_tokens=10, output_tokens=10, reported_cost_usd=0.3)
    await db.commit()
    snap = await check_budget(db, user)
    assert (snap.verdict, snap.blocking_window, snap.blocking_unit) == ("blocked", "monthly", "dollars")


# --------------------------------------------------------------------
# The Usage API
# --------------------------------------------------------------------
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


def _auth(user) -> dict[str, str]:
    from app.auth.utils import create_access_token

    return {"Authorization": f"Bearer {create_access_token(user.id, token_version=user.token_version)}"}


async def _seed_mixed(db, user, provider):
    from app.billing.ledger import record_call

    await _manual_price(db, provider, "priced-model")
    base = dict(user_id=user.id, provider_id=provider.id, provider_type=provider.type)
    await record_call(db, **base, source="chat", model_id="reported-model", input_tokens=1000, output_tokens=100,
                      reported_cost_usd=0.01, count_message=True)
    await record_call(db, **base, source="agent", model_id="priced-model", input_tokens=1_000_000, output_tokens=0)
    await record_call(db, **base, source="title", model_id="mystery-model", input_tokens=500, output_tokens=20)
    await record_call(db, **{**base, "provider_type": "ollama"}, source="memory", model_id="local-model",
                      input_tokens=300, output_tokens=30)
    await record_call(db, user_id=user.id, source="search", provider_type="brave", quantity=1, unit="searches")
    await db.commit()


async def test_my_usage_reads_the_ledger_and_labels_every_kind_of_cost(db, user, provider, conversation, client):
    from app.chat.models import Message

    # A message row that the OLD per-model view would have counted (and
    # counted twice after a fork): the new view ignores the messages table.
    db.add(Message(conversation_id=conversation.id, role="assistant", content="x", prompt_tokens=999_999,
                   completion_tokens=1, cost_usd_micros=5_000_000))
    await db.commit()
    await _seed_mixed(db, user, provider)

    r = await client.get("/api/usage/me/by-model?days=30", headers=_auth(user))
    assert r.status_code == 200, r.text
    by = {row["model_id"]: row for row in r.json()}
    assert set(by) == {"reported-model", "priced-model", "mystery-model", "local-model", "brave"}
    assert (by["reported-model"]["cost_kind"], by["reported-model"]["cost_usd_window"]) == ("reported", 0.01)
    assert (by["priced-model"]["cost_kind"], by["priced-model"]["cost_usd_window"]) == ("estimated", 3.0)
    assert by["priced-model"]["estimated_cost_usd_window"] == 3.0
    assert (by["mystery-model"]["cost_kind"], by["mystery-model"]["unknown_cost_calls_window"]) == ("unknown", 1)
    assert by["local-model"]["cost_kind"] == "free"
    assert by["brave"]["cost_kind"] == "unknown"
    assert by["reported-model"]["messages_window"] == 1 and by["priced-model"]["calls_window"] == 1

    s = (await client.get("/api/usage/me/summary?days=30", headers=_auth(user))).json()
    assert s["cost_usd_window"] == 3.01
    assert (s["estimated_cost_usd_window"], s["unknown_cost_calls_window"]) == (3.0, 2)
    # The per-model rows add up to the headline (ledger and rollup agree).
    assert round(sum(row["cost_usd_window"] for row in by.values()), 6) == s["cost_usd_window"]
    assert sum(row["prompt_tokens_window"] for row in by.values()) == s["prompt_tokens_window"]
    assert (s["display_currency"], s["display_currency_rate"]) == (None, None)

    src = {row["source"]: row for row in (await client.get("/api/usage/me/by-source", headers=_auth(user))).json()}
    assert set(src) == {"chat", "agent", "title", "memory", "search"}
    assert src["agent"]["cost_kind"] == "estimated" and src["search"]["cost_kind"] == "unknown"

    series = (await client.get("/api/usage/me/timeseries?days=30", headers=_auth(user))).json()
    assert (series[-1]["estimated_cost_usd"], series[-1]["unknown_cost_calls"]) == (3.0, 2)


async def test_usage_is_private_and_admins_see_totals_only(db, user, provider, client):
    other = await _second_user(db)
    await _seed_mixed(db, user, provider)

    # Someone else sees none of it.
    assert (await client.get("/api/usage/me/by-model", headers=_auth(other))).json() == []
    assert (await client.get("/api/usage/me/by-source", headers=_auth(other))).json() == []
    # And is not an admin.
    for path in ("/api/admin/usage/prices", "/api/admin/analytics/by-source", "/api/admin/analytics/by-model"):
        assert (await client.get(path, headers=_auth(other))).status_code == 403
    assert (await client.put("/api/admin/usage/prices", headers=_auth(other), json={
        "provider_id": str(provider.id), "model_id": "x", "input_usd_per_mtok": 1, "output_usd_per_mtok": 1,
    })).status_code == 403

    # The admin's fleet views are sums with no person in them…
    fleet = (await client.get("/api/admin/analytics/by-model", headers=_auth(user))).json()
    assert all("user" not in k for row in fleet for k in row)
    summary = (await client.get("/api/admin/analytics/summary", headers=_auth(user))).json()
    assert (summary["estimated_cost_usd_window"], summary["unknown_cost_calls_window"]) == (3.0, 2)
    # …and no admin route breaks one person's usage down by model, feature or project.
    from app.main import app

    per_user = [r.path for r in app.routes if "/admin/" in getattr(r, "path", "") and "{user_id}" in r.path
                and ("usage" in r.path or "analytics" in r.path)]
    assert sorted(per_user) == ["/api/admin/analytics/users/{user_id}/timeseries", "/api/admin/users/{user_id}/usage"]


async def test_an_admin_can_price_a_model_and_unknown_becomes_an_estimate(db, user, provider, client):
    from app.billing.ledger import record_call

    await record_call(db, user_id=user.id, source="chat", provider_id=provider.id, provider_type=provider.type,
                      model_id="test-model", input_tokens=1000, output_tokens=1000)
    await db.commit()
    listing = (await client.get("/api/admin/usage/prices", headers=_auth(user))).json()
    row = next(r for r in listing["rows"] if r["model_id"] == "test-model")
    assert (row["effective"], row["recent_calls"], row["recent_unknown_calls"], row["manual"]) == ("unknown", 1, 1, None)

    r = await client.put("/api/admin/usage/prices", headers=_auth(user), json={
        "provider_id": str(provider.id), "model_id": "test-model",
        "input_usd_per_mtok": 2.5, "output_usd_per_mtok": 10, "cached_input_usd_per_mtok": 0.25,
    })
    assert r.status_code == 200, r.text
    assert r.json()["manual"]["output_usd_per_mtok"] == 10

    out = await record_call(db, user_id=user.id, source="chat", provider_id=provider.id, provider_type=provider.type,
                            model_id="test-model", input_tokens=1000, output_tokens=1000)
    await db.commit()
    assert (out.cost.kind, out.cost.micros) == ("estimated", 12_500)
    # History is not rewritten: the earlier call stays unknown.
    kinds = [r.cost_kind for r in await _rows(db, user.id)]
    assert kinds == ["unknown", "estimated"]

    r = await client.delete(f"/api/admin/usage/prices/{provider.id}/test-model", headers=_auth(user))
    assert r.status_code == 200
    out = await record_call(db, user_id=user.id, source="chat", provider_id=provider.id, provider_type=provider.type,
                            model_id="test-model", input_tokens=1, output_tokens=1)
    assert out.cost.kind == "unknown"


async def test_the_display_currency_is_an_admin_setting_not_a_constant(db, user, client):
    r = await client.get("/api/usage/display", headers=_auth(user))
    assert r.status_code == 200 and (r.json()["currency"], r.json()["rate"]) == (None, None)

    r = await client.patch("/api/admin/app-settings", headers=_auth(user),
                           json={"display_currency": "aud", "display_currency_rate": 1.52})
    assert r.status_code == 200, r.text
    assert (r.json()["display_currency"], r.json()["display_currency_rate"]) == ("AUD", 1.52)
    assert (await client.get("/api/usage/display", headers=_auth(user))).json()["rate"] == 1.52
    # Clearing the rate clears both: back to USD only.
    r = await client.patch("/api/admin/app-settings", headers=_auth(user), json={"display_currency_rate": None})
    assert (r.json()["display_currency"], r.json()["display_currency_rate"]) == (None, None)


def test_usage_blocks_are_read_for_cached_reasoning_and_byok_cost():
    from app.models_config.provider import _usage_event

    # OpenAI shape, as the SDK hands it over (objects) and as extras (dicts).
    ev = _usage_event(SimpleNamespace(
        prompt_tokens=1000, completion_tokens=300, total_tokens=1300, cost=0.01,
        prompt_tokens_details=SimpleNamespace(cached_tokens=600),
        completion_tokens_details={"reasoning_tokens": 120},
    ))
    assert (ev.cached_tokens, ev.reasoning_tokens, ev.cost_usd) == (600, 120, 0.01)
    # DeepSeek puts the cache hit on the block itself.
    ev = _usage_event(SimpleNamespace(prompt_tokens=10, completion_tokens=1, model_extra={"prompt_cache_hit_tokens": 7}))
    assert (ev.cached_tokens, ev.reasoning_tokens, ev.cost_usd) == (7, None, None)
    # Own key behind OpenRouter: its fee plus what the upstream provider charged.
    ev = _usage_event(SimpleNamespace(prompt_tokens=10, completion_tokens=1, cost=0.001, model_extra={
        "is_byok": True, "cost_details": {"upstream_inference_cost": 0.02}}))
    assert round(ev.cost_usd, 6) == 0.021
    # Not BYOK: the upstream figure is already inside ``cost``.
    ev = _usage_event(SimpleNamespace(prompt_tokens=10, completion_tokens=1, cost=0.03, model_extra={
        "is_byok": False, "cost_details": {"upstream_inference_cost": 0.02}}))
    assert ev.cost_usd == 0.03
