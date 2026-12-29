"""Mail: a sorted inbox, one Later, drafts that follow you, sending at a set time.

* ``mail_messages``: what a conversation is (``kind``), whether it waits for you or
  you for them, ready answers, and what the sender's program said about itself.
  Existing mail is sorted by the mail worker a batch at a time, not here: a big
  mailbox would keep the app from starting.
* ``mail_senders``: who you've written to (filled from Sent), and what you've put right.
* ``mail_accounts``: the notifications switch becomes a choice of whom. On becomes
  "people", off stays off. A mailbox in the app's own orange gets another colour.
* ``mail_drafts`` and their files; ``mail_snoozes.woke_at``; ``mail_outbox`` learns
  which emails you gave a time.

Revision ID: 0600_mail_sorted
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0600_mail_sorted"
down_revision = "0591_water_to_macros"
branch_labels = None
depends_on = None

_COLOURS = ("#4F7FE0", "#2F9E6E", "#9B6DD9", "#C9586B", "#4F9DA6", "#A8842C")


def _no() -> sa.TextClause:
    return sa.text("false")


def upgrade() -> None:
    for name in ("unsubscribe_post", "bulk", "automatic", "waiting", "owed"):
        op.add_column("mail_messages", sa.Column(name, sa.Boolean(), nullable=False, server_default=_no()))
    op.add_column("mail_messages", sa.Column("kind", sa.String(8), nullable=True))
    op.add_column("mail_messages", sa.Column("starters", JSONB(), nullable=False, server_default="[]"))
    op.create_index("ix_mail_messages_folder_kind", "mail_messages", ["folder_id", "kind", "sent_at"])
    op.create_index("ix_mail_messages_from", "mail_messages", ["account_id", sa.text("lower(from_addr)")])
    op.create_index("ix_mail_messages_waiting", "mail_messages", ["account_id", "sent_at"], postgresql_where=sa.text("waiting"))
    op.create_index("ix_mail_messages_owed", "mail_messages", ["account_id", "sent_at"], postgresql_where=sa.text("owed"))
    op.create_index("ix_mail_messages_unread", "mail_messages", ["folder_id", "sent_at"], postgresql_where=sa.text("NOT seen"))
    op.create_index("ix_mail_messages_unsorted", "mail_messages", ["account_id", "sent_at"], postgresql_where=sa.text("kind IS NULL"))

    op.create_table(
        "mail_senders",
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("addr", sa.String(320), primary_key=True),
        sa.Column("kind", sa.String(8), nullable=True),
        sa.Column("written", sa.Boolean(), nullable=False, server_default=_no()),
        sa.Column("stopped_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.execute(
        """
        INSERT INTO mail_senders (user_id, addr, written)
        SELECT DISTINCT a.user_id, left(lower(p ->> 'addr'), 320), true
        FROM mail_messages m
        JOIN mail_folders f ON f.id = m.folder_id AND f.role = 'sent'
        JOIN mail_accounts a ON a.id = m.account_id,
        LATERAL jsonb_array_elements(m.to_addrs || m.cc_addrs) p
        WHERE coalesce(p ->> 'addr', '') <> ''
        ON CONFLICT DO NOTHING
        """
    )

    op.add_column("mail_accounts", sa.Column("notify_about", sa.String(8), nullable=False, server_default="people"))
    op.execute("UPDATE mail_accounts SET notify_about = 'none' WHERE NOT notify")
    op.drop_column("mail_accounts", "notify")
    op.alter_column("mail_accounts", "color", server_default=_COLOURS[0])
    # The orange was only ever what you got without choosing. The next one along by
    # position, so that two mailboxes don't end up alike.
    colours = "ARRAY[" + ",".join(f"'{c}'" for c in _COLOURS) + "]"
    op.execute(f"UPDATE mail_accounts SET color = ({colours})[1 + abs(position) % {len(_COLOURS)}] WHERE upper(color) = '#D97757'")

    op.add_column("mail_snoozes", sa.Column("woke_at", sa.DateTime(timezone=True), nullable=True))

    op.add_column("mail_outbox", sa.Column("later", sa.Boolean(), nullable=False, server_default=_no()))
    op.add_column("mail_outbox", sa.Column("subject", sa.String(300), nullable=False, server_default=""))
    op.add_column("mail_outbox", sa.Column("filed", sa.Boolean(), nullable=False, server_default=sa.text("true")))

    op.create_table(
        "mail_drafts",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("account_id", sa.Uuid(), sa.ForeignKey("mail_accounts.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("reply_to", sa.Uuid(), sa.ForeignKey("mail_messages.id", ondelete="SET NULL"), nullable=True),
        sa.Column("forward_of", sa.Uuid(), sa.ForeignKey("mail_messages.id", ondelete="SET NULL"), nullable=True),
        sa.Column("thread_key", sa.String(40), nullable=False, server_default=""),
        *(sa.Column(name, sa.Text(), nullable=False, server_default="") for name in ("to_line", "cc_line", "bcc_line", "subject", "html", "text")),
        sa.Column("from_alias", sa.String(320), nullable=False, server_default=""),
        sa.Column("file_ids", JSONB(), nullable=False, server_default="[]"),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("device", sa.String(40), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("gone_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("outbox_id", sa.Uuid(), sa.ForeignKey("mail_outbox.id", ondelete="SET NULL"), nullable=True),
        sa.Column("server_id", sa.String(500), nullable=False, server_default=""),
        sa.Column("server_version", sa.Integer(), nullable=False, server_default="0"),
    )
    # An email that goes takes its place in a draft with it, which looks for them.
    op.create_index("ix_mail_drafts_reply_to", "mail_drafts", ["reply_to"])
    op.create_index("ix_mail_drafts_forward_of", "mail_drafts", ["forward_of"])
    op.create_table(
        "mail_draft_files",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("draft_id", sa.Uuid(), sa.ForeignKey("mail_drafts.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("name", sa.String(300), nullable=False),
        sa.Column("mime", sa.String(200), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.Column("data", sa.LargeBinary(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("mail_draft_files")
    op.drop_table("mail_drafts")
    for name in ("filed", "subject", "later"):
        op.drop_column("mail_outbox", name)
    op.drop_column("mail_snoozes", "woke_at")
    op.alter_column("mail_accounts", "color", server_default="#D97757")
    op.add_column("mail_accounts", sa.Column("notify", sa.Boolean(), nullable=False, server_default=sa.text("true")))
    op.execute("UPDATE mail_accounts SET notify = (notify_about <> 'none')")
    op.drop_column("mail_accounts", "notify_about")
    op.drop_table("mail_senders")
    for name in ("unsorted", "unread", "owed", "waiting", "from", "folder_kind"):
        op.drop_index(f"ix_mail_messages_{name}", table_name="mail_messages")
    for name in ("starters", "kind", "owed", "waiting", "automatic", "bulk", "unsubscribe_post"):
        op.drop_column("mail_messages", name)
