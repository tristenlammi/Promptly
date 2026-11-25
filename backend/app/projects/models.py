"""Projects' tables (migrations ``0488_projects`` and ``0489_proj_agents``).

Not kept on the server, ever: a path on the owner's computer (a folder is an
opaque id the computer chose, plus the label it gave), file contents as such,
or a runner's credential (only its hash).
"""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, DateTime, ForeignKey, Integer, SmallInteger, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.db_types import CreatedAtMixin, TimestampMixin, UUIDPKMixin

NETWORK_MODES = ("open", "allowed")
TURN_STATUSES = ("running", "done", "stopped", "failed", "interrupted", "paused", "rewound")
PLATFORMS = ("windows", "macos", "linux")


class ProjRunner(UUIDPKMixin, CreatedAtMixin, Base):
    """A paired computer. One person's; only their requests reach it."""

    __tablename__ = "proj_runners"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    platform: Mapped[str] = mapped_column(String(16), nullable=False)
    # sha256 of the credential it proves itself with each time it dials in.
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    version: Mapped[str | None] = mapped_column(String(32), nullable=True)
    proto: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    # What it said about the engine its rooms run on (kind, version, self-test).
    engine: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ProjConnect(UUIDPKMixin, CreatedAtMixin, Base):
    """A computer asking to be paired: it shows a code, a signed-in admin
    approves it, it collects its credential once."""

    __tablename__ = "proj_connects"

    code: Mapped[str] = mapped_column(String(16), nullable=False, unique=True)
    poll_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    platform: Mapped[str] = mapped_column(String(16), nullable=False)
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="pending", server_default="pending")
    # Who approved it, and from which sign-in: it doesn't outlive "sign out everywhere".
    token_version: Mapped[int | None] = mapped_column(Integer, nullable=True)
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)


class ProjProject(UUIDPKMixin, TimestampMixin, Base):
    __tablename__ = "proj_projects"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    runner_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("proj_runners.id", ondelete="SET NULL"), nullable=True)
    folder_id: Mapped[str] = mapped_column(String(64), nullable=False)
    folder_label: Mapped[str] = mapped_column(String(200), nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    budget_micros: Mapped[int] = mapped_column(BigInteger, nullable=False)
    spent_micros: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    orchestrator_provider_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("model_providers.id", ondelete="SET NULL"), nullable=True
    )
    orchestrator_model_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    network_mode: Mapped[str] = mapped_column(String(12), nullable=False, default="open", server_default="open")
    settings: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ProjThread(UUIDPKMixin, TimestampMixin, Base):
    __tablename__ = "proj_threads"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("proj_projects.id", ondelete="CASCADE"), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False, default="", server_default="")


class ProjTurn(UUIDPKMixin, CreatedAtMixin, Base):
    """One prompt and the run it started."""

    __tablename__ = "proj_turns"

    thread_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("proj_threads.id", ondelete="CASCADE"), nullable=False)
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    prompt: Mapped[str] = mapped_column(Text, nullable=False)
    checkpoint: Mapped[str | None] = mapped_column(String(64), nullable=True)
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="running", server_default="running")
    resume_count: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0, server_default="0")
    summary: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # The model this prompt runs on.
    provider_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("model_providers.id", ondelete="SET NULL"), nullable=True)
    model_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # The command that shows the work is right. The engine runs it, never the model.
    check_command: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Why it is paused: "budget", "computer", "computer_paused", "limit", "stuck", "tools", "ceiling".
    pause_reason: Mapped[str | None] = mapped_column(String(24), nullable=True)
    # Set while a rewind has taken the folder back past this prompt.
    rewind_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("proj_rewinds.id", ondelete="SET NULL"), nullable=True)


class _Owned(UUIDPKMixin, CreatedAtMixin):
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("proj_projects.id", ondelete="CASCADE"), nullable=False)


class ProjRewind(_Owned, Base):
    """The folder was taken back to how it was before a prompt."""

    __tablename__ = "proj_rewinds"

    turn_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("proj_turns.id", ondelete="CASCADE"), nullable=False)
    checkpoint_before: Mapped[str] = mapped_column(String(64), nullable=False)
    undone_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ProjGate(_Owned, Base):
    """A question a run stopped to ask its owner."""

    __tablename__ = "proj_gates"

    turn_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("proj_turns.id", ondelete="CASCADE"), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="pending", server_default="pending")
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ProjDecision(_Owned, Base):
    """One line of the project's decisions log."""

    __tablename__ = "proj_decisions"

    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    struck_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ProjWork(_Owned, Base):
    """One thing still to do in the project."""

    __tablename__ = "proj_work"

    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    done_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ProjStep(UUIDPKMixin, CreatedAtMixin, Base):
    """One thing done for a prompt: a model reply, a tool call, its result."""

    __tablename__ = "proj_steps"

    turn_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("proj_turns.id", ondelete="CASCADE"), nullable=False)
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    kind: Mapped[str] = mapped_column(String(24), nullable=False)
    request_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
