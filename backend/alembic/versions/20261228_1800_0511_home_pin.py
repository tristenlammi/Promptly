"""The home's PIN for unlocking and opening, wrong tries at it, and which
home automations were let open something with it (and, apart from that, by
voice). And the built-in Home Assistant goes: every box that was set up with
Promptly is let go, and ``home_boxes`` becomes the Home Assistant a home is
connected to by its address and a sealed token. Homes, their members,
everyone's page and the automations stay as they are.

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
    op.add_column("homes", sa.Column("kept", postgresql.JSONB(), nullable=True))
    # The old boxes and what they last said about their devices.
    op.execute("DELETE FROM home_boxes")
    op.drop_index("ix_home_boxes_home_id", table_name="home_boxes")
    for column in ("label", "name", "key_hash", "claim_hash", "home_id", "claimed_by", "claimed_at", "revoked_at", "version", "created_by", "wipe_pending"):
        op.drop_column("home_boxes", column)
    op.add_column("home_boxes", sa.Column("home_id", sa.Uuid(), sa.ForeignKey("homes.id", ondelete="CASCADE"), nullable=False, unique=True))
    op.add_column("home_boxes", sa.Column("address", sa.String(300), nullable=False))
    op.add_column("home_boxes", sa.Column("token_encrypted", sa.Text(), nullable=False))
    op.add_column("home_boxes", sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True))
    op.add_column("home_boxes", sa.Column("ours", postgresql.JSONB(), nullable=True))
    op.create_index("ix_home_boxes_user_id", "home_boxes", ["user_id"])


def downgrade() -> None:
    op.execute("DELETE FROM home_boxes")
    op.drop_index("ix_home_boxes_user_id", table_name="home_boxes")
    for column in ("ours", "user_id", "token_encrypted", "address", "home_id"):
        op.drop_column("home_boxes", column)
    op.add_column("home_boxes", sa.Column("label", sa.String(80), nullable=False, server_default=""))
    op.add_column("home_boxes", sa.Column("name", sa.String(80), nullable=True))
    op.add_column("home_boxes", sa.Column("key_hash", sa.String(64), nullable=False, unique=True))
    op.add_column("home_boxes", sa.Column("claim_hash", sa.String(64), nullable=True, unique=True))
    op.add_column("home_boxes", sa.Column("home_id", sa.Uuid(), sa.ForeignKey("homes.id", ondelete="SET NULL"), nullable=True))
    op.add_column("home_boxes", sa.Column("claimed_by", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True))
    op.add_column("home_boxes", sa.Column("claimed_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("home_boxes", sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("home_boxes", sa.Column("version", sa.String(32), nullable=True))
    op.add_column("home_boxes", sa.Column("created_by", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True))
    op.add_column("home_boxes", sa.Column("wipe_pending", sa.Boolean(), nullable=False, server_default="false"))
    op.create_index("ix_home_boxes_home_id", "home_boxes", ["home_id"])
    op.drop_column("homes", "kept")
    op.drop_column("tasks", "home_voice")
    op.drop_column("tasks", "home_opens")
    op.drop_table("home_pin_tries")
    op.drop_table("home_pins")
