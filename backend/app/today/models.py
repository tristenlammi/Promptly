"""Today — ORM: what each person opened lately (``recent_opens``) and the
brief of their day (``today_briefs``)."""
from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy import Date, DateTime, ForeignKey, Integer, String, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class RecentOpen(Base):
    """One thing one person opened, at its latest open. ``kind`` is one of
    :data:`app.today.recents.KINDS`; ``entity_id`` the id in that app
    (a file, a chat, a room, a workspace item). ``title`` is a snapshot,
    refreshed on read."""

    __tablename__ = "recent_opens"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    kind: Mapped[str] = mapped_column(String(24), primary_key=True)
    entity_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(300), nullable=False, default="", server_default="")
    opened_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class TodayBrief(Base):
    """One person's brief of the day (``today/day.py``): what a model said of it,
    how often one was asked, and what was put away. One row a person."""

    __tablename__ = "today_briefs"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    # The person's own day the next three are about.
    day: Mapped[date] = mapped_column(Date, nullable=False)
    # {by: "provider/model", items: [{facts: [[key, sig]], parts: [[words, url]]}] | null, off: why it was dropped}
    said: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    asked: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    asked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # The button on show now, and how to take back what the last one did.
    offered: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    # "Not now": {what: the day it was put away}, and until when nothing else is offered.
    put_away: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    quiet_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


__all__ = ["RecentOpen", "TodayBrief"]
