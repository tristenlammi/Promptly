"""What other chat apps bring with them, beside Rooms' own tables.

A chat from another app is a ``Room`` of kind ``bridge`` with exactly one
member: the person whose account it is. Its messages are ordinary
``room_messages``. What people over there say has ``outside_id`` (a row of
``bridge_people``) instead of ``author_id``: they never become ``users``."""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, Boolean, DateTime, ForeignKey, Index, String, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.db_types import CreatedAtMixin, UUIDPKMixin

T = DateTime(timezone=True)


class BridgeAccount(UUIDPKMixin, CreatedAtMixin, Base):
    """Somebody's own account at another app. How they signed in is only in
    the bridge's own store, never here."""

    __tablename__ = "bridge_accounts"
    __table_args__ = (UniqueConstraint("user_id", "app", name="uq_bridge_accounts_user_app"),)

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    app: Mapped[str] = mapped_column(String(24), nullable=False)
    remote_id: Mapped[str] = mapped_column(String(200), nullable=False, default="", server_default="")
    remote_name: Mapped[str] = mapped_column(String(200), nullable=False, default="", server_default="")
    # on: messages come and go. waiting: it lost the other side and comes back
    # by itself. asks: it needs the person (sign in again). off: disconnected.
    state: Mapped[str] = mapped_column(String(10), nullable=False, default="on", server_default="on")
    state_at: Mapped[datetime] = mapped_column(T, nullable=False, server_default=func.now())
    # They were told that it needs them: once, not once per message.
    told_at: Mapped[datetime | None] = mapped_column(T, nullable=True)
    # Connected, but a part of it isn't (the encrypted chats): since when.
    partly_at: Mapped[datetime | None] = mapped_column(T, nullable=True)
    connected_at: Mapped[datetime] = mapped_column(T, nullable=False, server_default=func.now())
    mode: Mapped[str] = mapped_column(String(6), nullable=False, default="show", server_default="show")  # show/quiet/hide
    # Tell the others over there that you've read something, when you open it.
    read_marks: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")


class BridgePerson(UUIDPKMixin, CreatedAtMixin, Base):
    """Somebody at another app. Seen only through a chat they're in."""

    __tablename__ = "bridge_people"
    __table_args__ = (UniqueConstraint("app", "handle", name="uq_bridge_people_app_handle"),)

    app: Mapped[str] = mapped_column(String(24), nullable=False)
    handle: Mapped[str] = mapped_column(String(255), nullable=False)  # the bridge's name for them
    remote_id: Mapped[str] = mapped_column(String(200), nullable=False, default="", server_default="")
    name: Mapped[str] = mapped_column(String(200), nullable=False, default="", server_default="")
    avatar_mxc: Mapped[str] = mapped_column(String(255), nullable=False, default="", server_default="")
    # Their picture: ``rooms/outside/<avatar>``.
    avatar: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # ``tel:+61…``, ``messenger:sam.r``: how else they're known there.
    idents: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    extra: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")


class BridgeChat(Base):
    """The other half of a ``bridge`` room."""

    __tablename__ = "bridge_chats"
    __table_args__ = (UniqueConstraint("user_id", "app", "key", name="uq_bridge_chats_user_app_key"),)

    room_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("rooms.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    app: Mapped[str] = mapped_column(String(24), nullable=False)
    # Which chat over there: the same again after the bridge forgot us.
    key: Mapped[str] = mapped_column(String(255), nullable=False)
    is_group: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # Not a chat of theirs, as the app over there says it: ``request`` (a
    # stranger who asks to write) or ``folder`` (Marketplace). Its room is
    # archived and nothing of it is taken in, until the app says otherwise.
    kept_out: Mapped[str] = mapped_column(String(8), nullable=False, default="", server_default="")
    # They muted it over there.
    muted: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # Two people: the other one.
    person_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("bridge_people.id", ondelete="SET NULL"), nullable=True)
    mode: Mapped[str | None] = mapped_column(String(6), nullable=True)  # this chat's own; None: its app's
    avatar_mxc: Mapped[str] = mapped_column(String(255), nullable=False, default="", server_default="")
    avatar: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # What can go across in this chat, as the bridge says it.
    can: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    # The bridge's own notes about the chat: ``{type: {key: content}}``.
    state: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    # Older messages are numbered down from here.
    first_seq: Mapped[int] = mapped_column(BigInteger, nullable=False)
    # Nothing older over there (or it won't give it).
    no_older: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")

    @property
    def hushed(self) -> bool:
        """In the list like any other, without notifications."""
        return self.muted and self.mode is None


class BridgeMember(Base):
    """Who is in a chat over there (you aren't listed), and how far they read."""

    __tablename__ = "bridge_members"

    room_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("bridge_chats.room_id", ondelete="CASCADE"), primary_key=True)
    person_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("bridge_people.id", ondelete="CASCADE"), primary_key=True, index=True)
    read_seq: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")


class BridgeEvent(Base):
    """Everything that crossed, by the bridge's id for it: so the same thing
    twice is one thing, and a reply or a reaction finds its message."""

    __tablename__ = "bridge_events"
    __table_args__ = (Index("ix_bridge_events_room_print", "room_id", "print"), Index("ix_bridge_events_message", "message_id"))

    event_id: Mapped[str] = mapped_column(String(255), primary_key=True)
    room_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("bridge_chats.room_id", ondelete="CASCADE"), nullable=False)
    kind: Mapped[str] = mapped_column(String(10), nullable=False)  # message/reaction/edit/unsend/other
    message_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("room_messages.id", ondelete="SET NULL"), nullable=True)
    attachment_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("room_attachments.id", ondelete="SET NULL"), nullable=True)
    # A reaction: whose (None: yours) and which.
    person_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("bridge_people.id", ondelete="CASCADE"), nullable=True)
    emoji: Mapped[str] = mapped_column(String(32), nullable=False, default="", server_default="")
    # Who said what when, in short: the same message under a second id.
    print: Mapped[str] = mapped_column(String(64), nullable=False, default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(T, nullable=False, server_default=func.now())


class BridgeMedia(UUIDPKMixin, CreatedAtMixin, Base):
    """A file the bridge handed over, until its message or picture arrives."""

    __tablename__ = "bridge_media"

    app: Mapped[str] = mapped_column(String(24), nullable=False)
    filename: Mapped[str] = mapped_column(String(255), nullable=False, default="", server_default="")
    mime: Mapped[str] = mapped_column(String(127), nullable=False, default="", server_default="")
    size: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    sha: Mapped[str] = mapped_column(String(64), nullable=False, default="", server_default="")


class BridgeOutbox(Base):
    """What is on its way out, in order."""

    __tablename__ = "bridge_outbox"
    __table_args__ = (Index("ix_bridge_outbox_open", "app", "state", "id"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    app: Mapped[str] = mapped_column(String(24), nullable=False)
    room_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("bridge_chats.room_id", ondelete="CASCADE"), nullable=False)
    message_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("room_messages.id", ondelete="CASCADE"), nullable=True, index=True)
    kind: Mapped[str] = mapped_column(String(10), nullable=False)  # message/edit/unsend/react/unreact
    event_id: Mapped[str] = mapped_column(String(255), nullable=False, unique=True)
    event: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    # queued → handed → done; or failed (it surely didn't arrive) or unsure.
    state: Mapped[str] = mapped_column(String(8), nullable=False, default="queued", server_default="queued")
    why: Mapped[str] = mapped_column(String(300), nullable=False, default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(T, nullable=False, server_default=func.now())
    handed_at: Mapped[datetime | None] = mapped_column(T, nullable=True)


class BridgeReaction(Base):
    __tablename__ = "bridge_reactions"

    message_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("room_messages.id", ondelete="CASCADE"), primary_key=True)
    person_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("bridge_people.id", ondelete="CASCADE"), primary_key=True)
    emoji: Mapped[str] = mapped_column(String(32), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(T, nullable=False, server_default=func.now())


class BridgeJoin(Base):
    """Chats with one person, shown to you as one. Only ever because you said so."""

    __tablename__ = "bridge_joins"
    __table_args__ = (Index("ix_bridge_joins_user", "user_id", "person_key"),)

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    room_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("rooms.id", ondelete="CASCADE"), primary_key=True)
    person_key: Mapped[uuid.UUID] = mapped_column(nullable=False)


class BridgePrefs(Base):
    """How your list looks with other apps in it."""

    __tablename__ = "bridge_prefs"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    rooms_mode: Mapped[str] = mapped_column(String(6), nullable=False, default="show", server_default="show")  # Rooms' own chats
    grouped: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # "Not the same person": pairs of rooms never to propose again.
    not_same: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
