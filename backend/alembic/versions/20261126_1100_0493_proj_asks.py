"""Promptly Projects: decisions the owner is asked for.

``proj_asks`` — one row per question an orchestrator (or the lone agent of a
project with no crew) put to the owner with ``ask_owner``: a short title, the
question, two to four options (each with what it leads to), which one the
agent recommends, whether the owner may answer in their own words, and what
waits for the answer (``blocks_all``: everything; otherwise ``blocks`` says
which work, in words). ``seq`` numbers them per project ("decision 3").

``status`` is ``open`` until the owner answers (``answered``; ``answer``
holds the choice and who made it: the owner, or the project's "go with the
recommended option after N minutes" setting, which sets ``auto_at`` when the
question is asked). ``cancelled``: the work it was asked for was stopped or
rewound before it was answered.

Blocking is enforced from these rows by code (``app/projects/asks.py``):
nothing an agent says opens or closes one.

Also ``proj_projects.folder_path``: the folder's full path on the owner's
computer, as text the computer chose to send (optional; older apps send
none). It is shown to the owner and to nobody else, and is never used to
address anything: every request still names the folder by its id.

Revision ID: 0493_proj_asks
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0493_proj_asks"
down_revision = "0492_proj_machine"
branch_labels = None
depends_on = None

_UUID = postgresql.UUID(as_uuid=True)


def upgrade() -> None:
    op.create_table(
        "proj_asks",
        sa.Column("id", _UUID, primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("user_id", _UUID, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("project_id", _UUID, sa.ForeignKey("proj_projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("turn_id", _UUID, sa.ForeignKey("proj_turns.id", ondelete="CASCADE"), nullable=False),
        sa.Column("seq", sa.Integer(), nullable=False),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("question", sa.Text(), nullable=False),
        sa.Column("options", postgresql.JSONB(), nullable=False, server_default="[]"),
        sa.Column("recommended", sa.SmallInteger(), nullable=True),
        sa.Column("allow_other", sa.Boolean(), nullable=False, server_default="true"),
        sa.Column("blocks_all", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("blocks", sa.Text(), nullable=False, server_default=""),
        sa.Column("meanwhile", sa.Text(), nullable=False, server_default=""),
        sa.Column("status", sa.String(12), nullable=False, server_default="open"),
        sa.Column("answer", postgresql.JSONB(), nullable=True),
        sa.Column("auto_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("answered_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("project_id", "seq", name="uq_proj_asks_seq"),
        sa.CheckConstraint("status in ('open', 'answered', 'cancelled')", name="ck_proj_asks_status"),
    )
    op.create_index("ix_proj_asks_open", "proj_asks", ["project_id"], postgresql_where=sa.text("status = 'open'"))
    op.create_index("ix_proj_asks_turn", "proj_asks", ["turn_id"])
    op.add_column("proj_projects", sa.Column("folder_path", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("proj_projects", "folder_path")
    op.drop_index("ix_proj_asks_turn", table_name="proj_asks")
    op.drop_index("ix_proj_asks_open", table_name="proj_asks")
    op.drop_table("proj_asks")
