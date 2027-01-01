"""Joining and the first days.

* ``back_in_links``: the one-time link an admin makes for somebody who forgot
  their password (only its hash).
* ``invites.groups``: the Rooms groups the new person joins.
* ``member_setups``: the setup is shorter. Photo backup and the password vault
  are offered later on Today (``offers``), one at a time, and the page about
  the calendar is gone. ``first`` and ``first_until`` are a new person's first
  days on Today; NULL for everyone who's here already, so they never see it.

Whoever was halfway keeps what they'd done: photos and passwords move to
``offers`` as done, still to offer, or (they'd put the card away) never.

Revision ID: 0665_first_day
"""
from __future__ import annotations

import json

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0665_first_day"
down_revision = "0664_health_detail"
branch_labels = None
depends_on = None

_MOVED = ("photos", "passwords")
_GONE = (*_MOVED, "calendar")


def upgrade() -> None:
    op.create_table(
        "back_in_links",
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("token_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("made_for", sa.String(64), nullable=False),
        sa.Column("created_by", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_back_in_links_created_by", "back_in_links", ["created_by"])
    op.add_column("invites", sa.Column("groups", postgresql.JSONB(), nullable=False, server_default="[]"))
    op.add_column("member_setups", sa.Column("offers", postgresql.JSONB(), nullable=False, server_default="{}"))
    op.add_column("member_setups", sa.Column("first", postgresql.JSONB(), nullable=True))
    op.add_column("member_setups", sa.Column("first_until", sa.DateTime(timezone=True), nullable=True))

    db = op.get_bind()
    rows = db.execute(sa.text("SELECT user_id, steps, finished_at, dismissed_at FROM member_setups")).all()
    for user_id, steps, finished, dismissed in rows:
        steps = dict(steps or {})
        offers = {
            k: {"state": "done" if steps[k] == "done" else "no" if dismissed else "waiting"} for k in _MOVED if k in steps
        }
        kept = {k: v for k, v in steps.items() if k not in _GONE}
        if finished and kept.get("app") != "done":
            kept.pop("app", None)
        if finished and kept.get("notifications") == "skipped" and not dismissed:
            offers["notifications"] = {"state": "waiting"}
        db.execute(
            sa.text("UPDATE member_setups SET steps = CAST(:s AS jsonb), offers = CAST(:o AS jsonb) WHERE user_id = :u"),
            {"s": json.dumps(kept), "o": json.dumps(offers), "u": user_id},
        )
    # Put away before the end: that was the end.
    db.execute(sa.text("UPDATE member_setups SET finished_at = dismissed_at WHERE finished_at IS NULL AND dismissed_at IS NOT NULL"))
    # The card "Finish setting up" is gone; only who hasn't been through the
    # pages yet still has a mark.
    db.execute(sa.text("UPDATE users SET settings = settings - 'joining' WHERE settings->>'joining' = 'later'"))


def downgrade() -> None:
    op.drop_column("member_setups", "first_until")
    op.drop_column("member_setups", "first")
    op.drop_column("member_setups", "offers")
    op.drop_column("invites", "groups")
    op.drop_table("back_in_links")
