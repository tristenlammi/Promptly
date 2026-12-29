"""The thirty requests against a real model, with one command.

In the backend container of a test copy::

    python -m evals.everyday                  what it would take and cost; sends nothing
    python -m evals.everyday --go             run it on the copy's default chat model
    python -m evals.everyday --go --model claude-haiku --only dentist
    python -m evals.everyday --go --pretend   the pretend model, for free

The model and its key are what an admin entered under Admin → Models; the key
stays encrypted and is never shown. Nothing of the copy itself is read beyond
that or changed: the family lives in a throwaway database, which is removed
at the end, and there is nobody in it to write to.

A request is counted each time a model is asked for anything. At ``--limit``
the run stops and says so.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import tempfile
from typing import Any

# What one call takes, measured with the pretend model (tests/test_everyday.py
# keeps this honest): the tools, the guidance and the chat; and an answer.
CALL_IN, CALL_OUT = 5_000, 150
LIMIT = 150


def _args(argv: list[str] | None) -> argparse.Namespace:
    p = argparse.ArgumentParser(prog="python -m evals.everyday", description="Thirty everyday requests against a model.")
    p.add_argument("--go", action="store_true", help="really run it (without this it only says what it would cost)")
    p.add_argument("--model", default="", help="part of the model's name or id (default: the default chat model)")
    p.add_argument("--only", default="", help="only the requests with this in their name (several: a,b)")
    p.add_argument("--limit", type=int, default=LIMIT, help=f"most times a model may be asked, over the whole run (default {LIMIT})")
    p.add_argument("--pretend", action="store_true", help="use the pretend model: free, and it plays the scripts")
    p.add_argument("--answers", action="store_true", help="also print what was answered")
    return p.parse_args(argv)


def _dsn(url: str) -> str:
    return url.replace("postgresql+asyncpg://", "postgresql://")


async def _model(source: str, want: str) -> tuple[dict[str, Any], str, list[dict[str, Any]]]:
    """The provider's row (key still encrypted), the model and its prices."""
    import asyncpg

    conn = await asyncpg.connect(_dsn(source))
    try:
        rows = [json.loads(r[0]) for r in await conn.fetch("select to_jsonb(p) from model_providers p where enabled order by created_at")]
        row = await conn.fetchrow("select default_chat_provider_id::text as p, default_chat_model_id as m from app_settings limit 1")
        prices = [json.loads(r[0]) for r in await conn.fetch("select to_jsonb(p) from model_prices p")]
    finally:
        await conn.close()
    choices = [(p, str(m.get("id"))) for p in rows for m in p.get("models") or [] if p.get("enabled_models") is None or m.get("id") in p["enabled_models"]]
    if want:
        hits = [(p, m) for p, m in choices if m.lower() == want.lower()] or [(p, m) for p, m in choices if want.lower() in m.lower()]
    else:
        hits = [(p, m) for p, m in choices if row and p["id"] == row["p"] and m == row["m"]]
    if len(hits) != 1:
        there = ", ".join(sorted({m for _p, m in (hits or choices)})[:20]) or "none: an admin adds one under Admin → Models"
        said = f"“{want}” fits {len(hits)} models" if want else "There's no default chat model"
        raise SystemExit(f"{said}. Name one with --model. There are: {there}")
    p, m = hits[0]
    return p, m, [x for x in prices if x["provider_id"] == p["id"] and x["model_id"] in (m, "*")]


def _price(prices: list[dict[str, Any]]) -> dict[str, Any] | None:
    ranked = sorted(prices, key=lambda x: (x["source"] != "manual", x["model_id"] == "*"))
    return ranked[0] if ranked else None


def _dollars(price: dict[str, Any] | None, tokens_in: int, tokens_out: int) -> float | None:
    if price is None:
        return None
    return (tokens_in * price["input_micros_per_mtok"] + tokens_out * price["output_micros_per_mtok"]) / 1e12


def _money(v: float | None) -> str:
    return "unknown" if v is None else f"${v:.4f}" if v < 0.1 else f"${v:.2f}"


def plan(requests: list[Any], price: dict[str, Any] | None, model: str, limit: int) -> str:
    calls = sum(len(steps) for r in requests for steps in r.script)
    most = min(limit, calls * 2)
    return "\n".join([
        f"{len(requests)} requests to {model}.",
        f"About {calls} calls: {calls * CALL_IN:,} tokens in and {calls * CALL_OUT:,} out, cost {_money(_dollars(price, calls * CALL_IN, calls * CALL_OUT))}.",
        f"If it takes twice the steps: {most} calls, {most * CALL_IN:,} tokens in, cost {_money(_dollars(price, most * CALL_IN, most * CALL_OUT))}.",
        f"It stops at {limit} calls (--limit), whatever happens.",
        *([] if price else ["No price is known for this model here: look it up with its provider."]),
        "A model that thinks first writes more than this.",
    ])


def table(results: list[Any]) -> str:
    rows = [("", "request", "steps", "tokens in", "out", "cost", "seconds", "tools")]
    for r in results:
        tools = ", ".join(dict.fromkeys(r.outcome.tools)) if r.outcome else ""
        rows.append(("ok" if r.passed else "NO", r.request.name, str(r.calls), f"{r.tokens_in:,}", f"{r.tokens_out:,}", _money(r.cost), f"{r.seconds:.0f}", tools or "-"))
    known = [r.cost for r in results if r.cost is not None]
    rows.append((
        f"{sum(r.passed for r in results)}/{len(results)}", "together", str(sum(r.calls for r in results)), f"{sum(r.tokens_in for r in results):,}",
        f"{sum(r.tokens_out for r in results):,}", _money(sum(known) if len(known) == len(results) else None), f"{sum(r.seconds for r in results):.0f}", "",
    ))
    wide = [max(len(x[i]) for x in rows) for i in range(7)]
    lines = ["  ".join([*(c.ljust(wide[i]) if i < 2 else c.rjust(wide[i]) for i, c in enumerate(x[:7])), x[7]]).rstrip() for x in rows]
    lines.insert(1, "-" * max(map(len, lines)))
    lines.insert(-1, "-" * len(lines[1]))
    wrong = [f"\n{r.request.name}: “{r.request.says[-1]}”\n" + "\n".join(f"  - {p}" for p in r.problems) for r in results if not r.passed]
    return "\n".join(lines) + ("\n" + "\n".join(wrong) if wrong else "")


async def _empty(conn: Any) -> None:
    """Take everything out but the model."""
    names = [r[0] for r in await conn.fetch(
        "select tablename from pg_tables where schemaname = 'public' and tablename not in ('alembic_version', 'model_providers', 'model_prices')"
    )]
    async with conn.transaction():
        await conn.execute("set local session_replication_role = replica")
        for n in names:
            if await conn.fetchval(f'select 1 from "{n}" limit 1'):
                await conn.execute(f'delete from "{n}"')


async def _run(args: argparse.Namespace, requests: list[Any], source: str, provider: dict[str, Any] | None, model: str, prices: list[dict[str, Any]]) -> list[Any]:
    """Everything after the database exists: this imports the app."""
    import asyncpg
    import httpx

    from app import rate_limit
    from app.database import SessionLocal, engine
    from app.main import app
    from app.models_config.provider import ModelRouter, ProviderError
    from evals.everyday.ask import ask
    from evals.everyday.family import build
    from evals.everyday.pretend import Pretend
    from evals.everyday.pretend import provider as pretend_provider

    rate_limit._settings.RATE_LIMIT_ENABLED = False
    pretend = None
    conn = await asyncpg.connect(_dsn(os.environ["DATABASE_URL"]))
    try:
        await _empty(conn)
        await conn.execute("delete from model_providers")
        if args.pretend:
            pretend = Pretend()
            async with SessionLocal() as db:
                provider_id = await pretend_provider(db, pretend.start())
        else:
            import uuid

            assert provider is not None
            for table_, rows in (("model_providers", [{**provider, "user_id": None}]), ("model_prices", prices)):
                for r in rows:
                    await conn.execute(f"insert into {table_} select * from jsonb_populate_record(null::{table_}, $1::jsonb)", json.dumps(r))
            provider_id = uuid.UUID(provider["id"])

        asked, real = [0], ModelRouter._provider_stream

        async def counted(self: Any, **kw: Any) -> Any:
            if asked[0] >= args.limit:
                raise ProviderError(f"the run's limit of {args.limit} calls was reached")
            asked[0] += 1
            async for ev in real(self, **kw):
                yield ev

        ModelRouter._provider_stream = counted  # type: ignore[method-assign]
        results = []
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://everyday") as client:
                for i, r in enumerate(requests, 1):
                    if asked[0] >= args.limit:
                        print(f"\nStopped: {args.limit} calls were made (--limit). {len(requests) - i + 1} requests weren't tried.")
                        break
                    await _empty(conn)
                    async with SessionLocal() as db:
                        got = await ask(client, db, await build(db), r, provider_id=provider_id, model_id=model)
                    results.append(got)
                    print(f"{i:>2}/{len(requests)}  {'ok' if got.passed else 'NO'}  {r.name}", flush=True)
                    if got.failed and got.calls == 0:
                        print(f"\nStopped: {got.failed}")
                        break
                    if args.answers:
                        print("\n".join(f"       {a}" for a in got.answers))
        finally:
            ModelRouter._provider_stream = real  # type: ignore[method-assign]
        return results
    finally:
        if pretend is not None:
            pretend.stop()
        await conn.close()
        from app.background import _background_tasks

        from app.redis_client import close_redis

        for t in list(_background_tasks):
            t.cancel()
        await asyncio.gather(*_background_tasks, return_exceptions=True)
        await close_redis()
        await engine.dispose()


async def _database(source: str, name: str, *, make: bool) -> None:
    import asyncpg

    conn = await asyncpg.connect(_dsn(source))
    try:
        if make:
            await conn.execute(f'create database "{name}"')
        else:
            await conn.execute(f'drop database if exists "{name}" with (force)')
    finally:
        await conn.close()


def main(argv: list[str] | None = None) -> int:
    import warnings

    from evals.everyday.requests import REQUESTS

    warnings.filterwarnings("ignore", module="pydantic")
    args = _args(argv)
    wanted = [w.strip() for w in args.only.split(",") if w.strip()]
    requests = [r for r in REQUESTS if not wanted or any(w in r.name for w in wanted)]
    if not requests:
        raise SystemExit("No request is called that. There are: " + ", ".join(r.name for r in REQUESTS))
    source = os.environ.get("DATABASE_URL", "")
    if not source:
        raise SystemExit("Run this in the backend container of a test copy (no DATABASE_URL here).")
    if args.pretend:
        from evals.everyday.pretend import MODEL

        provider, model, prices = None, MODEL, []
    else:
        provider, model, prices = asyncio.run(_model(source, args.model))
    print(plan(requests, None if args.pretend else _price(prices), model, args.limit))
    if not args.go:
        print("\nNothing was sent. Add --go to run it.")
        return 0

    name = f"everyday_{os.getpid()}"
    # The app reads these when it's first imported: from here on it sees only the throwaway.
    os.environ["DATABASE_URL"] = source.rsplit("/", 1)[0] + f"/{name}"
    os.environ["REDIS_URL"] = os.environ.get("REDIS_URL", "redis://redis:6379/0").rsplit("/", 1)[0] + "/8"
    print("\nMaking a throwaway database…", flush=True)
    asyncio.run(_database(source, name, make=True))
    try:
        with tempfile.TemporaryDirectory(prefix="everyday-") as files:
            os.environ["PROMPTLY_UPLOAD_ROOT"] = files
            import logging

            from app.bootstrap import run_migrations

            run_migrations()
            # The run's own lines are what's worth reading here.
            logging.disable(logging.CRITICAL)
            results = asyncio.run(_run(args, requests, source, provider, model, prices))
    finally:
        asyncio.run(_database(source, name, make=False))
    print("\n" + table(results))
    return 0 if len(results) == len(requests) and all(r.passed for r in results) else 1


if __name__ == "__main__":
    sys.exit(main())
