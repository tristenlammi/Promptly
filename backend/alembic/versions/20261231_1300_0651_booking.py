"""Booking: Promptly books an appointment on your own computer, you press one button.

* ``booking_runs``: one booking being made, from asking to its end. What was
  asked, short lines of what was done, the question or card that is open, and
  what came of it. No pictures and no saved logins: those live in memory only.
* ``booking_details``: the name, email and phone a person books with. Theirs
  alone; no admin screen reads them.
* ``app_settings.booking_*``: the model that does it for who has no Claude of
  their own on a computer (empty: a middle Claude of the server's, or the one
  for chats).
* ``push_preferences.booking``: "Your booking needs you".

Revision ID: 0651_booking
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0651_booking"
down_revision = "0650_owner_answers"
branch_labels = None
depends_on = None

J = postgresql.JSONB


def upgrade() -> None:
    op.create_table(
        "booking_runs",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("conversation_id", sa.Uuid(), sa.ForeignKey("conversations.id", ondelete="SET NULL"), nullable=True),
        sa.Column("message_id", sa.Uuid(), sa.ForeignKey("messages.id", ondelete="SET NULL"), nullable=True),
        sa.Column("event_id", sa.Uuid(), sa.ForeignKey("cal_events.id", ondelete="SET NULL"), nullable=True),
        sa.Column("state", sa.String(16), nullable=False, server_default="working"),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("computer", sa.String(80), nullable=False, server_default=""),
        sa.Column("request", J(), nullable=False, server_default="{}"),
        sa.Column("steps", J(), nullable=False, server_default="[]"),
        sa.Column("question", J(), nullable=True),
        sa.Column("card", J(), nullable=True),
        sa.Column("result", J(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_booking_runs_user", "booking_runs", ["user_id", "created_at"])
    op.create_index("ix_booking_runs_conversation", "booking_runs", ["conversation_id"])
    # One at a time per person, whatever the code above it does.
    op.create_index("uq_booking_runs_open", "booking_runs", ["user_id"], unique=True, postgresql_where=sa.text("ended_at IS NULL"))
    op.create_table(
        "booking_details",
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("name", sa.String(120), nullable=False, server_default=""),
        sa.Column("email", sa.String(254), nullable=False, server_default=""),
        sa.Column("phone", sa.String(40), nullable=False, server_default=""),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.add_column(
        "app_settings",
        sa.Column("booking_provider_id", sa.Uuid(), sa.ForeignKey("model_providers.id", ondelete="SET NULL"), nullable=True),
    )
    op.add_column("app_settings", sa.Column("booking_model_id", sa.String(255), nullable=True))
    op.add_column("push_preferences", sa.Column("booking", sa.Boolean(), nullable=False, server_default="true"))


def downgrade() -> None:
    op.drop_column("push_preferences", "booking")
    op.drop_column("app_settings", "booking_model_id")
    op.drop_column("app_settings", "booking_provider_id")
    op.drop_table("booking_details")
    op.drop_table("booking_runs")
