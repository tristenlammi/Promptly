"""Budget: one budget for the house (who's asked into, or in, whose budget).

Somebody a budget was shared with for editing before this gets it as an
invite: nothing changes for them until they say yes.

Revision ID: 0570_budget_house
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0570_budget_house"
down_revision = "0550_habits_together"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "budget_members",
        sa.Column("file_id", sa.Uuid(), sa.ForeignKey("files.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("status", sa.String(10), nullable=False),
        sa.Column("invited_by", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_budget_members_user_id", "budget_members", ["user_id"])
    op.create_index("uq_budget_members_joined", "budget_members", ["user_id"], unique=True, postgresql_where=sa.text("status = 'joined'"))
    op.execute(
        """
        INSERT INTO budget_members (file_id, user_id, status, invited_by)
        SELECT g.resource_id, g.grantee_user_id, 'invited', f.user_id
        FROM resource_grants g
        JOIN files f ON f.id = g.resource_id AND f.trashed_at IS NULL
        JOIN item_documents d ON d.file_id = f.id AND d.kind = 'budget'
        WHERE g.resource_type = 'file' AND g.can_edit AND g.grantee_user_id <> f.user_id
          AND NOT EXISTS (SELECT 1 FROM item_state s WHERE s.file_id = f.id AND s.key = 'archive')
        ON CONFLICT DO NOTHING
        """
    )


def downgrade() -> None:
    op.drop_table("budget_members")
