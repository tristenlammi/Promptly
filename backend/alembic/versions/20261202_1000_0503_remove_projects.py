"""Remove Promptly Projects.

Drops the 17 ``proj_*`` tables (0488 to 0502) and the two ``app_settings``
columns the feature added (``projects_enabled``, ``projects_preview_domain``).
The feature shipped switched off and the program that connects a computer was
never released, so these hold nothing. Its code was deleted in the same
change and is kept on the ``projects`` branch (tag ``v0.56.0``).

``usage_ledger.project_id`` and ``usage_reservations.project_id`` belong to
Usage, have no foreign key, and stay.

Irreversible: the schema can't be restored without the deleted code.

Revision ID: 0503_remove_projects
"""
from __future__ import annotations

from alembic import op

revision = "0503_remove_projects"
down_revision = "0502_proj_seats"
branch_labels = None
depends_on = None

# CASCADE makes the order free; listed to show everything that goes.
_TABLES = [
    "proj_agents",
    "proj_jobs",
    "proj_model_checks",
    "proj_crew_templates",
    "proj_crew",
    "proj_steps",
    "proj_work",
    "proj_decisions",
    "proj_attachments",
    "proj_asks",
    "proj_gates",
    "proj_rewinds",
    "proj_turns",
    "proj_threads",
    "proj_projects",
    "proj_connects",
    "proj_runners",
]

_APP_SETTINGS_COLS = ["projects_enabled", "projects_preview_domain"]


def upgrade() -> None:
    for table in _TABLES:
        op.execute(f'DROP TABLE IF EXISTS "{table}" CASCADE')
    for col in _APP_SETTINGS_COLS:
        op.execute(f'ALTER TABLE app_settings DROP COLUMN IF EXISTS "{col}"')


def downgrade() -> None:
    raise NotImplementedError(
        "Projects was removed in 0503; its schema cannot be restored without "
        "the deleted application code (branch `projects`, tag v0.56.0)."
    )
