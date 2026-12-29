"""An email conversation open beside the Ask panel. Mail is other people's
words, so only its id goes along: ``mail_read`` opens it and marks the turn."""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.looking import Look, as_uuid, thing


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
