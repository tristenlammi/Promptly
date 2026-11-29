"""Promptly Projects: what each crew member is good at, and why a job went where.

``proj_crew.good_at`` is a few words of the owner's (``creative writing, page
copy``): the orchestrator is shown them on the crew's team sheet and hands
each job to the member whose strengths fit. ``proj_jobs.pick_why`` is the
short reason a job went to the model it did, shown on the job in the crew
panel. Both are scrubbed of anything that looks like a secret before saving.

Revision ID: 0497_proj_good_at
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0497_proj_good_at"
down_revision = "0494_proj_pv_domain"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("proj_crew", sa.Column("good_at", sa.String(120), nullable=False, server_default=""))
    op.add_column("proj_jobs", sa.Column("pick_why", sa.String(200), nullable=True))


def downgrade() -> None:
    op.drop_column("proj_jobs", "pick_why")
    op.drop_column("proj_crew", "good_at")
