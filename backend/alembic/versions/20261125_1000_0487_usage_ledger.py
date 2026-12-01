"""One row for every AI call: the usage ledger, prices and budget holds.

Until now the only record of what AI use cost was ``usage_daily`` (one row
per person per day) plus the figures on each chat message. A lot never
reached either (helper agents' tokens, Item Store AI, embeddings, voice,
search, background jobs), and dollars existed only when the provider
reported them: everything else was stored as 0, which read as "free".

* ``usage_ledger`` — one row per call to a model or paid service: who, when,
  which provider and model, which feature, the token counts, the cost in
  micros and what KIND of cost it is (reported by the provider, estimated
  from the price table, free, or unknown). No message text, no prompts.
  ``project_id`` is for Projects to fill later (no foreign key: that table
  doesn't exist yet).
* ``model_prices`` — the price table the estimate is made from: catalog
  prices copied from the provider (refreshed daily) and prices an admin
  typed in. A manual price for model ``*`` covers a whole provider.
* ``usage_reservations`` — money and tokens held for calls that are in
  flight, so parallel calls can't all pass a budget check at once.
* ``usage_daily`` stays the fast per-day total, now fed by the same function
  that writes the ledger. New columns: embedding tokens (kept out of the
  chat token limits), how much of the day's cost is an estimate, and how
  many calls had no known cost.
* ``app_settings`` — when the ledger started, the display currency and the
  admin-set exchange rate (replacing a hard-coded 1.55), and a default
  monthly dollar limit; ``users`` gets the per-person override.

History is not rewritten: days before ``usage_ledger_since`` keep what was
recorded then (provider-reported dollars only).

Revision ID: 0487_usage_ledger
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0487_usage_ledger"
down_revision = "0486_promptly_model"
branch_labels = None
depends_on = None

_UUID = postgresql.UUID(as_uuid=True)


def upgrade() -> None:
    op.create_table(
        "usage_ledger",
        sa.Column("id", _UUID, primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("user_id", _UUID, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=True),
        sa.Column("source", sa.String(32), nullable=False),
        sa.Column("provider_id", _UUID, nullable=True),
        sa.Column("provider_type", sa.String(32), nullable=True),
        sa.Column("model_id", sa.String(255), nullable=True),
        sa.Column("input_tokens", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("output_tokens", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("cached_tokens", sa.BigInteger(), nullable=True),
        sa.Column("reasoning_tokens", sa.BigInteger(), nullable=True),
        sa.Column("tokens_estimated", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("quantity", sa.BigInteger(), nullable=True),
        sa.Column("unit", sa.String(16), nullable=True),
        sa.Column("cost_micros", sa.BigInteger(), nullable=True),
        sa.Column("cost_kind", sa.String(12), nullable=False),
        sa.Column("messages", sa.SmallInteger(), nullable=False, server_default="0"),
        sa.Column("project_id", _UUID, nullable=True),
        sa.CheckConstraint(
            "cost_kind in ('reported', 'estimated', 'free', 'unknown')", name="ck_usage_ledger_cost_kind"
        ),
    )
    op.create_index("ix_usage_ledger_user_day", "usage_ledger", ["user_id", "day"])
    op.create_index("ix_usage_ledger_created_at", "usage_ledger", ["created_at"])
    op.create_index(
        "ix_usage_ledger_project", "usage_ledger", ["project_id"], postgresql_where=sa.text("project_id is not null")
    )

    op.create_table(
        "model_prices",
        sa.Column("id", _UUID, primary_key=True),
        sa.Column("provider_id", _UUID, sa.ForeignKey("model_providers.id", ondelete="CASCADE"), nullable=False),
        sa.Column("model_id", sa.String(255), nullable=False),
        sa.Column("source", sa.String(8), nullable=False),
        # USD micros for one million tokens (3_000_000 = $3 per million).
        sa.Column("input_micros_per_mtok", sa.BigInteger(), nullable=False),
        sa.Column("output_micros_per_mtok", sa.BigInteger(), nullable=False),
        sa.Column("cached_input_micros_per_mtok", sa.BigInteger(), nullable=True),
        sa.Column("fetched_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_by", _UUID, nullable=True),
        sa.CheckConstraint("source in ('catalog', 'manual')", name="ck_model_prices_source"),
        sa.UniqueConstraint("provider_id", "model_id", "source", name="uq_model_prices_key"),
    )

    op.create_table(
        "usage_reservations",
        sa.Column("id", _UUID, primary_key=True),
        sa.Column("user_id", _UUID, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("project_id", _UUID, nullable=True),
        sa.Column("amount_micros", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("tokens", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_usage_reservations_user", "usage_reservations", ["user_id"])

    op.add_column("usage_daily", sa.Column("embedding_tokens", sa.BigInteger(), nullable=False, server_default="0"))
    op.add_column(
        "usage_daily", sa.Column("estimated_cost_micros", sa.BigInteger(), nullable=False, server_default="0")
    )
    op.add_column("usage_daily", sa.Column("unknown_cost_calls", sa.Integer(), nullable=False, server_default="0"))

    op.add_column("app_settings", sa.Column("usage_ledger_since", sa.DateTime(timezone=True), nullable=True))
    op.execute("update app_settings set usage_ledger_since = now()")
    op.add_column("app_settings", sa.Column("display_currency", sa.String(3), nullable=True))
    op.add_column("app_settings", sa.Column("display_currency_rate", sa.Numeric(14, 6), nullable=True))
    op.add_column("app_settings", sa.Column("default_monthly_cost_budget_micros", sa.BigInteger(), nullable=True))
    op.add_column("users", sa.Column("monthly_cost_budget_micros", sa.BigInteger(), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "monthly_cost_budget_micros")
    op.drop_column("app_settings", "default_monthly_cost_budget_micros")
    op.drop_column("app_settings", "display_currency_rate")
    op.drop_column("app_settings", "display_currency")
    op.drop_column("app_settings", "usage_ledger_since")
    op.drop_column("usage_daily", "unknown_cost_calls")
    op.drop_column("usage_daily", "estimated_cost_micros")
    op.drop_column("usage_daily", "embedding_tokens")
    op.drop_index("ix_usage_reservations_user", table_name="usage_reservations")
    op.drop_table("usage_reservations")
    op.drop_table("model_prices")
    op.drop_index("ix_usage_ledger_project", table_name="usage_ledger")
    op.drop_index("ix_usage_ledger_created_at", table_name="usage_ledger")
    op.drop_index("ix_usage_ledger_user_day", table_name="usage_ledger")
    op.drop_table("usage_ledger")
