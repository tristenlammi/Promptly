"""Promptly Projects: the crew as a tree, and a member's own instructions.

``proj_crew.parent_id``: the member this one reports to (NULL: the
orchestrator). At most three levels below the orchestrator; enforced when the
crew is saved. ``proj_crew.prompt``: the owner's instructions for this member,
added to its role's fixed prompt under its own heading. They never change its
tools, budget, sandbox, model or rules. ``proj_crew.budget_micros``: an
optional cap on what this member's branch may spend, inside the project's
budget. ``proj_agents.member_id``: the crew member an agent was started as.

Revision ID: 0499_proj_crew_tree
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0499_proj_crew_tree"
down_revision = "0498_proj_job_replaces"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("proj_crew", sa.Column("parent_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("proj_crew.id", ondelete="CASCADE"), nullable=True))
    op.add_column("proj_crew", sa.Column("prompt", sa.Text(), nullable=False, server_default=""))
    op.add_column("proj_crew", sa.Column("budget_micros", sa.BigInteger(), nullable=True))
    op.add_column("proj_agents", sa.Column("member_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("proj_crew.id", ondelete="SET NULL"), nullable=True))


def downgrade() -> None:
    op.drop_column("proj_agents", "member_id")
    op.drop_column("proj_crew", "budget_micros")
    op.drop_column("proj_crew", "prompt")
    op.drop_column("proj_crew", "parent_id")
