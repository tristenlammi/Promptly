"""Rooms: "No reply needed" on the board's "Waiting for you".

* ``room_members.no_reply_seq``: up to which message somebody said that no
  answer is needed. A later one asks again.

Revision ID: 0661_no_reply
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0661_no_reply"
down_revision = "0660_bridges"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("room_members", sa.Column("no_reply_seq", sa.BigInteger(), nullable=False, server_default="0"))


def downgrade() -> None:
    op.drop_column("room_members", "no_reply_seq")
