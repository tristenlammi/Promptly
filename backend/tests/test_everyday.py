"""The thirty everyday requests (``evals/everyday``), with the pretend model.

Each goes through the real chat, provider layer and database. It passes when
what had to happen is in the database, nothing else is, and every tool the
script uses was there the moment it was needed: no request spends a step on
``more_tools``.
"""
from __future__ import annotations

from dataclasses import replace

import pytest

from app.chat.base_prompt import PROMPTLY_BASE_PROMPT
from evals.everyday.ask import ask
from evals.everyday.family import build
from evals.everyday.pretend import MODEL, Pretend, size
from evals.everyday.pretend import provider as pretend_provider
from evals.everyday.requests import REQUESTS
from evals.everyday.run import CALL_IN, CALL_OUT, _dollars, plan, table

from .test_calendar import client  # noqa: F401


@pytest.fixture
def pretend():
    p = Pretend()
    p.url = p.start()  # type: ignore[attr-defined]
    yield p
    p.stop()


@pytest.mark.parametrize("request_", REQUESTS, ids=lambda r: r.name)
async def test_it_gets_done(db, client, pretend, request_):  # noqa: F811
    provider = await pretend_provider(db, pretend.url)
    who = await build(db)
    got = await ask(client, db, who, request_, provider_id=provider, model_id=MODEL, wait_s=30)
    assert pretend.missing == [], f"not offered at once: {pretend.missing}"
    assert got.problems == [], f"{got.answers} {got.outcome.tools if got.outcome else ''}"
    # What a message costs: the tools and what's said about them.
    first = pretend.bodies[0]
    guidance = first["messages"][0]["content"].split(PROMPTLY_BASE_PROMPT.strip()[:60])[0]
    assert guidance.startswith("Tools you can call this turn:")
    cost = size({"tools": first["tools"]}) + len(guidance) // 4
    assert cost < 3_000, f"{cost} tokens of tools and guidance"
    # The estimate the real run prints beforehand is on the careful side.
    assert all(size(b) < CALL_IN for b in pretend.bodies)


def test_the_plan_is_said_before_anything_is_sent():
    price = {"input_micros_per_mtok": 1_000_000, "output_micros_per_mtok": 5_000_000}
    text = plan(list(REQUESTS), price, "some-model", 150)
    calls = sum(len(s) for r in REQUESTS for s in r.script)
    assert f"About {calls} calls" in text and "It stops at 150 calls" in text
    assert _dollars(price, 1_000_000, 0) == 1.0 and f"${calls * CALL_IN / 1e6 + calls * CALL_OUT * 5 / 1e6:.2f}" in text
    assert "No price is known" in plan(list(REQUESTS), None, "some-model", 150)


async def test_a_failed_request_is_told_apart(db, client):  # noqa: F811
    """A model that says it's done without doing it doesn't pass."""
    p = Pretend((replace(REQUESTS[0], script=(["All done!"],)),))
    provider = await pretend_provider(db, p.start())
    try:
        got = await ask(client, db, await build(db), REQUESTS[0], provider_id=provider, model_id=MODEL, wait_s=30)
    finally:
        p.stop()
    assert not got.passed and any("Sam wasn't told" in x for x in got.problems)
    assert "0/1" in table([got]) and "dentist-and-sam" in table([got])
