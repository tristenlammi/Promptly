"""Shared read-side aggregations over the usage data.

Both the admin analytics endpoints (``admin/analytics.py``, fleet-wide)
and the end-user usage dashboard (``billing/router.py``, self-scoped)
read the same numbers; the only difference is whether a ``user_id``
filter is applied. Keeping the window math and the query shapes here —
rather than copy-pasting the SQL into two places — means the two views
can never silently disagree about a day's tokens or a model's spend.

Two sources, which always add up because one function writes both
(``billing.ledger.record_call``):

* ``usage_daily`` — the per-person, per-day rollup: totals and the trend.
* ``usage_ledger`` — one row per call: the per-model and per-feature
  breakdowns. (These used to be rebuilt from the ``messages`` table, which
  missed every call that isn't a chat reply, counted a forked chat twice
  and filed a reply under the chat's model rather than its own.)

History: the ledger starts when migration 0487 ran
(``app_settings.usage_ledger_since``). Days before that keep what was
recorded at the time in ``usage_daily`` (provider-reported dollars only)
and have no per-model or per-feature rows: nothing was invented for them.

``cost_usd_micros`` is stored as integer micros in the DB and converted
to float USD here so callers never have to think about the conversion.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.admin.schemas import (
    AnalyticsModelRow,
    AnalyticsSourceRow,
    AnalyticsTimeseriesPoint,
)
from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings
from app.billing.models import UsageDaily, UsageLedger


def window_start(days: int) -> datetime:
    """First instant we want included in the window.

    ``usage_daily.day`` is a date (not a timestamp), so anchoring to
    UTC midnight ``days-1`` ago gives an inclusive range — pass
    ``days=1`` for "today only", ``days=30`` for the last month.
    Callers that compare against a date column use ``.date()``.
    """
    today = datetime.now(timezone.utc).date()
    return datetime.combine(
        today - timedelta(days=max(days - 1, 0)), datetime.min.time()
    )


def micros_to_usd(micros: int | None) -> float:
    if not micros:
        return 0.0
    return round(int(micros) / 1_000_000, 6)


@dataclass(frozen=True, slots=True)
class WindowTotals:
    messages: int
    prompt_tokens: int
    completion_tokens: int
    embedding_tokens: int
    cost_micros: int
    estimated_cost_micros: int
    unknown_cost_calls: int


@dataclass(frozen=True, slots=True)
class CostDisplay:
    """How money is shown: always USD, plus an admin-set second currency."""

    ledger_since: datetime | None
    currency: str | None
    rate: float | None


async def cost_display(db: AsyncSession) -> CostDisplay:
    row = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
    if row is None:
        return CostDisplay(None, None, None)
    code = (row.display_currency or "").strip().upper() or None
    rate = float(row.display_currency_rate) if row.display_currency_rate else None
    if not code or not rate or rate <= 0 or code == "USD":
        code, rate = None, None
    return CostDisplay(row.usage_ledger_since, code, rate)


def _kind(*, calls: int, cost_micros: int, estimated_micros: int, unknown_calls: int, free_calls: int) -> str:
    """One word for a group of calls: what its cost figure is made of.

    ``unknown`` — none of it has a known cost; ``free`` — all of it is
    free; ``estimated`` — some or all of the figure is an estimate;
    ``reported`` — the figure is the provider's own. A group can also have
    ``unknown_cost_calls`` on top of a known figure; that count is returned
    beside the kind so the screen can say "plus N calls with no known cost".
    """
    if calls and unknown_calls >= calls:
        return "unknown"
    if calls and free_calls + unknown_calls >= calls and cost_micros == 0:
        return "free"
    if estimated_micros > 0:
        return "estimated"
    return "reported"


async def timeseries(
    db: AsyncSession,
    *,
    start: datetime,
    user_id: uuid.UUID | None = None,
) -> list[AnalyticsTimeseriesPoint]:
    """Daily totals off ``usage_daily``, one point per day.

    With ``user_id`` omitted the rows are summed across every user
    (the fleet trend); with it set the result is scoped to that one
    user. Days with no usage are omitted to keep the payload small —
    the frontend fills the gaps so the X axis stays continuous.
    """
    stmt = (
        select(
            UsageDaily.day,
            func.coalesce(func.sum(UsageDaily.messages_sent), 0),
            func.coalesce(func.sum(UsageDaily.prompt_tokens), 0),
            func.coalesce(func.sum(UsageDaily.completion_tokens), 0),
            func.coalesce(func.sum(UsageDaily.cost_usd_micros), 0),
            func.coalesce(func.sum(UsageDaily.estimated_cost_micros), 0),
            func.coalesce(func.sum(UsageDaily.unknown_cost_calls), 0),
            func.coalesce(func.sum(UsageDaily.embedding_tokens), 0),
        )
        .where(UsageDaily.day >= start.date())
        .group_by(UsageDaily.day)
        .order_by(UsageDaily.day.asc())
    )
    if user_id is not None:
        stmt = stmt.where(UsageDaily.user_id == user_id)

    rows = (await db.execute(stmt)).all()
    return [
        AnalyticsTimeseriesPoint(
            day=datetime.combine(r[0], datetime.min.time(), tzinfo=timezone.utc),
            messages=int(r[1] or 0),
            prompt_tokens=int(r[2] or 0),
            completion_tokens=int(r[3] or 0),
            cost_usd=micros_to_usd(r[4]),
            estimated_cost_usd=micros_to_usd(r[5]),
            unknown_cost_calls=int(r[6] or 0),
            embedding_tokens=int(r[7] or 0),
        )
        for r in rows
    ]


def _ledger_groups(key, *, start: datetime, user_id: uuid.UUID | None):
    cost_sum = func.coalesce(func.sum(UsageLedger.cost_micros), 0)
    stmt = (
        select(
            key,
            func.count(),
            func.coalesce(func.sum(UsageLedger.messages), 0),
            func.coalesce(func.sum(UsageLedger.input_tokens), 0),
            func.coalesce(func.sum(UsageLedger.output_tokens), 0),
            cost_sum,
            func.coalesce(func.sum(UsageLedger.cost_micros).filter(UsageLedger.cost_kind == "estimated"), 0),
            func.count().filter(UsageLedger.cost_kind == "unknown"),
            func.count().filter(UsageLedger.cost_kind == "free"),
        )
        # Same bucket the rollup uses, so the two views cover the same days.
        .where(UsageLedger.day >= start.date())
        # A fleet view is the sum of people's usage, like ``usage_daily``:
        # calls made for no one are not anyone's spend.
        .where(UsageLedger.user_id.is_not(None))
        .group_by(key)
        .order_by(cost_sum.desc(), func.count().desc())
    )
    if user_id is not None:
        stmt = stmt.where(UsageLedger.user_id == user_id)
    return stmt


async def by_model(
    db: AsyncSession,
    *,
    start: datetime,
    user_id: uuid.UUID | None = None,
) -> list[AnalyticsModelRow]:
    """Per-model breakdown, read from the usage ledger.

    One row per model that was actually called (each call is filed under
    the model that answered it, whatever the chat's setting says), covering
    every feature, not only chat replies. Calls with no model (a web
    search, speech) are filed under the service that ran them. Sums match
    the ``usage_daily`` totals for the same days.
    """
    key = func.coalesce(UsageLedger.model_id, UsageLedger.provider_type, UsageLedger.source)
    rows = (await db.execute(_ledger_groups(key, start=start, user_id=user_id))).all()
    return [
        AnalyticsModelRow(
            model_id=str(r[0]),
            calls_window=int(r[1] or 0),
            messages_window=int(r[2] or 0),
            prompt_tokens_window=int(r[3] or 0),
            completion_tokens_window=int(r[4] or 0),
            cost_usd_window=micros_to_usd(r[5]),
            estimated_cost_usd_window=micros_to_usd(r[6]),
            unknown_cost_calls_window=int(r[7] or 0),
            cost_kind=_kind(
                calls=int(r[1] or 0),
                cost_micros=int(r[5] or 0),
                estimated_micros=int(r[6] or 0),
                unknown_calls=int(r[7] or 0),
                free_calls=int(r[8] or 0),
            ),
        )
        for r in rows
    ]


async def by_source(
    db: AsyncSession,
    *,
    start: datetime,
    user_id: uuid.UUID | None = None,
) -> list[AnalyticsSourceRow]:
    """Per-feature breakdown (chat, helper agents, memory, embeddings,
    search…), read from the usage ledger. Totals only."""
    rows = (await db.execute(_ledger_groups(UsageLedger.source, start=start, user_id=user_id))).all()
    return [
        AnalyticsSourceRow(
            source=str(r[0]),
            calls_window=int(r[1] or 0),
            prompt_tokens_window=int(r[3] or 0),
            completion_tokens_window=int(r[4] or 0),
            cost_usd_window=micros_to_usd(r[5]),
            estimated_cost_usd_window=micros_to_usd(r[6]),
            unknown_cost_calls_window=int(r[7] or 0),
            cost_kind=_kind(
                calls=int(r[1] or 0),
                cost_micros=int(r[5] or 0),
                estimated_micros=int(r[6] or 0),
                unknown_calls=int(r[7] or 0),
                free_calls=int(r[8] or 0),
            ),
        )
        for r in rows
    ]


async def window_sums(
    db: AsyncSession,
    *,
    start: datetime,
    user_id: uuid.UUID | None = None,
    only_day=None,
) -> WindowTotals:
    """Totals off ``usage_daily`` for one user (or everyone) in the window,
    or for a single day when ``only_day`` is given."""
    stmt = select(
        func.coalesce(func.sum(UsageDaily.messages_sent), 0),
        func.coalesce(func.sum(UsageDaily.prompt_tokens), 0),
        func.coalesce(func.sum(UsageDaily.completion_tokens), 0),
        func.coalesce(func.sum(UsageDaily.embedding_tokens), 0),
        func.coalesce(func.sum(UsageDaily.cost_usd_micros), 0),
        func.coalesce(func.sum(UsageDaily.estimated_cost_micros), 0),
        func.coalesce(func.sum(UsageDaily.unknown_cost_calls), 0),
    )
    if only_day is not None:
        stmt = stmt.where(UsageDaily.day == only_day)
    else:
        stmt = stmt.where(UsageDaily.day >= start.date())
    if user_id is not None:
        stmt = stmt.where(UsageDaily.user_id == user_id)
    r = (await db.execute(stmt)).one()
    return WindowTotals(*(int(v or 0) for v in r))


async def window_totals(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    start: datetime,
) -> tuple[int, int, int, int]:
    """Return ``(messages, prompt_tokens, completion_tokens, cost_micros)``
    summed off ``usage_daily`` for one user across the window."""
    t = await window_sums(db, start=start, user_id=user_id)
    return t.messages, t.prompt_tokens, t.completion_tokens, t.cost_micros


async def today_totals(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
) -> tuple[int, int]:
    """Return ``(messages_today, cost_micros_today)`` for one user."""
    today = datetime.now(timezone.utc).date()
    t = await window_sums(db, start=datetime.now(timezone.utc), user_id=user_id, only_day=today)
    return t.messages, t.cost_micros


__all__ = [
    "CostDisplay",
    "WindowTotals",
    "by_model",
    "by_source",
    "cost_display",
    "micros_to_usd",
    "timeseries",
    "today_totals",
    "window_start",
    "window_sums",
    "window_totals",
]
