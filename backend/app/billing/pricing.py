"""What a call cost: the price table and the one cost function.

Every cost Promptly shows is one of four KINDS, and the kind is stored
with the amount so nothing has to guess later:

* ``reported``  — the provider sent the dollar figure with the reply
  (OpenRouter does). Used as is.
* ``estimated`` — tokens x a price from ``model_prices``. An estimate: the
  provider's bill is the truth (prices lag, discounts and rounding differ).
* ``free``      — a local model (Ollama), or a price of zero.
* ``unknown``   — the provider reported no cost and there is no price for
  the model. Stored as NULL, never as 0.

Prices come from two places. ``catalog`` rows are copied from the model
list a provider publishes (only OpenRouter-style catalogs carry prices) and
refreshed daily by the arq worker. ``manual`` rows are typed in by an admin
for providers that publish none (OpenAI, Anthropic, Gemini, DeepSeek
direct); a manual row always wins, and a manual row for model ``*`` covers
every model of that provider. No prices are built into the code.

Units: USD micros per million tokens (``3_000_000`` = $3.00 / 1M tokens),
integers throughout.
"""
from __future__ import annotations

import logging
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.billing.models import ModelPrice

logger = logging.getLogger("promptly.billing.pricing")

CostKind = Literal["reported", "estimated", "free", "unknown"]

# Provider types that run on the owner's own hardware: no bill per call.
# An admin who points one at a paid host sets a manual price, which wins.
# "computer" is the agents on a person's own PC, on that person's own
# subscriptions: nothing is billed to this server.
FREE_PROVIDER_TYPES: frozenset[str] = frozenset({"ollama", "local", "computer"})

ANY_MODEL = "*"
_MTOK = 1_000_000


@dataclass(frozen=True, slots=True)
class Price:
    input: int
    output: int
    cached_input: int | None
    source: str  # "manual" | "catalog"
    fetched_at: datetime | None = None

    @property
    def is_free(self) -> bool:
        return self.input == 0 and self.output == 0 and not self.cached_input


@dataclass(frozen=True, slots=True)
class Cost:
    """``micros`` is None exactly when ``kind`` is "unknown"."""

    micros: int | None
    kind: CostKind


class PriceBook:
    """The price table in memory, keyed for the lookup order."""

    def __init__(self, rows: list[ModelPrice] | None = None) -> None:
        self._rows: dict[tuple[uuid.UUID, str, str], Price] = {}
        for r in rows or []:
            self._rows[(r.provider_id, r.model_id, r.source)] = Price(
                input=int(r.input_micros_per_mtok),
                output=int(r.output_micros_per_mtok),
                cached_input=(
                    int(r.cached_input_micros_per_mtok) if r.cached_input_micros_per_mtok is not None else None
                ),
                source=r.source,
                fetched_at=r.fetched_at,
            )

    def manual(self, provider_id: uuid.UUID | None, model_id: str | None) -> Price | None:
        if provider_id is None:
            return None
        if model_id:
            hit = self._rows.get((provider_id, model_id, "manual"))
            if hit is not None:
                return hit
        return self._rows.get((provider_id, ANY_MODEL, "manual"))

    def catalog(self, provider_id: uuid.UUID | None, model_id: str | None) -> Price | None:
        if provider_id is None or not model_id:
            return None
        return self._rows.get((provider_id, model_id, "catalog"))

    def lookup(self, provider_id: uuid.UUID | None, model_id: str | None) -> Price | None:
        """Manual for the model, manual for the whole provider, then catalog."""
        return self.manual(provider_id, model_id) or self.catalog(provider_id, model_id)


def usd_to_micros(usd: float | Decimal | None) -> int | None:
    if usd is None:
        return None
    try:
        return max(0, int(round(float(usd) * 1_000_000)))
    except (TypeError, ValueError):
        return None


def tokens_cost_micros(price: Price, *, input_tokens: int, output_tokens: int, cached_tokens: int | None) -> int:
    """tokens x price, in whole micros (rounded to the nearest).

    ``cached_tokens`` is the part of ``input_tokens`` read from the prompt
    cache: charged at the cached rate when the price has one, else at the
    normal input rate. Reasoning tokens are already inside
    ``output_tokens`` and are charged as output, which is how every
    provider this app talks to bills them.
    """
    inp = max(0, int(input_tokens or 0))
    out = max(0, int(output_tokens or 0))
    cached = min(inp, max(0, int(cached_tokens or 0)))
    cached_rate = price.cached_input if price.cached_input is not None else price.input
    total = (inp - cached) * price.input + cached * cached_rate + out * price.output
    return (total + _MTOK // 2) // _MTOK


def cost_of(
    book: PriceBook,
    *,
    provider_id: uuid.UUID | None,
    provider_type: str | None,
    model_id: str | None,
    input_tokens: int = 0,
    output_tokens: int = 0,
    cached_tokens: int | None = None,
    reported_cost_usd: float | None = None,
    tokens_estimated: bool = False,
    free: bool = False,
) -> Cost:
    """The cost of one call, and what kind of figure it is.

    Order: what the provider reported; then a manual price; then "free" for
    local providers; then the catalog price; else unknown. ``free=True`` is
    for services that are local by construction (the bundled speech and
    search containers).
    """
    if free:
        return Cost(0, "free")
    # A reported figure next to token counts we had to guess can't happen
    # (both arrive in the same usage block), but if the counts are a guess
    # the cost is too.
    if reported_cost_usd is not None and not tokens_estimated:
        return Cost(usd_to_micros(reported_cost_usd) or 0, "reported")
    price = book.manual(provider_id, model_id)
    if price is None and (provider_type or "") in FREE_PROVIDER_TYPES:
        return Cost(0, "free")
    if price is None:
        price = book.catalog(provider_id, model_id)
    if price is None:
        return Cost(None, "unknown")
    if price.is_free:
        return Cost(0, "free")
    return Cost(
        tokens_cost_micros(
            price, input_tokens=input_tokens, output_tokens=output_tokens, cached_tokens=cached_tokens
        ),
        "estimated",
    )


def worst_case_micros(
    book: PriceBook,
    *,
    provider_id: uuid.UUID | None,
    provider_type: str | None,
    model_id: str | None,
    input_tokens: int,
    max_output_tokens: int,
) -> int | None:
    """The most a call can cost: every input token at the full rate plus
    the whole output allowance. ``None`` when the model has no price (the
    caller decides whether an unpriced call may run at all)."""
    price = book.manual(provider_id, model_id)
    if price is None and (provider_type or "") in FREE_PROVIDER_TYPES:
        return 0
    if price is None:
        price = book.catalog(provider_id, model_id)
    if price is None:
        return None
    return tokens_cost_micros(price, input_tokens=input_tokens, output_tokens=max_output_tokens, cached_tokens=0)


# --------------------------------------------------------------------
# Loading (cached: the cost function runs on every call)
# --------------------------------------------------------------------
_CACHE_SECONDS = 60.0
_cache: tuple[float, PriceBook] | None = None


def invalidate_price_cache() -> None:
    global _cache
    _cache = None


async def load_price_book(db: AsyncSession | None = None, *, fresh: bool = False) -> PriceBook:
    """The price table, re-read at most once a minute per process (the
    worker and the backend each hold their own copy, so an edit reaches the
    other within a minute)."""
    global _cache
    now = time.monotonic()
    if not fresh and _cache is not None and now - _cache[0] < _CACHE_SECONDS:
        return _cache[1]
    if db is not None:
        rows = list((await db.execute(select(ModelPrice))).scalars())
    else:
        from app.database import SessionLocal

        async with SessionLocal() as own:
            rows = list((await own.execute(select(ModelPrice))).scalars())
    book = PriceBook(rows)
    _cache = (now, book)
    return book


# --------------------------------------------------------------------
# Catalog prices
# --------------------------------------------------------------------
def _per_token_to_micros_per_mtok(value: Any) -> int | None:
    """A catalog price (USD for ONE token, usually a string such as
    "0.000003") as micros per million tokens. ``None`` for anything that
    isn't a plain non-negative number (OpenRouter uses -1 for "varies")."""
    if value is None or isinstance(value, bool):
        return None
    try:
        d = Decimal(str(value).strip())
    except (InvalidOperation, ValueError):
        return None
    if not d.is_finite() or d < 0:
        return None
    return int((d * Decimal(1_000_000) * Decimal(_MTOK)).to_integral_value())


def parse_catalog_pricing(pricing: Any) -> tuple[int, int, int | None] | None:
    """``(input, output, cached_input)`` from one catalog entry's
    ``pricing`` block, or ``None`` when it has no usable token prices.

    Only the OpenRouter shape is trusted: ``prompt`` and ``completion`` in
    USD per token, ``input_cache_read`` when the model has a cache rate.
    Other shapes are skipped (a wrong guess at their units would be a wrong
    bill), which leaves the model "unknown" until an admin prices it.
    """
    if not isinstance(pricing, dict):
        return None
    inp = _per_token_to_micros_per_mtok(pricing.get("prompt"))
    out = _per_token_to_micros_per_mtok(pricing.get("completion"))
    if inp is None or out is None:
        return None
    return inp, out, _per_token_to_micros_per_mtok(pricing.get("input_cache_read"))


async def sync_catalog_prices(db: AsyncSession, provider: Any, catalog: list[dict[str, Any]] | None = None) -> int:
    """Copy the prices in a provider's model list into ``model_prices``.

    Catalog rows for models that are no longer listed, or no longer carry a
    price, are removed (a stale price is worse than "unknown"). Manual rows
    are never touched. Returns how many catalog prices the provider has
    now. The caller commits.
    """
    models = catalog if catalog is not None else (provider.models or [])
    now = datetime.now(timezone.utc)
    seen: list[str] = []
    for m in models:
        if not isinstance(m, dict) or not m.get("id"):
            continue
        parsed = parse_catalog_pricing(m.get("pricing"))
        if parsed is None:
            continue
        model_id = str(m["id"])[:255]
        seen.append(model_id)
        stmt = pg_insert(ModelPrice).values(
            id=uuid.uuid4(),
            provider_id=provider.id,
            model_id=model_id,
            source="catalog",
            input_micros_per_mtok=parsed[0],
            output_micros_per_mtok=parsed[1],
            cached_input_micros_per_mtok=parsed[2],
            fetched_at=now,
        )
        await db.execute(
            stmt.on_conflict_do_update(
                constraint="uq_model_prices_key",
                set_={
                    "input_micros_per_mtok": parsed[0],
                    "output_micros_per_mtok": parsed[1],
                    "cached_input_micros_per_mtok": parsed[2],
                    "fetched_at": now,
                },
            )
        )
    gone = delete(ModelPrice).where(ModelPrice.provider_id == provider.id, ModelPrice.source == "catalog")
    if seen:
        gone = gone.where(ModelPrice.model_id.notin_(seen))
    await db.execute(gone)
    invalidate_price_cache()
    return len(seen)


async def refresh_all_catalog_prices() -> dict[str, int]:
    """The daily job: ask every enabled provider for its model list again
    and copy the prices. A provider that can't be reached keeps the prices
    it had (and their older "as of" date). Only prices are written: the
    saved model list, and which models are switched on, are left alone.
    """
    from app.database import SessionLocal
    from app.models_config.models import ModelProvider
    from app.models_config.provider import model_router

    out = {"providers": 0, "prices": 0, "failed": 0}
    async with SessionLocal() as db:
        providers = list(
            (await db.execute(select(ModelProvider).where(ModelProvider.enabled.is_(True)))).scalars()
        )
        for provider in providers:
            if provider.type in FREE_PROVIDER_TYPES:
                continue
            try:
                catalog = await model_router.list_models(provider)
            except Exception as exc:  # noqa: BLE001 — one dead provider must not stop the rest
                out["failed"] += 1
                logger.warning("Price refresh: %s (%s) did not answer: %s", provider.name, provider.type, exc)
                continue
            out["providers"] += 1
            out["prices"] += await sync_catalog_prices(db, provider, catalog)
            await db.commit()
    return out


__all__ = [
    "ANY_MODEL",
    "Cost",
    "CostKind",
    "FREE_PROVIDER_TYPES",
    "Price",
    "PriceBook",
    "cost_of",
    "invalidate_price_cache",
    "load_price_book",
    "parse_catalog_pricing",
    "refresh_all_catalog_prices",
    "sync_catalog_prices",
    "tokens_cost_micros",
    "usd_to_micros",
    "worst_case_micros",
]
