"""Rooms: "here's where I am, until I arrive".

A shared position itself is P Maps' (``map_shares``, ``map_live_locations``);
this only says which message it was shared with, for how long, and whom that
let see it, so ending it takes back exactly that.

Revision ID: 0641_rooms_live
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0641_rooms_live"
down_revision = "0640_rooms_groups"
branch_labels = None
depends_on = None

_UUID = postgresql.UUID(as_uuid=True)
_AT = sa.DateTime(timezone=True)


def upgrade() -> None:
    if sa.inspect(op.get_bind()).has_table("room_live"):
        return
    op.create_table(
        "room_live",
        sa.Column("message_id", _UUID, sa.ForeignKey("room_messages.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("room_id", _UUID, sa.ForeignKey("rooms.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("user_id", _UUID, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("until", _AT, nullable=False),
        sa.Column("ended_at", _AT, nullable=True),
        sa.Column("dest", postgresql.JSONB(), nullable=True),
        sa.Column("viewers", postgresql.JSONB(), nullable=False, server_default="{}"),
    )


def downgrade() -> None:
    op.drop_table("room_live")
