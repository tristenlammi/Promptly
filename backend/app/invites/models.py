"""An invite, and how far the person who used it has got."""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, ForeignKey, String, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.db_types import CreatedAtMixin, UUIDPKMixin


class Invite(UUIDPKMixin, CreatedAtMixin, Base):
    """One link for one person. Only the hash of its secret is kept, so
    nobody (an admin, a backup, the logs) can read a working link back."""

    __tablename__ = "invites"

    name: Mapped[str] = mapped_column(String(64), nullable=False)
    # What the welcome calls this place: "Tristen's family".
    family: Mapped[str] = mapped_column(String(80), nullable=False)
    kind: Mapped[str] = mapped_column(String(8), nullable=False)  # adult / child / guest
    # Only ever "admin" when the person inviting chose it and confirmed it.
    role: Mapped[str] = mapped_column(String(16), nullable=False, default="user", server_default="user")
    # The inviter's own shared calendars the new person is put on.
    calendar_ids: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")

    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    # NULL once the inviter's account is gone; the link stops working then.
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Who it became.
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True
    )


class MemberSetup(Base):
    """Which of the setup steps someone who was invited has done or skipped.
    Only the steps' names: never what's in them."""

    __tablename__ = "member_setups"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    invited_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # {"app": "done", "photos": "skipped", …}; a step that isn't here is still to do.
    steps: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    # Went through to the end once (skipped steps may be left).
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Put the card on Today away.
    dismissed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


__all__ = ["Invite", "MemberSetup"]
