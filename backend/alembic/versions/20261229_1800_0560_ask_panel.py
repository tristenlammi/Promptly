"""The Ask panel: which chat is a person's one conversation beside the pages,
and what was open when each question was asked (a reference, never a text).

Revision ID: 0560_ask_panel
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0560_ask_panel"
down_revision = "0550_habits_together"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("conversations", sa.Column("ask_state", sa.String(8), nullable=True))
    # Each person has one that is going on.
    op.create_index(
        "uq_conversations_ask_now", "conversations", ["user_id"], unique=True, postgresql_where=sa.text("ask_state = 'now'")
    )
    op.add_column("messages", sa.Column("looking_at", postgresql.JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column("messages", "looking_at")
    op.drop_index("uq_conversations_ask_now", table_name="conversations")
    op.drop_column("conversations", "ask_state")
