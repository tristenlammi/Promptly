"""A mailbox can have a short name of your own.

Revision ID: 0602_mail_box_name
"""
from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision = "0602_mail_box_name"
down_revision = "0601_mail_no_invite"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("mail_accounts", sa.Column("name", sa.String(20), nullable=False, server_default=""))


def downgrade() -> None:
    op.drop_column("mail_accounts", "name")
