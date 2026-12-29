"""Habits: one habit done as a family, and deleted habits in the trash.

Revision ID: 0550_habits_together
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0550_habits_together"
down_revision = "0522_clock"
branch_labels = None
depends_on = None

_KINDS = "'calendar_event', 'album', 'task', 'contact'"


def _user(name: str = "user_id", **kw) -> sa.Column:  # noqa: ANN003
    return sa.Column(name, sa.Uuid(), sa.ForeignKey("users.id", ondelete=kw.pop("ondelete", "CASCADE")), **kw)


def _circle() -> sa.Column:
    return sa.Column("circle_id", sa.Uuid(), sa.ForeignKey("habit_circles.id", ondelete="CASCADE"), primary_key=True)


def upgrade() -> None:
    op.create_table(
        "habit_circles",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("name", sa.String(80), nullable=False),
        _user("created_by", ondelete="SET NULL", nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_table(
        "habit_circle_members",
        _circle(),
        _user(primary_key=True),
        sa.Column("status", sa.String(10), nullable=False),
        _user("invited_by", ondelete="SET NULL", nullable=True),
        sa.Column("since", sa.Date(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_habit_circle_members_user_id", "habit_circle_members", ["user_id"])
    op.create_table("habit_circle_days", _circle(), _user(primary_key=True), sa.Column("day", sa.Date(), primary_key=True))
    op.drop_constraint("ck_trash_entries_kind", "trash_entries", type_="check")
    op.create_check_constraint("ck_trash_entries_kind", "trash_entries", f"kind IN ({_KINDS}, 'habit')")


def downgrade() -> None:
    op.execute("DELETE FROM trash_entries WHERE kind = 'habit'")
    op.drop_constraint("ck_trash_entries_kind", "trash_entries", type_="check")
    op.create_check_constraint("ck_trash_entries_kind", "trash_entries", f"kind IN ({_KINDS})")
    op.drop_table("habit_circle_days")
    op.drop_table("habit_circle_members")
    op.drop_table("habit_circles")
