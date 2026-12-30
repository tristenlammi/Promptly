"""The usage ledger: ONE function records every AI call.

``record_call`` writes one ``usage_ledger`` row and folds the same numbers
into the ``(user, day)`` row of ``usage_daily`` in the same transaction, so
the per-call ledger and the fast per-day rollup can never disagree. Nothing
else writes either table.

Who calls it: ``ModelRouter.stream_chat_events`` (every chat-style model
call in the app goes through it: chat hops, helper agents, titles, memory,
automations, Item Store AI, mail, notes, study…), ``generate_image``,
``embed_texts``, the speech functions and ``run_search``. A feature that
adds a new kind of paid call records it here and nowhere else.

What a row holds: who, when, provider, model, feature, token counts, cost
and cost kind. Never text: no prompt, no reply, no query, no file name, no
place.

The rollup rule (what the reconciliation test checks), per user and day:

* ``prompt_tokens`` / ``completion_tokens`` = input / output tokens of every
  row whose source is not ``embedding`` (these are what token limits count);
* ``embedding_tokens`` = input tokens of ``embedding`` rows;
* ``cost_usd_micros`` = cost of every row (unknown counts as nothing);
* ``estimated_cost_micros`` = cost of rows whose kind is ``estimated``;
* ``unknown_cost_calls`` = number of rows whose kind is ``unknown``;
* ``messages_sent`` = sum of ``messages``.

Rows with no user (work done for no one) are kept in the ledger but reach
no rollup: ``usage_daily`` is per person.
"""
from __future__ import annotations

import asyncio
import logging
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timezone
from typing import Any

from sqlalchemy import delete, func
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.billing.models import UsageDaily, UsageLedger, UsageReservation
from app.billing.pricing import Cost, cost_of, load_price_book

logger = logging.getLogger("promptly.billing.ledger")

# The features a row can be filed under. Free text in the column (a new
# feature doesn't need a migration) but every caller uses one of these, and
# a test checks that no model call is left as "other".
SOURCES: frozenset[str] = frozenset(
    {
        "chat",  # a hop of a chat reply
        "chat_retry",  # the write-it-up pass after tool output went unanswered
        "agent",  # a run_agents helper agent
        "project",  # a step of an agent working in a Projects folder
        "title",  # naming a chat
        "compaction",  # shortening a long chat's history
        "enhance",  # "improve my prompt"
        "summary",  # summarising a chat to a note
        "artifact",  # editing an artifact in place
        "vision",  # describing an image for a model that can't see
        "memory",  # capture, tidy-up, profile, learning
        "workspace",  # workspace Ask and workspace memory
        "meeting",  # meeting notes
        "research",  # deep research
        "automation",  # automation runs and their copilot
        "item_ai",  # the AI panel inside Item Store apps
        "editor",  # Ask / fill / build inside Docs, Sheets, Slides
        "forms",
        "notes",
        "mail",  # mail Ask, drafting
        "mail_triage",  # sorting incoming mail (background)
        "booking",  # making an appointment on a website, on the person's own computer
        "suggestions",  # finding dates and things to do in incoming mail (background)
        "maps",
        "study",
        "talk",  # voice conversations
        "rooms",  # an @promptly mention in Rooms (sees that one message only)
        "photos",  # captions and photo questions
        "search_query",  # turning a message into a search query
        "embedding",
        "brief",  # wording the brief at the top of Today, once a morning
        "voice_stt",
        "voice_tts",
        "search",  # a web search or page fetch through a search provider
        "image",  # image generation
        "bench",  # the voice benchmark CLI
        "other",
    }
)

EMBEDDING = "embedding"


@dataclass(frozen=True, slots=True)
class Recorded:
    id: uuid.UUID
    cost: Cost
    input_tokens: int
    output_tokens: int


def _today_utc() -> date:
    return datetime.now(timezone.utc).date()


def _int(v: Any) -> int:
    try:
        return max(0, int(v or 0))
    except (TypeError, ValueError):
        return 0


def _opt_int(v: Any) -> int | None:
    if v is None:
        return None
    try:
        return max(0, int(v))
    except (TypeError, ValueError):
        return None


async def record_call(
    db: AsyncSession | None = None,
    *,
    user_id: uuid.UUID | None,
    source: str,
    provider_id: uuid.UUID | None = None,
    provider_type: str | None = None,
    model_id: str | None = None,
    input_tokens: int | None = None,
    output_tokens: int | None = None,
    cached_tokens: int | None = None,
    reasoning_tokens: int | None = None,
    reported_cost_usd: float | None = None,
    tokens_estimated: bool = False,
    quantity: int | None = None,
    unit: str | None = None,
    free: bool = False,
    count_message: bool = False,
    project_id: uuid.UUID | None = None,
    reservation_id: uuid.UUID | None = None,
    day: date | None = None,
) -> Recorded:
    """Record one call. The only writer of ``usage_ledger`` and ``usage_daily``.

    With ``db`` the row joins the caller's transaction (the caller commits);
    without it a short session of its own is opened and committed.

    The cost is worked out here, once, by ``pricing.cost_of``: the
    provider's own figure when there is one (``reported_cost_usd``), an
    estimate from the price table otherwise, "unknown" when there is no
    price. ``free=True`` is for services that are local by construction.

    ``reservation_id`` settles a budget hold made by
    ``billing.budget.reserve_call``: the hold is deleted in the same
    transaction that records what the call really cost.
    """
    if db is None:
        from app.database import SessionLocal

        async with SessionLocal() as own:
            out = await record_call(
                own,
                user_id=user_id,
                source=source,
                provider_id=provider_id,
                provider_type=provider_type,
                model_id=model_id,
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                cached_tokens=cached_tokens,
                reasoning_tokens=reasoning_tokens,
                reported_cost_usd=reported_cost_usd,
                tokens_estimated=tokens_estimated,
                quantity=quantity,
                unit=unit,
                free=free,
                count_message=count_message,
                project_id=project_id,
                reservation_id=reservation_id,
                day=day,
            )
            await own.commit()
            return out

    when = day or _today_utc()
    inp = _int(input_tokens)
    out_tok = _int(output_tokens)
    cached = _opt_int(cached_tokens)
    if cached is not None:
        cached = min(cached, inp)
    reasoning = _opt_int(reasoning_tokens)
    src = (source or "other")[:32]
    messages = 1 if count_message else 0

    book = await load_price_book(db)
    cost = cost_of(
        book,
        provider_id=provider_id,
        provider_type=provider_type,
        model_id=model_id,
        input_tokens=inp,
        output_tokens=out_tok,
        cached_tokens=cached,
        reported_cost_usd=reported_cost_usd,
        tokens_estimated=tokens_estimated,
        free=free,
    )

    # A token price says nothing about a call that isn't measured in tokens
    # (an image, a search, speech): 0 tokens x a price would read as "about
    # $0.00" when the truth is that we don't know.
    if cost.kind == "estimated" and inp + out_tok == 0 and quantity:
        cost = Cost(None, "unknown")

    row_id = uuid.uuid4()
    await db.execute(
        pg_insert(UsageLedger).values(
            id=row_id,
            day=when,
            user_id=user_id,
            source=src,
            provider_id=provider_id,
            provider_type=(provider_type or None) and str(provider_type)[:32],
            model_id=(model_id or None) and str(model_id)[:255],
            input_tokens=inp,
            output_tokens=out_tok,
            cached_tokens=cached,
            reasoning_tokens=reasoning,
            tokens_estimated=bool(tokens_estimated),
            quantity=_opt_int(quantity),
            unit=(unit or None) and str(unit)[:16],
            cost_micros=cost.micros,
            cost_kind=cost.kind,
            messages=messages,
            project_id=project_id,
        )
    )

    if user_id is not None:
        is_embedding = src == EMBEDDING
        pt = 0 if is_embedding else inp
        ct = 0 if is_embedding else out_tok
        et = inp if is_embedding else 0
        micros = cost.micros or 0
        est = micros if cost.kind == "estimated" else 0
        unk = 1 if cost.kind == "unknown" else 0
        await db.execute(
            pg_insert(UsageDaily)
            .values(
                user_id=user_id,
                day=when,
                prompt_tokens=pt,
                completion_tokens=ct,
                embedding_tokens=et,
                messages_sent=messages,
                cost_usd_micros=micros,
                estimated_cost_micros=est,
                unknown_cost_calls=unk,
            )
            .on_conflict_do_update(
                index_elements=["user_id", "day"],
                set_={
                    "prompt_tokens": UsageDaily.prompt_tokens + pt,
                    "completion_tokens": UsageDaily.completion_tokens + ct,
                    "embedding_tokens": UsageDaily.embedding_tokens + et,
                    "messages_sent": UsageDaily.messages_sent + messages,
                    "cost_usd_micros": UsageDaily.cost_usd_micros + micros,
                    "estimated_cost_micros": UsageDaily.estimated_cost_micros + est,
                    "unknown_cost_calls": UsageDaily.unknown_cost_calls + unk,
                    "updated_at": func.now(),
                },
            )
        )
    else:
        # Counts only: never what was asked.
        logger.info("Usage with no one to bill: source=%s provider=%s model=%s", src, provider_type, model_id)

    if reservation_id is not None:
        await db.execute(delete(UsageReservation).where(UsageReservation.id == reservation_id))

    return Recorded(id=row_id, cost=cost, input_tokens=inp, output_tokens=out_tok)


# --------------------------------------------------------------------
# Recording without making the caller wait (or fail)
# --------------------------------------------------------------------
_pending: set[asyncio.Task[Any]] = set()
# Background writes that will settle a budget hold, by the hold's id. A hold
# must not be dropped while the row that replaces it is still on its way:
# ``billing.budget.release`` waits here first (``settled``).
_settling: dict[uuid.UUID, asyncio.Task[Any]] = {}


def _keep(task: asyncio.Task[Any], kw: dict[str, Any]) -> None:
    _pending.add(task)
    task.add_done_callback(_pending.discard)
    hold = kw.get("reservation_id")
    if hold is not None:
        _settling[hold] = task

        def _done(t: asyncio.Task[Any], hold: uuid.UUID = hold) -> None:
            if _settling.get(hold) is t:
                del _settling[hold]

        task.add_done_callback(_done)


async def settled(reservation_id: uuid.UUID | None) -> None:
    """Wait for a background write that carries this hold, if there is one.

    A call cut short (Stop, a pause, a dropped connection) is recorded in the
    background, and that write removes the call's hold in the same
    transaction. Whoever drops the hold themselves waits for it first, so
    there is never a moment when the call is neither held nor in the ledger
    (in that moment another call of the same project passed a budget check
    it should have failed). Never raises; a caller's cancellation does not
    reach the write."""
    task = _settling.get(reservation_id) if reservation_id is not None else None
    if task is not None and not task.done():
        await asyncio.wait({task})


async def record_call_safely(**kw: Any) -> Recorded | None:
    """``record_call`` in a session of its own; a failure is logged, never
    raised: metering must not break the call it measures."""
    try:
        return await record_call(None, **kw)
    except Exception:  # noqa: BLE001
        # No kwargs in the message: ids and counts only would be fine, but
        # keep the log free of anything a caller might add later.
        logger.exception("Recording usage failed (source=%s)", kw.get("source"))
        return None


def record_call_soon(**kw: Any) -> None:
    """Record in the background: for hot paths (query embeddings) and for
    calls that were cut short, where the caller can't wait."""
    from app.background import spawn

    task = spawn(record_call_safely(**kw), name=f"usage-ledger-{kw.get('source')}")
    if task is not None:
        _keep(task, kw)


async def record_call_to_the_end(**kw: Any) -> Recorded | None:
    """``record_call_safely``, but a caller that is cancelled while waiting
    (Stop, a timeout round the call) doesn't take the write down with it:
    the call finished and was paid for, so the row is still written, in the
    background."""
    from app.background import spawn

    task = spawn(record_call_safely(**kw), name=f"usage-ledger-{kw.get('source')}")
    if task is None:
        return None
    _keep(task, kw)
    return await asyncio.shield(task)


async def drain() -> None:
    """Wait for background recordings (tests, and a tidy shutdown)."""
    while _pending:
        await asyncio.gather(*list(_pending), return_exceptions=True)


__all__ = [
    "EMBEDDING",
    "Recorded",
    "SOURCES",
    "drain",
    "record_call",
    "record_call_safely",
    "record_call_soon",
    "record_call_to_the_end",
    "settled",
]
