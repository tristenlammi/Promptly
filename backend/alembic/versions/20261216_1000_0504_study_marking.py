"""Study: an answer is saved before it is marked.

``study_steps.marking`` holds the answer while the teacher reads it in the
background, then what it changed (for the page to fetch, also after a
restart or a dropped connection).

Revision ID: 0504_study_marking
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0504_study_marking"
down_revision = "0503_remove_projects"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("study_steps", sa.Column("marking", postgresql.JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column("study_steps", "marking")
