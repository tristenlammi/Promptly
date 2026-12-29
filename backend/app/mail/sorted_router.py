"""More of ``/api/mail``: putting a sender right, "Stop these", Later for several at
once, what matters in an email, and your drafts."""
from __future__ import annotations

import asyncio
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, Response, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import undefer

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db

from . import apps, drafts, facts, imap, lists, sorting, stop
from .models import MailAccount, MailDraft, MailDraftFile, MailFolder, MailMessage, MailOutbox, MailSnooze
from .router import MAX_ATTACHMENTS_BYTES, UIDS_PER_OP, ManyThreads, _act_on, _attachment_bytes, _by_account, _mine, _my_account_ids, _server_for, _where_it_could_be

router = APIRouter()


async def _emails(db: AsyncSession, user: User, account_id: uuid.UUID, key: str) -> list[MailMessage]:
    await _mine(db, user, account_id)
    found = list((await db.execute(select(MailMessage).where(MailMessage.account_id == account_id, MailMessage.thread_key == key).order_by(MailMessage.sent_at))).scalars())
    if not found:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Conversation not found.")
    return found


# ---- a sender


class SenderKind(BaseModel):
    addr: str = Field(min_length=3, max_length=320)
    kind: Literal["person", "news", "receipt", "other"]
    # Taking it back: what's here goes to ``kind``, and nothing is remembered.
    forget: bool = False


@router.put("/senders")
async def put_sender_right(body: SenderKind, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, int]:
    """ "This is a person", "This is a newsletter": for this sender, from now on."""
    changed = await sorting.put_right(db, user, body.addr, body.kind)
    if body.forget:
        from .models import MailSender

        row = await db.get(MailSender, (user.id, body.addr.lower()), populate_existing=True)
        if row is not None:
            row.kind = None
    await db.commit()
    return {"changed": changed}


async def _raw(db: AsyncSession, user: User, m: MailMessage) -> bytes | None:
    account = await _mine(db, user, m.account_id)
    places, server = await _where_it_could_be(db, m), _server_for(account, user)

    def fetch() -> bytes | None:
        client = imap.connect(server)
        try:
            return imap.read_message(client, places, m.uid, m.message_id)
        finally:
            client.logout()

    try:
        return await asyncio.to_thread(fetch)
    except Exception:  # noqa: BLE001 — a mailbox that can't be reached now
        return None


@router.post("/threads/{account_id}/{key}/stop")
async def stop_these(account_id: uuid.UUID, key: str, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    messages = await _emails(db, user, account_id, key)
    in_spam = set((await db.execute(select(MailFolder.id).where(MailFolder.account_id == account_id, MailFolder.role == "spam"))).scalars())
    if any(m.folder_id in in_spam for m in messages):
        raise HTTPException(status.HTTP_409_CONFLICT, detail="That's in Spam. Answering spam only brings more of it, so Promptly leaves it alone.")
    m = await stop.sender_of(db, user, messages)
    if m is None:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="This isn't from a list, so there's nothing to leave. You can mark it as spam.")
    out = await stop.ask_to_stop(m, lambda x: _raw(db, user, x))
    await stop.remember(db, user, m.from_addr, True)
    out["put_away"] = await stop.put_away(db, user, m.from_addr)
    out["from"] = lists.person(m.from_name, m.from_addr)
    await db.commit()
    return out


class SenderBody(BaseModel):
    addr: str = Field(min_length=3, max_length=320)


@router.post("/senders/keep", status_code=status.HTTP_204_NO_CONTENT)
async def keep_these(body: SenderBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    """Undoes "Stop these" here: what still comes shows again."""
    await stop.remember(db, user, body.addr, False)
    await db.commit()


# ---- a whole folded line


class PutAway(BaseModel):
    kind: Literal["news", "receipt"]
    account: uuid.UUID | None = None
    # When you pressed it: what came in since stays.
    until: datetime


@router.post("/folded/put-away")
async def put_away(body: PutAway, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, int]:
    done = 0
    for account_id in [a for a in await _my_account_ids(db, user) if body.account in (None, a)]:
        folders = await lists.inbox_folders(db, [account_id])
        keys = [r[0] for r in await db.execute(text(
            f"SELECT thread_key FROM mail_messages WHERE folder_id = ANY(:folders) AND kind = :kind AND {lists.NOT_PUT_ELSEWHERE} GROUP BY account_id, thread_key HAVING max(sent_at) <= :until"
        ), {"folders": folders, "kind": body.kind, "until": body.until})]
        for start in range(0, len(keys), UIDS_PER_OP):
            await _act_on(db, account_id, keys[start:start + UIDS_PER_OP], "archive")
            # Each batch by itself: the mailbox gets through them one at a time as well.
            await db.commit()
        done += len(keys)
    return {"put_away": done}


# ---- Later, for several at once


class ManyLater(ManyThreads):
    until: datetime | None = None


@router.put("/later", status_code=status.HTTP_204_NO_CONTENT)
async def later(body: ManyLater, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    """Out of the way until then. With no time: back where it was."""
    grouped = _by_account(body)
    for account_id in grouped:
        await _mine(db, user, account_id)
    until = body.until if body.until is None or body.until.tzinfo else body.until.replace(tzinfo=timezone.utc)
    if until is not None and until <= datetime.now(timezone.utc):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Pick a time in the future.")
    for account_id, keys in grouped.items():
        await db.execute(delete(MailSnooze).where(MailSnooze.account_id == account_id, MailSnooze.thread_key.in_(keys)))
        if until is not None:
            real = (await db.execute(select(MailMessage.thread_key).where(MailMessage.account_id == account_id, MailMessage.thread_key.in_(keys)).distinct())).scalars()
            db.add_all(MailSnooze(account_id=account_id, thread_key=k, until=until) for k in real)
    await db.commit()


# ---- what matters in an email


class FactBody(BaseModel):
    key: str = Field(min_length=5, max_length=200)


@router.post("/threads/{account_id}/{key}/facts")
async def take_fact(account_id: uuid.UUID, key: str, body: FactBody, request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    messages = await _emails(db, user, account_id, key)

    async def save(message_id: uuid.UUID, part: int) -> Any:
        name, kind, data = await _attachment_bytes(db, user, message_id, part)
        return await apps.save_to_files(db, request, user, name, kind, data)

    return await facts.take(db, user, account_id, key, messages, body.key, save)


@router.delete("/facts/{fact_id}", status_code=status.HTTP_204_NO_CONTENT)
async def take_fact_back(fact_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    await facts.take_back(db, user, fact_id)


# ---- drafts


class DraftSave(BaseModel):
    # The version this device started from. 0: it's new.
    base: int = Field(default=0, ge=0)
    device: str = Field(default="", max_length=40)
    account_id: uuid.UUID
    reply_to: uuid.UUID | None = None
    forward_of: uuid.UUID | None = None
    thread_key: str = Field(default="", max_length=40)
    to: str = Field(default="", max_length=20_000)
    cc: str = Field(default="", max_length=20_000)
    bcc: str = Field(default="", max_length=20_000)
    subject: str = Field(default="", max_length=2000)
    html: str = Field(default="", max_length=4_000_000)
    text: str = Field(default="", max_length=2_000_000)
    from_alias: str = Field(default="", max_length=320)
    from_files: list[uuid.UUID] = Field(default_factory=list, max_length=50)


def _gone() -> HTTPException:
    return HTTPException(status.HTTP_404_NOT_FOUND, detail="This draft was sent or thrown away on another device.")


async def _conflict(db: AsyncSession, user: User, d: MailDraft) -> HTTPException:
    return HTTPException(status.HTTP_409_CONFLICT, detail={"message": "This was changed on another device.", "draft": await drafts.out(db, user, d)})


@router.get("/drafts")
async def list_drafts(account: uuid.UUID | None = None, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """Yours from here, on any device; the ones with a time to go; and what you started
    in another mail app."""
    ids = [a for a in await _my_account_ids(db, user) if account in (None, a)]
    found = (await db.execute(
        select(MailDraft, MailOutbox.status, MailOutbox.send_at, MailOutbox.error, MailOutbox.later)
        .outerjoin(MailOutbox, MailOutbox.id == MailDraft.outbox_id)
        .where(MailDraft.account_id.in_(ids), MailDraft.gone_at.is_(None), MailDraft.outbox_id.is_(None) | (MailOutbox.status == "failed") | MailOutbox.later)
        .order_by(MailDraft.updated_at.desc()).limit(drafts.MAX_DRAFTS)
    )).all()
    files = await drafts.files_of(db, [r[0].id for r in found])
    who = await drafts.names(db, user, [r[0].to_line for r in found])
    out = [{
        "id": str(d.id), "message_id": None, "account_id": str(d.account_id), "thread_key": d.thread_key, "to": ", ".join(who.get(a.lower(), a) for a in re.split(r"[,;\s]+", d.to_line) if a), "subject": d.subject, "snippet": " ".join(d.text.split())[:200],
        "at": d.updated_at.isoformat(), "device": d.device, "files": len(files.get(d.id, [])) + len(d.file_ids), "reply": bool(d.thread_key and not d.forward_of), "version": d.version,
        "going": {"id": str(d.outbox_id), "status": state, "at": send_at.isoformat(), "error": error} if d.outbox_id else None,
    } for d, state, send_at, error, _later in found]
    theirs = (await db.execute(
        select(MailMessage).join(MailFolder, MailFolder.id == MailMessage.folder_id).where(MailMessage.account_id.in_(ids), MailFolder.role == "drafts").order_by(MailMessage.sent_at.desc()).limit(100)
    )).scalars()
    out += [{
        "id": None, "message_id": str(m.id), "account_id": str(m.account_id), "thread_key": m.thread_key, "to": ", ".join(p.get("name") or p.get("addr") or "" for p in m.to_addrs), "subject": m.subject, "snippet": m.snippet,
        "at": m.sent_at.isoformat(), "device": "another mail app", "files": len(m.attachments or []), "reply": bool(m.in_reply_to), "version": 0, "going": None,
    } for m in theirs]
    return {"drafts": sorted(out, key=lambda d: d["at"], reverse=True)}


@router.get("/drafts/{draft_id}")
async def one_draft(draft_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    d = await drafts.mine(db, user, draft_id)
    if d is None or d.gone_at is not None or d.outbox_id is not None:
        raise _gone()
    return await drafts.out(db, user, d)


@router.put("/drafts/{draft_id}")
async def save_draft(draft_id: uuid.UUID, body: DraftSave, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    await _mine(db, user, body.account_id)
    for message_id in (body.reply_to, body.forward_of):
        if message_id is not None:
            m = await db.get(MailMessage, message_id)
            if m is None or m.account_id not in await _my_account_ids(db, user):
                raise HTTPException(status.HTTP_404_NOT_FOUND, detail="The email this answers isn't there any more.")
    before = await drafts.mine(db, user, draft_id, lock=True)
    if before is not None:
        await drafts.account_changed(db, before, body.account_id)
    try:
        d = await drafts.save(db, user, draft_id, body.base, {
            "account_id": body.account_id, "reply_to": body.reply_to, "forward_of": body.forward_of, "thread_key": body.thread_key, "to_line": body.to, "cc_line": body.cc, "bcc_line": body.bcc,
            "subject": body.subject, "html": body.html, "text": body.text, "from_alias": body.from_alias, "file_ids": [str(f) for f in body.from_files], "device": body.device,
        })
    except drafts.Conflict as e:
        await db.rollback()
        await db.refresh(user)
        fresh = await drafts.mine(db, user, e.draft_id)
        raise (await _conflict(db, user, fresh) if fresh else _gone()) from None
    except LookupError:
        await db.rollback()
        raise _gone() from None
    except OverflowError:
        await db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, detail="You have a great many drafts. Throw some away first.") from None
    await db.commit()
    return {"id": str(d.id), "version": d.version, "updated_at": d.updated_at.isoformat()}


async def _open_draft(db: AsyncSession, user: User, draft_id: uuid.UUID) -> MailDraft:
    d = await drafts.mine(db, user, draft_id, lock=True)
    if d is None or d.gone_at is not None or d.outbox_id is not None:
        raise _gone()
    return d


@router.post("/drafts/{draft_id}/files", status_code=status.HTTP_201_CREATED)
async def add_draft_file(draft_id: uuid.UUID, upload: UploadFile = File(...), base: int = Form(...), db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    d = await _open_draft(db, user, draft_id)
    data = await upload.read(MAX_ATTACHMENTS_BYTES + 1)
    held = await db.scalar(select(func.coalesce(func.sum(MailDraftFile.size), 0)).where(MailDraftFile.draft_id == d.id))
    if held + len(data) > MAX_ATTACHMENTS_BYTES:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Attachments can be up to 25 MB in all. Most mail servers refuse more.")
    f = MailDraftFile(id=uuid.uuid4(), draft_id=d.id, name=(upload.filename or "file")[:300], mime=(upload.content_type or "application/octet-stream")[:200], size=len(data), data=data)
    db.add(f)
    # A file only ever adds, so it's kept whatever the other device did. But this device
    # only moves on to the new version if it had the one before.
    same = base == d.version
    drafts.touch(d)
    await db.commit()
    return {"file": drafts.file_out(f), "version": d.version if same else base}


@router.delete("/drafts/{draft_id}/files/{file_id}")
async def drop_draft_file(draft_id: uuid.UUID, file_id: uuid.UUID, base: int, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    d = await _open_draft(db, user, draft_id)
    await db.execute(delete(MailDraftFile).where(MailDraftFile.id == file_id, MailDraftFile.draft_id == d.id))
    same = base == d.version
    drafts.touch(d)
    await db.commit()
    return {"version": d.version if same else base}


@router.get("/drafts/{draft_id}/files/{file_id}")
async def draft_file(draft_id: uuid.UUID, file_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> Response:
    if await drafts.mine(db, user, draft_id) is None:
        raise _gone()
    f = await db.scalar(select(MailDraftFile).where(MailDraftFile.id == file_id, MailDraftFile.draft_id == draft_id).options(undefer(MailDraftFile.data)))
    if f is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="That file isn't there any more.")
    safe_name = "".join(c for c in f.name if c.isalnum() or c in " ._-")[:200] or "attachment"
    return Response(content=f.data, media_type="application/octet-stream", headers={"Content-Disposition": f'attachment; filename="{safe_name}"', "X-Content-Type-Options": "nosniff"})


@router.delete("/drafts/{draft_id}", status_code=status.HTTP_204_NO_CONTENT)
async def throw_away(draft_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    d = await drafts.mine(db, user, draft_id, lock=True)
    if d is None or d.outbox_id is not None:
        raise _gone()
    if d.gone_at is None:
        await drafts.throw_away(db, d)
    await db.commit()


@router.post("/drafts/{draft_id}/restore")
async def restore_draft(draft_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    d = await drafts.mine(db, user, draft_id, lock=True)
    if d is None or d.outbox_id is not None:
        raise _gone()
    d.gone_at = None
    drafts.touch(d)
    await db.commit()
    return await drafts.out(db, user, d)


@router.post("/messages/{message_id}/draft")
async def carry_on(message_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """Carry on here with a draft from another mail app."""
    m = await db.get(MailMessage, message_id)
    account = await db.get(MailAccount, m.account_id) if m else None
    folder = await db.get(MailFolder, m.folder_id) if m else None
    if m is None or account is None or account.user_id != user.id or folder.role != "drafts":
        raise _gone()
    raw = await _raw(db, user, m) if m.attachments else None
    if m.attachments and raw is None:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail="Your mailbox can't be reached to get the files in this draft. Try again in a moment.")
    d = await drafts.from_message(db, user, account, m, raw)
    await db.commit()
    return await drafts.out(db, user, d)
