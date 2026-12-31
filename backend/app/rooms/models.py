"""Rooms: the chats between the people on this Promptly: two people, or a
group with a main chat and, if it wants them, topics beside it. Private by default — nothing here is indexed, searched by
the AI, or remembered; ``@promptly`` is the only AI (see ``promptly.py``)."""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, Boolean, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.db_types import CreatedAtMixin, UUIDPKMixin


class RoomSpace(UUIDPKMixin, CreatedAtMixin, Base):
    """A group ("Family", "The Lads"): its people, its main chat and its
    topics. Everybody in it sees all of them. (It was called a space; the
    tables, the API and old addresses keep that word.) ``name`` may be empty:
    then it goes by the names of the people in it."""

    __tablename__ = "room_spaces"

    name: Mapped[str] = mapped_column(String(80), nullable=False)
    emoji: Mapped[str] = mapped_column(String(16), nullable=False, default="", server_default="")
    color: Mapped[str] = mapped_column(String(9), nullable=False, default="#5B6DD9", server_default="#5B6DD9")
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    # Its main chat (0640); the group's other rooms are its topics.
    main_room_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("rooms.id", ondelete="SET NULL", use_alter=True, name="fk_room_spaces_main_room"), nullable=True
    )
    # Its picture: ``rooms/groups/<id>/<picture>`` (``pictures.py``).
    picture: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # Deleted for everyone a moment ago: ``{at, by, members}``, so Undo can put
    # it back. Its members' rows are gone, so nobody can see any of it.
    gone: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)


class RoomSpaceMember(Base):
    __tablename__ = "room_space_members"

    space_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("room_spaces.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    role: Mapped[str] = mapped_column(String(8), nullable=False, default="member", server_default="member")  # owner/admin/member
    notify: Mapped[str] = mapped_column(String(8), nullable=False, default="all", server_default="all")  # all/mentions/none
    # The whole space is quiet until then (0470, ``receipts.level``).
    muted_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class Room(UUIDPKMixin, CreatedAtMixin, Base):
    """One stream of messages: a group's main chat or one of its topics, or
    a conversation of two (``space_id`` NULL; members in ``room_members``).
    ``voice``: a group's voice room: people talk in it (``app/calls/voice.py``),
    nobody writes, so it is in no list of chats and never unread."""

    __tablename__ = "rooms"

    space_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("room_spaces.id", ondelete="CASCADE"), nullable=True, index=True)
    kind: Mapped[str] = mapped_column(String(8), nullable=False, default="text", server_default="text")  # text/dm/voice/bridge (another app's: ``app/bridges``)
    name: Mapped[str] = mapped_column(String(80), nullable=False, default="", server_default="")
    topic: Mapped[str] = mapped_column(String(300), nullable=False, default="", server_default="")
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    last_seq: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    last_message_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Put away (0640): in nobody's list; its old address opens the main chat.
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # A topic somebody removed: wiped a day later, Undo until then.
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class RoomMember(Base):
    """A DM's membership, and anyone's read state / settings in any room
    (made on first need for space rooms)."""

    __tablename__ = "room_members"

    room_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("rooms.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    last_read_seq: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    notify: Mapped[str | None] = mapped_column(String(8), nullable=True)  # override: all/mentions/none
    # Quiet until then, whatever the level (0470).
    muted_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # How far the messages are known to have reached one of their devices
    # (0470, ``receipts.py``): "Delivered" in a conversation.
    delivered_seq: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    hidden: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    # You see the messages after this one (0640): somebody added to a group
    # reads along from then on, not what was said before.
    from_seq: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    # "No reply needed", up to this message (0661, ``waiting.py``).
    no_reply_seq: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    # At the top of your list (on a conversation or a group's main chat).
    pinned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class RoomMessage(UUIDPKMixin, CreatedAtMixin, Base):
    __tablename__ = "room_messages"
    __table_args__ = (UniqueConstraint("room_id", "seq", name="uq_room_messages_room_seq"),)

    room_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("rooms.id", ondelete="CASCADE"), nullable=False)
    seq: Mapped[int] = mapped_column(BigInteger, nullable=False)
    author_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    # Said by somebody at another app (``author_id`` is empty then).
    outside_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("bridge_people.id", ondelete="SET NULL"), nullable=True)
    kind: Mapped[str] = mapped_column(String(10), nullable=False, default="user", server_default="user")  # user/promptly/system
    body: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    reply_to_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("room_messages.id", ondelete="SET NULL"), nullable=True)
    mentions: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    meta: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    pinned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    pinned_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    edited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class RoomReaction(Base):
    __tablename__ = "room_reactions"

    message_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("room_messages.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    emoji: Mapped[str] = mapped_column(String(32), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class RoomAttachment(UUIDPKMixin, CreatedAtMixin, Base):
    """A file sent in a room. Stored at ``rooms/<room_id>/<id>`` under the
    upload root — never a row in ``files``, so no part of Drive (its index,
    its search, the AI's file tools) can see it. It counts towards the
    uploader's storage (``app/files/quota.py``) and they see their own in
    Files → Rooms uploads (``uploads.py``)."""

    __tablename__ = "room_attachments"

    room_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("rooms.id", ondelete="CASCADE"), nullable=False, index=True)
    message_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("room_messages.id", ondelete="CASCADE"), nullable=True, index=True)
    uploader_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    mime: Mapped[str] = mapped_column(String(127), nullable=False, default="application/octet-stream")
    size: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    width: Mapped[int | None] = mapped_column(Integer, nullable=True)
    height: Mapped[int | None] = mapped_column(Integer, nullable=True)
    has_thumb: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # A GIF or animated WebP: played in the chat, not shown as a still.
    animated: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # The uploader removed the file from their Rooms uploads (0490): its
    # bytes are gone, the row stays so the message can say "File removed".
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class RoomSavedGif(UUIDPKMixin, CreatedAtMixin, Base):
    """A GIF someone saved to send again. ``source`` "own": their own copy
    of the file, at ``rooms/saved/<user_id>/<id>`` (it outlives the message
    it came from, and leaving that room). "provider": a reference to one in
    the GIF library (``data``: what a message's ``meta.gif`` holds); the
    library's terms don't allow keeping a copy."""

    __tablename__ = "room_saved_gifs"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    source: Mapped[str] = mapped_column(String(8), nullable=False, default="own", server_default="own")
    filename: Mapped[str] = mapped_column(String(255), nullable=False, default="", server_default="")
    mime: Mapped[str] = mapped_column(String(127), nullable=False, default="image/gif", server_default="image/gif")
    size: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    width: Mapped[int | None] = mapped_column(Integer, nullable=True)
    height: Mapped[int | None] = mapped_column(Integer, nullable=True)
    data: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")


class RoomEmoji(UUIDPKMixin, CreatedAtMixin, Base):
    """A space's own emoji, written ``:name:`` in messages and reactions
    there. The image is at ``rooms/emoji/<space_id>/<id>``."""

    __tablename__ = "room_emojis"
    __table_args__ = (UniqueConstraint("space_id", "name", name="uq_room_emojis_space_name"),)

    space_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("room_spaces.id", ondelete="CASCADE"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(30), nullable=False)
    mime: Mapped[str] = mapped_column(String(127), nullable=False, default="image/png", server_default="image/png")
    size: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    width: Mapped[int | None] = mapped_column(Integer, nullable=True)
    height: Mapped[int | None] = mapped_column(Integer, nullable=True)
    animated: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)


class RoomPollVote(Base):
    """One person's tick on one option of a poll (the poll itself is the
    message's ``meta.poll``). Kept by person even for an anonymous poll, so a
    vote can be changed and counted once; who voted is never sent out then."""

    __tablename__ = "room_poll_votes"

    message_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("room_messages.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    option: Mapped[str] = mapped_column(String(8), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class RoomLive(Base):
    """"Where I am", shared with a chat for a while: the message that says so.
    The position is P Maps' own (``map_shares`` lets the others see it,
    ``map_live_locations`` holds the latest one and nothing older); ``viewers``
    is whom this message let see it, with what they could see before."""

    __tablename__ = "room_live"

    message_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("room_messages.id", ondelete="CASCADE"), primary_key=True)
    room_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("rooms.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    until: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Until they arrive: {name, lat, lon}.
    dest: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    viewers: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
