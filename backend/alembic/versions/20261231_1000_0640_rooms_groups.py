"""Rooms: every conversation is one chat. Spaces become groups with topics.

What every combination becomes (each has a test in
``tests/test_rooms_groups_move.py``, with counts before and after). No message,
photo, poll, reaction, call or read mark is moved, copied or deleted: a room
keeps its row and its id, and only what is *said about* it changes. So an
address (``/rooms/r/<id>?m=<n>``), a notification, a link in a note and a
planned event go on opening the same words.

======================================  ======================================
Before                                  After
======================================  ======================================
A conversation of two                   The same, untouched (blocks too).
A group conversation                    A group with the same people and name
                                        (or none: it shows their names). Its
                                        room is the group's main chat. Who made
                                        it manages it; if they're gone, whoever
                                        was in it longest.
A space with one room                   A group; that room is its main chat.
A space with several rooms              A group. "general" (or the oldest) is
                                        the main chat, the others are topics
                                        ("trip-planning" reads "Trip planning").
A space without a text room             A group with a new, empty main chat.
A voice room nobody wrote in            Put away (its row and its calls stay).
                                        Its address opens the group's chat; any
                                        group can start a call now.
A voice room somebody wrote in          A topic with those messages.
An empty room                           A topic, empty.
Who may see a room                      Exactly who could: a room of a space
                                        was open to everybody in that space and
                                        nobody else (there never was a private
                                        room inside a space), and a topic is
                                        open to everybody in its group and
                                        nobody else. Nobody is added to
                                        anything.
A person added later                    From now on they see messages from
                                        their first day on, not what came
                                        before (``from_seq``). Everybody in a
                                        chat today keeps seeing all of it.
A closed (hidden) group conversation    Still hidden until somebody writes.
Muted, "only mentions", "until 9 pm"    The same, for the same chats.
Unread marks, "Seen", "Delivered"       The same.
Kept (pinned) messages, own emoji       The same.
Owner, admins                           The same people manage it. A space whose
                                        owner is gone gets one again.
A person whose account is off           Stays in the group, manages nothing if
                                        somebody else can.
A guest                                 In the groups they were in, no others.
Invite links                            They never named a room; unchanged.
Pinned at the top                       New. Each person gets the space of
                                        theirs with the most in it at the top;
                                        they change it themselves.
======================================  ======================================

It runs by itself at the update, is safe to run again (it takes only groups
that have no main chat yet), and is plain set-based SQL over rooms and
memberships, never over messages: 200,000 messages cost nothing extra.

Going back: the columns go, the groups stay valid spaces, and a voice room is a
voice room again.

Revision ID: 0640_rooms_groups
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0640_rooms_groups"
down_revision = "0602_mail_box_name"
branch_labels = None
depends_on = None

_UUID = postgresql.UUID(as_uuid=True)
_AT = sa.DateTime(timezone=True)

COLUMNS = [
    # The group's main chat; the other rooms are its topics. Empty: not moved yet.
    ("room_spaces", lambda: sa.Column("main_room_id", _UUID, sa.ForeignKey("rooms.id", ondelete="SET NULL", name="fk_room_spaces_main_room"), nullable=True)),
    # Its picture (the file's id, under ``rooms/groups/<group id>/``).
    ("room_spaces", lambda: sa.Column("picture", sa.String(64), nullable=True)),
    # Deleted for everyone a moment ago: who was in it, so Undo can put it back.
    ("room_spaces", lambda: sa.Column("gone", postgresql.JSONB(), nullable=True)),
    # Put away: not in anybody's list; its old address opens the main chat.
    ("rooms", lambda: sa.Column("archived_at", _AT, nullable=True)),
    # …because somebody removed it: wiped a day later.
    ("rooms", lambda: sa.Column("removed_at", _AT, nullable=True)),
    # You see the messages after this one.
    ("room_members", lambda: sa.Column("from_seq", sa.BigInteger(), nullable=False, server_default="0")),
    # At the top of your list.
    ("room_members", lambda: sa.Column("pinned_at", _AT, nullable=True)),
]

MOVE = [
    # ---- group conversations become groups (the group takes its room's id)
    """
    INSERT INTO room_spaces (id, name, emoji, color, created_by, created_at, main_room_id)
    SELECT r.id, r.name, '', '#5B6DD9', r.created_by, r.created_at, r.id
    FROM rooms r WHERE r.space_id IS NULL AND r.kind = 'group'
    ON CONFLICT (id) DO NOTHING
    """,
    """
    INSERT INTO room_space_members (space_id, user_id, role, notify, muted_until, joined_at)
    SELECT m.room_id, m.user_id, 'member', COALESCE(m.notify, 'all'), m.muted_until, m.joined_at
    FROM room_members m JOIN rooms r ON r.id = m.room_id
    WHERE r.space_id IS NULL AND r.kind = 'group'
    ON CONFLICT (space_id, user_id) DO NOTHING
    """,
    """
    UPDATE room_members m SET notify = NULL, muted_until = NULL
    FROM rooms r WHERE r.id = m.room_id AND r.space_id IS NULL AND r.kind = 'group'
    """,
    """
    UPDATE rooms SET space_id = id, kind = 'text', name = 'general', position = 0
    WHERE space_id IS NULL AND kind = 'group'
    """,
    # ---- spaces become groups with topics
    "DROP TABLE IF EXISTS _moving",
    "CREATE TEMPORARY TABLE _moving ON COMMIT DROP AS SELECT id FROM room_spaces WHERE main_room_id IS NULL AND gone IS NULL",
    "UPDATE rooms SET archived_at = now() WHERE kind = 'voice' AND last_seq = 0 AND archived_at IS NULL AND space_id IN (SELECT id FROM _moving)",
    "UPDATE rooms SET kind = 'text' WHERE kind = 'voice' AND last_seq > 0 AND space_id IN (SELECT id FROM _moving)",
    """
    INSERT INTO rooms (id, space_id, kind, name, topic, position, created_by, last_seq, created_at)
    SELECT s.id, s.id, 'text', 'general', '', 0, s.created_by, 0, s.created_at
    FROM room_spaces s
    WHERE s.id IN (SELECT id FROM _moving)
      AND NOT EXISTS (SELECT 1 FROM rooms r WHERE r.space_id = s.id AND r.archived_at IS NULL)
    ON CONFLICT (id) DO NOTHING
    """,
    """
    UPDATE room_spaces s SET main_room_id = pick.id
    FROM (
        SELECT DISTINCT ON (r.space_id) r.space_id, r.id
        FROM rooms r
        WHERE r.space_id IN (SELECT id FROM _moving) AND r.archived_at IS NULL
        ORDER BY r.space_id, (r.name = 'general') DESC,
                 EXISTS (SELECT 1 FROM room_voice v WHERE v.room_id = r.id), r.position, r.created_at, r.id
    ) pick
    WHERE s.id = pick.space_id
    """,
    # "trip-planning" was a name for a computer; a tab says "Trip planning".
    """
    UPDATE rooms r SET name = upper(left(btrim(replace(r.name, '-', ' ')), 1)) || substr(btrim(replace(r.name, '-', ' ')), 2)
    FROM room_spaces s
    WHERE s.id = r.space_id AND s.id IN (SELECT id FROM _moving) AND r.id <> s.main_room_id
      AND r.kind = 'text' AND btrim(replace(r.name, '-', ' ')) <> ''
    """,
    # ---- somebody who can still sign in manages every group
    """
    UPDATE room_space_members m SET role = 'owner'
    FROM (
        SELECT DISTINCT ON (x.space_id) x.space_id, x.user_id
        FROM room_space_members x
        JOIN room_spaces s ON s.id = x.space_id
        JOIN users u ON u.id = x.user_id
        WHERE NOT u.disabled AND NOT EXISTS (
            SELECT 1 FROM room_space_members o JOIN users ou ON ou.id = o.user_id
            WHERE o.space_id = x.space_id AND o.role = 'owner' AND NOT ou.disabled)
        ORDER BY x.space_id, (x.role = 'admin') DESC, (x.user_id = s.created_by) DESC NULLS LAST, x.joined_at, x.user_id
    ) pick
    WHERE m.space_id = pick.space_id AND m.user_id = pick.user_id
    """,
    # ---- the space with the most in it goes to the top of your list
    """
    INSERT INTO room_members (room_id, user_id, last_read_seq, delivered_seq, hidden, from_seq, pinned_at)
    SELECT DISTINCT ON (m.user_id) s.main_room_id, m.user_id, 0, 0, false, 0, now()
    FROM room_space_members m
    JOIN room_spaces s ON s.id = m.space_id
    WHERE s.id IN (SELECT id FROM _moving) AND s.main_room_id IS NOT NULL
      AND (SELECT count(*) FROM room_space_members a WHERE a.space_id = s.id) > 1
      AND NOT EXISTS (SELECT 1 FROM room_members p WHERE p.user_id = m.user_id AND p.pinned_at IS NOT NULL)
    ORDER BY m.user_id, (SELECT COALESCE(sum(r.last_seq), 0) FROM rooms r WHERE r.space_id = s.id) DESC, s.created_at, s.id
    ON CONFLICT (room_id, user_id) DO UPDATE SET pinned_at = EXCLUDED.pinned_at
    """,
    "DROP TABLE IF EXISTS _moving",
]


def regroup(bind) -> None:  # noqa: ANN001
    """The move itself. Run again, it finds nothing left to do."""
    for sql in MOVE:
        bind.execute(sa.text(sql))


def upgrade() -> None:
    bind = op.get_bind()
    look = sa.inspect(bind)
    for table, column in COLUMNS:
        col = column()
        if col.name not in {c["name"] for c in look.get_columns(table)}:
            op.add_column(table, col)
    regroup(bind)


def downgrade() -> None:
    # A voice room somebody wrote in is a voice room again, and the rest of
    # the groups are spaces as they always were.
    op.execute("UPDATE rooms SET kind = 'voice' WHERE kind = 'text' AND id IN (SELECT room_id FROM room_voice)")
    for table, column in reversed(COLUMNS):
        op.drop_column(table, column().name)
