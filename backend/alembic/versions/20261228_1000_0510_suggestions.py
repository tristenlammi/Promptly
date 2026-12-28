"""Suggestions on Today, and which emails were looked through for them.

Revision ID: 0510_suggestions
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0510_suggestions"
down_revision = "0509_pdf_signatures"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "suggestions",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("account_id", sa.Uuid(), sa.ForeignKey("mail_accounts.id", ondelete="CASCADE"), nullable=True),
        sa.Column("key", sa.String(200), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("details", postgresql.JSONB(), nullable=False, server_default="{}"),
        sa.Column("state", sa.String(16), nullable=False, server_default="new"),
        sa.Column("made", postgresql.JSONB(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("user_id", "key", name="uq_suggestions_user_key"),
    )
    op.create_index("ix_suggestions_user_state", "suggestions", ["user_id", "state", "day"])
    op.create_index("ix_suggestions_account_id", "suggestions", ["account_id"])
    op.add_column("mail_messages", sa.Column("looked_through", sa.Boolean(), nullable=False, server_default="false"))


def downgrade() -> None:
    op.drop_column("mail_messages", "looked_through")
    op.drop_table("suggestions")
