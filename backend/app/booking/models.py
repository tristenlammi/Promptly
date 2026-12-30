"""Booking — ORM (migration ``0651_booking``).

Both tables belong to one person. Nobody else, an admin included, has a route
to any of it.
"""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, ForeignKey, Index, Integer, String, func, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base

#: Going on, or waiting for the person.
OPEN = ("working", "asking", "yours", "ready", "booking")
#: Over. ``none``: it couldn't be booked online, and the card says what else.
ENDED = ("booked", "none", "stopped", "failed", "expired", "interrupted")
#: Waiting for the person.
WAITING = ("asking", "yours", "ready")
MOST_STEPS = 60


class BookingRun(Base):
    __tablename__ = "booking_runs"
    __table_args__ = (
        Index("ix_booking_runs_user", "user_id", "created_at"),
        Index("ix_booking_runs_conversation", "conversation_id"),
        Index("uq_booking_runs_open", "user_id", unique=True, postgresql_where=text("ended_at IS NULL")),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    conversation_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("conversations.id", ondelete="SET NULL"))
    # The person's message that asked for it.
    message_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("messages.id", ondelete="SET NULL"))
    event_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("cal_events.id", ondelete="SET NULL"))
    state: Mapped[str] = mapped_column(String(16), nullable=False, default="working", server_default="working")
    # Goes up with every change that is shown. The card's own number is in
    # ``card.version``: what "Book it" sends back.
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    computer: Mapped[str] = mapped_column(String(80), nullable=False, default="", server_default="")
    # {what, place, when, for_whom, notes, url}
    request: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    # Short lines in plain words, the newest last.
    steps: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    # Never the saved logins a "Which account?" shows: those are in memory only.
    question: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    card: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    result: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class BookingDetails(Base):
    """What a person books with. Filled in by the server on the way to their
    computer; no model is ever told these."""

    __tablename__ = "booking_details"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False, default="", server_default="")
    email: Mapped[str] = mapped_column(String(254), nullable=False, default="", server_default="")
    phone: Mapped[str] = mapped_column(String(40), nullable=False, default="", server_default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())
