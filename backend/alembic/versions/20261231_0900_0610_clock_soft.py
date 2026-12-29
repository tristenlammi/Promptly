"""The Clock: a soft timer, for the rest between sets.

Revision ID: 0610_clock_soft
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0610_clock_soft"
down_revision = "0550_habits_together"
branch_labels = None
depends_on = None


def upgrade() -> None:
    have = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("clock_timers")}
    if "soft" not in have:
        op.add_column("clock_timers", sa.Column("soft", sa.Boolean(), nullable=False, server_default="false"))


def downgrade() -> None:
    op.drop_column("clock_timers", "soft")
