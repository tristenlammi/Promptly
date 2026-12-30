"""What a chat holds besides words: its photos and videos, its files, what's
kept for everyone, and finding any of it again. And taking one with you: a copy
in your own Photos, or on to another chat.

Everything here is asked for one person and goes through ``core.readable``: only
chats they're in, only what was said while they were. A copy is a real copy,
theirs from then on (it counts towards their storage), and leaving the chat or
deleting the message doesn't touch it."""
from __future__ import annotations

import asyncio
import shutil
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import and_, cast, or_, select
from sqlalchemy import String as SqlString
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db
from app.files.storage import absolute_path

from . import bridges, core, names, polls, service, uploads
from . import voice as voices
from .models import Room, RoomAttachment, RoomMember, RoomMessage

router = APIRouter()

MAX_FORWARD = 10


def _seen(user: User, room_ids: list[uuid.UUID]):  # noqa: ANN202
    return and_(RoomMessage.room_id.in_(room_ids), RoomMessage.deleted_at.is_(None), core.readable(user.id))


def _media():  # noqa: ANN202
    return or_(RoomAttachment.mime.like("image/%"), RoomAttachment.mime.like("video/%"))


def _item(a: RoomAttachment, m: RoomMessage) -> dict:
    return {
        **core.attachment_out(a),
        "message_id": str(m.id),
        "room_id": str(m.room_id),
        "seq": m.seq,
        "author_id": core.author_of(m),
        "body": (m.body or "")[:300],
        "created_at": m.created_at.isoformat() if m.created_at else None,
    }


@router.get("/rooms/{room_id}/media")
async def media_of(
    room_id: uuid.UUID,
    kind: str = Query(default="photos", pattern="^(photos|files)$"),
    before: str | None = Query(default=None, max_length=80),
    limit: int = Query(default=60, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    """A chat's photos and videos (or its other files), newest first, those of
    its topics among them. ``before``: the ``next`` of the last answer."""
    room, _sm = await core.load_room(db, room_id, user, outside=True)
    rooms = await core.group_room_ids(db, room)
    q = (
        select(RoomAttachment, RoomMessage)
        .join(RoomMessage, RoomMessage.id == RoomAttachment.message_id)
        .where(
            _seen(user, rooms), RoomAttachment.removed_at.is_(None),
            _media() if kind == "photos" else and_(~_media(), ~RoomMessage.meta.has_key("voice")),  # noqa: W601
        )
        .order_by(RoomAttachment.created_at.desc(), RoomAttachment.id.desc())
        .limit(limit + 1)
    )
    if before:
        try:
            at = await db.get(RoomAttachment, uuid.UUID(before))
        except ValueError:
            at = None
        if at is None or at.room_id not in rooms:
            raise core.not_found("File")
        q = q.where(or_(RoomAttachment.created_at < at.created_at, and_(RoomAttachment.created_at == at.created_at, RoomAttachment.id < at.id)))
    rows = (await db.execute(q)).all()
    more = len(rows) > limit
    rows = rows[:limit]
    return {"items": [_item(a, m) for a, m in rows], "next": str(rows[-1][0].id) if more and rows else None}


# ================================================================== what's coming up

NEXT_DAYS = 14


@router.get("/next")
async def coming_up(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """The one line under each chat kept at the top: its next plan, and a poll
    you haven't answered yet. By chat; a chat with neither isn't there."""
    from app.calendars.router import room_upcoming

    mine = await core.visible_room_ids(db, user.id)
    pinned = (await db.execute(select(RoomMember.room_id).where(RoomMember.user_id == user.id, RoomMember.pinned_at.is_not(None), RoomMember.room_id.in_(mine)))).scalars().all()
    since = datetime.now(timezone.utc) - timedelta(days=NEXT_DAYS)
    out: dict[str, dict] = {}
    for room in (await db.execute(select(Room).where(Room.id.in_(pinned)))).scalars().all():
        d: dict = {}
        for ev in (await room_upcoming(room.id, db, user))["events"]:
            if ev["start"][:10] <= (datetime.now(timezone.utc) + timedelta(days=NEXT_DAYS)).date().isoformat() and ev.get("my_status") != "declined":
                d["plan"] = {k: ev.get(k) for k in ("id", "event_id", "title", "start", "end", "all_day", "my_status")}
                break
        q = (
            select(RoomMessage)
            .where(_seen(user, await core.group_room_ids(db, room)), RoomMessage.meta.has_key("poll"), RoomMessage.created_at > since)  # noqa: W601
            .order_by(RoomMessage.created_at.desc())
            .limit(5)
        )
        for m in (await db.execute(q)).scalars():
            poll = polls.of(m)
            if poll and not poll.get("planned") and not polls.closed(poll) and not (await polls.state(db, m, user.id)).get("mine"):
                d["poll"] = {"message_id": str(m.id), "room_id": str(m.room_id), "seq": m.seq, "question": poll["question"]}
                break
        if d:
            out[str(room.id)] = d
    return out


# ================================================================== search


def _like(word: str) -> str:
    return "%" + word.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


@router.get("/find")
async def find(q: str = Query(..., min_length=1, max_length=200), room_id: uuid.UUID | None = None, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """One search over your own chats: what was said, polls (their answers too)
    and plans, photos (by who sent them, by the names you know them by) and
    files by name. Plain matching of words; nothing is indexed and nothing
    leaves the database. (People and chats the page finds in the list it has.)"""
    if room_id is not None:
        room, _sm = await core.load_room(db, room_id, user, outside=True)
        rooms = await core.group_room_ids(db, room)
    else:
        rooms = await core.visible_room_ids(db, user.id, outside=True)
    words = [w for w in q.split() if w][:8]
    if not rooms or not words:
        return {"messages": [], "photos": [], "files": []}
    said = _seen(user, rooms)
    in_words = and_(
        *[
            or_(RoomMessage.body.ilike(_like(w), escape="\\"), and_(RoomMessage.meta.has_key("poll"), cast(RoomMessage.meta["poll"]["options"], SqlString).ilike(_like(w), escape="\\")))  # noqa: W601
            for w in words
        ]
    )
    # The line in place of something another app sent that can't be shown:
    # those words are ours, nobody said them.
    unsaid = and_(RoomMessage.meta.has_key("lost"), RoomMessage.body.startswith("Sent something Promptly can't show"))  # noqa: W601
    found = (await db.execute(select(RoomMessage).where(said, in_words, RoomMessage.kind != "system", ~unsaid).order_by(RoomMessage.created_at.desc()).limit(40))).scalars().all()
    named = select(RoomAttachment, RoomMessage).join(RoomMessage, RoomMessage.id == RoomAttachment.message_id).where(said, RoomAttachment.removed_at.is_(None)).order_by(RoomAttachment.created_at.desc())
    files = (
        await db.execute(named.where(~_media(), ~RoomMessage.meta.has_key("voice"), *[RoomAttachment.filename.ilike(_like(w), escape="\\") for w in words]).limit(12))  # noqa: W601
    ).all()
    # "Dad", or "photos from Dad": whoever you call that.
    people: set[uuid.UUID] = set()
    asked = {w.lower() for w in words} - {"photo", "photos", "picture", "pictures", "video", "videos", "from", "of", "by"}
    if asked:
        ids: set[uuid.UUID] = set()
        for r in (await db.execute(select(Room).where(Room.id.in_(rooms), Room.kind != core.OUTSIDE))).scalars():
            ids |= set(await core.member_ids(db, r))
        who = await names.of(db, user, ids)
        people = {uid for uid, n in who.items() if all(any(part.startswith(w) for part in f"{n.full} {n.short}".lower().split()) for w in asked)}
    elsewhere = await bridges.people_called(db, rooms, asked) if asked else set()
    by = or_(RoomMessage.author_id.in_(people), RoomMessage.outside_id.in_(elsewhere))
    photos = (await db.execute(named.where(_media(), by).limit(12))).all() if people or elsewhere else []
    return {
        "messages": [{"message": m, "room_id": m["room_id"]} for m in await core.messages_out(db, list(found), user.id)],
        "photos": [_item(a, m) for a, m in photos],
        "files": [_item(a, m) for a, m in files],
    }


# ================================================================== taking one with you


async def _file(db: AsyncSession, att_id: uuid.UUID, user: User) -> tuple[RoomAttachment, RoomMessage]:
    att = await db.get(RoomAttachment, att_id)
    if att is None or att.message_id is None or att.removed_at is not None:
        raise core.not_found("File")
    msg, _room, _sm = await core.load_message(db, att.message_id, user, outside=True)
    if msg.deleted_at is not None or not absolute_path(service.att_path(att)).exists():
        raise core.not_found("File")
    return att, msg


@router.post("/attachments/{att_id}/save", status_code=201)
async def save_to_photos(att_id: uuid.UUID, request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """Your own copy in your Photos, through the one upload path (its checks,
    your storage, filed by when it was taken). Saved before: that one."""
    from app.files import blobstore
    from app.files.router import ingest_staged

    att, msg = await _file(db, att_id, user)
    if not att.mime.startswith(("image/", "video/")):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Only photos and videos go in Photos")
    with absolute_path(service.att_path(att)).open("rb") as src:
        staged = await blobstore.stage_upload(src, size_limit=uploads.MAX_BYTES)
    try:
        saved = await ingest_staged(
            db, request=request, user=user, staged=staged, filename=att.filename, declared_mime=att.mime, scope="mine", folder_id=None,
            route="camera", on_conflict="keep_both", workspace_id=None, last_modified=int(msg.created_at.timestamp() * 1000) if msg.created_at else None,
        )
    finally:
        blobstore.blobstore.discard(staged)
    return {"file_id": str(saved.id)}


@router.post("/rooms/{room_id}/attachments/photo/{file_id}", status_code=201)
async def attach_photo(room_id: uuid.UUID, file_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """One of the photos in your own Photos, ready to send: a copy, the way it
    looks there (with your edits). The photo itself stays yours alone."""
    from sqlalchemy import text

    from app.files.models import UserFile
    from app.photos import edits
    from app.photos.library import hidden_folders, photos_folders

    room, _sm = await core.load_room(db, room_id, user, outside=True)
    tree, hidden = photos_folders(user.id), hidden_folders(user.id)
    f = await db.scalar(
        select(UserFile).where(
            UserFile.id == file_id, UserFile.user_id == user.id, UserFile.trashed_at.is_(None),
            UserFile.folder_id.in_(select(tree.c.id)), UserFile.folder_id.not_in(select(hidden.c.id)),
        )
    )
    src = absolute_path(f.storage_path) if f is not None else None
    if src is None or not (f.mime_type or "").startswith(("image/", "video/")) or not src.exists():
        raise core.not_found("Photo")
    if f.size_bytes > uploads.MAX_BYTES:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail=uploads.too_big_detail())
    await uploads.ensure_not_waiting(db, user)
    await uploads.ensure_storage(db, user, f.size_bytes, lock=True)
    att = RoomAttachment(id=uuid.uuid4(), room_id=room.id, uploader_id=user.id, filename=service._clean_name(f.filename), mime=f.mime_type, size=f.size_bytes)
    ops = (await db.execute(text("SELECT ops FROM photo_edits WHERE file_id = :f"), {"f": f.id})).scalar() if att.mime.startswith("image/") else None
    dst = absolute_path(service.att_path(att))

    def put() -> None:
        dst.parent.mkdir(parents=True, exist_ok=True)
        if ops:
            dst.write_bytes(edits.export_jpeg(src, "image", ops))
            att.size, att.mime, att.filename = dst.stat().st_size, "image/jpeg", f"{att.filename.rsplit('.', 1)[0]}.jpg"
        else:
            shutil.copyfile(src, dst)
        if service.maybe_picture(att.mime):
            service._thumbnail(att, dst)

    try:
        await asyncio.to_thread(put)
        db.add(att)
        await db.commit()
    except BaseException:
        service.remove_attachment_files(att)
        raise
    return core.attachment_out(att)


class ForwardIn(BaseModel):
    room_ids: list[uuid.UUID] = Field(min_length=1, max_length=MAX_FORWARD)


@router.post("/messages/{message_id}/forward", status_code=201)
async def forward(message_id: uuid.UUID, body: ForwardIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """Send a message on to chats of yours, as your own: its words, and copies
    of its files. Not who said it, nor what it answered. A voice message, a
    place and a GIF go as they are; a poll as a new one; something shared from
    another app keeps its own rules about who may open it."""
    from .router import _sent

    msg, _room, _sm = await core.load_message(db, message_id, user, outside=True)
    if msg.deleted_at is not None or msg.kind == "system" or (msg.meta or {}).get("live"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="That can't be sent on")
    targets = list(dict.fromkeys(body.room_ids))
    for rid in targets:
        await core.load_room(db, rid, user, outside=True)  # all or none: a 404 sends nothing
    files = list((await db.execute(select(RoomAttachment).where(RoomAttachment.message_id == msg.id, RoomAttachment.removed_at.is_(None)).order_by(RoomAttachment.created_at))).scalars())
    meta, words, voice = dict(msg.meta or {}), msg.body, voices.of(msg)
    keep = {k: meta[k] for k in ("place", "gif", "share") if meta.get(k)}
    poll = polls.of(msg)
    if meta.get("event_id"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Share a plan from the Calendar")
    if poll is None and not words and not files:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="There's nothing left of it to send")
    # Mentions were for the other chat: here they'd call people.
    # And sending somebody's words on never asks Promptly.
    words = core.unmentioned(words)
    for rid in targets:
        await bridges.can_forward(db, rid, meta, words, files, voice=voice is not None)
    sent = []
    for rid in targets:
        room, _ = await core.load_room(db, rid, user, lock=True, outside=True)
        copies: list[RoomAttachment] = []
        try:
            for a in files:
                await uploads.ensure_storage(db, user, a.size, lock=True)
                c = RoomAttachment(id=uuid.uuid4(), room_id=room.id, uploader_id=user.id, filename=a.filename, mime=a.mime, size=a.size, width=a.width, height=a.height, has_thumb=a.has_thumb, animated=a.animated)
                copies.append(c)
                await asyncio.to_thread(_copy, a, c)
                db.add(c)
            await db.flush()
            new = await service.post_message(
                db, room, user, words,
                attachment_ids=[c.id for c in copies] if not voice else None,
                poll=polls.make(poll["question"], [str(o["text"]) for o in poll["options"]], multiple=bool(poll.get("multiple")), anonymous=bool(poll.get("anonymous")), closes_at=None) if poll else None,
                voice={**voice, "att": str(copies[0].id)} if voice and copies else None,
            )
            new.meta = {**(new.meta or {}), **{k: v for k, v in keep.items() if room.kind != core.OUTSIDE}, "forwarded": True}
            sent.append(await _sent(db, room, user, new))
        except BaseException:
            for c in copies:
                service.remove_attachment_files(c)
            raise
    return {"messages": sent}


def _copy(a: RoomAttachment, b: RoomAttachment) -> None:
    dst = absolute_path(service.att_path(b))
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(absolute_path(service.att_path(a)), dst)
    thumb = absolute_path(service.att_path(a, thumb=True))
    if a.has_thumb and thumb.exists():
        shutil.copyfile(thumb, absolute_path(service.att_path(b, thumb=True)))

