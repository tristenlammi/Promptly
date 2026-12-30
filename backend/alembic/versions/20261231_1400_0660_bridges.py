"""Chats of other apps inside Rooms (``app/bridges``).

* ``bridge_accounts``: a person's own account at another app; never how they
  signed in.
* ``bridge_people``: people over there. They are not users of this server.
* ``bridge_chats`` / ``bridge_members``: a room of kind ``bridge`` and who is in it.
* ``bridge_events``: what crossed already, so nothing comes twice.
* ``bridge_outbox``: what is on its way out.
* ``bridge_media``, ``bridge_reactions``, ``bridge_joins``, ``bridge_prefs``.
* ``room_messages.outside_id``: said by somebody over there.

Revision ID: 0660_bridges
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0660_bridges"
down_revision = "0651_booking"
branch_labels = None
depends_on = None

J = postgresql.JSONB


def _ref(name: str, to: str, *, gone: str = "CASCADE", **kw):  # noqa: ANN003, ANN202
    kw.setdefault("nullable", False)
    return sa.Column(name, sa.Uuid(), sa.ForeignKey(to, ondelete=gone), **kw)


def _at(name: str, *, now: bool = True) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=not now, server_default=sa.func.now() if now else None)


def _text(name: str, n: int, default: str | None = "") -> sa.Column:
    return sa.Column(name, sa.String(n), nullable=False, server_default=default)


def upgrade() -> None:
    op.create_table(
        "bridge_accounts",
        sa.Column("id", sa.Uuid(), primary_key=True),
        _ref("user_id", "users.id"),
        _text("app", 24, None),
        _text("remote_id", 200),
        _text("remote_name", 200),
        _text("state", 10, "on"),
        _at("state_at"),
        _at("told_at", now=False),
        _at("connected_at"),
        _text("mode", 6, "show"),
        sa.Column("read_marks", sa.Boolean(), nullable=False, server_default="true"),
        _at("created_at"),
        sa.UniqueConstraint("user_id", "app", name="uq_bridge_accounts_user_app"),
    )
    op.create_table(
        "bridge_people",
        sa.Column("id", sa.Uuid(), primary_key=True),
        _text("app", 24, None),
        _text("handle", 255, None),
        _text("remote_id", 200),
        _text("name", 200),
        _text("avatar_mxc", 255),
        sa.Column("avatar", sa.String(64), nullable=True),
        sa.Column("idents", J(), nullable=False, server_default="[]"),
        sa.Column("extra", J(), nullable=False, server_default="{}"),
        _at("created_at"),
        sa.UniqueConstraint("app", "handle", name="uq_bridge_people_app_handle"),
    )
    op.create_table(
        "bridge_chats",
        _ref("room_id", "rooms.id", primary_key=True),
        _ref("user_id", "users.id"),
        _text("app", 24, None),
        _text("key", 255, None),
        sa.Column("is_group", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("asks", sa.Boolean(), nullable=False, server_default="false"),
        _ref("person_id", "bridge_people.id", gone="SET NULL", nullable=True),
        sa.Column("mode", sa.String(6), nullable=True),
        _text("avatar_mxc", 255),
        sa.Column("avatar", sa.String(64), nullable=True),
        sa.Column("can", J(), nullable=False, server_default="{}"),
        sa.Column("state", J(), nullable=False, server_default="{}"),
        sa.Column("first_seq", sa.BigInteger(), nullable=False),
        sa.Column("no_older", sa.Boolean(), nullable=False, server_default="false"),
        sa.UniqueConstraint("user_id", "app", "key", name="uq_bridge_chats_user_app_key"),
    )
    op.create_table(
        "bridge_members",
        _ref("room_id", "bridge_chats.room_id", primary_key=True),
        _ref("person_id", "bridge_people.id", primary_key=True, index=True),
        sa.Column("read_seq", sa.BigInteger(), nullable=False, server_default="0"),
    )
    op.create_table(
        "bridge_events",
        sa.Column("event_id", sa.String(255), primary_key=True),
        _ref("room_id", "bridge_chats.room_id"),
        _text("kind", 10, None),
        _ref("message_id", "room_messages.id", gone="SET NULL", nullable=True),
        _ref("attachment_id", "room_attachments.id", gone="SET NULL", nullable=True),
        _ref("person_id", "bridge_people.id", nullable=True),
        _text("emoji", 32),
        _text("print", 64),
        _at("created_at"),
    )
    op.create_index("ix_bridge_events_room_print", "bridge_events", ["room_id", "print"])
    op.create_index("ix_bridge_events_message", "bridge_events", ["message_id"])
    op.create_table(
        "bridge_media",
        sa.Column("id", sa.Uuid(), primary_key=True),
        _text("app", 24, None),
        _text("filename", 255),
        _text("mime", 127),
        sa.Column("size", sa.BigInteger(), nullable=False, server_default="0"),
        _text("sha", 64),
        _at("created_at"),
    )
    op.create_table(
        "bridge_outbox",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        _text("app", 24, None),
        _ref("room_id", "bridge_chats.room_id"),
        _ref("message_id", "room_messages.id", nullable=True, index=True),
        _text("kind", 10, None),
        sa.Column("event_id", sa.String(255), nullable=False, unique=True),
        sa.Column("event", J(), nullable=False),
        _text("state", 8, "queued"),
        _text("why", 300),
        _at("created_at"),
        _at("handed_at", now=False),
    )
    op.create_index("ix_bridge_outbox_open", "bridge_outbox", ["app", "state", "id"])
    op.create_table(
        "bridge_reactions",
        _ref("message_id", "room_messages.id", primary_key=True),
        _ref("person_id", "bridge_people.id", primary_key=True),
        sa.Column("emoji", sa.String(32), primary_key=True),
        _at("created_at"),
    )
    op.create_table(
        "bridge_joins",
        _ref("user_id", "users.id", primary_key=True),
        _ref("room_id", "rooms.id", primary_key=True),
        sa.Column("person_key", sa.Uuid(), nullable=False),
    )
    op.create_index("ix_bridge_joins_user", "bridge_joins", ["user_id", "person_key"])
    op.create_table(
        "bridge_prefs",
        _ref("user_id", "users.id", primary_key=True),
        _text("rooms_mode", 6, "show"),
        sa.Column("grouped", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("not_same", J(), nullable=False, server_default="[]"),
    )
    op.add_column("room_messages", _ref("outside_id", "bridge_people.id", gone="SET NULL", nullable=True))


def downgrade() -> None:
    op.execute("DELETE FROM rooms WHERE kind = 'bridge'")
    op.drop_column("room_messages", "outside_id")
    for t in ("prefs", "joins", "reactions", "outbox", "media", "events", "members", "chats", "people", "accounts"):
        op.drop_table(f"bridge_{t}")
