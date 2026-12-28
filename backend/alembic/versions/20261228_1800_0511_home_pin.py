"""The home's PIN for unlocking and opening, wrong tries at it, and which
home automations were let open something with it (and, apart from that, by
voice). What Promptly knows about a box's devices that the box doesn't. A
Home Assistant somebody already had: its address and sealed token.

Revision ID: 0511_home_pin
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0511_home_pin"
down_revision = "0510_suggestions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "home_pins",
        sa.Column("home_id", sa.Uuid(), sa.ForeignKey("homes.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("pin_hash", sa.String(255), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_table(
        "home_pin_tries",
        sa.Column("home_id", sa.Uuid(), sa.ForeignKey("homes.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("wrong", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("wait_until", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_home_pin_tries_user_id", "home_pin_tries", ["user_id"])
    op.add_column("tasks", sa.Column("home_opens", postgresql.JSONB(), nullable=True))
    op.add_column("tasks", sa.Column("home_voice", postgresql.JSONB(), nullable=True))
    op.add_column("home_boxes", sa.Column("ours", postgresql.JSONB(), nullable=True))
    op.create_table(
        "home_own",
        sa.Column("box_id", sa.Uuid(), sa.ForeignKey("home_boxes.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("home_id", sa.Uuid(), sa.ForeignKey("homes.id", ondelete="CASCADE"), nullable=False),
        sa.Column("address", sa.String(300), nullable=False),
        sa.Column("token_encrypted", sa.Text(), nullable=False),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_home_own_home_id", "home_own", ["home_id"])
    op.create_index("ix_home_own_user_id", "home_own", ["user_id"])


def downgrade() -> None:
    op.drop_table("home_own")
    op.drop_column("home_boxes", "ours")
    op.drop_column("tasks", "home_voice")
    op.drop_column("tasks", "home_opens")
    op.drop_table("home_pin_tries")
    op.drop_table("home_pins")
