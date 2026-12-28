"""Promptly Home (``app/home``): homes, who lives in them, and the Home
Assistant each one is connected to.

A **home** is a household: its members see and control its devices. Its
devices come from a Home Assistant somebody in it already runs, connected
from Promptly's own screen with an address and an access token
(``connection.py``): one for each home. In the code, and in the addresses
the phone apps ask, that connection is called a **box**.

Everything about a home's devices is the home's own: an admin turns Home on
for the server and never sees which homes there are or what's in them.
"""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, ForeignKey, Integer, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.db_types import CreatedAtMixin, UUIDPKMixin

ROLES = ("owner", "coowner", "member")


class Home(UUIDPKMixin, CreatedAtMixin, Base):
    __tablename__ = "homes"

    name: Mapped[str] = mapped_column(String(80), nullable=False)
    owner_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    # What Promptly kept about its devices (``HomeBox.ours``) while no Home
    # Assistant is connected, for the next one (``ours.carried``).
    kept: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)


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
    """The Home Assistant a home is connected to: where it is, and the access
    token somebody made for it. The token is sealed (``encrypt_secret``),
    opened only to connect, and never sent to a browser. A home that
    disconnects and connects another gets a new row, so nothing that was
    allowed on the old one (opening a door, say) holds for the new one."""

    __tablename__ = "home_boxes"

    home_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("homes.id", ondelete="CASCADE"), nullable=False, unique=True)
    address: Mapped[str] = mapped_column(String(300), nullable=False)
    token_encrypted: Mapped[str] = mapped_column(Text, nullable=False)
    # Who typed it: whether this server may reach into the local network for
    # them is asked each time (``internal_hosts.may_reach_private_network``).
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # The home's devices as last heard, so the page can show them greyed
    # while Home Assistant is away.
    snapshot: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    # What Promptly keeps about them itself: which are a door, the order of
    # the rooms, and what each room's numbers come from. ``ours.py``.
    ours: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)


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
