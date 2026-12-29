"""One bell: what a notification is about, its buttons, and when it was dealt with;
how far a person has read what the bell takes straight from Rooms, Porch, Calls and
Mail; and how each kind may reach them (with sound, without, or only in the list).

Nothing a person chose changes: a switch that was on stays a notification with
sound, one that was off stays quiet and is only in the list.

Revision ID: 0561_one_bell
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0561_one_bell"
# Contacts (0541) and Notes (0530) both came after 0560: this is where they meet again.
down_revision = ("0541_lives_here", "0530_notes_board")
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("notifications", sa.Column("thing", sa.String(200), nullable=True))
    op.add_column("notifications", sa.Column("data", postgresql.JSONB(), nullable=True))
    op.add_column("notifications", sa.Column("dealt_at", sa.DateTime(timezone=True), nullable=True))
    op.create_index("ix_notifications_user_thing", "notifications", ["user_id", "thing"])
    op.create_table(
        "bell_marks",
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("key", sa.String(120), primary_key=True),
        sa.Column("upto", sa.DateTime(timezone=True), nullable=False),
    )
    op.add_column("push_preferences", sa.Column("ways", postgresql.JSONB(), nullable=False, server_default="{}"))


def downgrade() -> None:
    op.drop_column("push_preferences", "ways")
    op.drop_table("bell_marks")
    op.drop_index("ix_notifications_user_thing", table_name="notifications")
    op.drop_column("notifications", "dealt_at")
    op.drop_column("notifications", "data")
    op.drop_column("notifications", "thing")
