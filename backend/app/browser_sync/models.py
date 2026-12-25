"""Everything here that says which page anybody has open is a blob the server can't open.

It sees whose a record is, which of their devices it is from or for, a padded size and when it
was written. Never an address, a title, a group's name or how many tabs there are.
"""
from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import BigInteger, Boolean, DateTime, ForeignKey, Index, LargeBinary, String, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.db_types import CreatedAtMixin


class BrowserSyncState(Base):
    """One per person: a counter that goes up with everything written, so a device can ask for
    what is newer than it knows."""

    __tablename__ = "browser_sync_state"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    rev: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")


class BrowserSyncDevice(CreatedAtMixin, Base):
    """What a vault device (``pw_devices``, which has its name) said of itself here. A device with
    no row can still be sent a tab the older way (``passwords/browsersync.py``)."""

    __tablename__ = "browser_sync_devices"

    device_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("pw_devices.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    kind: Mapped[str] = mapped_column(String(12), nullable=False)  # computer | phone
    # Which phone it is among those that get notifications (``notifications/devices.py``).
    install: Mapped[str | None] = mapped_column(String(12), nullable=True)
    # It keeps its tabs or settings in step. The last one to stop takes the shared copy along.
    shares: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")


class BrowserSyncRecord(CreatedAtMixin, Base):
    """``kind`` is ``sent`` (``device_id``: for whom, ``slot``: its own id), ``open`` (``device_id``:
    whose tabs, no slot) or ``shared`` (no device, ``slot``: ``tabs`` or ``settings``)."""

    __tablename__ = "browser_sync_records"
    __table_args__ = (
        UniqueConstraint("user_id", "kind", "device_id", "slot", name="uq_browser_sync_slot", postgresql_nulls_not_distinct=True),
        Index("ix_browser_sync_records_user_rev", "user_id", "kind", "rev"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    kind: Mapped[str] = mapped_column(String(8), nullable=False)
    device_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("pw_devices.id", ondelete="CASCADE"), nullable=True)
    slot: Mapped[str] = mapped_column(String(40), nullable=False, default="", server_default="")
    blob: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    rev: Mapped[int] = mapped_column(BigInteger, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
