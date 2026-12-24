"""Passwords: a locked copy of the Secret Key, so a new device needs only the
vault password (app/passwords/join.py).

Revision ID: 0507_pw_joins
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0507_pw_joins"
down_revision = "0506_projects_news"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "pw_joins",
        sa.Column("account_id", sa.Uuid(), sa.ForeignKey("pw_accounts.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("kdf", postgresql.JSONB(), nullable=False),
        sa.Column("salt", sa.LargeBinary(), nullable=False),
        sa.Column("auth_mac", sa.LargeBinary(), nullable=False),
        sa.Column("box", sa.LargeBinary(), nullable=False),
        sa.Column("key_id", sa.String(16), nullable=False),
        sa.Column("failed", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("wait_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("locked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )


def downgrade() -> None:
    op.drop_table("pw_joins")
