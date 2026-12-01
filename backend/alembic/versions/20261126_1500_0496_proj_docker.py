"""Promptly Projects: a project that uses Docker.

``proj_projects.uses_docker`` — the owner marked the project "This project
uses Docker": its sandbox gets a container engine of its own. Sent as
``docker: true|false`` on every ``sandbox.ensure`` (the runner contract's
"Additions (2026-11-26, Docker projects)"). Only ever changed by the owner,
and only while nothing is being worked on.

Revision ID: 0496_proj_docker
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0496_proj_docker"
down_revision = "0495_proj_attach"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("proj_projects", sa.Column("uses_docker", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    op.drop_column("proj_projects", "uses_docker")
