"""Notes: the board, the one shopping list, and what a list has learnt.

* ``note_user_state``: ``shopping`` (this is your shopping list; one each),
  ``board_at`` / ``away_at`` (when you put the note back on your board, or
  away), ``found_off`` (the "Save the contact"-like offers you said no to).
* ``note_item_memory``: per list, what is bought often and the aisle someone
  moved a thing to.

Nothing is moved or rewritten: old notes and lists stay as they are. What
lists already have ticked off fills the memory once, so that the first
shopping knows something (running it again changes nothing).

Revision ID: 0530_notes_board
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0530_notes_board"
down_revision = "0541_lives_here"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("note_user_state", sa.Column("shopping", sa.Boolean(), nullable=False, server_default="false"))
    op.add_column("note_user_state", sa.Column("board_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("note_user_state", sa.Column("away_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("note_user_state", sa.Column("found_off", postgresql.JSONB(), nullable=False, server_default="[]"))
    op.create_index(
        "uq_note_user_state_shopping", "note_user_state", ["user_id"], unique=True, postgresql_where=sa.text("shopping"),
    )
    op.create_table(
        "note_item_memory",
        sa.Column("note_id", sa.Uuid(), sa.ForeignKey("notes.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("key", sa.String(120), primary_key=True),
        sa.Column("text", sa.String(200), nullable=False),
        sa.Column("times", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("last_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("aisle", sa.String(16), nullable=True),
    )
    op.execute(
        r"""
        INSERT INTO note_item_memory (note_id, key, text, times, last_at)
        SELECT i.note_id, left(lower(regexp_replace(btrim(i.text), '\s+', ' ', 'g')), 120), left(min(btrim(i.text)), 200),
               count(*), coalesce(max(i.checked_at), now())
        FROM note_items i JOIN notes n ON n.id = i.note_id
        WHERE i.checked AND i.parent_id IS NULL AND btrim(i.text) <> '' AND n.kind = 'list'
          AND (n.list_opts ->> 'aisles' = 'true' OR lower(n.title) ~ '(shop|grocer)')
        GROUP BY 1, 2
        ON CONFLICT DO NOTHING
        """
    )


def downgrade() -> None:
    op.drop_table("note_item_memory")
    op.drop_index("uq_note_user_state_shopping", table_name="note_user_state")
    for col in ("found_off", "away_at", "board_at", "shopping"):
        op.drop_column("note_user_state", col)
