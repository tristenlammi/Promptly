"""How much a Projects model call may write, what is held for it against the
project's budget, and the smallest budget a project may be made with.

Before, every call held its absolute worst case (the whole output allowance)
and the allowance was a fixed 8,192 tokens: too little for writing code, and
enough to make a small budget pause before the first step. Now:

* **The output limit** is the model's own maximum where the provider's
  catalog says it (``max_output_tokens`` on the cached catalog row, filled
  from the provider's model list), capped at ``OUTPUT_CEILING``. When the
  catalog doesn't say, ``DEFAULT_OUTPUT_TOKENS`` is used, and if the provider
  refuses that, ``FALLBACK_OUTPUT_TOKENS`` once. No model's limit is written
  in this code.
* **The hold** is a realistic estimate, not the worst case: the prompt
  actually being sent, plus the ``PERCENTILE`` of this project's last
  ``RECENT_CALLS`` output sizes (``FIRST_CALLS_OUTPUT`` until it has a few),
  never more than the output limit. ``billing.budget.reserve_call`` is used
  unchanged: it is simply told the expected output instead of the maximum,
  so its lock, its "spent + held + this call" check and its settling by the
  ledger write all still apply. The budget question is therefore asked
  **before** a call whose estimate doesn't fit in what is left.
* **A call that runs past its hold still finishes** and is recorded at its
  real cost. By how much it ran over is written on the step
  (``over_hold_micros``). The overshoot is bounded to that one call: the
  provider is given the output limit, and the next call's check sees the
  real spend.
* **A minimum budget** at creation, from the chosen model's price: about
  ``MIN_BUDGET_STEPS`` typical steps. Less than that and the work would stop
  almost as it started.

Other callers of ``billing/budget.py`` are not affected: nothing there changed.
"""
from __future__ import annotations

import math
import uuid
from typing import Any

from sqlalchemy import select

# What a model may write in one reply when the catalog doesn't give its maximum.
DEFAULT_OUTPUT_TOKENS = 16_384
# Tried once when a provider refuses a request made with the default above.
FALLBACK_OUTPUT_TOKENS = 8_192
# Never asked for more than this in one reply, whatever a catalog says.
OUTPUT_CEILING = 64_000
# The hold's output part: this percentile of the project's last so many calls.
RECENT_CALLS = 30
PERCENTILE = 0.9
MIN_HISTORY = 3
# ...and until a project has that much history, this.
FIRST_CALLS_OUTPUT = 2_000
MIN_EXPECTED_OUTPUT = 500

# The smallest budget: this many typical steps at the model's price.
MIN_BUDGET_STEPS = 10
TYPICAL_STEP_INPUT = 20_000
TYPICAL_STEP_OUTPUT = 1_500
# Never less than this, even for a model that costs nothing.
LEAST_BUDGET_MICROS = 50_000
# When no model is chosen yet, or it has no price to work from.
FLAT_MIN_BUDGET_MICROS = 1_000_000


def output_limit(provider: Any, model_id: str, context_tokens: int | None) -> tuple[int, bool]:
    """``(tokens, known)``: the most the model may write in one reply, and
    whether that came from the provider's catalog."""
    for row in getattr(provider, "models", None) or []:
        if isinstance(row, dict) and row.get("id") == model_id:
            own = row.get("max_output_tokens")
            if isinstance(own, int) and not isinstance(own, bool) and own > 0:
                return min(own, OUTPUT_CEILING), True
            break
    limit = DEFAULT_OUTPUT_TOKENS
    if context_tokens:
        # A small local model: leave most of its window for the work itself.
        limit = max(1_024, min(limit, context_tokens // 4))
    return limit, False


def percentile(values: list[int], q: float) -> int:
    """The ``q`` quantile (nearest rank) of ``values``; 0 for none."""
    if not values:
        return 0
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, max(0, math.ceil(q * len(ordered)) - 1))]


def expected_from(recent: list[int], limit: int) -> int:
    """The output size to hold for, from a project's recent output sizes."""
    guess = percentile(recent, PERCENTILE) if len(recent) >= MIN_HISTORY else FIRST_CALLS_OUTPUT
    return max(1, min(limit, max(MIN_EXPECTED_OUTPUT, guess)))


async def expected_output(project_id: uuid.UUID, limit: int) -> int:
    from app.billing.models import UsageLedger
    from app.database import SessionLocal

    async with SessionLocal() as db:
        rows = (
            await db.execute(
                select(UsageLedger.output_tokens)
                .where(UsageLedger.project_id == project_id, UsageLedger.source == "project")
                .order_by(UsageLedger.created_at.desc())
                .limit(RECENT_CALLS)
            )
        ).scalars().all()
    return expected_from([int(r or 0) for r in rows], limit)


async def reserve(*, user: Any, provider: Any, model_id: str, input_tokens: int, out_limit: int, project_id: uuid.UUID, budget_micros: int) -> Any:
    """A hold for one call: the realistic estimate. Raises
    ``billing.budget.BudgetExceeded`` when what is left of the budget is less
    than that estimate (nothing is held and nothing is sent)."""
    from app.billing import budget

    return await budget.reserve_call(
        user=user,
        provider=provider,
        model_id=model_id,
        input_tokens=input_tokens,
        max_output_tokens=await expected_output(project_id, out_limit),
        project_id=project_id,
        project_limit_micros=budget_micros,
    )


async def call_cost(provider: Any, model_id: str, input_tokens: int, output_tokens: int) -> int | None:
    """What a finished call cost at the price table (None: no price)."""
    from app.billing.pricing import load_price_book, worst_case_micros
    from app.database import SessionLocal

    async with SessionLocal() as db:
        book = await load_price_book(db)
    return worst_case_micros(
        book, provider_id=getattr(provider, "id", None), provider_type=getattr(provider, "type", None), model_id=model_id, input_tokens=input_tokens, max_output_tokens=output_tokens
    )


def _dollars(micros: int) -> str:
    return f"${micros / 1_000_000:,.2f}"


async def minimum_budget(db: Any, provider: Any | None, model_id: str | None) -> tuple[int, str]:
    """``(micros, why)``: the least a new project's budget may be, and one
    plain sentence saying why. From the model's price when there is one."""
    from app.billing.pricing import load_price_book, worst_case_micros

    step = None
    if provider is not None and model_id:
        step = worst_case_micros(
            await load_price_book(db),
            provider_id=getattr(provider, "id", None),
            provider_type=getattr(provider, "type", None),
            model_id=model_id,
            input_tokens=TYPICAL_STEP_INPUT,
            max_output_tokens=TYPICAL_STEP_OUTPUT,
        )
    if step is None:
        least = FLAT_MIN_BUDGET_MICROS
        return least, (
            f"The smallest budget is {_dollars(least)}. With less, the work would stop to ask for more almost as soon as it began. "
            "(Choose a model that has a price and the smallest budget is worked out from that price instead.)"
        )
    # Up to the next whole cent.
    least = max(LEAST_BUDGET_MICROS, -(-(step * MIN_BUDGET_STEPS) // 10_000) * 10_000)
    return least, (
        f"The smallest budget with this model is {_dollars(least)}: about {MIN_BUDGET_STEPS} steps of work at its price. "
        "With less, the work would stop to ask for more almost as soon as it began."
    )


__all__ = [
    "DEFAULT_OUTPUT_TOKENS",
    "FALLBACK_OUTPUT_TOKENS",
    "FIRST_CALLS_OUTPUT",
    "MIN_BUDGET_STEPS",
    "OUTPUT_CEILING",
    "call_cost",
    "expected_from",
    "expected_output",
    "minimum_budget",
    "output_limit",
    "percentile",
    "reserve",
]
