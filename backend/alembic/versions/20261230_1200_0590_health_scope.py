"""A linked phone may bring what it and a watch measured into its person's own
Health (app password scope ``health``).

Phones linked from now on have it. One linked earlier gets it when its person
says so (Account → Devices): nobody's watch starts sending by an update.

Revision ID: 0590_health_scope
"""
from __future__ import annotations

from alembic import op

revision = "0590_health_scope"
down_revision = "0541_lives_here"
branch_labels = None
depends_on = None

_OLD = "'dav:read','dav:write','dav:delete','upload','maps','assistant','widgets'"


def _allow(scopes: str) -> None:
    op.drop_constraint("ck_app_passwords_scopes", "app_passwords", type_="check")
    op.create_check_constraint("ck_app_passwords_scopes", "app_passwords", f"scopes <@ ARRAY[{scopes}]::varchar[]")


def upgrade() -> None:
    _allow(f"{_OLD},'health'")


def downgrade() -> None:
    op.execute("UPDATE app_passwords SET scopes = array_remove(scopes, 'health')")
    _allow(_OLD)
