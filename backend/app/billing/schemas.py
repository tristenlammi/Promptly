"""Response schemas for the end-user usage dashboard (Phase 8).

The per-day trend and per-model breakdown reuse the existing
``AnalyticsTimeseriesPoint`` / ``AnalyticsModelRow`` shapes (see
``admin/schemas.py``) so the frontend can share one set of types and
chart components across the admin and user views. Only the headline
summary differs: the user view pairs the windowed totals with the
caller's own quota posture (effective caps + how close they are),
which the admin headline doesn't carry.
"""
from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel


class MyUsageSummary(BaseModel):
    """Headline numbers + quota posture for the signed-in user.

    Window figures are summed off the ``usage_daily`` rollup for the
    requested ``window_days``. The quota block mirrors the pre-stream
    budget check the chat path runs, so "used vs cap" here matches what
    actually gates the user's next message. ``*_cap`` is ``None`` when
    the corresponding limit is unlimited.
    """

    window_days: int

    messages_window: int
    prompt_tokens_window: int
    completion_tokens_window: int
    total_tokens_window: int
    cost_usd_window: float

    messages_today: int
    cost_usd_today: float

    # Quota posture (resolved per-user override → app default → unlimited).
    daily_used: int
    daily_cap: int | None
    monthly_used: int
    monthly_cap: int | None
    verdict: Literal["ok", "warn", "blocked"]
    blocking_window: Literal["daily", "monthly"] | None
    # Whether it is the token allowance or the dollar limit that is (nearly)
    # used up.
    blocking_unit: Literal["tokens", "dollars"] | None = None

    # This month's cost against the dollar limit, if an admin set one.
    monthly_cost_usd: float = 0.0
    monthly_cost_cap_usd: float | None = None

    # What the cost figures are made of. ``estimated_cost_usd_window`` is
    # the part of ``cost_usd_window`` worked out from the price table (the
    # rest was reported by the provider). ``unknown_cost_calls_window`` is
    # how many calls had no known cost: they add nothing to the figure.
    estimated_cost_usd_window: float = 0.0
    unknown_cost_calls_window: int = 0
    embedding_tokens_window: int = 0

    # When per-call recording started on this server (earlier days hold
    # provider-reported dollars only), and the admin-set second currency.
    ledger_since: datetime | None = None
    display_currency: str | None = None
    display_currency_rate: float | None = None


class CostDisplayOut(BaseModel):
    """How costs are shown: USD always, plus an approximate second
    currency when an admin set a rate (1 USD = ``rate``)."""

    currency: str | None = None
    rate: float | None = None
    ledger_since: datetime | None = None


__all__ = ["CostDisplayOut", "MyUsageSummary"]
