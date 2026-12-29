"""Drafts that follow you: kept here, with their files, and copied to the mailbox's own
Drafts folder so they're in your other mail apps too.

Two devices at once lose nothing: every save says which version it started from, and
one that started from an older version isn't written over the newer one but handed back
(``Conflict``), for the device to sort out with you.
"""
from __future__ import annotations

import asyncio
import logging
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.database import SessionLocal

from . import compose, imap, parse
from .models import MailAccount, MailDraft, MailDraftFile, MailFolder, MailMessage, MailOp

logger = logging.getLogger("promptly.mail.drafts")

MARK = "<promptly-draft-"
# Not while you're still typing: the mailbox gets it once you've paused.
SETTLED = timedelta(seconds=15)
KEPT_FOR = timedelta(days=7)
MAX_DRAFTS = 500
FIELDS = ("to_line", "cc_line", "bcc_line", "subject", "html", "text", "from_alias")


def is_ours(message_id: str) -> bool:
    return (message_id or "").startswith(MARK)


class Conflict(Exception):
    """Saved from another device since the version this one started from."""

    def __init__(self, draft: MailDraft) -> None:
        super().__init__("conflict")
        self.draft_id = draft.id


async def files_of(db: AsyncSession, ids: list[uuid.UUID]) -> dict[uuid.UUID, list[MailDraftFile]]:
    out: dict[uuid.UUID, list[MailDraftFile]] = {}
    if ids:
        for f in (await db.execute(select(MailDraftFile).where(MailDraftFile.draft_id.in_(ids)).order_by(MailDraftFile.name))).scalars():
            out.setdefault(f.draft_id, []).append(f)
    return out


def file_out(f: MailDraftFile) -> dict[str, Any]:
    return {"id": str(f.id), "name": f.name, "mime": f.mime, "size": f.size}


async def _names(db: AsyncSession, user: User, ids: list[str]) -> list[dict[str, str]]:
    """The files of yours that go with it, as they're called now."""
    from app.files.access import can_read
    from app.files.models import UserFile

    out = []
    for fid in ids:
        row = await db.get(UserFile, uuid.UUID(fid))
        if row is not None and row.trashed_at is None and await can_read(db, row.id, user.id):
            out.append({"id": fid, "name": row.filename})
    return out


async def names(db: AsyncSession, user: User, lines: list[str]) -> dict[str, str]:
    """Who's behind the addresses in these: as in your contacts, else as they sign their email."""
    from . import apps

    addrs = {a.lower() for line in lines for a in re.split(r"[,;\s]+", line) if "@" in a}
    if not addrs:
        return {}
    low = func.lower(MailMessage.from_addr)
    rows = await db.execute(
        select(low, MailMessage.from_name).distinct(low)
        .where(MailMessage.account_id.in_(select(MailAccount.id).where(MailAccount.user_id == user.id)), low.in_(addrs), MailMessage.from_name != "")
        .order_by(low, MailMessage.sent_at.desc())
    )
    found = {addr: name for addr, name in rows.all()}
    return found | {a: p["name"] for a, p in (await apps.known_people(db, user, sorted(addrs))).items() if p["name"]}


async def out(db: AsyncSession, user: User, d: MailDraft) -> dict[str, Any]:
    """All of one draft, to carry on writing."""
    reply_to = d.reply_to
    if reply_to is None and d.thread_key and d.forward_of is None:
        # The email it answered was renumbered by the mailbox: the newest one there now.
        reply_to = await db.scalar(
            select(MailMessage.id).where(MailMessage.account_id == d.account_id, MailMessage.thread_key == d.thread_key, func.lower(MailMessage.from_addr) != func.lower(select(MailAccount.email).where(MailAccount.id == d.account_id).scalar_subquery()))
            .order_by(MailMessage.sent_at.desc()).limit(1)
        )
    return {
        "id": str(d.id), "version": d.version, "device": d.device, "updated_at": d.updated_at.isoformat(), "account_id": str(d.account_id),
        "reply_to": str(reply_to) if reply_to else None, "forward_of": str(d.forward_of) if d.forward_of else None, "thread_key": d.thread_key,
        "to": d.to_line, "cc": d.cc_line, "bcc": d.bcc_line, "subject": d.subject, "html": d.html, "from_alias": d.from_alias,
        "files": [file_out(f) for f in (await files_of(db, [d.id])).get(d.id, [])], "from_files": await _names(db, user, d.file_ids),
        "names": await names(db, user, [d.to_line, d.cc_line, d.bcc_line]),
    }


async def mine(db: AsyncSession, user: User, draft_id: uuid.UUID, *, lock: bool = False) -> MailDraft | None:
    query = select(MailDraft).where(MailDraft.id == draft_id, MailDraft.user_id == user.id)
    return await db.scalar(query.with_for_update() if lock else query)


def _same(d: MailDraft, values: dict[str, Any]) -> bool:
    return all(getattr(d, k) == v for k, v in values.items() if k != "device")


async def save(db: AsyncSession, user: User, draft_id: uuid.UUID, base: int, values: dict[str, Any]) -> MailDraft:
    """``base``: the version this device last saw, 0 for one it's just started."""
    d = await mine(db, user, draft_id, lock=True)
    if d is None:
        if base:
            raise LookupError
        if await db.get(MailDraft, draft_id) is not None:
            raise LookupError  # Somebody else's.
        d = MailDraft(id=draft_id, user_id=user.id, version=1, **values)
        db.add(d)
        await db.flush()
        await _make_room(db, user)
        return d
    if d.outbox_id is not None or d.gone_at is not None:
        raise LookupError
    if _same(d, values):
        return d
    if base != d.version:
        raise Conflict(d)
    for k, v in values.items():
        setattr(d, k, v)
    touch(d)
    return d


def touch(d: MailDraft) -> None:
    d.version += 1
    d.updated_at = datetime.now(timezone.utc)


async def _make_room(db: AsyncSession, user: User) -> None:
    count = await db.scalar(select(func.count()).select_from(MailDraft).where(MailDraft.user_id == user.id, MailDraft.gone_at.is_(None)))
    if count > MAX_DRAFTS:
        raise OverflowError


async def forget_copy(db: AsyncSession, d: MailDraft) -> None:
    """Out of the mailbox's Drafts folder too."""
    if not d.server_id:
        return
    path = await db.scalar(select(MailFolder.path).where(MailFolder.account_id == d.account_id, MailFolder.role == "drafts").limit(1))
    if path:
        db.add(MailOp(account_id=d.account_id, kind="drop_found", folder_path=path, uids=[d.server_id]))
    d.server_id, d.server_version = "", 0


async def throw_away(db: AsyncSession, d: MailDraft) -> None:
    await forget_copy(db, d)
    d.gone_at = datetime.now(timezone.utc)


async def gone_with(db: AsyncSession, outbox_id: uuid.UUID) -> None:
    """It has been sent: nothing left to carry on with."""
    for d in (await db.execute(select(MailDraft).where(MailDraft.outbox_id == outbox_id))).scalars().all():
        await forget_copy(db, d)
        await db.delete(d)


# ---- the mailbox's own Drafts folder


def _addresses(line: str) -> list[str]:
    return [a for a in line.replace(";", ",").replace(",", " ").split() if "@" in a]


async def attached(db: AsyncSession, user: User, d: MailDraft) -> list[compose.File]:
    rows = (await db.execute(select(MailDraftFile.name, MailDraftFile.mime, MailDraftFile.data).where(MailDraftFile.draft_id == d.id).order_by(MailDraftFile.name))).all()
    return [compose.File(r.name, r.mime, r.data) for r in rows]


async def _as_email(db: AsyncSession, account: MailAccount, user: User, d: MailDraft) -> tuple[str, bytes]:
    from fastapi import HTTPException

    from . import apps

    files = await attached(db, user, d)
    for fid in d.file_ids:
        try:
            files += await apps.files_to_attach(db, user, [uuid.UUID(fid)])
        except HTTPException:
            continue  # Gone from Files since: the draft says so itself.
    answered = await db.get(MailMessage, d.reply_to) if d.reply_to else None
    message = await asyncio.to_thread(compose.build, account, compose.Draft(to=_addresses(d.to_line), cc=_addresses(d.cc_line), subject=d.subject, text=d.text, html=d.html, files=files), sign=False)
    name = f"{MARK}{d.id.hex}-{d.version}@{account.email.rsplit('@', 1)[-1]}>"
    message.replace_header("Message-ID", name)
    if _addresses(d.bcc_line):
        message["Bcc"] = ", ".join(_addresses(d.bcc_line))
    if answered is not None and answered.message_id:
        message["In-Reply-To"] = answered.message_id
        message["References"] = " ".join(x for x in (answered.references, answered.message_id) if x)
    return name, message.as_bytes()


async def push(client: Any, account_id: uuid.UUID) -> None:
    """What you've written, into the mailbox's Drafts, the new copy before the old goes."""
    async with SessionLocal() as db:
        now = datetime.now(timezone.utc)
        waiting = list((await db.execute(
            select(MailDraft.id).where(
                MailDraft.account_id == account_id, MailDraft.gone_at.is_(None), MailDraft.outbox_id.is_(None),
                MailDraft.version != MailDraft.server_version, MailDraft.updated_at < now - SETTLED,
            ).order_by(MailDraft.updated_at).limit(5)
        )).scalars())
        await db.execute(delete(MailDraft).where(MailDraft.account_id == account_id, MailDraft.gone_at < now - KEPT_FOR))
        await db.commit()
        if not waiting:
            return
        path = await db.scalar(select(MailFolder.path).where(MailFolder.account_id == account_id, MailFolder.role == "drafts").limit(1))
        account = await db.get(MailAccount, account_id)
        if path is None or account is None:
            return
        user = await db.get(User, account.user_id)
        for draft_id in waiting:
            d = await db.get(MailDraft, draft_id, populate_existing=True)
            if d is None:
                continue
            version, before = d.version, d.server_id
            name, raw = await _as_email(db, account, user, d)
            await db.commit()
            await asyncio.to_thread(imap.append_draft, client, path, raw)
            kept = await db.execute(
                update(MailDraft).where(MailDraft.id == draft_id, MailDraft.gone_at.is_(None))
                .values(server_id=name, server_version=version).execution_options(synchronize_session=False)
            )
            # Thrown away or sent while it was on its way there: then this copy goes too.
            old = before if kept.rowcount else name
            if old:
                db.add(MailOp(account_id=account_id, kind="drop_found", folder_path=path, uids=[old]))
            await db.commit()


# ---- drafts from another mail app


async def from_message(db: AsyncSession, user: User, account: MailAccount, m: MailMessage, raw: bytes | None) -> MailDraft:
    """Carry on with something started in another mail app. Its copy there goes once
    ours has been saved in its place."""
    def line(people: list[dict[str, str]]) -> str:
        return ", ".join(p["addr"] for p in people or [] if p.get("addr"))

    answered = None
    if m.in_reply_to:
        answered = await db.scalar(select(MailMessage.id).where(MailMessage.account_id == account.id, MailMessage.message_id == m.in_reply_to).limit(1))
    d = MailDraft(
        id=uuid.uuid4(), user_id=user.id, account_id=account.id, reply_to=answered, thread_key=m.thread_key if answered else "",
        to_line=line(m.to_addrs), cc_line=line(m.cc_addrs), subject=m.subject, html=m.body_html or compose._escaped(m.body_text), text=m.body_text,  # noqa: SLF001
        device="another mail app", server_id=m.message_id,
    )
    db.add(d)
    await db.flush()
    for a in m.attachments or []:
        found = parse.attachment_bytes(raw, a["part"]) if raw else None
        if found:
            db.add(MailDraftFile(id=uuid.uuid4(), draft_id=d.id, name=found[0][:300], mime=found[1][:200], size=len(found[2]), data=found[2]))
    # Here it's ours now. In the mailbox it stays until our copy is in.
    await db.delete(m)
    return d


async def account_changed(db: AsyncSession, d: MailDraft, account_id: uuid.UUID) -> None:
    """Written from another of your mailboxes now: its copy moves with it."""
    if d.account_id != account_id:
        await forget_copy(db, d)

