"""Promptly Projects: a job that replaces one the orchestrator stopped.

``proj_jobs.replaces`` is the number (``seq``) of a job of the same prompt
that the orchestrator stopped and then started again as this one (same
role, much the same title). The crew panel folds the old one into one
quiet line, "replaced by job N". Set by code only.

Revision ID: 0498_proj_job_replaces
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0498_proj_job_replaces"
down_revision = "0497_proj_good_at"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("proj_jobs", sa.Column("replaces", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("proj_jobs", "replaces")
