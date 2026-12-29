"""Everything about a trip, event or person on one page: what each person
said doesn't belong there ("Not this").

Revision ID: 0515_together
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0515_together"
down_revision = "0511_home_pin"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "together_no",
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("about_kind", sa.String(16), primary_key=True),
        sa.Column("about_id", sa.String(120), primary_key=True),
        sa.Column("thing_kind", sa.String(16), primary_key=True),
        sa.Column("thing_id", sa.String(120), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )


def downgrade() -> None:
    op.drop_table("together_no")
