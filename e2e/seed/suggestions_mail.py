"""A small made-up mailbox and a contact for e2e_alice, for suggestions.spec.ts.

Piped into the backend container. The mailbox's server doesn't exist, so nothing is
ever fetched or sent. ``[suggest {...}]`` is what the fake model answers for that email.
``python - remove`` takes it all away.
"""
from __future__ import annotations

import asyncio
import json
import sys
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, select

from app.auth.models import User
from app.auth.utils import encrypt_secret
from app.database import SessionLocal
from app.mail.models import MailAccount, MailFolder, MailMessage
from app.suggestions.models import Suggestion

EMAIL = "suggestions.e2e@example.com"


async def main() -> None:
    async with SessionLocal() as db:
        user = await db.scalar(select(User).where(User.username == "e2e_alice"))
        await db.execute(delete(MailAccount).where(MailAccount.user_id == user.id, MailAccount.email == EMAIL))
        await db.execute(delete(Suggestion).where(Suggestion.user_id == user.id))
        user.settings = {k: v for k, v in (user.settings or {}).items() if not k.startswith("suggestions")}
        await db.commit()
        if "remove" in sys.argv[1:]:
            return
        account = MailAccount(
            user_id=user.id, email=EMAIL, display_name="Alex", imap_host="mail.invalid", imap_port=993, imap_security="ssl", smtp_host="mail.invalid",
            smtp_port=465, smtp_security="ssl", username=EMAIL, secret_encrypted=encrypt_secret("not-a-real-password"), status="ok", notify_about="people",
        )
        db.add(account)
        await db.flush()
        inbox = MailFolder(account_id=account.id, path="INBOX", name="Inbox", role="inbox")
        db.add(inbox)
        await db.flush()
        now = datetime.now(timezone.utc)
        friday, bill = now.date() + timedelta(days=8), now.date() + timedelta(days=12)
        said = {
            "event": {"kind": "event", "title": "Dinner with Kate", "date": friday.isoformat(), "time": "19:00", "place": "Rosa's, 12 High St"},
            "task": {"kind": "task", "title": "Pay the Northside Energy bill", "date": bill.isoformat(), "note": "$182.40"},
        }
        rows = [
            ("Kate Lin", "kate@example.com", "Dinner?", f"Shall we say {friday.day} {friday:%B} at 7, at Rosa's? [suggest {json.dumps(said['event'])}]"),
            ("Northside Energy", "billing@northside.example.com", "Your bill is ready", f"$182.40 is due on {bill.day} {bill:%B}. [suggest {json.dumps(said['task'])}]"),
            ("Olivia Brandt", "olivia@example.com", "Thank you!", "The kids loved it."),
        ]
        for uid, (who, addr, subject, words) in enumerate(rows, start=1):
            key = uuid.uuid4().hex
            db.add(MailMessage(
                account_id=account.id, folder_id=inbox.id, uid=uid, thread_key=key, message_id=f"<{key}@demo.invalid>", subject=subject, from_name=who, from_addr=addr,
                to_addrs=[{"name": "Alex", "addr": EMAIL}], cc_addrs=[], sent_at=now - timedelta(hours=uid), snippet=words[:100], body_text=words, body_html="", attachments=[], triaged=True,
            ))
        await db.commit()


asyncio.run(main())
