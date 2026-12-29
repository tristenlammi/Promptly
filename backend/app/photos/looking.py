"""A photo album open beside the Ask panel."""
from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.looking import Look, as_uuid, one_line, thing


@thing("album")
async def album(db: AsyncSession, user: User, id: str) -> Look | None:
    from app.photos.albums_router import _album, _counts

    row, role = await _album(db, as_uuid(id), user)
    count = (await _counts(db, [row.id])).get(row.id, 0)
    if role != "owner":
        return Look(f"a photo album somebody shared with them (id {row.id}), {count} pictures", tools=("search_photos",))
    return Look(
        f"their photo album “{one_line(row.title)}” (id {row.id}), {count} pictures",
        tools=("search_photos", "propose_photo_action"),
    )
