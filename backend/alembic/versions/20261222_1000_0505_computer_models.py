"""Models on your computer (``app/computer_models``): the computers people
allowed to answer their own chat messages. Removing one deletes its row.

Revision ID: 0505_computer_models
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0505_computer_models"
down_revision = "0504_study_marking"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "computer_links",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("platform", sa.String(16), nullable=False, server_default=""),
        sa.Column("key_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_computer_links_user_id", "computer_links", ["user_id"])


def downgrade() -> None:
    op.execute("delete from model_providers where type = 'computer'")
    op.drop_table("computer_links")
