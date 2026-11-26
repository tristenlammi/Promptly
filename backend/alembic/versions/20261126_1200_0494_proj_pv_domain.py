"""Promptly Projects: a preview address.

``app_settings.projects_preview_domain`` is a wildcard domain an admin sets
(``*.preview.example.org``) so that a project's live preview can be shown at
an address of its own, where the app's own sign-in, storage and cookies work
(``app/projects/preview_origin.py``). NULL (the default): only ``*.localhost``
is used, on a local install; anywhere else a preview stays boxed.

Revision ID: 0494_proj_pv_domain
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0494_proj_pv_domain"
down_revision = "0492_proj_machine"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("app_settings", sa.Column("projects_preview_domain", sa.String(255), nullable=True))


def downgrade() -> None:
    op.drop_column("app_settings", "projects_preview_domain")
