"""Mail accounts and a local copy of what's in them.

The provider's mailbox stays the real one: what's here is a copy for speed and
search, kept in step by ``app/mail/worker.py``. Changes you make land here first,
so the screen is instant, and go to the provider through ``mail_ops``.
"""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, Boolean, DateTime, ForeignKey, Index, Integer, LargeBinary, String, Text, UniqueConstraint, func, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.db_types import CreatedAtMixin, UUIDPKMixin


class MailAccount(UUIDPKMixin, CreatedAtMixin, Base):
    __tablename__ = "mail_accounts"
    __table_args__ = (UniqueConstraint("user_id", "email", name="uq_mail_account_user_email"),)

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    email: Mapped[str] = mapped_column(String(320), nullable=False)
    display_name: Mapped[str] = mapped_column(String(120), nullable=False, default="", server_default="")
    # Your own short name for the mailbox; empty: one made from its address (names.py).
    name: Mapped[str] = mapped_column(String(20), nullable=False, default="", server_default="")
    # Never the orange: that one means "new" and "press here" everywhere else.
    color: Mapped[str] = mapped_column(String(9), nullable=False, default="#4F7FE0", server_default="#4F7FE0")
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    provider: Mapped[str] = mapped_column(String(16), nullable=False, default="generic", server_default="generic")
    imap_host: Mapped[str] = mapped_column(String(255), nullable=False)
    imap_port: Mapped[int] = mapped_column(Integer, nullable=False)
    imap_security: Mapped[str] = mapped_column(String(8), nullable=False)  # ssl | starttls
    smtp_host: Mapped[str] = mapped_column(String(255), nullable=False)
    smtp_port: Mapped[int] = mapped_column(Integer, nullable=False)
    smtp_security: Mapped[str] = mapped_column(String(8), nullable=False)
    username: Mapped[str] = mapped_column(String(320), nullable=False)
    secret_encrypted: Mapped[str] = mapped_column(Text, nullable=False)
    # A server on your own network with its own certificate, which you agreed to.
    cert_pin: Mapped[str] = mapped_column(String(95), nullable=False, default="", server_default="")
    signature: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    # Who may interrupt you: "people", "all" (machines with something to say too), "none".
    # Newsletters and receipts never do.
    notify_about: Mapped[str] = mapped_column(String(8), nullable=False, default="people", server_default="people")
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="syncing", server_default="syncing")
    status_detail: Mapped[str] = mapped_column(String(300), nullable=False, default="", server_default="")
    last_sync_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class MailFolder(UUIDPKMixin, Base):
    __tablename__ = "mail_folders"
    __table_args__ = (UniqueConstraint("account_id", "path", name="uq_mail_folder_path"),)

    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("mail_accounts.id", ondelete="CASCADE"), nullable=False, index=True)
    path: Mapped[str] = mapped_column(String(500), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    role: Mapped[str] = mapped_column(String(10), nullable=False, default="other", server_default="other")
    uidvalidity: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    last_uid: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    # How far back we've copied. 0: not started; 1: nothing older left.
    oldest_uid: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    # A folder of your own (one of Gmail's labels, say) shows as this label.
    label_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("mail_labels.id", ondelete="SET NULL"), nullable=True, index=True)
    label_off: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")


class MailMessage(UUIDPKMixin, Base):
    __tablename__ = "mail_messages"
    __table_args__ = (
        UniqueConstraint("folder_id", "uid", name="uq_mail_message_uid"),
        Index("ix_mail_messages_folder_date", "folder_id", "sent_at"),
        Index("ix_mail_messages_thread", "account_id", "thread_key"),
        Index("ix_mail_messages_message_id", "account_id", "message_id"),
        Index("ix_mail_messages_folder_kind", "folder_id", "kind", "sent_at"),
        Index("ix_mail_messages_from", "account_id", func.lower(text("from_addr"))),
        Index("ix_mail_messages_waiting", "account_id", "sent_at", postgresql_where=text("waiting")),
        Index("ix_mail_messages_owed", "account_id", "sent_at", postgresql_where=text("owed")),
        Index("ix_mail_messages_unread", "folder_id", "sent_at", postgresql_where=text("NOT seen")),
        Index("ix_mail_messages_unsorted", "account_id", "sent_at", postgresql_where=text("kind IS NULL")),
    )

    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("mail_accounts.id", ondelete="CASCADE"), nullable=False)
    folder_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("mail_folders.id", ondelete="CASCADE"), nullable=False)
    # NULL once moved here by you and not yet seen from the provider.
    uid: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    thread_key: Mapped[str] = mapped_column(String(40), nullable=False)
    message_id: Mapped[str] = mapped_column(String(500), nullable=False, default="", server_default="")
    in_reply_to: Mapped[str] = mapped_column(String(500), nullable=False, default="", server_default="")
    references: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    subject: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    from_name: Mapped[str] = mapped_column(String(320), nullable=False, default="", server_default="")
    from_addr: Mapped[str] = mapped_column(String(320), nullable=False, default="", server_default="")
    to_addrs: Mapped[list[dict[str, str]]] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    cc_addrs: Mapped[list[dict[str, str]]] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    sent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    snippet: Mapped[str] = mapped_column(String(240), nullable=False, default="", server_default="")
    body_text: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    body_html: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    # Its HTML was too big to clean safely, so it shows as plain text (``parse.html_fits``).
    html_clipped: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    attachments: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    unsubscribe: Mapped[str] = mapped_column(String(1000), nullable=False, default="", server_default="")
    # It takes the standard one press to leave the list (RFC 8058).
    unsubscribe_post: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # Sent by a program to many (List-Id, Precedence), or by a program at all (Auto-Submitted).
    bulk: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    automatic: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # What the conversation is: person | news | receipt | other. The same on all its
    # emails, so a list never has to look further. NULL: not sorted yet (``sorting.py``).
    kind: Mapped[str | None] = mapped_column(String(8), nullable=True)
    # On the newest email of a conversation only: it asks you something nobody has
    # answered, or you asked something nobody has answered.
    waiting: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    owed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    seen: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    flagged: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    answered: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    invite: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True), nullable=True)
    reply_to: Mapped[str] = mapped_column(String(320), nullable=False, default="", server_default="")
    triaged: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # Whether this email asks something: from its words, or from the AI when you use it.
    needs_reply: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    # Short answers the AI has ready. Tapping one only fills in a reply.
    starters: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    summary: Mapped[str] = mapped_column(String(240), nullable=False, default="", server_default="")
    # Looked through for something to suggest on Today (``app/suggestions``).
    looked_through: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")


class MailLabel(UUIDPKMixin, CreatedAtMixin, Base):
    """Kept in Promptly rather than the mailbox, so a label works the same on any
    provider and can gather mail from several mailboxes."""

    __tablename__ = "mail_labels"
    __table_args__ = (UniqueConstraint("user_id", "name", name="uq_mail_label_name"),)

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(60), nullable=False)
    color: Mapped[str] = mapped_column(String(9), nullable=False, default="#D97757", server_default="#D97757")


class MailThreadLabel(Base):
    """Where a conversation lives: one label at a time, like a folder. On the
    conversation rather than the message, so replies follow it, and it survives
    a provider renumbering a folder, because the conversation's key doesn't change."""

    __tablename__ = "mail_thread_labels"
    __table_args__ = (Index("ux_mail_thread_labels_thread", "account_id", "thread_key", unique=True),)

    label_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("mail_labels.id", ondelete="CASCADE"), primary_key=True)
    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("mail_accounts.id", ondelete="CASCADE"), primary_key=True)
    thread_key: Mapped[str] = mapped_column(String(40), primary_key=True)


class MailRule(UUIDPKMixin, CreatedAtMixin, Base):
    """When mail in any of your mailboxes matches, it goes to this label."""

    __tablename__ = "mail_rules"
    __table_args__ = (UniqueConstraint("label_id", "kind", "value", name="uq_mail_rule"),)

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    label_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("mail_labels.id", ondelete="CASCADE"), nullable=False)
    kind: Mapped[str] = mapped_column(String(8), nullable=False)  # from | domain | subject | to
    value: Mapped[str] = mapped_column(String(320), nullable=False)


class MailInvite(Base):
    """What you answered to an invite, and the calendar event it made."""

    __tablename__ = "mail_invites"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    uid: Mapped[str] = mapped_column(String(300), primary_key=True)
    event_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("cal_events.id", ondelete="SET NULL"), nullable=True)
    status: Mapped[str] = mapped_column(String(10), nullable=False)
    sequence: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")


class MailSender(Base):
    """What you've made clear about a sender: that you write to them, what their email
    is (when you put it right), or that you don't want it any more."""

    __tablename__ = "mail_senders"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    addr: Mapped[str] = mapped_column(String(320), primary_key=True)
    kind: Mapped[str | None] = mapped_column(String(8), nullable=True)
    written: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    stopped_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class MailSnooze(Base):
    """Later: out of your Inbox until then. It doesn't touch the mailbox itself. Once
    it's back it stays here (``woke_at``) until you've looked, so the list can say so."""

    __tablename__ = "mail_snoozes"

    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("mail_accounts.id", ondelete="CASCADE"), primary_key=True)
    thread_key: Mapped[str] = mapped_column(String(40), primary_key=True)
    until: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    woke_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class MailOp(UUIDPKMixin, CreatedAtMixin, Base):
    """A change made here, on its way to the provider. A failed one is retried,
    and the next sync shows the truth if it never lands."""

    __tablename__ = "mail_ops"

    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("mail_accounts.id", ondelete="CASCADE"), nullable=False, index=True)
    kind: Mapped[str] = mapped_column(String(12), nullable=False)  # seen | unseen | flag | unflag | move | move_found | drop_found
    folder_path: Mapped[str] = mapped_column(String(500), nullable=False)
    # The server's numbers, or Message-IDs for move_found: an email moved again before
    # its first move has been synced has no number yet in the folder it's leaving.
    uids: Mapped[list[Any]] = mapped_column(JSONB, nullable=False, default=list)
    target_path: Mapped[str] = mapped_column(String(500), nullable=False, default="", server_default="")
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")


class MailDraft(UUIDPKMixin, CreatedAtMixin, Base):
    """What you're writing, on every device. ``version`` goes up with each save, and a
    save says which version it started from, so two devices can't write over each other."""

    __tablename__ = "mail_drafts"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("mail_accounts.id", ondelete="CASCADE"), nullable=False, index=True)
    reply_to: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("mail_messages.id", ondelete="SET NULL"), nullable=True)
    forward_of: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("mail_messages.id", ondelete="SET NULL"), nullable=True)
    thread_key: Mapped[str] = mapped_column(String(40), nullable=False, default="", server_default="")
    to_line: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    cc_line: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    bcc_line: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    subject: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    html: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    text: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    from_alias: Mapped[str] = mapped_column(String(320), nullable=False, default="", server_default="")
    # Files of yours that go with it, by id. Others are in ``mail_draft_files``.
    file_ids: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    device: Mapped[str] = mapped_column(String(40), nullable=False, default="", server_default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    # Thrown away: kept a week, so that can be undone.
    gone_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # On its way: out of Drafts, and back in it if the sending is stopped or fails.
    outbox_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("mail_outbox.id", ondelete="SET NULL"), nullable=True)
    # Its copy in the mailbox's own Drafts folder: that copy's Message-ID, and which version it is.
    server_id: Mapped[str] = mapped_column(String(500), nullable=False, default="", server_default="")
    server_version: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")


class MailDraftFile(UUIDPKMixin, Base):
    __tablename__ = "mail_draft_files"

    draft_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("mail_drafts.id", ondelete="CASCADE"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(300), nullable=False)
    mime: Mapped[str] = mapped_column(String(200), nullable=False)
    size: Mapped[int] = mapped_column(Integer, nullable=False)
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False, deferred=True)


class MailOutbox(UUIDPKMixin, CreatedAtMixin, Base):
    """A message waiting to go. ``send_at`` is a few seconds off, which is what
    makes undo send possible."""

    __tablename__ = "mail_outbox"

    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("mail_accounts.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    raw: Mapped[str] = mapped_column(Text, nullable=False)
    recipients: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list)
    send_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    status: Mapped[str] = mapped_column(String(8), nullable=False, default="waiting", server_default="waiting")
    error: Mapped[str] = mapped_column(String(300), nullable=False, default="", server_default="")
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # You picked a time for it, and what it's called, without reading the whole email.
    later: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    subject: Mapped[str] = mapped_column(String(300), nullable=False, default="", server_default="")
    # Its copy is in the mailbox's Sent folder. Sending doesn't wait for that.
    filed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
