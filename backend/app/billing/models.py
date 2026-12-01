"""ORM models for usage: the per-call ledger, prices, holds and the daily rollup.

``usage_daily`` is one row per ``(user_id, day)``, updated by ``billing.ledger.record_call``
with every ledger row it writes. Aggregations for budget enforcement and
the admin "usage" view are read straight off this table — no SUM over
the ``messages`` table on the hot path.
"""
from __future__ import annotations

import uuid
from datetime import date, datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class UsageDaily(Base):
    """Composite-PK rollup keyed by ``(user_id, day)``."""

    __tablename__ = "usage_daily"

    user_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    day: Mapped[date] = mapped_column(Date, primary_key=True)

    # The token figures the LLM reported for the user's turn(s) on
    # ``day``. ``None`` from the provider becomes 0 so a sloppy provider
    # can't poison the rollup by dropping the count.
    prompt_tokens: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    completion_tokens: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )

    # Number of user-initiated chat turns observed on ``day``. Powers
    # the admin "messages today" column without needing a second query.
    messages_sent: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )

    # USD cost in *micros* (1 = $0.000001). Stored as integer so we can
    # SUM() losslessly across millions of rows. The application layer
    # converts to/from float dollars at the API boundary.
    cost_usd_micros: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    # Embedding tokens, kept apart from the two above: they are what the
    # token limits count, and indexing a drive must not use up a chat
    # allowance. Their cost is in ``cost_usd_micros`` like everything else.
    embedding_tokens: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    # How much of ``cost_usd_micros`` is an estimate from the price table
    # (the rest was reported by the provider), and how many calls that day
    # had no known cost at all (they add nothing to ``cost_usd_micros``).
    estimated_cost_micros: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    unknown_cost_calls: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )


    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    @property
    def total_tokens(self) -> int:
        return (self.prompt_tokens or 0) + (self.completion_tokens or 0)

    def __repr__(self) -> str:
        return (
            f"<UsageDaily user={self.user_id} day={self.day} "
            f"prompt={self.prompt_tokens} completion={self.completion_tokens}>"
        )


class UsageLedger(Base):
    """One row per call to a model or a paid service (migration 0487).

    Written only by ``billing.ledger.record_call``, which also folds the
    row into ``usage_daily`` in the same transaction, so the two always
    add up. Holds counts and money, never content: no prompt, no reply, no
    search query, no place.
    """

    __tablename__ = "usage_ledger"
    __table_args__ = (
        CheckConstraint(
            "cost_kind in ('reported', 'estimated', 'free', 'unknown')",
            name="ck_usage_ledger_cost_kind",
        ),
        Index("ix_usage_ledger_user_day", "user_id", "day"),
        Index("ix_usage_ledger_created_at", "created_at"),
        Index("ix_usage_ledger_project", "project_id", postgresql_where=text("project_id is not null")),
    )

    id: Mapped[uuid.UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    # The UTC day the row counts towards: the ``usage_daily`` bucket.
    day: Mapped[date] = mapped_column(Date, nullable=False)
    # Who pays. NULL only for work done for no one (a benchmark, a
    # server-wide job); those rows are kept but reach no person's totals.
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=True
    )
    # The feature that made the call: see ``billing.ledger.SOURCES``.
    source: Mapped[str] = mapped_column(String(32), nullable=False)
    # No foreign key: the history outlives a deleted provider.
    provider_id: Mapped[uuid.UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    provider_type: Mapped[str | None] = mapped_column(String(32), nullable=True)
    model_id: Mapped[str | None] = mapped_column(String(255), nullable=True)

    # ``cached_tokens`` is the part of ``input_tokens`` served from the
    # provider's prompt cache and ``reasoning_tokens`` the part of
    # ``output_tokens`` spent thinking; NULL when the provider doesn't say.
    input_tokens: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    output_tokens: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    cached_tokens: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    reasoning_tokens: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    # The provider sent no usage (a stopped stream, an old server): the
    # counts are a guess from the length of the text.
    tokens_estimated: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # For calls not measured in tokens: seconds of audio, characters
    # spoken, images made, searches run.
    quantity: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    unit: Mapped[str | None] = mapped_column(String(16), nullable=True)

    # USD micros. NULL exactly when ``cost_kind`` is "unknown": never a
    # silent 0.
    cost_micros: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    cost_kind: Mapped[str] = mapped_column(String(12), nullable=False)
    # 1 on the first call of a chat turn (feeds ``usage_daily.messages_sent``).
    messages: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0, server_default="0")
    # For Projects (not built yet). No foreign key on purpose.
    project_id: Mapped[uuid.UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)


class ModelPrice(Base):
    """What a model costs, per million tokens, in USD micros.

    ``source`` is "catalog" (copied from the provider's own model list,
    refreshed daily) or "manual" (typed in by an admin; wins). A manual row
    for model ``*`` prices every model of that provider.
    """

    __tablename__ = "model_prices"
    __table_args__ = (
        CheckConstraint("source in ('catalog', 'manual')", name="ck_model_prices_source"),
        UniqueConstraint("provider_id", "model_id", "source", name="uq_model_prices_key"),
    )

    id: Mapped[uuid.UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    provider_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("model_providers.id", ondelete="CASCADE"), nullable=False
    )
    model_id: Mapped[str] = mapped_column(String(255), nullable=False)
    source: Mapped[str] = mapped_column(String(8), nullable=False)
    input_micros_per_mtok: Mapped[int] = mapped_column(BigInteger, nullable=False)
    output_micros_per_mtok: Mapped[int] = mapped_column(BigInteger, nullable=False)
    cached_input_micros_per_mtok: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    # When this price was last read from the provider (catalog) or saved
    # (manual): the "as of" date shown beside it.
    fetched_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_by: Mapped[uuid.UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)


class UsageReservation(Base):
    """Money and tokens held for a call that hasn't finished.

    ``billing.budget.reserve_call`` writes one before a call and the ledger
    write for that call removes it. Rows past ``expires_at`` are ignored
    (a crashed call can't hold a budget for ever).
    """

    __tablename__ = "usage_reservations"
    __table_args__ = (Index("ix_usage_reservations_user", "user_id"),)

    id: Mapped[uuid.UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    project_id: Mapped[uuid.UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    amount_micros: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    tokens: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
