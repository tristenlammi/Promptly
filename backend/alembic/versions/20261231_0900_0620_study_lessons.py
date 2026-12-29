"""Study, one thing at a time: whole small lessons, second tries, your own pages.

* ``study_concepts``: ``pack`` (the small lesson written in one go, with its
  spare questions), ``can`` ("You can …"), ``hidden`` (taken out of the plan by
  the learner; kept, so it can be put back) and ``pages`` (where in the
  learner's own material it is).
* ``study_steps``: ``tries`` (the goes before the one that counted) and
  ``objection`` ("that doesn't look right", and what came of it).
* ``study_subjects``: ``kind`` (a course, or one homework sheet), ``pace`` and
  ``likes`` (what the learner told the teacher), ``plan_undo``, ``sheet``.
* ``study_sessions.minutes``: 5, 10 or 20.
* ``study_sources``: ``state`` and ``note`` (what couldn't be read, in words),
  ``pages``; ``study_pieces`` holds the whole text, page by page.
* ``study_watchers``: who a learner lets see their weekly line.
* ``app_settings.study_mark_*``: a second model, for marking (empty: one for
  everything).

What people have stays: courses, steps, progress and schedules aren't touched.
The entry quiz is gone, so a course still waiting for it is simply ready to
start, and a quiz left half-way is closed. Running it again changes nothing.

Revision ID: 0620_study_lessons
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0620_study_lessons"
down_revision = "0591_water_to_macros"
branch_labels = None
depends_on = None

J = postgresql.JSONB


def upgrade() -> None:
    op.add_column("study_concepts", sa.Column("pack", J(), nullable=True))
    op.add_column("study_concepts", sa.Column("can", sa.Text(), nullable=False, server_default=""))
    op.add_column("study_concepts", sa.Column("hidden", sa.Boolean(), nullable=False, server_default="false"))
    op.add_column("study_concepts", sa.Column("pages", J(), nullable=False, server_default="[]"))
    op.add_column("study_steps", sa.Column("tries", J(), nullable=False, server_default="[]"))
    op.add_column("study_steps", sa.Column("objection", J(), nullable=True))
    op.add_column("study_subjects", sa.Column("kind", sa.String(8), nullable=False, server_default="course"))
    op.add_column("study_subjects", sa.Column("pace", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("study_subjects", sa.Column("likes", J(), nullable=False, server_default="[]"))
    op.add_column("study_subjects", sa.Column("plan_undo", J(), nullable=True))
    op.add_column("study_subjects", sa.Column("sheet", J(), nullable=True))
    op.add_column("study_sessions", sa.Column("minutes", sa.Integer(), nullable=True))
    op.add_column("study_sources", sa.Column("state", sa.String(8), nullable=False, server_default="read"))
    op.add_column("study_sources", sa.Column("note", sa.Text(), nullable=False, server_default=""))
    op.add_column("study_sources", sa.Column("pages", sa.Integer(), nullable=True))
    op.create_table(
        "study_pieces",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("subject_id", sa.Uuid(), sa.ForeignKey("study_subjects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("source_id", sa.Uuid(), sa.ForeignKey("study_sources.id", ondelete="CASCADE"), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("page", sa.Integer(), nullable=True),
        sa.Column("text", sa.Text(), nullable=False),
    )
    op.create_index("ix_study_pieces_subject", "study_pieces", ["subject_id", "source_id", "position"])
    op.create_table(
        "study_watchers",
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("viewer_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("told_week", sa.String(10), nullable=True),
    )
    op.create_index("ix_study_watchers_viewer", "study_watchers", ["viewer_id"])
    op.add_column("app_settings", sa.Column("study_mark_provider_id", sa.Uuid(), sa.ForeignKey("model_providers.id", ondelete="SET NULL"), nullable=True))
    op.add_column("app_settings", sa.Column("study_mark_model_id", sa.String(255), nullable=True))
    op.execute("UPDATE study_sessions SET status = 'done', ended_at = now() WHERE kind = 'placement' AND status = 'active'")
    op.execute("UPDATE study_subjects SET status = 'active' WHERE status = 'placement'")


def downgrade() -> None:
    op.drop_column("app_settings", "study_mark_model_id")
    op.drop_column("app_settings", "study_mark_provider_id")
    op.drop_table("study_watchers")
    op.drop_table("study_pieces")
    for table, cols in (
        ("study_sources", ("pages", "note", "state")), ("study_sessions", ("minutes",)),
        ("study_subjects", ("sheet", "plan_undo", "likes", "pace", "kind")), ("study_steps", ("objection", "tries")),
        ("study_concepts", ("pages", "hidden", "can", "pack")),
    ):
        for c in cols:
            op.drop_column(table, c)
