"""Who lives here: everybody with an account, except people invited as a guest.

Its own column and not a key in ``users.settings``: that one is saved as a
whole by many of the person's own routes, and only an admin may change this.

Revision ID: 0541_lives_here
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0541_lives_here"
down_revision = "0540_house_contacts"
branch_labels = None
depends_on = None


GUESTS = "UPDATE users SET lives_here = false WHERE id IN (SELECT user_id FROM invites WHERE kind = 'guest' AND user_id IS NOT NULL)"


def upgrade() -> None:
    op.add_column("users", sa.Column("lives_here", sa.Boolean(), nullable=False, server_default="true"))
    op.execute(GUESTS)


def downgrade() -> None:
    op.drop_column("users", "lives_here")
