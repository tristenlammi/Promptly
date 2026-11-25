"""Promptly Projects: connecting the same computer again keeps it the same computer.

``machine`` is a value the desktop app makes up once per computer and sends
when it asks to be connected. It is kept on the request while it waits
(``proj_connects.machine``) and on the computer's row
(``proj_runners.machine``). When the same person connects a computer with a
value they already have a row for, that row is used again (new credential)
instead of a second one being made, so its projects keep working.

Both are nullable: older apps send none, and a row without one is never
matched. Matching is always within one person's own rows.

Revision ID: 0492_proj_machine
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0492_proj_machine"
down_revision = "0491_proj_crew"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("proj_runners", sa.Column("machine", sa.String(64), nullable=True))
    op.add_column("proj_connects", sa.Column("machine", sa.String(64), nullable=True))
    op.create_index(
        "ix_proj_runners_machine",
        "proj_runners",
        ["user_id", "machine"],
        postgresql_where=sa.text("machine is not null"),
    )


def downgrade() -> None:
    op.drop_index("ix_proj_runners_machine", table_name="proj_runners")
    op.drop_column("proj_connects", "machine")
    op.drop_column("proj_runners", "machine")
