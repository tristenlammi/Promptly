"""Promptly Projects: paired computers, projects, threads, turns and steps.

The first tables of Projects (``app/projects``): a project is tied to one
folder on one of the owner's own computers, and a model works in it through a
small program on that computer (the "runner") which dials out to this server.

* ``proj_runners`` — a paired computer. Its credential is stored as a hash;
  it belongs to one person and can be cut off (``revoked_at``).
* ``proj_connects`` — a computer asking to be paired: it shows a short code,
  a signed-in admin types it in and approves, the computer collects its
  credential once.
* ``proj_projects`` — owner, name, which computer, and the folder as an
  opaque id the computer chose (plus the label it gave). The server never
  holds a path on that computer. A dollar budget in micros is required.
* ``proj_threads`` / ``proj_turns`` / ``proj_steps`` — a conversation in a
  project, each prompt in it, and each thing done for that prompt. Nothing
  writes turns or steps yet (the agent loop comes next); the shape is here so
  that loop needs no further migration.
* ``app_settings.projects_enabled`` — the whole feature, off until an admin
  turns it on. Even then it is for admin accounts only for now.

Everything hangs off the owner and goes when the account goes.

Revision ID: 0488_projects
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0488_projects"
down_revision = "0487_usage_ledger"
branch_labels = None
depends_on = None

_UUID = postgresql.UUID(as_uuid=True)
_NOW = sa.text("now()")


def _user() -> sa.Column:
    return sa.Column("user_id", _UUID, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False)


def upgrade() -> None:
    op.add_column(
        "app_settings", sa.Column("projects_enabled", sa.Boolean(), nullable=False, server_default="false")
    )

    op.create_table(
        "proj_runners",
        sa.Column("id", _UUID, primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=_NOW),
        _user(),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("platform", sa.String(16), nullable=False),
        sa.Column("token_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("version", sa.String(32), nullable=True),
        sa.Column("proto", sa.SmallInteger(), nullable=True),
        sa.Column("engine", postgresql.JSONB(), nullable=True),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_proj_runners_user", "proj_runners", ["user_id"])

    op.create_table(
        "proj_connects",
        sa.Column("id", _UUID, primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=_NOW),
        sa.Column("code", sa.String(16), nullable=False, unique=True),
        sa.Column("poll_hash", sa.String(64), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("platform", sa.String(16), nullable=False),
        sa.Column("status", sa.String(12), nullable=False, server_default="pending"),
        sa.Column("token_version", sa.Integer(), nullable=True),
        sa.Column("user_id", _UUID, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("status in ('pending', 'approved', 'denied')", name="ck_proj_connects_status"),
    )
    op.create_index("ix_proj_connects_expires", "proj_connects", ["expires_at"])

    op.create_table(
        "proj_projects",
        sa.Column("id", _UUID, primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=_NOW),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=_NOW),
        _user(),
        sa.Column("runner_id", _UUID, sa.ForeignKey("proj_runners.id", ondelete="SET NULL"), nullable=True),
        # Chosen on the computer. Opaque here: never a path.
        sa.Column("folder_id", sa.String(64), nullable=False),
        sa.Column("folder_label", sa.String(200), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("budget_micros", sa.BigInteger(), nullable=False),
        # A cache: what the project has cost is the sum of its ledger rows.
        sa.Column("spent_micros", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column(
            "orchestrator_provider_id",
            _UUID,
            sa.ForeignKey("model_providers.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("orchestrator_model_id", sa.String(255), nullable=True),
        sa.Column("network_mode", sa.String(12), nullable=False, server_default="open"),
        sa.Column("settings", postgresql.JSONB(), nullable=False, server_default="{}"),
        sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("budget_micros > 0", name="ck_proj_projects_budget"),
        sa.CheckConstraint("network_mode in ('open', 'allowed')", name="ck_proj_projects_network"),
    )
    op.create_index("ix_proj_projects_user", "proj_projects", ["user_id"])
    # One project per folder on a computer.
    op.create_index(
        "uq_proj_projects_folder",
        "proj_projects",
        ["runner_id", "folder_id"],
        unique=True,
        postgresql_where=sa.text("runner_id is not null"),
    )

    op.create_table(
        "proj_threads",
        sa.Column("id", _UUID, primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=_NOW),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=_NOW),
        _user(),
        sa.Column("project_id", _UUID, sa.ForeignKey("proj_projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("title", sa.String(200), nullable=False, server_default=""),
    )
    op.create_index("ix_proj_threads_project", "proj_threads", ["project_id"])
    op.create_index("ix_proj_threads_user", "proj_threads", ["user_id"])

    op.create_table(
        "proj_turns",
        sa.Column("id", _UUID, primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=_NOW),
        sa.Column("thread_id", _UUID, sa.ForeignKey("proj_threads.id", ondelete="CASCADE"), nullable=False),
        sa.Column("seq", sa.Integer(), nullable=False),
        sa.Column("prompt", sa.Text(), nullable=False),
        sa.Column("checkpoint", sa.String(64), nullable=True),
        sa.Column("status", sa.String(12), nullable=False, server_default="running"),
        sa.Column("resume_count", sa.SmallInteger(), nullable=False, server_default="0"),
        sa.Column("summary", postgresql.JSONB(), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("thread_id", "seq", name="uq_proj_turns_seq"),
        sa.CheckConstraint(
            "status in ('running', 'done', 'stopped', 'failed', 'interrupted', 'paused', 'rewound')",
            name="ck_proj_turns_status",
        ),
    )

    op.create_table(
        "proj_steps",
        sa.Column("id", _UUID, primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=_NOW),
        sa.Column("turn_id", _UUID, sa.ForeignKey("proj_turns.id", ondelete="CASCADE"), nullable=False),
        sa.Column("seq", sa.Integer(), nullable=False),
        sa.Column("kind", sa.String(24), nullable=False),
        # The id of the request sent to the computer for this step, the same
        # one on a retry, so a step is never run twice.
        sa.Column("request_id", sa.String(64), nullable=True),
        sa.Column("payload", postgresql.JSONB(), nullable=False, server_default="{}"),
        sa.UniqueConstraint("turn_id", "seq", name="uq_proj_steps_seq"),
    )


def downgrade() -> None:
    op.drop_table("proj_steps")
    op.drop_table("proj_turns")
    op.drop_table("proj_threads")
    op.drop_table("proj_projects")
    op.drop_table("proj_connects")
    op.drop_table("proj_runners")
    op.drop_column("app_settings", "projects_enabled")
