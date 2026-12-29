"""Two choices of the owner, for what was there before.

* Passwords no longer says it's a preview. An admin can still turn that on.
* Health's notifications stop naming the medicine, the doctor or the vaccine,
  as they already do for a new file. Whoever wants the names turns them on
  again in Health's settings.

Revision ID: 0650_owner_answers
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0650_owner_answers"
down_revision = "0630_pw_backin"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.alter_column("pw_settings", "preview_badge", server_default=sa.text("false"))
    op.execute("UPDATE pw_settings SET preview_badge = false")
    op.execute(
        "UPDATE item_documents SET data = jsonb_set(data, '{settings,discreet_reminders}', 'true'), revision = revision + 1, updated_at = now() "
        "WHERE kind = 'health' AND jsonb_typeof(data->'settings') = 'object' AND data->'settings'->'discreet_reminders' IS DISTINCT FROM 'true'::jsonb"
    )


def downgrade() -> None:
    op.alter_column("pw_settings", "preview_badge", server_default=sa.text("true"))
