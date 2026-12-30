"""Files between a bridge and us.

What a bridge hands over waits in ``rooms/arriving/<id>`` until the message or
the picture it belongs to is there; then it is moved, not copied. What we hand
over is read from where Rooms keeps it. A bridge only ever gets files of its
own chats."""
from __future__ import annotations

import asyncio
import hashlib
import io
import shutil
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.files.storage import absolute_path
from app.rooms import service
from app.rooms import voice as voices
from app.rooms.models import RoomAttachment

from .models import BridgeChat, BridgeMedia
from .out import PICTURES
from .setup import DOMAIN

ARRIVING = "rooms/arriving"
#: The biggest file that comes in (Messenger's own limit is 100 MB).
MOST = 200 * 1024 * 1024
FACE = 256


class TooBig(Exception):
    pass


def _path(media_id: uuid.UUID) -> Path:
    return absolute_path(f"{ARRIVING}/{media_id}")


def mxc(media_id: uuid.UUID) -> str:
    return f"mxc://{DOMAIN}/{media_id.hex}"


def _id(url: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(hex=url.removeprefix(f"mxc://{DOMAIN}/"))
    except ValueError:
        return None


async def receive(db: AsyncSession, app: str, body: AsyncIterator[bytes], filename: str, mime: str) -> BridgeMedia:
    row = BridgeMedia(id=uuid.uuid4(), app=app, filename=service._clean_name(filename) if filename else "", mime=(mime or "").split(";")[0].strip().lower()[:127])
    path = _path(row.id)
    path.parent.mkdir(parents=True, exist_ok=True)
    size, sha = 0, hashlib.sha256()
    try:
        with path.open("wb") as f:
            async for chunk in body:
                size += len(chunk)
                if size > MOST:
                    raise TooBig
                sha.update(chunk)
                f.write(chunk)
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    row.size, row.sha = size, sha.hexdigest()
    db.add(row)
    await db.commit()
    return row


async def find(db: AsyncSession, app: str, url: str) -> BridgeMedia | None:
    mid = _id(url or "")
    row = await db.get(BridgeMedia, mid) if mid else None
    return row if row is not None and row.app == app and _path(row.id).is_file() else None


async def attach(db: AsyncSession, row: BridgeMedia, room_id: uuid.UUID, *, filename: str, mime: str) -> RoomAttachment:
    """The waiting file as a file of a chat."""
    name = service._clean_name(filename or row.filename or "file")
    att = RoomAttachment(id=uuid.uuid4(), room_id=room_id, uploader_id=None, filename=name, mime=service.declared_mime(mime or row.mime, name), size=row.size, has_thumb=False, animated=False)
    path = absolute_path(service.att_path(att))

    def put() -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(_path(row.id), path)
        if service.maybe_picture(att.mime):
            service._thumbnail(att, path)

    await asyncio.to_thread(put)
    db.add(att)
    await db.delete(row)
    await db.flush()
    return att


async def outgoing(db: AsyncSession, app: str, name: str) -> tuple[Path, str, bytes | None] | None:
    """What ``outbound`` named: ``a`` a file as it is, ``v`` a voice message's
    copy, ``j`` a picture as a JPEG. Only out of this app's own chats, and only
    what was really sent."""
    if name[:1] not in ("a", "v", "j"):
        return None
    try:
        att = await db.get(RoomAttachment, uuid.UUID(hex=name[1:]))
    except ValueError:
        return None
    if att is None or att.message_id is None or att.removed_at is not None or await db.scalar(select(BridgeChat.app).where(BridgeChat.room_id == att.room_id)) != app:
        return None
    path = absolute_path(voices.play_path(att) if name[0] == "v" else service.att_path(att))
    if not path.is_file():
        return None
    if name[0] == "j":
        return path, "image/jpeg", await asyncio.to_thread(_jpeg, path)
    return path, "audio/mp4" if name[0] == "v" else att.mime, None


def _jpeg(path: Path) -> bytes:
    from PIL import Image, ImageOps

    try:
        import pillow_heif  # type: ignore[import-not-found]

        pillow_heif.register_heif_opener()
    except ImportError:
        pass
    out = io.BytesIO()
    with Image.open(path) as img:
        ImageOps.exif_transpose(img).convert("RGB").save(out, format="JPEG", quality=90)
    return out.getvalue()


async def face(db: AsyncSession, row: BridgeMedia | None, old: str | None) -> str | None:
    """A person's or a group's picture: small and square. ``old`` goes."""
    name = None
    if row is not None:
        name = f"{uuid.uuid4().hex}.webp"

        def make() -> bool:
            from PIL import Image, ImageOps

            try:
                with Image.open(_path(row.id)) as img:
                    if img.width * img.height > service.THUMB_MAX_PIXELS:
                        return False
                    small = ImageOps.fit(ImageOps.exif_transpose(img).convert("RGB"), (FACE, FACE))
                to = absolute_path(f"{PICTURES}/{name}")
                to.parent.mkdir(parents=True, exist_ok=True)
                small.save(to, format="WEBP", quality=85)
                return True
            except Exception:  # noqa: BLE001 - not a picture: their letter shows
                return False

        if not await asyncio.to_thread(make):
            name = None
        _path(row.id).unlink(missing_ok=True)
        await db.delete(row)
    drop_face(old)
    return name


def drop_face(name: str | None) -> None:
    if name and "/" not in name and ".." not in name:
        absolute_path(f"{PICTURES}/{name}").unlink(missing_ok=True)


async def drop(db: AsyncSession, app: str, url: str) -> None:
    """A waiting file of something that isn't taken in."""
    if (row := await find(db, app, url)) is not None:
        _path(row.id).unlink(missing_ok=True)
        await db.delete(row)


async def sweep(db: AsyncSession) -> int:
    """Files whose message never came."""
    old = datetime.now(UTC) - timedelta(days=1)
    rows = list((await db.execute(select(BridgeMedia).where(BridgeMedia.created_at < old).limit(500))).scalars())
    for r in rows:
        _path(r.id).unlink(missing_ok=True)
        await db.delete(r)
    if rows:
        await db.commit()
    return len(rows)
