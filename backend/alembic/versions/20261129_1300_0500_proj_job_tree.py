"""Promptly Projects: jobs under a head's job, and a head's own questions.

``proj_jobs.parent_job_id``: the job of the head that handed this job out
(NULL: the orchestrator did). A head's reports work in copies made from the
head's copy and land into it; the head's own job lands one level up.
``proj_asks.job_id``: the head's job that asked the owner this (NULL: the
orchestrator, or the lone agent); the answer goes to that job's agent.

Revision ID: 0500_proj_job_tree
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0500_proj_job_tree"
down_revision = "0499_proj_crew_tree"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("proj_jobs", sa.Column("parent_job_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("proj_jobs.id", ondelete="CASCADE"), nullable=True))
    op.create_index("ix_proj_jobs_parent_job_id", "proj_jobs", ["parent_job_id"])
    op.add_column("proj_asks", sa.Column("job_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("proj_jobs.id", ondelete="SET NULL"), nullable=True))


def downgrade() -> None:
    op.drop_column("proj_asks", "job_id")
    op.drop_index("ix_proj_jobs_parent_job_id", table_name="proj_jobs")
    op.drop_column("proj_jobs", "parent_job_id")
