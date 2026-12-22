"""Admin: model prices (``/api/admin/usage/prices``).

The price table behind every ESTIMATED cost. Server configuration only:
which models have a price, where it came from and when. The "recent
calls" counts are fleet-wide totals per model (the same class of number
as the admin Analytics by-model table), never per person.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import require_admin
from app.auth.models import User
from app.billing import pricing
from app.billing.models import ModelPrice, UsageLedger
from app.database import get_db
from app.models_config.models import PERSONAL_TYPE, ModelProvider, shared_pool

router = APIRouter()

_RECENT_DAYS = 30


class PriceOut(BaseModel):
    """USD for one million tokens."""

    input_usd_per_mtok: float
    output_usd_per_mtok: float
    cached_input_usd_per_mtok: float | None = None
    # When it was read from the provider (catalog) or saved (manual).
    as_of: datetime | None = None


class ModelPriceRow(BaseModel):
    model_config = ConfigDict(protected_namespaces=())

    provider_id: uuid.UUID
    provider_name: str
    provider_type: str
    # ``*`` = a manual price for every model of the provider.
    model_id: str
    display_name: str | None = None
    catalog: PriceOut | None = None
    manual: PriceOut | None = None
    # What a call to this model is costed with right now.
    effective: Literal["manual", "catalog", "free", "reported", "unknown"]
    # Fleet-wide calls in the last 30 days, and how many had no known cost.
    recent_calls: int = 0
    recent_unknown_calls: int = 0


class PricesOut(BaseModel):
    rows: list[ModelPriceRow]
    # The oldest catalog "as of" among the rows (None if there are none):
    # how stale the automatic prices might be.
    catalog_oldest: datetime | None = None


class ManualPriceIn(BaseModel):
    model_config = ConfigDict(protected_namespaces=())

    provider_id: uuid.UUID
    model_id: str = Field(min_length=1, max_length=255)
    input_usd_per_mtok: float = Field(ge=0, le=100_000)
    output_usd_per_mtok: float = Field(ge=0, le=100_000)
    cached_input_usd_per_mtok: float | None = Field(default=None, ge=0, le=100_000)


def _out(p: pricing.Price | None) -> PriceOut | None:
    if p is None:
        return None
    return PriceOut(
        input_usd_per_mtok=p.input / 1_000_000,
        output_usd_per_mtok=p.output / 1_000_000,
        cached_input_usd_per_mtok=None if p.cached_input is None else p.cached_input / 1_000_000,
        as_of=p.fetched_at,
    )


def _micros(usd: float | None) -> int | None:
    return None if usd is None else int(round(usd * 1_000_000))


@router.get("/prices", response_model=PricesOut)
async def list_prices(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_admin),
) -> PricesOut:
    """The models that matter for cost: every model called in the last 30
    days, every model with a manual price, and each provider's switched-on
    models. (A provider's whole catalog can be hundreds of models; the
    rest are priced the same way when they are first used.)"""
    providers = list((await db.execute(select(ModelProvider).where(shared_pool()))).scalars())
    by_id = {p.id: p for p in providers}
    book = await pricing.load_price_book(db, fresh=True)

    since = (datetime.now(timezone.utc) - timedelta(days=_RECENT_DAYS)).date()
    used = (
        await db.execute(
            select(
                UsageLedger.provider_id,
                UsageLedger.model_id,
                func.count(),
                func.count().filter(UsageLedger.cost_kind == "unknown"),
                func.count().filter(UsageLedger.cost_kind == "reported"),
            )
            .where(
                UsageLedger.day >= since,
                UsageLedger.provider_id.is_not(None),
                UsageLedger.model_id.is_not(None),
            )
            .group_by(UsageLedger.provider_id, UsageLedger.model_id)
        )
    ).all()
    calls = {(r[0], r[1]): (int(r[2]), int(r[3]), int(r[4])) for r in used}

    keys: set[tuple[uuid.UUID, str]] = {k for k in calls if k[0] in by_id}
    manual_rows = list(
        (await db.execute(select(ModelPrice).where(ModelPrice.source == "manual"))).scalars()
    )
    keys |= {(m.provider_id, m.model_id) for m in manual_rows if m.provider_id in by_id}
    names: dict[tuple[uuid.UUID, str], str] = {}
    for p in providers:
        for m in p.models or []:
            if isinstance(m, dict) and m.get("id"):
                names[(p.id, str(m["id"]))] = str(m.get("display_name") or m["id"])
        if p.enabled and p.enabled_models:
            keys |= {(p.id, str(mid)) for mid in p.enabled_models}

    rows: list[ModelPriceRow] = []
    oldest: datetime | None = None
    for provider_id, model_id in keys:
        p = by_id[provider_id]
        manual = book._rows.get((provider_id, model_id, "manual"))  # noqa: SLF001 — exact row, no wildcard
        catalog = book.catalog(provider_id, model_id) if model_id != pricing.ANY_MODEL else None
        n, unknown, reported = calls.get((provider_id, model_id), (0, 0, 0))
        effective_price = book.manual(provider_id, model_id)
        if effective_price is not None:
            effective = "manual"
        elif p.type in pricing.FREE_PROVIDER_TYPES:
            effective = "free"
        elif catalog is not None:
            effective = "free" if catalog.is_free else "catalog"
        elif n and reported == n:
            # No price needed: the provider sends the cost with each reply.
            effective = "reported"
        else:
            effective = "unknown"
        if catalog is not None and catalog.fetched_at is not None:
            oldest = catalog.fetched_at if oldest is None else min(oldest, catalog.fetched_at)
        rows.append(
            ModelPriceRow(
                provider_id=provider_id,
                provider_name=p.name,
                provider_type=p.type,
                model_id=model_id,
                display_name=names.get((provider_id, model_id)),
                catalog=_out(catalog),
                manual=_out(manual),
                effective=effective,  # type: ignore[arg-type]
                recent_calls=n,
                recent_unknown_calls=unknown,
            )
        )
    # Unknown first (they need a price), then the busiest.
    rows.sort(key=lambda r: (r.effective != "unknown", -r.recent_calls, r.provider_name, r.model_id))
    return PricesOut(rows=rows, catalog_oldest=oldest)


@router.put("/prices", response_model=ModelPriceRow)
async def set_manual_price(
    payload: ManualPriceIn,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(require_admin),
) -> ModelPriceRow:
    """Save a price typed in by an admin (USD per million tokens). It wins
    over the catalog price from now on; calls already recorded keep the
    cost they were recorded with. ``model_id`` ``*`` prices every model of
    the provider; a price of 0 marks the model as free."""
    provider = await db.get(ModelProvider, payload.provider_id)
    if provider is None or provider.type == PERSONAL_TYPE:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Provider not found")
    now = datetime.now(timezone.utc)
    values = dict(
        input_micros_per_mtok=_micros(payload.input_usd_per_mtok),
        output_micros_per_mtok=_micros(payload.output_usd_per_mtok),
        cached_input_micros_per_mtok=_micros(payload.cached_input_usd_per_mtok),
        fetched_at=now,
        updated_by=admin.id,
    )
    await db.execute(
        pg_insert(ModelPrice)
        .values(
            id=uuid.uuid4(), provider_id=provider.id, model_id=payload.model_id.strip(), source="manual", **values
        )
        .on_conflict_do_update(constraint="uq_model_prices_key", set_=values)
    )
    await db.commit()
    pricing.invalidate_price_cache()
    book = await pricing.load_price_book(db, fresh=True)
    model_id = payload.model_id.strip()
    return ModelPriceRow(
        provider_id=provider.id,
        provider_name=provider.name,
        provider_type=provider.type,
        model_id=model_id,
        catalog=_out(book.catalog(provider.id, model_id)),
        manual=_out(book.manual(provider.id, model_id)),
        effective="manual",
    )


@router.delete("/prices/{provider_id}/{model_id:path}")
async def clear_manual_price(
    provider_id: uuid.UUID,
    model_id: str,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_admin),
) -> dict[str, bool]:
    """Remove a manual price: the model goes back to its catalog price, or
    to "unknown" if it has none."""
    await db.execute(
        delete(ModelPrice).where(
            ModelPrice.provider_id == provider_id,
            ModelPrice.model_id == model_id,
            ModelPrice.source == "manual",
        )
    )
    await db.commit()
    pricing.invalidate_price_cache()
    return {"ok": True}


@router.post("/prices/refresh")
async def refresh_prices(_: User = Depends(require_admin)) -> dict[str, int]:
    """Re-read every enabled provider's model list now and copy its prices
    (the same thing the worker does once a day)."""
    return await pricing.refresh_all_catalog_prices()


__all__ = ["router"]
