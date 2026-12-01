"""Promptly Projects: what the one-agent loop needs to remember.

* ``proj_turns`` gains the model a prompt ran on, its check command, why it
  is paused, and which rewind (if any) took it back.
* ``proj_gates`` — a question the run stopped to ask its owner. Today only
  "the budget is used up: raise it, or stop".
* ``proj_decisions`` — the project's decisions log: short lines the agent
  records through a tool, numbered, never rewritten. The owner can strike one.
* ``proj_work`` — the open-work list: what is still to do, kept across prompts.
* ``proj_rewinds`` — each time the folder was taken back to how it was before
  a prompt, with the checkpoint made just before, so it can be undone.

Everything hangs off the owner and goes when the account goes.

Revision ID: 0489_proj_agents
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0489_proj_agents"
down_revision = "0488_projects"
branch_labels = None
depends_on = None

_UUID = postgresql.UUID(as_uuid=True)
_NOW = sa.text("now()")


def _base(*cols: sa.Column) -> list[sa.Column]:
    return [
        sa.Column("id", _UUID, primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=_NOW),
        sa.Column("user_id", _UUID, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("project_id", _UUID, sa.ForeignKey("proj_projects.id", ondelete="CASCADE"), nullable=False),
        *cols,
    ]


def upgrade() -> None:
    op.create_table(
        "proj_rewinds",
        *_base(
            # The prompt the folder was taken back to the start of.
            sa.Column("turn_id", _UUID, sa.ForeignKey("proj_turns.id", ondelete="CASCADE"), nullable=False),
            # The folder as it was just before the rewind: what "undo" restores.
            sa.Column("checkpoint_before", sa.String(64), nullable=False),
            sa.Column("undone_at", sa.DateTime(timezone=True), nullable=True),
        ),
    )
    op.create_index("ix_proj_rewinds_project", "proj_rewinds", ["project_id"])

    op.add_column(
        "proj_turns",
        sa.Column("provider_id", _UUID, sa.ForeignKey("model_providers.id", ondelete="SET NULL"), nullable=True),
    )
    op.add_column("proj_turns", sa.Column("model_id", sa.String(255), nullable=True))
    op.add_column("proj_turns", sa.Column("check_command", sa.Text(), nullable=True))
    op.add_column("proj_turns", sa.Column("pause_reason", sa.String(24), nullable=True))
    op.add_column(
        "proj_turns",
        sa.Column("rewind_id", _UUID, sa.ForeignKey("proj_rewinds.id", ondelete="SET NULL"), nullable=True),
    )
    op.create_index("ix_proj_turns_status", "proj_turns", ["status"])

    op.create_table(
        "proj_gates",
        *_base(
            sa.Column("turn_id", _UUID, sa.ForeignKey("proj_turns.id", ondelete="CASCADE"), nullable=False),
            sa.Column("kind", sa.String(16), nullable=False),
            sa.Column("payload", postgresql.JSONB(), nullable=False, server_default="{}"),
            sa.Column("status", sa.String(12), nullable=False, server_default="pending"),
            sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
            sa.CheckConstraint("status in ('pending', 'approved', 'denied')", name="ck_proj_gates_status"),
        ),
    )
    op.create_index("ix_proj_gates_project", "proj_gates", ["project_id", "status"])

    op.create_table(
        "proj_decisions",
        *_base(
            sa.Column("seq", sa.Integer(), nullable=False),
            sa.Column("text", sa.Text(), nullable=False),
            sa.Column("struck_at", sa.DateTime(timezone=True), nullable=True),
            sa.UniqueConstraint("project_id", "seq", name="uq_proj_decisions_seq"),
        ),
    )

    op.create_table(
        "proj_work",
        *_base(
            sa.Column("seq", sa.Integer(), nullable=False),
            sa.Column("text", sa.Text(), nullable=False),
            sa.Column("done_at", sa.DateTime(timezone=True), nullable=True),
            sa.UniqueConstraint("project_id", "seq", name="uq_proj_work_seq"),
        ),
    )


def downgrade() -> None:
    op.drop_table("proj_work")
    op.drop_table("proj_decisions")
    op.drop_table("proj_gates")
    op.drop_index("ix_proj_turns_status", table_name="proj_turns")
    op.drop_column("proj_turns", "rewind_id")
    op.drop_column("proj_turns", "pause_reason")
    op.drop_column("proj_turns", "check_command")
    op.drop_column("proj_turns", "model_id")
    op.drop_column("proj_turns", "provider_id")
    op.drop_table("proj_rewinds")
