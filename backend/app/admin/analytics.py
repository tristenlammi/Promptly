"""Admin analytics endpoints.

Backed by the ``usage_daily`` rollup for totals and trends and by the
per-call ``usage_ledger`` for the per-model and per-feature breakdowns
(one function writes both, so they add up). Everything here is a total:
per-model and per-feature figures are fleet-wide only, and the per-user
views are day totals, never what someone used a model for. All endpoints accept a ``days``
window (default 30) and gate on :func:`require_admin`.

Cost is stored as integer micros in the DB and returned as float
USD here so the frontend never has to think about the conversion.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.admin.schemas import (
    AnalyticsModelRow,
    AnalyticsSourceRow,
    AnalyticsSummary,
    AnalyticsTimeseriesPoint,
    AnalyticsUserRow,
)
from app.auth.deps import get_current_user
from app.auth.models import User
from app.billing import aggregates
from app.billing.aggregates import micros_to_usd as _micros_to_usd
from app.billing.aggregates import window_start as _window_start
from app.billing.models import UsageDaily, UsageLedger
from app.database import get_db

router = APIRouter()


def _analytics_scope(user: User) -> uuid.UUID | None:
    """Admin sees instance-wide analytics; anyone else 403. Single-tenant —
    always ``None`` (no org filter)."""
    if user.role == "admin":
        return None
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN, detail="Admin access required"
    )


@router.get("/analytics/summary", response_model=AnalyticsSummary)
async def analytics_summary(
    days: int = Query(default=30, ge=1, le=180),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> AnalyticsSummary:
    """Headline numbers: messages, tokens, cost, active users."""
    _analytics_scope(user)
    start = _window_start(days)
    today = datetime.now(timezone.utc).date()

    total_users = (
        await db.execute(select(func.count(User.id)))
    ).scalar_one()

    window_row = (
        await db.execute(
            select(
                func.coalesce(func.sum(UsageDaily.messages_sent), 0),
                func.coalesce(func.sum(UsageDaily.prompt_tokens), 0),
                func.coalesce(func.sum(UsageDaily.completion_tokens), 0),
                func.coalesce(func.sum(UsageDaily.cost_usd_micros), 0),
                func.count(func.distinct(UsageDaily.user_id)),
                func.coalesce(func.sum(UsageDaily.estimated_cost_micros), 0),
                func.coalesce(func.sum(UsageDaily.unknown_cost_calls), 0),
                func.coalesce(func.sum(UsageDaily.embedding_tokens), 0),
            ).where(UsageDaily.day >= start.date())
        )
    ).one()
    # Calls made for no one (no owner to bill): in the ledger, in nobody's
    # totals. Shown so the fleet figure isn't quietly short.
    orphan_row = (
        await db.execute(
            select(
                func.count(),
                func.coalesce(func.sum(UsageLedger.cost_micros), 0),
            ).where(UsageLedger.user_id.is_(None), UsageLedger.day >= start.date())
        )
    ).one()
    display = await aggregates.cost_display(db)

    today_row = (
        await db.execute(
            select(
                func.coalesce(func.sum(UsageDaily.messages_sent), 0),
                func.coalesce(func.sum(UsageDaily.cost_usd_micros), 0),
            ).where(UsageDaily.day == today)
        )
    ).one()

    return AnalyticsSummary(
        window_days=days,
        total_users=int(total_users or 0),
        active_users_window=int(window_row[4] or 0),
        messages_today=int(today_row[0] or 0),
        messages_window=int(window_row[0] or 0),
        prompt_tokens_window=int(window_row[1] or 0),
        completion_tokens_window=int(window_row[2] or 0),
        total_tokens_window=int((window_row[1] or 0) + (window_row[2] or 0)),
        cost_usd_today=_micros_to_usd(today_row[1]),
        cost_usd_window=_micros_to_usd(window_row[3]),
        estimated_cost_usd_window=_micros_to_usd(window_row[5]),
        unknown_cost_calls_window=int(window_row[6] or 0),
        embedding_tokens_window=int(window_row[7] or 0),
        unattributed_calls_window=int(orphan_row[0] or 0),
        unattributed_cost_usd_window=_micros_to_usd(orphan_row[1]),
        ledger_since=display.ledger_since,
        display_currency=display.currency,
        display_currency_rate=display.rate,
    )


@router.get(
    "/analytics/timeseries",
    response_model=list[AnalyticsTimeseriesPoint],
)
async def analytics_timeseries(
    days: int = Query(default=30, ge=1, le=180),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[AnalyticsTimeseriesPoint]:
    """Daily totals for the trend chart.

    Sums across users by day. Days with no usage are omitted (the
    frontend fills the gaps so the X axis stays continuous), which
    keeps the payload tiny on a quiet instance.
    """
    _analytics_scope(user)
    return await aggregates.timeseries(db, start=_window_start(days))


@router.get(
    "/analytics/users",
    response_model=list[AnalyticsUserRow],
)
async def analytics_users(
    days: int = Query(default=30, ge=1, le=180),
    limit: int = Query(default=100, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[AnalyticsUserRow]:
    """Per-user roll-up sorted by cost desc, then tokens desc.

    Joins ``users`` so a row with zero usage in the window still
    surfaces (left join) — handy for the admin to spot inactive
    accounts. Sort puts the costliest users first; ties broken by
    token volume so two zero-cost users still come back in a
    stable order.
    """
    _analytics_scope(user)
    start = _window_start(days)

    # Sub-aggregate per user inside the window so we can left-join
    # against the user table without fanning the user row count out.
    sub = (
        select(
            UsageDaily.user_id.label("user_id"),
            func.coalesce(func.sum(UsageDaily.messages_sent), 0).label("messages"),
            func.coalesce(func.sum(UsageDaily.prompt_tokens), 0).label("prompt_tokens"),
            func.coalesce(func.sum(UsageDaily.completion_tokens), 0).label("completion_tokens"),
            func.coalesce(func.sum(UsageDaily.cost_usd_micros), 0).label("cost_micros"),
            func.coalesce(func.sum(UsageDaily.estimated_cost_micros), 0).label("estimated_micros"),
            func.coalesce(func.sum(UsageDaily.unknown_cost_calls), 0).label("unknown_calls"),
            func.max(UsageDaily.updated_at).label("last_active"),
        )
        .where(UsageDaily.day >= start.date())
        .group_by(UsageDaily.user_id)
        .subquery()
    )

    stmt = (
        select(
            User.id,
            User.username,
            User.email,
            func.coalesce(sub.c.messages, 0),
            func.coalesce(sub.c.prompt_tokens, 0),
            func.coalesce(sub.c.completion_tokens, 0),
            func.coalesce(sub.c.cost_micros, 0),
            sub.c.last_active,
            func.coalesce(sub.c.estimated_micros, 0),
            func.coalesce(sub.c.unknown_calls, 0),
        )
        .outerjoin(sub, sub.c.user_id == User.id)
    )
    stmt = (
        stmt.order_by(
            func.coalesce(sub.c.cost_micros, 0).desc(),
            func.coalesce(sub.c.prompt_tokens + sub.c.completion_tokens, 0).desc(),
            User.username.asc(),
        )
        .limit(limit)
    )
    rows = (await db.execute(stmt)).all()

    return [
        AnalyticsUserRow(
            user_id=r[0],
            username=r[1],
            email=r[2],
            messages_window=int(r[3] or 0),
            prompt_tokens_window=int(r[4] or 0),
            completion_tokens_window=int(r[5] or 0),
            cost_usd_window=_micros_to_usd(r[6]),
            last_active_at=r[7],
            estimated_cost_usd_window=_micros_to_usd(r[8]),
            unknown_cost_calls_window=int(r[9] or 0),
        )
        for r in rows
    ]


@router.get(
    "/analytics/by-model",
    response_model=list[AnalyticsModelRow],
)
async def analytics_by_model(
    days: int = Query(default=30, ge=1, le=180),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[AnalyticsModelRow]:
    """Per-model breakdown for the whole server, from the usage ledger:
    every call to each model (not only chat replies), with what kind of
    figure its cost is. Fleet-wide only: there is no per-user version."""
    _analytics_scope(user)
    return await aggregates.by_model(db, start=_window_start(days))


@router.get(
    "/analytics/by-source",
    response_model=list[AnalyticsSourceRow],
)
async def analytics_by_source(
    days: int = Query(default=30, ge=1, le=180),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[AnalyticsSourceRow]:
    """Per-feature totals for the whole server (chat, helper agents,
    memory, embeddings, search…). Fleet-wide only, totals only."""
    _analytics_scope(user)
    return await aggregates.by_source(db, start=_window_start(days))


# --------------------------------------------------------------------
# Per-user drill-down
# --------------------------------------------------------------------
@router.get(
    "/analytics/users/{user_id}/timeseries",
    response_model=list[AnalyticsTimeseriesPoint],
)
async def analytics_user_timeseries(
    user_id: uuid.UUID,
    days: int = Query(default=30, ge=1, le=180),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[AnalyticsTimeseriesPoint]:
    """Single-user trend, used in the per-user drill-down dialog."""
    _analytics_scope(user)
    target = await db.get(User, user_id)
    if target is None:
        raise HTTPException(status_code=404, detail="User not found")

    return await aggregates.timeseries(
        db, start=_window_start(days), user_id=user_id
    )


__all__ = ["router"]
