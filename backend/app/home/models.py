"""Promptly Home (``app/home``): homes, who lives in them, and their boxes.

A **home** is a household: its members see and control its devices. A **box**
is the small computer in that home which runs Home Assistant (out of sight)
and our connector; the connector dials out to this server
(``relay.py``). A box is prepared by an admin, handed over, and **claimed**
into a home with the code on its card.

Everything about a home's devices is the home's own: an admin can prepare,
revoke and list boxes, and never sees which home one went to or what's in it.
"""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.db_types import CreatedAtMixin, UUIDPKMixin

ROLES = ("owner", "coowner", "member")


class Home(UUIDPKMixin, CreatedAtMixin, Base):
    __tablename__ = "homes"

    name: Mapped[str] = mapped_column(String(80), nullable=False)
    owner_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)


class HomeMember(Base):
    """owner: everything. coowner (picked by the owner): everything but
    choosing co-owners, passing the home on and deleting it. member: uses the
    home's devices and the assistant; doesn't set the home up
    (``manage.py``). There are no guests: only Promptly users who are in a
    home see it."""

    __tablename__ = "home_members"

    home_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("homes.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    role: Mapped[str] = mapped_column(String(8), nullable=False, default="member", server_default="member")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class HomeBox(UUIDPKMixin, CreatedAtMixin, Base):
    __tablename__ = "home_boxes"

    # The admin's own note when preparing it ("Sam's box"). Never shown to the home.
    label: Mapped[str] = mapped_column(String(80), nullable=False, default="", server_default="")
    # What the home calls it ("Hallway cupboard").
    name: Mapped[str | None] = mapped_column(String(80), nullable=True)
    # sha256 of the key baked into the box when it was prepared: how the box
    # proves itself each time it dials in. Replaced by "new setup".
    key_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    # sha256 of the code on the card. NULL once claimed (single use).
    claim_hash: Mapped[str | None] = mapped_column(String(64), nullable=True, unique=True)
    home_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("homes.id", ondelete="SET NULL"), nullable=True, index=True)
    claimed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    version: Mapped[str | None] = mapped_column(String(32), nullable=True)
    # The home's devices as last heard, so the page can show them greyed
    # while the box is offline. The home's own; cleared when it leaves a home.
    snapshot: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    # What Promptly knows about them that the box doesn't: which are a door,
    # and (somebody's own Home Assistant) their names and rooms. ``ours.py``.
    ours: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    # It has left a home and still has that home's brands, sign-ins and rooms
    # on it. Cleared once the box has forgotten them (``manage.py``); until
    # then nothing it says is shown to anyone.
    wipe_pending: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")


class HomeOwn(Base):
    """A Home Assistant somebody already had, connected from Promptly's own
    screen (``own.py``): where it is, and the access token they made for it.
    The token is sealed (``encrypt_secret``), opened only to connect, and
    never sent to a browser. Goes with its box, and with its home."""

    __tablename__ = "home_own"

    box_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("home_boxes.id", ondelete="CASCADE"), primary_key=True)
    home_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("homes.id", ondelete="CASCADE"), nullable=False, index=True)
    address: Mapped[str] = mapped_column(String(300), nullable=False)
    token_encrypted: Mapped[str] = mapped_column(Text, nullable=False)
    # Who typed it: whether this server may reach into the local network for
    # them is asked each time (``internal_hosts.may_reach_private_network``).
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class HomeLayout(Base):
    """How one person has laid out one home's page: which widgets, in what
    order and size. Theirs alone (two people in a home each have their own),
    and only ids: never a device's name, state or anything it reported. No
    row means "the page as it comes"."""

    __tablename__ = "home_layouts"

    home_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("homes.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    widgets: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


class HomePin(Base):
    """The PIN a home asks for before it unlocks or opens anything
    (``pin.py``). No row: it doesn't ask. Only a slow hash of it is kept, in
    a table of its own so nothing that reads a home can pass it on."""

    __tablename__ = "home_pins"

    home_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("homes.id", ondelete="CASCADE"), primary_key=True)
    pin_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


class HomePinTry(Base):
    """One person's wrong PINs in a row for one home, and how long they wait.
    Kept here and not in memory, so a restart doesn't hand out new tries."""

    __tablename__ = "home_pin_tries"

    home_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("homes.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    wrong: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    wait_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
