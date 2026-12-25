"""Tabs between a person's own devices (app/browser_sync): sent tabs, open tabs, and the
shared pins, groups and settings, all as blobs the server can't open.

``push_preferences.sent_tab`` is the switch for "A tab from <device>" on the phone.

Revision ID: 0508_browser_sync
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0508_browser_sync"
down_revision = "0507_pw_joins"
branch_labels = None
depends_on = None


def _user(**kw) -> sa.Column:
    return sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False, **kw)


def upgrade() -> None:
    op.create_table(
        "browser_sync_state",
        _user(primary_key=True),
        sa.Column("rev", sa.BigInteger(), nullable=False, server_default="0"),
    )
    op.create_table(
        "browser_sync_devices",
        sa.Column("device_id", sa.Uuid(), sa.ForeignKey("pw_devices.id", ondelete="CASCADE"), primary_key=True),
        _user(index=True),
        sa.Column("kind", sa.String(12), nullable=False),
        sa.Column("install", sa.String(12), nullable=True),
        sa.Column("shares", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_table(
        "browser_sync_records",
        sa.Column("id", sa.Uuid(), primary_key=True),
        _user(),
        sa.Column("kind", sa.String(8), nullable=False),
        sa.Column("device_id", sa.Uuid(), sa.ForeignKey("pw_devices.id", ondelete="CASCADE"), nullable=True),
        sa.Column("slot", sa.String(40), nullable=False, server_default=""),
        sa.Column("blob", sa.LargeBinary(), nullable=False),
        sa.Column("rev", sa.BigInteger(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("user_id", "kind", "device_id", "slot", name="uq_browser_sync_slot", postgresql_nulls_not_distinct=True),
    )
    op.create_index("ix_browser_sync_records_user_rev", "browser_sync_records", ["user_id", "kind", "rev"])
    op.add_column("push_preferences", sa.Column("sent_tab", sa.Boolean(), nullable=False, server_default=sa.text("true")))


def downgrade() -> None:
    op.drop_column("push_preferences", "sent_tab")
    op.drop_table("browser_sync_records")
    op.drop_table("browser_sync_devices")
    op.drop_table("browser_sync_state")
