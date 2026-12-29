"""One habit done by a few people (0550). Everyone keeps a habit of their own
in their own file; these rows are all that passes between them: who is in it,
and that somebody did it on a day. Never why not, how much, a note, or any of
their other habits."""
from __future__ import annotations

import uuid
from datetime import date, datetime

from sqlalchemy import Date, DateTime, ForeignKey, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class HabitCircle(Base):
    __tablename__ = "habit_circles"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class HabitCircleMember(Base):
    __tablename__ = "habit_circle_members"

    circle_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("habit_circles.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    # invited | joined | left (their own habit is stopped or deleted; it can come back) | removed
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="invited")
    invited_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    # The first day it counts for them: a day before it can't be "everyone did it" without them.
    since: Mapped[date | None] = mapped_column(Date, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class HabitCircleDay(Base):
    """This person did it that day. No row: nothing is said."""

    __tablename__ = "habit_circle_days"

    circle_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("habit_circles.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    day: Mapped[date] = mapped_column(Date, primary_key=True)
