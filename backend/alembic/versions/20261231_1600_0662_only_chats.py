"""Chats of other apps: only real chats, and nothing in Quiet by itself.

* ``bridge_chats.kept_out`` (in place of ``asks``): a message request or a
  Marketplace chat. The requests that are here leave every list at once; what
  was said in them goes with the next tidying (``bridges.inbound.tidy``).
* ``bridge_chats.muted``: muted in the other app.
* ``bridge_accounts.partly_at``: connected, but not all of it.
* Groups that were in Quiet only because groups started there go back to Show.
  The two can be told apart: what a person chose is in ``bridge_chats.mode``.

Revision ID: 0662_only_chats
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0662_only_chats"
down_revision = "0661_no_reply"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("bridge_accounts", sa.Column("partly_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("bridge_chats", sa.Column("kept_out", sa.String(8), nullable=False, server_default=""))
    op.add_column("bridge_chats", sa.Column("muted", sa.Boolean(), nullable=False, server_default="false"))
    op.execute("UPDATE rooms r SET archived_at = now() FROM bridge_chats c WHERE c.room_id = r.id AND c.asks AND r.archived_at IS NULL")
    op.execute("UPDATE bridge_chats SET kept_out = 'request' WHERE asks")
    op.execute(
        "UPDATE room_members m SET notify = NULL FROM bridge_chats c JOIN bridge_accounts a ON a.user_id = c.user_id AND a.app = c.app "
        "WHERE m.room_id = c.room_id AND m.user_id = c.user_id AND c.mode IS NULL AND a.mode = 'show' AND m.notify = 'none'"
    )
    op.drop_column("bridge_chats", "asks")


def downgrade() -> None:
    op.add_column("bridge_chats", sa.Column("asks", sa.Boolean(), nullable=False, server_default="false"))
    op.execute("UPDATE bridge_chats SET asks = true WHERE kept_out = 'request'")
    op.drop_column("bridge_chats", "muted")
    op.drop_column("bridge_chats", "kept_out")
    op.drop_column("bridge_accounts", "partly_at")
