"""The brief at the top of Today: one row a person with what a model said of
their day (if they turned that on), how often it was asked, and what they put
away with "Not now".

Revision ID: 0518_today_brief
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0518_today_brief"
down_revision = "0515_together"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "today_briefs",
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("said", postgresql.JSONB(), nullable=True),
        sa.Column("asked", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("asked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("offered", postgresql.JSONB(), nullable=False, server_default="{}"),
        sa.Column("put_away", postgresql.JSONB(), nullable=False, server_default="{}"),
        sa.Column("quiet_until", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_table("today_briefs")
