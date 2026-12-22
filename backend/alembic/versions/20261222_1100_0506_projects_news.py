"""News from Promptly Projects on your computer: ``push_preferences.projects``
is the switch for "an agent needs you", "finished" and "didn't finish".

Revision ID: 0506_projects_news
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0506_projects_news"
down_revision = "0505_computer_models"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("push_preferences", sa.Column("projects", sa.Boolean(), nullable=False, server_default=sa.text("true")))


def downgrade() -> None:
    op.drop_column("push_preferences", "projects")
