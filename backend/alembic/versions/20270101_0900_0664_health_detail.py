"""What a watch measured through one day or one night.

Heart rate by the minute, steps by the hour and the phases of a night. Kept
beside the Health file and not in it: the file is opened whole, this only a
day at a time.

Revision ID: 0664_health_detail
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0664_health_detail"
down_revision = "0663_voice_rooms_back"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "health_detail",
        sa.Column("file_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("files.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("day", sa.Date(), primary_key=True),
        sa.Column("what", sa.String(24), primary_key=True),
        sa.Column("value", postgresql.JSONB(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )


def downgrade() -> None:
    op.drop_table("health_detail")
