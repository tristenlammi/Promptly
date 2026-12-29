"""Passwords: a trusted person helps somebody back in, and never sees the vault
(app/passwords/backin.py, D189).

Everybody who was an emergency contact is asked once whether they'll be a
trusted person. It's another promise than before, and saying yes is also when
their device takes down the owner's keys: without those it couldn't help, and
nobody would find out until it was needed. The vault keys that were sealed to
them ahead of time go: nobody may read a vault that way any more. What had
already been opened stays until its owner ends it.

Revision ID: 0630_pw_backin
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0630_pw_backin"
down_revision = "0641_rooms_live"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for name in ("keyset_box", "share", "share_sig"):
        op.add_column("pw_emergency", sa.Column(name, sa.LargeBinary(), nullable=True))
    op.execute(
        "UPDATE pw_emergency SET wrapped = NULL, requested_at = NULL, state = 'invited' "
        "WHERE state IN ('accepted', 'ready', 'requested', 'refused')"
    )
    # Three days for everybody; a longer wait somebody chose stays.
    op.execute("UPDATE pw_emergency SET wait_days = 3 WHERE wait_days < 3")
    op.create_table(
        "pw_backins",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("emergency_id", sa.Uuid(), sa.ForeignKey("pw_emergency.id", ondelete="CASCADE"), nullable=False),
        sa.Column("device_name", sa.String(120), nullable=False),
        sa.Column("device_pub", sa.LargeBinary(), nullable=False),
        sa.Column("poll_hash", sa.String(64), nullable=False),
        sa.Column("state", sa.String(12), nullable=False, server_default="waiting"),
        sa.Column("payload", sa.LargeBinary(), nullable=True),
        sa.Column("asked_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("opens_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_pw_backins_user_id", "pw_backins", ["user_id"])
    op.create_index("ix_pw_backins_emergency_id", "pw_backins", ["emergency_id"])
    op.create_index("uq_pw_backins_open", "pw_backins", ["user_id"], unique=True, postgresql_where=sa.text("state IN ('waiting', 'given')"))


def downgrade() -> None:
    op.drop_table("pw_backins")
    op.execute("UPDATE pw_emergency SET state = 'accepted' WHERE state = 'ready'")
    for name in ("share_sig", "share", "keyset_box"):
        op.drop_column("pw_emergency", name)
