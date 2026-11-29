"""Projects' tables (migrations ``0488_projects``, ``0489_proj_agents``, ``0491_proj_crew``, ``0492_proj_machine``, ``0493_proj_asks``, ``0495_proj_attach``, ``0497_proj_good_at``, ``0498_proj_job_replaces``, ``0499_proj_crew_tree``, ``0500_proj_job_tree``, ``0501_proj_propose`` and ``0502_proj_seats``).

Not kept on the server, ever: file contents as such, or a runner's credential
(only its hash). A folder is an opaque id the computer chose, plus the label
it gave. Since 0493 the computer may also say the folder's full path, as
text **for the owner to read only**: it is never used to address anything
(every request names the folder by its id), never shown to anyone else, and
never logged.
"""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, Boolean, DateTime, ForeignKey, Integer, SmallInteger, String, Text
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
    # What it said about the engine its sandboxes run on (kind, version, self-test).
    engine: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    # A value the app on that computer made up once and sends each time it asks
    # to be connected (0492). The same value from the same person: the same computer.
    machine: Mapped[str | None] = mapped_column(String(64), nullable=True)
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
    machine: Mapped[str | None] = mapped_column(String(64), nullable=True)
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
    # The folder's full path as the computer said it (0493). For the owner to read; never an address.
    folder_path: Mapped[str | None] = mapped_column(Text, nullable=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    budget_micros: Mapped[int] = mapped_column(BigInteger, nullable=False)
    # What it has spent is NOT kept here: it is the sum of its usage-ledger rows
    # (``billing.budget.project_spent_micros``). A column for it was never written and was dropped in 0495.
    orchestrator_provider_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("model_providers.id", ondelete="SET NULL"), nullable=True
    )
    orchestrator_model_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    network_mode: Mapped[str] = mapped_column(String(12), nullable=False, default="open", server_default="open")
    # "This project uses Docker" (0496): its sandbox has a container engine of its own. Changed only by the owner, only while idle.
    uses_docker: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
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
    # Why it is paused: "budget", "computer", "computer_paused", "limit", "stuck", "tools", "ceiling",
    # "decision" (waiting on the owner: it asked, and nothing more may be done until the answer).
    pause_reason: Mapped[str | None] = mapped_column(String(24), nullable=True)
    # What the owner attached to this prompt (0495): [{"id", "name", "kind", "size", "note"?, "put"?, "unseen"?}].
    attachments: Mapped[list[Any]] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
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


ASK_STATUSES = ("open", "answered", "cancelled")


class ProjAsk(_Owned, Base):
    """A decision the owner was asked for (``ask_owner``). See ``asks.py``."""

    __tablename__ = "proj_asks"

    turn_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("proj_turns.id", ondelete="CASCADE"), nullable=False)
    # Its number in the project: "decision 3".
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    title: Mapped[str] = mapped_column(String(120), nullable=False)
    question: Mapped[str] = mapped_column(Text, nullable=False)
    # [{"label", "leads_to"}], two to four.
    options: Mapped[list[Any]] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    # Index into ``options`` of the one the agent recommends, if it gave one.
    recommended: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    allow_other: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    # Everything waits for this answer. Otherwise ``blocks`` says which work does, in words.
    blocks_all: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    blocks: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    # The head's job that asked (0500): the answer goes to its agent. None: the orchestrator, or the lone agent.
    job_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("proj_jobs.id", ondelete="SET NULL"), nullable=True)
    # A proposed team (0501, ``propose.py``): {"members": [...], "tier": {...}}. None: an ordinary question.
    proposal: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    # What the agent said it keeps doing that depends on none of the answers.
    meanwhile: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="open", server_default="open")
    # {"option": index | None, "text", "by": "owner" | "default", "changed"?, "minutes"?, "log"?: the decisions-log row}
    answer: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    # When the recommended option is taken by itself (the project's setting; None: never).
    auto_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    answered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


ATTACHMENT_KINDS = ("image", "document", "file")


class ProjAttachment(_Owned, Base):
    """A file the owner attached to a message (0495). See ``attach.py``."""

    __tablename__ = "proj_attachments"

    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    mime: Mapped[str] = mapped_column(String(127), nullable=False)
    size: Mapped[int] = mapped_column(BigInteger, nullable=False)
    kind: Mapped[str] = mapped_column(String(12), nullable=False)
    # Under the uploads root, in the owner's own bucket.
    storage_path: Mapped[str] = mapped_column(Text, nullable=False)
    # A document's text as the Files extractor read it, cut to the cap. ``text_chars``: how much there was.
    text: Mapped[str | None] = mapped_column(Text, nullable=True)
    text_chars: Mapped[int | None] = mapped_column(Integer, nullable=True)
    pages: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cut: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")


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
    # The subagent that took this step. None: the prompt's own agent (the
    # lone agent, or the orchestrator). ``seq`` counts per prompt for those
    # and per agent for the rest.
    agent_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("proj_agents.id", ondelete="CASCADE"), nullable=True)
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    kind: Mapped[str] = mapped_column(String(24), nullable=False)
    request_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")


# ------------------------------------------------------------------ the crew (0491)

ROLES = ("orchestrator", "builder", "scout", "reviewer", "adviser")
# Roles whose agent must be able to call tools. An adviser only writes words.
TOOL_ROLES = ("orchestrator", "builder", "scout", "reviewer")
JOB_STATES = ("waiting", "running", "checked", "landing", "landed", "sent_back", "done", "failed", "stopped")
# A job in one of these is over: nothing more will happen to it by itself.
JOB_ENDED = ("landed", "done", "failed", "stopped")
AGENT_STATES = ("waiting", "running", "paused", "interrupted", "done", "failed", "stopped", "handed_over")
AGENT_ENDED = ("done", "failed", "stopped", "handed_over")


class ProjCrew(_Owned, Base):
    """One member of the project's crew: a **seat** (0502). One named agent on
    one model in one role, working one job at a time. The same model may sit in
    any number of seats. (A role's fallback, ``rank`` 1, is not a seat of its
    own: it is the model that takes a seat over when its own cannot go on.)"""

    __tablename__ = "proj_crew"

    role: Mapped[str] = mapped_column(String(16), nullable=False)
    rank: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0, server_default="0")
    provider_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("model_providers.id", ondelete="CASCADE"), nullable=False)
    model_id: Mapped[str] = mapped_column(String(255), nullable=False)
    note: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    # What the owner says this model is good at (0497), e.g. "creative writing, page copy". Shown to the orchestrator.
    good_at: Mapped[str] = mapped_column(String(120), nullable=False, default="", server_default="")
    # The member this one reports to (0499). None: the orchestrator. At most three levels below it.
    parent_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("proj_crew.id", ondelete="CASCADE"), nullable=True)
    # The owner's own instructions for this member, added to its role's fixed prompt. Words: they change no permission.
    prompt: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    # An optional cap on what this member's branch may spend, inside the project's budget.
    budget_micros: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    # The seat's name (0502), e.g. "UI builder": one of its own within the crew, whatever the letters' case. Jobs are addressed to it.
    name: Mapped[str] = mapped_column(String(40), nullable=False, default="", server_default="")
    # Where it stands in the crew as the owner saved it (0502): keeps the list in the owner's order.
    pos: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0, server_default="0")
    # The seat's notebook (0502): short notes it keeps from one job to the next in this project. Never a transcript.
    notebook: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")


class ProjCrewTemplate(UUIDPKMixin, CreatedAtMixin, Base):
    """A saved team (0501): a crew's shape under a name, its owner's alone, to start another project from."""

    __tablename__ = "proj_crew_templates"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    # [{key, parent, name, role, fallback, provider_id, model_id, note, good_at, prompt, budget_micros}]
    members: Mapped[list[Any]] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")


class ProjModelCheck(UUIDPKMixin, CreatedAtMixin, Base):
    """Whether a model, asked to call one harmless tool, did. Per owner."""

    __tablename__ = "proj_model_checks"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    provider_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("model_providers.id", ondelete="CASCADE"), nullable=False)
    model_id: Mapped[str] = mapped_column(String(255), nullable=False)
    ok: Mapped[bool] = mapped_column(Boolean, nullable=False)
    detail: Mapped[str] = mapped_column(String(24), nullable=False, default="", server_default="")


class ProjJob(_Owned, Base):
    """What an agent was asked to do for a prompt. Its state is set by code only."""

    __tablename__ = "proj_jobs"

    turn_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("proj_turns.id", ondelete="CASCADE"), nullable=False)
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    role: Mapped[str] = mapped_column(String(16), nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    brief: Mapped[str] = mapped_column(Text, nullable=False)
    files: Mapped[list[Any]] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    check_command: Mapped[str | None] = mapped_column(Text, nullable=True)
    state: Mapped[str] = mapped_column(String(16), nullable=False, default="waiting", server_default="waiting")
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    check: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    check_rounds: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0, server_default="0")
    sent_back: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0, server_default="0")
    handovers: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0, server_default="0")
    malformed: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    rebriefed: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0, server_default="0")
    stopped_by: Mapped[str | None] = mapped_column(String(16), nullable=True)
    files_changed: Mapped[list[Any] | None] = mapped_column(JSONB, nullable=True)
    base_checkpoint: Mapped[str | None] = mapped_column(String(64), nullable=True)
    landed_checkpoint: Mapped[str | None] = mapped_column(String(64), nullable=True)
    landed_tree: Mapped[str | None] = mapped_column(String(64), nullable=True)
    review: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    report: Mapped[str | None] = mapped_column(Text, nullable=True)
    clean: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    # Attachments of the owner's the orchestrator passed on with the brief (0495): the same shape as a prompt's.
    attachments: Mapped[list[Any]] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    # Why the job went to the model it did (0497): the orchestrator's few words, or the strengths that matched. Scrubbed.
    pick_why: Mapped[str | None] = mapped_column(String(200), nullable=True)
    # The number of the job of this prompt that this one replaces (0498): one the orchestrator stopped and started again.
    replaces: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # The head's job that handed this one out (0500). None: the orchestrator did.
    parent_job_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("proj_jobs.id", ondelete="CASCADE"), nullable=True, index=True)
    # What its agent asked to be kept in its seat's notebook (0502, ``keep_notes``). Written to the seat only when the job ends well.
    seat_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Every change of state with its time: [{"at", "state", "why"?}]. For the run timeline.
    timeline: Mapped[list[Any]] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ProjAgent(_Owned, Base):
    """One subagent run: a model working on a job."""

    __tablename__ = "proj_agents"

    turn_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("proj_turns.id", ondelete="CASCADE"), nullable=False)
    job_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("proj_jobs.id", ondelete="CASCADE"), nullable=False)
    role: Mapped[str] = mapped_column(String(16), nullable=False)
    provider_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("model_providers.id", ondelete="SET NULL"), nullable=True)
    model_id: Mapped[str] = mapped_column(String(255), nullable=False)
    brief: Mapped[str] = mapped_column(Text, nullable=False)
    state: Mapped[str] = mapped_column(String(16), nullable=False, default="waiting", server_default="waiting")
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    copy_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    sandbox: Mapped[str | None] = mapped_column(String(120), nullable=True)
    direct: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    input_tokens: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    output_tokens: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    cost_micros: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    model_calls: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    now: Mapped[str] = mapped_column(String(200), nullable=False, default="", server_default="")
    handover_from: Mapped[uuid.UUID | None] = mapped_column(nullable=True)
    # The crew member it was started as (0499).
    member_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("proj_crew.id", ondelete="SET NULL"), nullable=True)
    # That seat's name when the job was given to it (0502): kept, so a record still says who did it after the crew changes.
    seat: Mapped[str | None] = mapped_column(String(40), nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
