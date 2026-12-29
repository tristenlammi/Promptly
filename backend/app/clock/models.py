"""Timers, alarms, and the cities on the world clock (0522). How they are merged: ``service.py``."""
from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy import BigInteger, Boolean, Date, DateTime, ForeignKey, Integer, SmallInteger, String
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class ClockTimer(Base):
    """``ends_at`` while it runs; ``left_ms`` while it's paused. ``id`` is made on the device,
    so it only has to be the person's own. ``gone_at``: stopped, kept a while so that a device
    that was offline hears about it."""

    __tablename__ = "clock_timers"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    label: Mapped[str] = mapped_column(String(60), nullable=False, default="", server_default="")
    total_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    left_ms: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    # Where it was started, and rings: a phone's id (as in its push row), or "web".
    device: Mapped[str] = mapped_column(String(16), nullable=False, default="web", server_default="web")
    # A rest between sets: a buzz and one short sound, then it's over by itself. Never a ring to stop.
    soft: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # Shown to the people in this Porch group.
    group_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("porch_groups.id", ondelete="SET NULL"), nullable=True, index=True)
    changed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    rev: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")  # one more with every change
    gone_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ClockAlarm(Base):
    """A time on the clock, not an instant: 6:30 stays 6:30 wherever ``device`` is. It rings
    on that phone only."""

    __tablename__ = "clock_alarms"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    label: Mapped[str] = mapped_column(String(60), nullable=False, default="", server_default="")
    hour: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    minute: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    days: Mapped[list[int]] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")  # 1 is Monday
    on: Mapped[bool] = mapped_column("is_on", Boolean, nullable=False, default=True, server_default="true")
    skip: Mapped[date | None] = mapped_column(Date, nullable=True)
    sound: Mapped[str] = mapped_column(String(20), nullable=False, default="", server_default="")
    # One of the person's home routines. Checked when it's saved and again before it runs.
    routine_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("tasks.id", ondelete="SET NULL"), nullable=True, index=True)
    device: Mapped[str] = mapped_column(String(16), nullable=False)
    changed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    rev: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")  # one more with every change
    gone_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ClockPerson(Base):
    """The rest of a person's clock: their cities, and the phones that have asked
    (``{id: {name, seen}}``). Locked while their devices' versions are put together."""

    __tablename__ = "clock_people"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    cities: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    cities_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cities_rev: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    devices: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
