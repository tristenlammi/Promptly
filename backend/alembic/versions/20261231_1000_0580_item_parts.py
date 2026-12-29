"""App files: the older months of a long diary beside the document.

Macros' days that ended three months ago move from ``item_documents`` to a row
a month (``app/items/parts.py``). Versions kept before this hold everything
themselves and stay as they are.

Revision ID: 0580_item_parts
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "0580_item_parts"
down_revision = "0591_water_to_macros"
branch_labels = None
depends_on = None

# The app that keeps a diary by day, and the key it has in its file.
KIND, KEY = "meals", "days"


def upgrade() -> None:
    insp = sa.inspect(op.get_bind())
    if not insp.has_table("item_parts"):
        op.create_table(
            "item_parts",
            sa.Column("id", UUID(as_uuid=True), primary_key=True),
            sa.Column("file_id", UUID(as_uuid=True), sa.ForeignKey("files.id", ondelete="CASCADE"), nullable=False),
            sa.Column("month", sa.String(7), nullable=False),
            sa.Column("data", JSONB(), nullable=False),
            sa.Column("days", sa.Integer(), nullable=False),
            sa.Column("size", sa.Integer(), nullable=False),
            sa.Column("current", sa.Boolean(), nullable=False, server_default="true"),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        )
        op.create_index("ix_item_parts_file_id", "item_parts", ["file_id"])
        op.create_index("uq_item_parts_current", "item_parts", ["file_id", "month"], unique=True, postgresql_where=sa.text("current"))
    if "parts" not in {c["name"] for c in insp.get_columns("file_versions")}:
        op.add_column("file_versions", sa.Column("parts", JSONB(), nullable=True))
    split()


def split() -> None:
    """Move the months that are over. A month already moved is left alone, so
    a second run does nothing."""
    old = "left(d.key, 7) < to_char((now() AT TIME ZONE 'UTC')::date - 92, 'YYYY-MM')"
    # A row's size is that of its JSON written tightly, as the app counts it;
    # jsonb::text has a space after each ":" and ",", so this is a little more
    # until the month is written again.
    op.execute(
        sa.text(
            f"INSERT INTO item_parts (id, file_id, month, data, days, size) "
            f"SELECT gen_random_uuid(), i.file_id, left(d.key, 7), jsonb_object_agg(d.key, d.value), count(*), octet_length(jsonb_object_agg(d.key, d.value)::text) "
            f"FROM item_documents i, jsonb_each(i.data -> '{KEY}') d "
            f"WHERE i.kind = '{KIND}' AND jsonb_typeof(i.data -> '{KEY}') = 'object' AND {old} "
            f"AND NOT EXISTS (SELECT 1 FROM item_parts p WHERE p.file_id = i.file_id AND p.month = left(d.key, 7) AND p.current) "
            f"GROUP BY i.file_id, left(d.key, 7)"
        )
    )
    op.execute(
        sa.text(
            f"UPDATE item_documents i SET data = jsonb_set(i.data, '{{{KEY}}}', coalesce("
            f"(SELECT jsonb_object_agg(d.key, d.value) FROM jsonb_each(i.data -> '{KEY}') d WHERE NOT EXISTS "
            f"(SELECT 1 FROM item_parts p WHERE p.file_id = i.file_id AND p.current AND p.month = left(d.key, 7) AND p.data ? d.key)), '{{}}'::jsonb)) "
            f"WHERE i.kind = '{KIND}' AND EXISTS (SELECT 1 FROM item_parts p WHERE p.file_id = i.file_id AND p.current)"
        )
    )


def downgrade() -> None:
    days = "(SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) FROM item_parts p, jsonb_each(p.data) e WHERE "
    op.execute(
        sa.text(
            f"UPDATE item_documents i SET data = jsonb_set(i.data, '{{{KEY}}}', {days} p.file_id = i.file_id AND p.current) || coalesce(i.data -> '{KEY}', '{{}}'::jsonb)) "
            f"WHERE EXISTS (SELECT 1 FROM item_parts p WHERE p.file_id = i.file_id AND p.current)"
        )
    )
    op.execute(
        sa.text(
            f"UPDATE file_versions v SET data = jsonb_set(v.data, '{{{KEY}}}', {days} p.file_id = v.file_id AND v.parts -> p.month ->> 0 = p.id::text) || coalesce(v.data -> '{KEY}', '{{}}'::jsonb)) "
            f"WHERE v.parts IS NOT NULL AND v.data IS NOT NULL"
        )
    )
    op.drop_column("file_versions", "parts")
    op.drop_table("item_parts")
