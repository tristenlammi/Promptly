"""The PDF editor's questions and its save (the engine is ``files/pdfed``).

    POST   /api/files/{id}/pdf/words     what can be clicked on one page
    POST   /api/files/{id}/pdf/preview   one page with its changed words and pictures
    POST   /api/files/{id}/pdf/read      the words in a scanned page
    POST   /api/files/{id}/pdf/build     the whole plan: save it, save a copy, or only its size
    GET    /api/files/pdf-signatures     the signatures I keep
    POST   /api/files/pdf-signatures
    DELETE /api/files/pdf-signatures/{id}

Nothing is changed until a build is saved: the editor keeps what someone did
as a plan about the PDF as it was opened, so every step can be undone. Anyone
who can open a PDF may work on it and save a copy; only editors save over it.
"""
from __future__ import annotations

import asyncio
import base64
import io
import json
import logging
import uuid
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db
from app.files.disk_guard import require_disk_room
from app.files.models import FileFolder, PdfSignature, UserFile
from app.files.pdf_router import _pdf

logger = logging.getLogger("promptly.files.pdf_edit")

router = APIRouter()

MAX_PLAN = 30 * 1024 * 1024
MAX_SIGNATURES = 8
MAX_SIGNATURE = 400 * 1024

# Reading and writing PDFs keeps a processor busy: two at a time.
_SLOTS = asyncio.Semaphore(2)


async def _work(fn: Any, *args: Any, **kw: Any) -> Any:
    from app.files.pdfed import PdfEdError

    async with _SLOTS:
        try:
            return await asyncio.to_thread(fn, *args, **kw)
        except PdfEdError as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
        except (MemoryError, RecursionError, ValueError, TypeError, KeyError, IndexError, AttributeError, OSError) as exc:
            # A PDF can be broken in more ways than there are messages for.
            logger.warning("the PDF editor failed: %s", type(exc).__name__, exc_info=True)
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="This PDF couldn't be changed that way.") from exc


async def _bytes_of(row: UserFile) -> bytes:
    from app.files.storage import absolute_path

    try:
        return await asyncio.to_thread(absolute_path(row.storage_path).read_bytes)
    except OSError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="The PDF's contents are missing.") from exc


def _check(row: UserFile, revision: str) -> None:
    from app.files.pdf_edit import revision as current

    if revision != current(row):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Someone saved this PDF after you opened it.")


class PageAsk(BaseModel):
    index: int = Field(ge=0, le=100_000)
    revision: str = Field(max_length=64)
    password: str | None = Field(default=None, max_length=200)


@router.post("/{file_id:uuid}/pdf/words")
async def pdf_words(
    file_id: uuid.UUID,
    body: PageAsk,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict[str, Any]:
    from app.files.pdfed.build import page_words

    row, _ = await _pdf(db, file_id, user)
    _check(row, body.revision)
    data = await _bytes_of(row)
    await db.close()
    return await _work(page_words, data, body.index, body.password)


async def _parts(request: Request) -> tuple[dict, dict[str, bytes], dict[str, Any]]:
    """The plan, the files that came with it by their key, and the other fields."""
    from app.files.storage import MAX_FILE_BYTES

    form = await request.form(max_files=300, max_fields=40, max_part_size=MAX_PLAN)
    files: dict[str, bytes] = {}
    fields: dict[str, Any] = {}
    room = MAX_FILE_BYTES
    for key, value in form.multi_items():
        if isinstance(value, str):
            fields[key] = value
            continue
        data = await value.read(room + 1)
        room -= len(data)
        if room < 0:
            raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="That is more than can be added at once.")
        files[key] = data
    try:
        plan = json.loads(fields.get("plan") or "{}")
        if not isinstance(plan, dict):
            raise ValueError
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="The plan couldn't be read.") from exc
    return plan, files, fields


@router.post("/{file_id:uuid}/pdf/preview")
async def pdf_preview(
    file_id: uuid.UUID,
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict[str, Any]:
    from app.files.pdfed.build import preview

    row, _ = await _pdf(db, file_id, user)
    plan, files, fields = await _parts(request)
    _check(row, str(fields.get("revision") or ""))
    data = await _bytes_of(row)
    await db.close()
    out, boxes = await _work(preview, data, plan, files, fields.get("password") or None)
    return {"pdf": base64.b64encode(out).decode(), "boxes": boxes}


def _picture(data: bytes, index: int, password: str | None) -> bytes:
    """A page as a picture for the text reader."""
    import pypdfium2 as pdfium

    doc = pdfium.PdfDocument(data, password=password)
    try:
        page = doc[index]
        w, h = page.get_size()
        im = page.render(scale=min(200 / 72, 3500 / max(w, h, 1))).to_pil().convert("RGB")
    finally:
        doc.close()
    buf = io.BytesIO()
    im.save(buf, "WEBP", quality=90)
    return buf.getvalue()


@router.post("/{file_id:uuid}/pdf/read")
async def pdf_read(
    file_id: uuid.UUID,
    body: PageAsk,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """The words in a scanned page and where they are, from the text reader on this server."""
    import httpx

    from app.photos import ml

    row, _ = await _pdf(db, file_id, user)
    _check(row, body.revision)
    data = await _bytes_of(row)
    await db.close()
    reason = await ml.text_waiting()
    if reason:
        # ``Getting … ready`` passes: the editor asks again.
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=reason)
    picture = await _work(_picture, data, body.index, body.password)
    try:
        _, texts = await ml.find_text([picture])
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="The text reader didn't answer.") from exc
    return {"lines": [{"text": ln["text"], "box": ln["box"]} for ln in (texts[0] or {}).get("lines", [])]}


class PdfBuilt(BaseModel):
    size_bytes: int
    revision: str | None = None
    version_id: uuid.UUID | None = None
    file_id: uuid.UUID | None = None
    filename: str | None = None


async def _sources(db: AsyncSession, user: User, plan: dict, files: dict[str, bytes]) -> dict[str, bytes]:
    """The other documents pages come from: sent along, or named as ``file:<id>``."""
    from app.files.pdf_edit import is_editable_pdf, pdf_access

    wanted = {str(p.get("from")) for p in plan.get("pages") or [] if isinstance(p, dict)} - {"base", "blank", "None"}
    out: dict[str, bytes] = {}
    for key in wanted:
        if key in files:
            out[key] = files[key]
            continue
        if not key.startswith("file:"):
            continue
        try:
            row = await db.get(UserFile, uuid.UUID(key[5:]))
        except ValueError:
            row = None
        if row is None or not (is_editable_pdf(row) or row.source_kind == "rendered_pdf") or await pdf_access(db, row, user) == "none":
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="One of the PDFs to add isn't there any more.")
        out[key] = await _bytes_of(row)
    return out


async def _new_file(db: AsyncSession, user: User, folder: str | None, name: str, data: bytes) -> UserFile:
    from app.files import blobstore
    from app.files.pdf_edit import _refresh_text
    from app.files.quota import get_quota
    from app.files.storage import MAX_FILE_BYTES, delete_blob, ensure_bucket, storage_path_for

    if len(data) > MAX_FILE_BYTES:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="That PDF is larger than the upload limit.")
    quota = await get_quota(db, user)
    if quota.cap_bytes is not None and quota.used_bytes + len(data) > quota.cap_bytes:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Saving this would go over the storage limit. Free some space or ask an admin.")
    where = None
    if folder:
        try:
            row = await db.get(FileFolder, uuid.UUID(folder))
        except ValueError:
            row = None
        if row is not None and row.user_id == user.id and row.trashed_at is None:
            where = row.id
    stem = "".join(c for c in name if c.isprintable() and c not in '/\\:*?"<>|').strip().removesuffix(".pdf").strip(" .")[:200] or "Document"
    had = {
        n.lower()
        for n in await db.scalars(
            select(UserFile.filename).where(UserFile.user_id == user.id, UserFile.folder_id.is_not_distinct_from(where), UserFile.trashed_at.is_(None), UserFile.filename.ilike(stem.replace("\\", "").replace("%", "").replace("_", "\\_") + "%"))
        )
    }
    filename, n = f"{stem}.pdf", 2
    while filename.lower() in had:
        filename, n = f"{stem} ({n}).pdf", n + 1
    new_id = uuid.uuid4()
    path = storage_path_for(user.id, new_id, ".pdf")
    ensure_bucket(user.id)
    staged = await blobstore.put_bytes(path, data)
    made = UserFile(id=new_id, user_id=user.id, folder_id=where, filename=filename, original_filename=filename, mime_type="application/pdf", size_bytes=len(data), storage_path=path)
    blobstore.record(made, staged)
    db.add(made)
    try:
        await _refresh_text(made)
        await db.commit()
    except Exception:
        delete_blob(path)
        raise
    await db.refresh(made)
    return made


@router.post("/{file_id:uuid}/pdf/build", response_model=PdfBuilt)
async def pdf_build(
    file_id: uuid.UUID,
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
    _room: None = Depends(require_disk_room),
) -> PdfBuilt:
    """``as`` says what to do with it: ``save`` over the PDF, a ``copy``, or only its ``size``.

    ``base`` is the PDF with form fields filled in, when they were: pdf.js writes those."""
    from app.files.pdf_edit import PdfConflict, PdfEditError, revision as current_revision, save_pdf
    from app.files.pdfed.build import build

    row, access = await _pdf(db, file_id, user)
    plan, files, fields = await _parts(request)
    what = fields.get("as")
    if what not in ("save", "copy", "size"):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Say whether to save it or a copy.")
    if what == "save" and access != "edit":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You can view this PDF but not change it.")
    revision = str(fields.get("revision") or "")
    if what != "copy":
        _check(row, revision)
    base = files.pop("base", None)
    if base is None:
        # Without it the plan is about the file as it is now, so that has to be the one it was made for.
        _check(row, revision)
        base = await _bytes_of(row)
    sources = await _sources(db, user, plan, files)
    # Reading and writing takes a while; the connection is for others meanwhile.
    who, uid = user.username, user.id
    await db.commit()
    data = await _work(build, base, plan, files, sources, author=who, password=fields.get("password") or None)
    if what == "size":
        return PdfBuilt(size_bytes=len(data))
    user = await db.get(User, uid) or user
    if what == "copy":
        made = await _new_file(db, user, fields.get("folder_id") or None, str(fields.get("name") or row.filename), data)
        return PdfBuilt(size_bytes=made.size_bytes, file_id=made.id, filename=made.filename)
    row = await db.get(UserFile, file_id, populate_existing=True)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="PDF not found")
    try:
        version = await save_pdf(db, row, user, data, base=revision, password=str(plan.get("password") or "")[:127] or None)
    except PdfConflict as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except PdfEditError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    return PdfBuilt(size_bytes=row.size_bytes, revision=current_revision(row), version_id=version.id)


# ---------------------------------------------------------------- signatures


class Signature(BaseModel):
    id: uuid.UUID
    picture: str
    kind: Literal["png"] = "png"


def _tidy(data: bytes) -> bytes:
    """A signature as a small picture: paper made see-through, cut to its ink."""
    from PIL import Image, ImageChops, ImageOps

    from app.files.pdfed import PdfEdError

    try:
        im = Image.open(io.BytesIO(data))
        im.load()
        im = ImageOps.exif_transpose(im)
    except Exception as exc:  # noqa: BLE001 — Pillow raises broadly
        raise PdfEdError("That picture couldn't be read.") from exc
    im.thumbnail((1600, 1600))
    im = im.convert("RGBA")
    if im.getchannel("A").getextrema()[0] > 250:
        # A photo or scan: what is darker than the paper is ink.
        grey = ImageOps.autocontrast(ImageOps.grayscale(im.convert("RGB")), cutoff=1)
        ink = ImageChops.invert(grey).point(lambda v: 0 if v < 90 else min(255, int((v - 90) * 2.2)))
        im.putalpha(ink)
    spot = im.getchannel("A").point(lambda v: 255 if v > 24 else 0).getbbox()
    if not spot:
        raise PdfEdError("There is nothing in that picture.")
    im = im.crop(spot)
    im.thumbnail((900, 400))
    buf = io.BytesIO()
    im.save(buf, "PNG", optimize=True)
    return buf.getvalue()


def _signature(row: PdfSignature) -> Signature:
    return Signature(id=row.id, picture="data:image/png;base64," + base64.b64encode(row.picture).decode())


@router.get("/pdf-signatures", response_model=list[Signature])
async def signatures(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> list[Signature]:
    rows = await db.scalars(select(PdfSignature).where(PdfSignature.user_id == user.id).order_by(PdfSignature.created_at.desc()))
    return [_signature(r) for r in rows]


@router.post("/pdf-signatures", response_model=Signature, status_code=status.HTTP_201_CREATED)
async def keep_signature(
    file: UploadFile,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> Signature:
    data = await file.read(15 * 1024 * 1024 + 1)
    if len(data) > 15 * 1024 * 1024:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="That picture is too large.")
    if (await db.scalar(select(func.count()).select_from(PdfSignature).where(PdfSignature.user_id == user.id)) or 0) >= MAX_SIGNATURES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="You keep as many signatures as there is room for. Delete one first.")
    picture = await _work(_tidy, data)
    if len(picture) > MAX_SIGNATURE:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="That picture is too large.")
    row = PdfSignature(id=uuid.uuid4(), user_id=user.id, picture=picture)
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return _signature(row)


@router.delete("/pdf-signatures/{signature_id:uuid}", status_code=status.HTTP_204_NO_CONTENT)
async def forget_signature(signature_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    row = await db.get(PdfSignature, signature_id)
    if row is not None and row.user_id == user.id:
        await db.delete(row)
        await db.commit()


__all__ = ["router"]
