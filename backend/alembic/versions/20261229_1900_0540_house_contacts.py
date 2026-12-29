"""Contacts: the House group, one list of people everybody at home shares
(the school, the plumber, Nan's neighbour).

Revision ID: 0540_house_contacts
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0540_house_contacts"
down_revision = "0550_habits_together"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "house_contacts",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("data", postgresql.JSONB(), nullable=False),
        sa.Column("rev", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("added_by", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("changed_by", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("changed_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("gone_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("gone_by", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
    )
    op.create_index("ix_house_contacts_gone_at", "house_contacts", ["gone_at"])


def downgrade() -> None:
    op.drop_table("house_contacts")
