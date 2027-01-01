"""A one-time link an admin made so somebody can choose a new password."""
from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class BackInLink(Base):
    """One row a person: a new link takes the place of the old one, which
    stops working at that moment. Only the hash of its secret is kept."""

    __tablename__ = "back_in_links"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    # A hash of the password's own hash: once they have another password, by
    # whatever way, this link is dead.
    made_for: Mapped[str] = mapped_column(String(64), nullable=False)
    # NULL once that admin's account is gone; the link stops working then.
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


__all__ = ["BackInLink"]
