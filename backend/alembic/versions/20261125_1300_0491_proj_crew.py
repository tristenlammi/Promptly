"""Promptly Projects: the crew.

* ``proj_crew`` — per project, which models may be used and as what: one
  row per model and role (``orchestrator``, ``builder``, ``scout``,
  ``reviewer``, ``adviser``). Several models may share a role (two builders
  on different models). ``rank`` 1 marks the role's one fallback: the model
  that takes over when another can't go on. Each row carries the owner's
  own note about that model.
* ``proj_model_checks`` — the one-off "does this model really call tools?"
  check, per owner and model, for models whose catalog doesn't say.
* ``proj_jobs`` — what an agent was asked to do for a prompt: its brief, the
  files it owns, its check, and its state (set by code only). ``timeline``
  keeps every change of state with its time, for the run timeline.
* ``proj_agents`` — one row per subagent run: role, model, brief, state, the
  copy it works in, tokens and cost. A handover makes a new row for the same
  job.
* ``proj_steps.agent_id`` — a step now belongs to an agent when a subagent
  took it. Steps of the prompt itself (the lone agent, or the orchestrator)
  keep ``agent_id`` NULL, so nothing changes for a project with no crew.
  Numbering is per prompt for those and per agent for the rest.

Everything hangs off the owner and goes when the account goes. Nothing is
added to the usage ledger's tables: an agent's tokens and cost are kept on
its own row here.

Revision ID: 0491_proj_crew
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0491_proj_crew"
down_revision = "0489_proj_agents"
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
        "proj_crew",
        *_base(
            sa.Column("role", sa.String(16), nullable=False),
            # 0: the model for the role. 1: the one that takes over when it can't go on.
            sa.Column("rank", sa.SmallInteger(), nullable=False, server_default="0"),
            sa.Column("provider_id", _UUID, sa.ForeignKey("model_providers.id", ondelete="CASCADE"), nullable=False),
            sa.Column("model_id", sa.String(255), nullable=False),
            sa.Column("note", sa.Text(), nullable=False, server_default=""),
            sa.UniqueConstraint("project_id", "role", "provider_id", "model_id", "rank", name="uq_proj_crew_member"),
            sa.CheckConstraint("role in ('orchestrator', 'builder', 'scout', 'reviewer', 'adviser')", name="ck_proj_crew_role"),
            sa.CheckConstraint("rank in (0, 1)", name="ck_proj_crew_rank"),
        ),
    )

    # One fallback per role.
    op.create_index("uq_proj_crew_fallback", "proj_crew", ["project_id", "role"], unique=True, postgresql_where=sa.text("rank = 1"))

    op.create_table(
        "proj_model_checks",
        sa.Column("id", _UUID, primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=_NOW),
        sa.Column("user_id", _UUID, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("provider_id", _UUID, sa.ForeignKey("model_providers.id", ondelete="CASCADE"), nullable=False),
        sa.Column("model_id", sa.String(255), nullable=False),
        sa.Column("ok", sa.Boolean(), nullable=False),
        # "called", "no_call", "error": what the check saw, never what was said.
        sa.Column("detail", sa.String(24), nullable=False, server_default=""),
        sa.UniqueConstraint("user_id", "provider_id", "model_id", name="uq_proj_model_checks"),
    )

    op.create_table(
        "proj_jobs",
        *_base(
            sa.Column("turn_id", _UUID, sa.ForeignKey("proj_turns.id", ondelete="CASCADE"), nullable=False),
            sa.Column("seq", sa.Integer(), nullable=False),
            sa.Column("role", sa.String(16), nullable=False),
            sa.Column("title", sa.String(200), nullable=False),
            sa.Column("brief", sa.Text(), nullable=False),
            # Paths (files or folders) the job was told are its to change.
            sa.Column("files", postgresql.JSONB(), nullable=False, server_default="[]"),
            sa.Column("check_command", sa.Text(), nullable=True),
            sa.Column("state", sa.String(16), nullable=False, server_default="waiting"),
            # Why it was sent back, failed or stopped. Words written by code.
            sa.Column("reason", sa.Text(), nullable=True),
            sa.Column("check", postgresql.JSONB(), nullable=True),
            sa.Column("check_rounds", sa.SmallInteger(), nullable=False, server_default="0"),
            sa.Column("sent_back", sa.SmallInteger(), nullable=False, server_default="0"),
            sa.Column("handovers", sa.SmallInteger(), nullable=False, server_default="0"),
            sa.Column("malformed", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("rebriefed", sa.SmallInteger(), nullable=False, server_default="0"),
            sa.Column("stopped_by", sa.String(16), nullable=True),
            sa.Column("files_changed", postgresql.JSONB(), nullable=True),
            sa.Column("base_checkpoint", sa.String(64), nullable=True),
            sa.Column("landed_checkpoint", sa.String(64), nullable=True),
            sa.Column("landed_tree", sa.String(64), nullable=True),
            sa.Column("review", postgresql.JSONB(), nullable=True),
            sa.Column("report", sa.Text(), nullable=True),
            # NULL: no check, so neither clean nor not.
            sa.Column("clean", sa.Boolean(), nullable=True),
            sa.Column("timeline", postgresql.JSONB(), nullable=False, server_default="[]"),
            sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
            sa.UniqueConstraint("turn_id", "seq", name="uq_proj_jobs_seq"),
            sa.CheckConstraint(
                "state in ('waiting', 'running', 'checked', 'landing', 'landed', 'sent_back', 'done', 'failed', 'stopped')",
                name="ck_proj_jobs_state",
            ),
        ),
    )
    op.create_index("ix_proj_jobs_project", "proj_jobs", ["project_id"])
    op.create_index("ix_proj_jobs_user_role", "proj_jobs", ["user_id", "role"])

    op.create_table(
        "proj_agents",
        *_base(
            sa.Column("turn_id", _UUID, sa.ForeignKey("proj_turns.id", ondelete="CASCADE"), nullable=False),
            sa.Column("job_id", _UUID, sa.ForeignKey("proj_jobs.id", ondelete="CASCADE"), nullable=False),
            sa.Column("role", sa.String(16), nullable=False),
            sa.Column("provider_id", _UUID, sa.ForeignKey("model_providers.id", ondelete="SET NULL"), nullable=True),
            sa.Column("model_id", sa.String(255), nullable=False),
            sa.Column("brief", sa.Text(), nullable=False),
            sa.Column("state", sa.String(16), nullable=False, server_default="waiting"),
            sa.Column("reason", sa.Text(), nullable=True),
            # The copy it works in (the computer's own id for it) and that copy's sandbox.
            sa.Column("copy_id", sa.String(64), nullable=True),
            sa.Column("sandbox", sa.String(120), nullable=True),
            # True: it works in the folder itself (a lone builder, a scout, a reviewer).
            sa.Column("direct", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("input_tokens", sa.BigInteger(), nullable=False, server_default="0"),
            sa.Column("output_tokens", sa.BigInteger(), nullable=False, server_default="0"),
            sa.Column("cost_micros", sa.BigInteger(), nullable=False, server_default="0"),
            sa.Column("model_calls", sa.Integer(), nullable=False, server_default="0"),
            # One line saying what it is doing right now. Written by code.
            sa.Column("now", sa.String(200), nullable=False, server_default=""),
            sa.Column("handover_from", _UUID, nullable=True),
            sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
            sa.CheckConstraint(
                "state in ('waiting', 'running', 'paused', 'interrupted', 'done', 'failed', 'stopped', 'handed_over')",
                name="ck_proj_agents_state",
            ),
        ),
    )
    op.create_index("ix_proj_agents_turn", "proj_agents", ["turn_id"])
    op.create_index("ix_proj_agents_job", "proj_agents", ["job_id"])

    op.add_column("proj_steps", sa.Column("agent_id", _UUID, sa.ForeignKey("proj_agents.id", ondelete="CASCADE"), nullable=True))
    op.drop_constraint("uq_proj_steps_seq", "proj_steps", type_="unique")
    op.create_index("uq_proj_steps_turn_seq", "proj_steps", ["turn_id", "seq"], unique=True, postgresql_where=sa.text("agent_id is null"))
    op.create_index("uq_proj_steps_agent_seq", "proj_steps", ["agent_id", "seq"], unique=True, postgresql_where=sa.text("agent_id is not null"))


def downgrade() -> None:
    op.drop_index("uq_proj_steps_agent_seq", table_name="proj_steps")
    op.drop_index("uq_proj_steps_turn_seq", table_name="proj_steps")
    op.execute("delete from proj_steps where agent_id is not null")
    op.drop_column("proj_steps", "agent_id")
    op.create_unique_constraint("uq_proj_steps_seq", "proj_steps", ["turn_id", "seq"])
    op.drop_table("proj_agents")
    op.drop_table("proj_jobs")
    op.drop_table("proj_model_checks")
    op.drop_table("proj_crew")
