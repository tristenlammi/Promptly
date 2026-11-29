"""Promptly Projects: a team the orchestrator proposes, and saved teams.

``proj_asks.proposal``: a decision card that is a proposed crew (its members
and a rough cost); nothing is saved from it until the owner says so.
``proj_crew_templates``: a crew's shape under a name, its owner's alone, to
start another project from.

Revision ID: 0501_proj_propose
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0501_proj_propose"
down_revision = "0500_proj_job_tree"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("proj_asks", sa.Column("proposal", postgresql.JSONB(), nullable=True))
    op.create_table(
        "proj_crew_templates",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("members", postgresql.JSONB(), nullable=False, server_default="[]"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_proj_crew_templates_user_id", "proj_crew_templates", ["user_id"])


def downgrade() -> None:
    op.drop_index("ix_proj_crew_templates_user_id", table_name="proj_crew_templates")
    op.drop_table("proj_crew_templates")
    op.drop_column("proj_asks", "proposal")
