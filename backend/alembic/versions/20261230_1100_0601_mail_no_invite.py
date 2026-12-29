"""An email without an invitation says so with a real NULL.

They were saved with JSON's own null, which "invite IS NULL" doesn't see: Today never
saw anybody waiting for an answer, and bookings weren't found.

Revision ID: 0601_mail_no_invite
"""
from __future__ import annotations

from alembic import op

revision = "0601_mail_no_invite"
down_revision = "0600_mail_sorted"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("UPDATE mail_messages SET invite = NULL WHERE jsonb_typeof(invite) = 'null'")


def downgrade() -> None:
    pass
