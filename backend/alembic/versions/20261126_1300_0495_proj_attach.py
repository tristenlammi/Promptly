"""Promptly Projects: attachments on a message, and the dead ``spent_micros`` column.

``proj_attachments`` — a file the owner attached in a project's chat box (or
to a message for one agent): a picture, a document, any allowed file. It is
the owner's private project data: looked up by owner (404 to anyone else),
and deleted with the project (the row by cascade, the stored bytes by the
delete route). ``kind`` is ``image`` (given to a model that can see as a
picture), ``document`` (read into ``text`` by the Files extractor, cut to a
cap; ``text_chars`` is how much there was, ``pages`` a PDF's page count) or
``file`` (named to the model, not read).

``proj_turns.attachments`` / ``proj_jobs.attachments`` — what was attached to
a prompt, and what the orchestrator passed on to a job:
``[{"id", "name", "kind", ...}]``.

``proj_projects.spent_micros`` is dropped. Nothing ever wrote it (it read 0
after real work); what a project has spent is the sum of its usage-ledger
rows, which is what the budget bar, the projects list and the hold all read.

Revision ID: 0495_proj_attach
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0495_proj_attach"
down_revision = "0493_proj_asks"
branch_labels = None
depends_on = None

_UUID = postgresql.UUID(as_uuid=True)


def upgrade() -> None:
    op.create_table(
        "proj_attachments",
        sa.Column("id", _UUID, primary_key=True),
        sa.Column("user_id", _UUID, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("project_id", _UUID, sa.ForeignKey("proj_projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("filename", sa.String(255), nullable=False),
        sa.Column("mime", sa.String(127), nullable=False),
        sa.Column("size", sa.BigInteger(), nullable=False),
        sa.Column("kind", sa.String(12), nullable=False),
        sa.Column("storage_path", sa.Text(), nullable=False),
        sa.Column("text", sa.Text(), nullable=True),
        sa.Column("text_chars", sa.Integer(), nullable=True),
        sa.Column("pages", sa.Integer(), nullable=True),
        sa.Column("cut", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_proj_attachments_project", "proj_attachments", ["project_id"])
    op.add_column("proj_turns", sa.Column("attachments", postgresql.JSONB(), nullable=False, server_default="[]"))
    op.add_column("proj_jobs", sa.Column("attachments", postgresql.JSONB(), nullable=False, server_default="[]"))
    op.drop_column("proj_projects", "spent_micros")


def downgrade() -> None:
    op.add_column("proj_projects", sa.Column("spent_micros", sa.BigInteger(), nullable=False, server_default="0"))
    op.drop_column("proj_jobs", "attachments")
    op.drop_column("proj_turns", "attachments")
    op.drop_index("ix_proj_attachments_project", table_name="proj_attachments")
    op.drop_table("proj_attachments")
