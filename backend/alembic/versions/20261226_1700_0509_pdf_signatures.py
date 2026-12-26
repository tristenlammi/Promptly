"""Signatures kept for the PDF editor, one small picture each.

Revision ID: 0509_pdf_signatures
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0509_pdf_signatures"
down_revision = "0508_browser_sync"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "pdf_signatures",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("picture", sa.LargeBinary(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )


def downgrade() -> None:
    op.drop_table("pdf_signatures")
