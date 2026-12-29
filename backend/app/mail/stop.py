""" "Stop these": leaving a mailing list, and putting its old emails away.

The standard one press (RFC 8058) is asked by this server, so the sender sees the
server and not you. A list that wants an email gets one that you see and send
yourself. A list with only a web page gives you the link to press. Nothing at all is
sent to someone whose email is in Spam: to them, any answer means "somebody's here".
"""
from __future__ import annotations

import asyncio
import logging
import re
from datetime import datetime, timezone
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.net.safe_fetch import safe_fetch

from . import parse, rules, sorting
from .models import MailAccount, MailFolder, MailMessage, MailSender

logger = logging.getLogger("promptly.mail.stop")

# What one press puts away at the most. More than this goes with the next.
MAX_PUT_AWAY = 2000


def ways(header: str) -> dict[str, str]:
    """The addresses in List-Unsubscribe: ``{"https": ..., "mailto": ...}``."""
    out: dict[str, str] = {}
    for link in re.findall(r"<([^<>]+)>", header or "") or [x.strip() for x in (header or "").split(",")]:
        link = "".join(link.split())
        scheme = urlparse(link).scheme.lower()
        if scheme in ("https", "mailto") and scheme not in out:
            out[scheme] = link
    return out


def as_letter(mailto: str) -> dict[str, str] | None:
    """The email a list asks for. One address, and its subject and words, nothing else."""
    parts = urlparse(mailto)
    to = unquote(parts.path).strip()
    if not re.fullmatch(r"[^\s,;<>@]+@[^\s,;<>@]+", to):
        return None
    said = parse_qs(parts.query)
    return {"to": to, "subject": (said.get("subject") or ["Unsubscribe"])[0][:300], "text": (said.get("body") or ["Please take me off this list."])[0][:1000]}


async def one_press(url: str) -> bool:
    try:
        r = await safe_fetch(
            "POST", url, content="List-Unsubscribe=One-Click", headers={"Content-Type": "application/x-www-form-urlencoded"},
            timeout_seconds=15, max_bytes=200_000, follow_redirects=False,
        )
    except Exception as e:  # noqa: BLE001 — then you get the link
        logger.info("Leaving a list didn't work: %s", type(e).__name__)
        return False
    return 200 <= r.status_code < 300


async def ask_to_stop(m: MailMessage, fetch_raw: Any) -> dict[str, Any]:
    """``way``: "done", "mail" (you send it), "link" (you press it), or "none"."""
    found = ways(m.unsubscribe)
    one_click = m.unsubscribe_post
    if "https" in found and not one_click:
        # Copied before Promptly kept this: look at the email itself.
        raw = await fetch_raw(m)
        if raw:
            again = await asyncio.to_thread(parse.parse, raw)
            one_click, m.unsubscribe_post = again.unsubscribe_post, again.unsubscribe_post
    if "https" in found and one_click and await one_press(found["https"]):
        return {"way": "done"}
    letter = as_letter(found["mailto"]) if "mailto" in found else None
    if letter:
        return {"way": "mail", "letter": letter}
    if "https" in found:
        return {"way": "link", "url": found["https"], "host": urlparse(found["https"]).hostname or ""}
    return {"way": "none"}


async def remember(db: AsyncSession, user: User, addr: str, stopped: bool) -> None:
    at = datetime.now(timezone.utc) if stopped else None
    await db.execute(insert(MailSender).values(user_id=user.id, addr=addr.lower()[:320], stopped_at=at).on_conflict_do_update(index_elements=["user_id", "addr"], set_={"stopped_at": at}))


async def put_away(db: AsyncSession, user: User, addr: str) -> list[dict[str, str]]:
    """This sender's newsletters, from your Inboxes to the Archive. Not their receipts."""
    from .router import _act_on

    out: list[dict[str, str]] = []
    for account_id in list((await db.execute(select(MailAccount.id).where(MailAccount.user_id == user.id))).scalars()):
        if await rules.archive_folder(db, account_id) is None:
            continue
        keys = list((await db.execute(
            select(MailMessage.thread_key).join(MailFolder, MailFolder.id == MailMessage.folder_id)
            .where(MailMessage.account_id == account_id, MailFolder.role == "inbox", func.lower(MailMessage.from_addr) == addr.lower(), MailMessage.kind == "news").distinct().limit(MAX_PUT_AWAY)
        )).scalars())
        if keys:
            await _act_on(db, account_id, keys, "archive")
            out += [{"account_id": str(account_id), "key": k} for k in keys]
    return out


async def sender_of(db: AsyncSession, user: User, messages: list[MailMessage]) -> MailMessage | None:
    """The newest email in it that a list sent."""
    own = await sorting.own_addresses(db, user.id)
    return next((m for m in sorted(messages, key=lambda m: m.sent_at, reverse=True) if m.from_addr.lower() not in own and (m.unsubscribe or m.bulk)), None)


