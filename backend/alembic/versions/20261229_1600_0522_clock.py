"""The Clock: a person's timers, alarms and cities on all of their devices.

Revision ID: 0522_clock
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0522_clock"
down_revision = "0521_invites"
branch_labels = None
depends_on = None


def _whose() -> list[sa.Column]:
    return [
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("label", sa.String(60), nullable=False, server_default=""),
    ]


def _when() -> list[sa.Column]:
    return [
        sa.Column("changed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("rev", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("gone_at", sa.DateTime(timezone=True), nullable=True),
    ]


def upgrade() -> None:
    op.create_table(
        "clock_timers",
        *_whose(),
        sa.Column("total_ms", sa.BigInteger(), nullable=False),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("left_ms", sa.BigInteger(), nullable=True),
        sa.Column("device", sa.String(16), nullable=False, server_default="web"),
        sa.Column("group_id", sa.Uuid(), sa.ForeignKey("porch_groups.id", ondelete="SET NULL"), nullable=True),
        *_when(),
    )
    op.create_index("ix_clock_timers_group_id", "clock_timers", ["group_id"])
    op.create_table(
        "clock_alarms",
        *_whose(),
        sa.Column("hour", sa.SmallInteger(), nullable=False),
        sa.Column("minute", sa.SmallInteger(), nullable=False),
        sa.Column("days", postgresql.JSONB(), nullable=False, server_default="[]"),
        sa.Column("is_on", sa.Boolean(), nullable=False, server_default="true"),
        sa.Column("skip", sa.Date(), nullable=True),
        sa.Column("sound", sa.String(20), nullable=False, server_default=""),
        sa.Column("routine_id", sa.Uuid(), sa.ForeignKey("tasks.id", ondelete="SET NULL"), nullable=True),
        sa.Column("device", sa.String(16), nullable=False),
        *_when(),
    )
    op.create_index("ix_clock_alarms_routine_id", "clock_alarms", ["routine_id"])
    op.create_table(
        "clock_people",
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("cities", postgresql.JSONB(), nullable=False, server_default="[]"),
        sa.Column("cities_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cities_rev", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("devices", postgresql.JSONB(), nullable=False, server_default="{}"),
    )


def downgrade() -> None:
    op.drop_table("clock_people")
    op.drop_table("clock_alarms")
    op.drop_table("clock_timers")
