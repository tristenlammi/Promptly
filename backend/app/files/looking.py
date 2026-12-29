"""A file or a folder open beside the Ask panel. What a file says, and its
name, may come from outside, so it's named by what it is: ``read_file`` opens
it and marks the turn, as in any chat."""
from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.looking import Look, as_uuid, thing

_CALLED = {
    "document": "a document", "sheet": "a spreadsheet", "whiteboard": "a whiteboard", "pdf": "a PDF", "office": "an Office file",
    "image": "a picture", "audio": "a recording", "video": "a video", "text": "a text file",
}


@thing("file")
async def file(db: AsyncSession, user: User, id: str) -> Look | None:
    from app.files.access import can_read
    from app.files.finder import kind_label
    from app.files.models import UserFile
    from app.files.router import _load_readable_file

    fid = as_uuid(id)
    row = await db.get(UserFile, fid)
    if row is None or row.trashed_at is not None:
        return None
    if not await can_read(db, fid, user.id):
        # A workspace's file: its members may open it, but chat's file tools
        # work in the person's own Drive. Raises when they aren't one.
        await _load_readable_file(db, fid, user)
        return Look("a file in a workspace. You can't open it from here: they can attach it with the plus button")
    kind = kind_label(row.source_kind, row.mime_type, row.filename)
    called = _CALLED.get(kind, "a file")
    if kind in ("image", "video", "audio"):
        return Look(
            f"{called} (file id {fid}). You can't see it yourself from here: if they ask what's in it, they can attach it with the plus button",
            tools=("search_photos", "list_my_files") if kind != "audio" else ("list_my_files",),
        )
    return Look(f"{called} (file_id {fid}). Use read_file to read it", tools=("read_file", "list_my_files"))


@thing("folder")
async def folder(db: AsyncSession, user: User, id: str) -> Look | None:
    from app.files.finder import _can_see_folder
    from app.files.models import FileFolder

    row = await db.get(FileFolder, as_uuid(id))
    if row is None or row.trashed_at is not None or not await _can_see_folder(db, row, user.id):
        return None
    return Look(
        f"a folder in their files (id {row.id}). Use list_my_files with folder={row.id} to see what's in it",
        tools=("list_my_files", "read_file", "propose_file_changes"),
    )
