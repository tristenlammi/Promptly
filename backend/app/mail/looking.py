"""An email conversation open beside the Ask panel. Mail is other people's
words, so only its id goes along: ``mail_read`` opens it and marks the turn."""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.looking import Look, as_uuid, one_line, thing


@thing("mail")
async def mail(db: AsyncSession, user: User, id: str) -> Look | None:
    """``id``: "<account>/<conversation>", as in Mail's own address."""
    from app.mail.models import MailAccount, MailMessage

    account, _, key = id.partition("/")
    newest = await db.scalar(
        select(MailMessage.id)
        .join(MailAccount, MailAccount.id == MailMessage.account_id)
        .where(MailAccount.user_id == user.id, MailMessage.account_id == as_uuid(account), MailMessage.thread_key == key)
        .order_by(MailMessage.sent_at.desc())
        .limit(1)
    )
    if newest is None:
        return None
    return Look(
        f"an email conversation (message_id {newest}). mail_read opens the whole of it; the answer may also be in another email (mail_search)",
        tools=("mail_read", "mail_search", "mail_draft_reply", "calendar_add_event"),
    )


@thing("mailbox")
async def mailbox(db: AsyncSession, user: User, id: str) -> Look | None:
    """One of their own mailboxes, picked in Mail: only its address and what
    they call it, nothing that's in it."""
    from app.mail.models import MailAccount

    row = await db.scalar(select(MailAccount).where(MailAccount.id == as_uuid(id), MailAccount.user_id == user.id))
    if row is None:
        return None
    called = f' (they call it "{one_line(row.name, 20)}")' if row.name else ""
    return Look(
        f"one of their mailboxes, {one_line(row.email, 120)}{called}. mail_search looks in it first, then in their other mailboxes",
        tools=("mail_search", "mail_read"),
        mailbox=row.id,
    )
