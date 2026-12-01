"""End-user usage & cost dashboard API (Phase 8).

The admin analytics endpoints (``admin/analytics.py``) expose the same
numbers fleet-wide; these are the self-scoped counterparts so a user can
see their own spend, token usage, and activity over time. Every endpoint
is hard-scoped to the caller via ``get_current_user`` — there is no
``user_id`` parameter, so one user can never read another's usage.

Read-only: nothing here enforces or mutates budgets. The quota figures
in the summary come from the same ``check_budget`` snapshot the chat path
runs before each message, so "used vs cap" shown here is exactly what
gates the user's next turn.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.admin.schemas import AnalyticsModelRow, AnalyticsSourceRow, AnalyticsTimeseriesPoint
from app.auth.deps import get_current_user
from app.auth.models import User
from app.billing import aggregates
from app.billing.schemas import CostDisplayOut, MyUsageSummary
from app.billing.usage import check_budget
from app.database import get_db

router = APIRouter()


@router.get("/me/summary", response_model=MyUsageSummary)
async def my_usage_summary(
    days: int = Query(default=30, ge=1, le=180),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> MyUsageSummary:
    """Headline window totals plus the caller's live quota posture."""
    start = aggregates.window_start(days)
    snapshot = await check_budget(db, user)
    totals = await aggregates.window_sums(db, start=start, user_id=user.id)
    messages, prompt, completion, cost_micros = (
        totals.messages,
        totals.prompt_tokens,
        totals.completion_tokens,
        totals.cost_micros,
    )
    display = await aggregates.cost_display(db)
    messages_today, cost_micros_today = await aggregates.today_totals(
        db, user_id=user.id
    )

    return MyUsageSummary(
        window_days=days,
        messages_window=messages,
        prompt_tokens_window=prompt,
        completion_tokens_window=completion,
        total_tokens_window=prompt + completion,
        cost_usd_window=aggregates.micros_to_usd(cost_micros),
        messages_today=messages_today,
        cost_usd_today=aggregates.micros_to_usd(cost_micros_today),
        daily_used=snapshot.daily_used,
        daily_cap=snapshot.daily_cap,
        monthly_used=snapshot.monthly_used,
        monthly_cap=snapshot.monthly_cap,
        verdict=snapshot.verdict,
        blocking_window=snapshot.blocking_window,
        blocking_unit=snapshot.blocking_unit,
        monthly_cost_usd=aggregates.micros_to_usd(snapshot.monthly_cost_micros),
        monthly_cost_cap_usd=(
            None
            if snapshot.monthly_cost_cap_micros is None
            else aggregates.micros_to_usd(snapshot.monthly_cost_cap_micros)
        ),
        estimated_cost_usd_window=aggregates.micros_to_usd(totals.estimated_cost_micros),
        unknown_cost_calls_window=totals.unknown_cost_calls,
        embedding_tokens_window=totals.embedding_tokens,
        ledger_since=display.ledger_since,
        display_currency=display.currency,
        display_currency_rate=display.rate,
    )


@router.get("/display", response_model=CostDisplayOut)
async def cost_display(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_user),
) -> CostDisplayOut:
    """How to show a cost: the admin-set second currency (if any) and when
    per-call recording started. Server-wide settings, nobody's usage."""
    display = await aggregates.cost_display(db)
    return CostDisplayOut(currency=display.currency, rate=display.rate, ledger_since=display.ledger_since)


@router.get("/me/timeseries", response_model=list[AnalyticsTimeseriesPoint])
async def my_usage_timeseries(
    days: int = Query(default=30, ge=1, le=180),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[AnalyticsTimeseriesPoint]:
    """Per-day messages / tokens / cost for the caller's trend chart."""
    return await aggregates.timeseries(
        db, start=aggregates.window_start(days), user_id=user.id
    )


@router.get("/me/by-model", response_model=list[AnalyticsModelRow])
async def my_usage_by_model(
    days: int = Query(default=30, ge=1, le=180),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[AnalyticsModelRow]:
    """Per-model spend / token breakdown of the caller's own usage, from
    the usage ledger (every call, not only chat replies)."""
    return await aggregates.by_model(
        db, start=aggregates.window_start(days), user_id=user.id
    )


@router.get("/me/by-source", response_model=list[AnalyticsSourceRow])
async def my_usage_by_source(
    days: int = Query(default=30, ge=1, le=180),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[AnalyticsSourceRow]:
    """Where the caller's own usage went, by feature (chat, helper agents,
    memory, embeddings, search…)."""
    return await aggregates.by_source(
        db, start=aggregates.window_start(days), user_id=user.id
    )


__all__ = ["router"]
