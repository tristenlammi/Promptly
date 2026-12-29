"""``together_no``: "Not this", said by one person about one thing on one page.

It only hides the thing from that person's own page (and from what the
assistant gathers for them); nobody else's page changes.
"""
from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class TogetherNo(Base):
    __tablename__ = "together_no"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    # The page: a trip, event, contact, Photos person or account (app/links/refs.py spelling).
    about_kind: Mapped[str] = mapped_column(String(16), primary_key=True)
    about_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    thing_kind: Mapped[str] = mapped_column(String(16), primary_key=True)
    thing_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
