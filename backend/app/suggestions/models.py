"""Suggestions on Today: one thing Promptly noticed, with one button."""
from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy import Date, DateTime, ForeignKey, Index, String, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.db_types import UUIDPKMixin


class Suggestion(UUIDPKMixin, Base):
    __tablename__ = "suggestions"
    __table_args__ = (
        UniqueConstraint("user_id", "key", name="uq_suggestions_user_key"),
        Index("ix_suggestions_user_state", "user_id", "state", "day"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    # The mailbox it was read from: taking the mailbox away takes these too.
    account_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("mail_accounts.id", ondelete="CASCADE"), nullable=True, index=True)
    # What it is about ("mail:account:thread:event:2027-01-09"), so it is made once.
    key: Mapped[str] = mapped_column(String(200), nullable=False)
    # "event" goes in the calendar, "task" in Tasks. "phone" and "file" are only ever
    # here once they're taken, in Mail (``app/mail/facts.py``).
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    # The day it is about. Once that is over, it isn't shown.
    day: Mapped[date] = mapped_column(Date, nullable=False)
    # {start, end, time, end_time, place, note, url, from}
    details: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    # "new", "done" or "dismissed".
    state: Mapped[str] = mapped_column(String(16), nullable=False, default="new", server_default="new")
    # What the button made ({event_id} or {file_id, task_id}), to undo it.
    made: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
