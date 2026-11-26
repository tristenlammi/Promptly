"""A budget check to make BEFORE a model call, with a hold.

``billing.usage.check_budget`` (unchanged) is the check chat has always
made: "has this person already used up their allowance?". It is asked once
before a request and holds nothing, so ten calls started together all see
the same total and all pass. That is fine for one person typing; it is not
enough for anything that fans out (helper agents, and Projects later).

``reserve_call`` closes that gap. Before a call it works out the WORST the
call can cost (every input token plus the whole output allowance, at the
model's price), and, under a per-person lock, checks

    spent so far + held by calls still running + this call's worst case

against each limit that applies, then writes a hold for it. The ledger
write for the call (``record_call(reservation_id=…)``) removes the hold in
the same transaction that records the real cost. A hold left behind by a
crash expires on its own. ``release`` (the call never ran, or was stopped)
waits for a ledger write still on its way for that hold before it drops it,
so a stopped call is always either held or recorded, never neither.

Limits checked:

* the person's daily and monthly TOKEN limits (the existing ones);
* the person's monthly DOLLAR limit (``users.monthly_cost_budget_micros``,
  else ``app_settings.default_monthly_cost_budget_micros``);
* a caller-supplied dollar limit for a ``project_id`` (Projects will pass
  its budget; spend is the ledger rows carrying that project id).

A model with no price can't be held against a dollar limit. By default
such a call is refused when a dollar limit applies (``on_unknown="block"``)
rather than run uncounted; ``"allow"`` lets it through with nothing held.

Typical use::

    async with reserved_call(user=user, provider=provider, model_id=model,
                             input_tokens=est, max_output_tokens=4096,
                             project_id=pid, project_limit_micros=limit) as hold:
        async for ev in model_router.stream_chat_events(
            ..., project_id=pid, reservation_id=hold.id
        ):
            ...
"""
from __future__ import annotations

import contextlib
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, AsyncIterator, Literal

from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.billing.models import UsageLedger, UsageReservation
from app.billing.pricing import load_price_book, worst_case_micros

# A hold outlives the longest call we allow (the provider read timeout is
# five minutes a chunk; a long reply can run several) and no more.
HOLD_SECONDS = 20 * 60
# Used when the caller sets no output cap and the catalog gives no window.
DEFAULT_MAX_OUTPUT_TOKENS = 32_000

BudgetReason = Literal[
    "daily_tokens",
    "monthly_tokens",
    "monthly_dollars",
    "project_dollars",
    "unpriced",
]


class BudgetExceeded(Exception):
    """The call would go over a limit; nothing was held and nothing sent."""

    def __init__(self, reason: BudgetReason, *, limit: int | None, used: int, held: int, needed: int | None) -> None:
        self.reason = reason
        self.limit = limit
        self.used = used
        self.held = held
        self.needed = needed
        super().__init__(self.message)

    @property
    def message(self) -> str:
        return {
            "daily_tokens": "Today's token limit is used up.",
            "monthly_tokens": "This month's token limit is used up.",
            "monthly_dollars": "This month's spending limit would be passed.",
            "project_dollars": "The project's budget would be passed.",
            "unpriced": "This model has no price set, so its cost can't be held against the budget.",
        }[self.reason]


@dataclass(frozen=True, slots=True)
class Reservation:
    """A hold. ``id`` is None when nothing needed holding (no limits)."""

    id: uuid.UUID | None
    user_id: uuid.UUID
    amount_micros: int
    tokens: int
    project_id: uuid.UUID | None = None


def _now() -> datetime:
    return datetime.now(timezone.utc)


async def _held(db: AsyncSession, *, user_id: uuid.UUID, project_id: uuid.UUID | None = None) -> tuple[int, int]:
    """``(micros, tokens)`` in live holds for the person (or one project)."""
    stmt = select(
        func.coalesce(func.sum(UsageReservation.amount_micros), 0),
        func.coalesce(func.sum(UsageReservation.tokens), 0),
    ).where(UsageReservation.expires_at > _now())
    if project_id is not None:
        stmt = stmt.where(UsageReservation.project_id == project_id)
    else:
        stmt = stmt.where(UsageReservation.user_id == user_id)
    row = (await db.execute(stmt)).one()
    return int(row[0] or 0), int(row[1] or 0)


async def project_spent_micros(db: AsyncSession, project_id: uuid.UUID) -> int:
    """What a project has cost so far, from the ledger."""
    return int(
        (
            await db.execute(
                select(func.coalesce(func.sum(UsageLedger.cost_micros), 0)).where(
                    UsageLedger.project_id == project_id
                )
            )
        ).scalar()
        or 0
    )


async def _project_spent_and_held(db: AsyncSession, project_id: uuid.UUID) -> tuple[int, int]:
    """``(spent, held)`` for a project, read in ONE statement.

    A call that finishes writes its ledger row and deletes its hold in one
    transaction, and that write does not wait for the lock a check holds. Read
    as two statements (spent, then held), a call that settled in between was
    in neither: its row was not there yet for the first and its hold was gone
    for the second, so the check saw a whole call less than was true and let
    another one through (three agents at once went a call past a project's
    budget that way). One statement reads both from the same snapshot: every
    call is seen as held or as spent, never as neither."""
    spent = (
        select(func.coalesce(func.sum(UsageLedger.cost_micros), 0))
        .where(UsageLedger.project_id == project_id)
        .scalar_subquery()
    )
    held = (
        select(func.coalesce(func.sum(UsageReservation.amount_micros), 0))
        .where(UsageReservation.project_id == project_id, UsageReservation.expires_at > _now())
        .scalar_subquery()
    )
    row = (await db.execute(select(spent, held))).one()
    return int(row[0] or 0), int(row[1] or 0)


async def reserve_call(
    db: AsyncSession | None = None,
    *,
    user: User,
    provider: Any,
    model_id: str,
    input_tokens: int,
    max_output_tokens: int | None,
    project_id: uuid.UUID | None = None,
    project_limit_micros: int | None = None,
    on_unknown: Literal["block", "allow"] = "block",
) -> Reservation:
    """Check every limit that applies and hold this call's worst case.

    Raises ``BudgetExceeded`` (and holds nothing) if any limit would be
    passed. Returns at once, holding nothing, when no limit applies.

    Commits its own short transaction (the hold has to be visible to the
    other calls it is racing), so pass a session only if it has nothing
    uncommitted in it; without one a session of its own is used.
    """
    if db is None:
        from app.database import SessionLocal

        async with SessionLocal() as own:
            return await reserve_call(
                own,
                user=user,
                provider=provider,
                model_id=model_id,
                input_tokens=input_tokens,
                max_output_tokens=max_output_tokens,
                project_id=project_id,
                project_limit_micros=project_limit_micros,
                on_unknown=on_unknown,
            )

    from app.billing.usage import _effective_caps, _effective_cost_cap, _today_utc, _window_cost, _window_totals

    user_id = user.id
    out_cap = int(max_output_tokens) if max_output_tokens else DEFAULT_MAX_OUTPUT_TOKENS
    want_tokens = max(0, int(input_tokens or 0)) + out_cap

    daily_cap, monthly_cap = await _effective_caps(db, user)
    cost_cap = await _effective_cost_cap(db, user)
    dollar_limits = cost_cap is not None or project_limit_micros is not None
    if daily_cap is None and monthly_cap is None and not dollar_limits:
        return Reservation(id=None, user_id=user_id, amount_micros=0, tokens=0, project_id=project_id)

    worst: int | None = 0
    if dollar_limits:
        book = await load_price_book(db)
        worst = worst_case_micros(
            book,
            provider_id=getattr(provider, "id", None),
            provider_type=getattr(provider, "type", None),
            model_id=model_id,
            input_tokens=max(0, int(input_tokens or 0)),
            max_output_tokens=out_cap,
        )
        if worst is None:
            if on_unknown == "block":
                await db.rollback()
                raise BudgetExceeded("unpriced", limit=None, used=0, held=0, needed=None)
            worst = 0

    try:
        # One check at a time per person: the second of two racing calls
        # sees the first one's hold. Released when this transaction ends.
        await db.execute(
            text("select pg_advisory_xact_lock(hashtextextended(:k, 0))"), {"k": f"usage-budget:{user_id}"}
        )
        if project_id is not None and project_limit_micros is not None:
            # A project's budget is shared by everyone working in it: two
            # people's calls must not both pass the same check. Always taken
            # after the person's lock, so the order can't deadlock.
            await db.execute(
                text("select pg_advisory_xact_lock(hashtextextended(:k, 0))"),
                {"k": f"usage-budget-project:{project_id}"},
            )
        await db.execute(delete(UsageReservation).where(UsageReservation.expires_at <= _now()))

        today = _today_utc()
        # (The person's holds are read BEFORE what they have spent: a call that
        # settles between the two reads is then counted twice for this one
        # check, never not at all.)
        held_micros, held_tokens = await _held(db, user_id=user_id)

        if daily_cap is not None or monthly_cap is not None:
            daily_used, monthly_used = await _window_totals(db, user_id, today)
            # Same rule as the pre-send check (at the cap = stop), now
            # counting calls that are still running.
            if daily_cap is not None and daily_used + held_tokens >= daily_cap:
                raise BudgetExceeded(
                    "daily_tokens", limit=daily_cap, used=daily_used, held=held_tokens, needed=want_tokens
                )
            if monthly_cap is not None and monthly_used + held_tokens >= monthly_cap:
                raise BudgetExceeded(
                    "monthly_tokens", limit=monthly_cap, used=monthly_used, held=held_tokens, needed=want_tokens
                )

        if cost_cap is not None:
            spent = await _window_cost(db, user_id, today)
            if spent + held_micros + worst > cost_cap:
                raise BudgetExceeded("monthly_dollars", limit=cost_cap, used=spent, held=held_micros, needed=worst)

        if project_limit_micros is not None and project_id is not None:
            spent, p_held = await _project_spent_and_held(db, project_id)
            if spent + p_held + worst > project_limit_micros:
                raise BudgetExceeded(
                    "project_dollars", limit=project_limit_micros, used=spent, held=p_held, needed=worst
                )

        hold = UsageReservation(
            id=uuid.uuid4(),
            user_id=user_id,
            project_id=project_id,
            amount_micros=worst,
            tokens=want_tokens,
            expires_at=_now() + timedelta(seconds=HOLD_SECONDS),
        )
        db.add(hold)
        await db.commit()
    except BudgetExceeded:
        await db.rollback()
        raise
    return Reservation(
        id=hold.id, user_id=user_id, amount_micros=worst, tokens=want_tokens, project_id=project_id
    )


async def release(reservation: Reservation | None, db: AsyncSession | None = None) -> None:
    """Drop a hold (the call never ran, or was recorded without settling
    it). Safe to call twice, and after ``record_call`` already removed it."""
    if reservation is None or reservation.id is None:
        return
    # A call that was cut short is being recorded in the background, and that
    # write settles this hold together with the call's real cost. Dropping
    # the hold before it lands would leave the call uncounted for a moment,
    # and a call racing it would pass a check it should fail.
    from app.billing import ledger

    await ledger.settled(reservation.id)
    if db is None:
        from app.database import SessionLocal

        async with SessionLocal() as own:
            await own.execute(delete(UsageReservation).where(UsageReservation.id == reservation.id))
            await own.commit()
        return
    await db.execute(delete(UsageReservation).where(UsageReservation.id == reservation.id))
    await db.commit()


@contextlib.asynccontextmanager
async def reserved_call(**kw: Any) -> AsyncIterator[Reservation]:
    """``reserve_call`` as a context manager: the hold is always dropped on
    the way out, whether or not the call got as far as being recorded."""
    hold = await reserve_call(None, **kw)
    try:
        yield hold
    finally:
        await release(hold)


__all__ = [
    "BudgetExceeded",
    "DEFAULT_MAX_OUTPUT_TOKENS",
    "HOLD_SECONDS",
    "Reservation",
    "project_spent_micros",
    "release",
    "reserve_call",
    "reserved_call",
]
