"""What Rooms' pages ask about other apps, mounted at ``/api/rooms``.

Everything here is about the caller's own accounts and chats. With the admin's
switch off (or no bridge on this server) none of it exists."""
from __future__ import annotations

import json
import re
import uuid
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db
from app.files.storage import absolute_path
from app.rooms import core, receipts

from . import modes, out, outbound, people, provision
from .kinds import KINDS, Kind
from .models import BridgeChat
from .setup import on

pictures = APIRouter()


async def _is_on(db: AsyncSession = Depends(get_db)) -> None:
    if not await on(db):
        raise core.not_found("Page")


router = APIRouter(dependencies=[Depends(_is_on)])


def _kind(app: str) -> Kind:
    if app not in KINDS:
        raise core.not_found("App")
    return KINDS[app]


async def overview(db: AsyncSession, user: User) -> dict[str, Any] | None:
    """For the page's first load too. None: there's no such thing here."""
    if not await on(db):
        return None
    accs = {a.app: a for a in await modes.accounts(db, user.id)}
    prefs = await modes.prefs(db, user.id)
    await db.commit()
    return {
        "apps": [out.app_out(k, accs.get(k)) for k in KINDS],
        "rooms_mode": prefs.rooms_mode if accs else "show",
        "grouped": prefs.grouped,
        "joins": await people.joins(db, user.id) if accs else {},
    }


@router.get("/apps")
async def apps(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    return await overview(db, user) or {}


async def _changed(db: AsyncSession, user: User) -> dict[str, Any]:
    got = await overview(db, user) or {}
    await core.publish([user.id], {"type": "apps"})
    return got


Mode = Literal["show", "quiet", "hide"]


class ModesIn(BaseModel):
    """Several at once ("only this one", and its Undo): app -> mode, with
    ``rooms`` for Rooms' own chats."""

    modes: dict[str, Mode] = Field(max_length=20)


@router.put("/apps/modes")
async def set_modes(body: ModesIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    prefs = await modes.prefs(db, user.id)
    for app, mode in body.modes.items():
        if app == "rooms":
            prefs.rooms_mode = mode
            continue
        acc = await modes.account(db, user.id, _kind(app).id)
        if acc is None:
            raise core.not_found("App")
        acc.mode = mode
        await db.flush()
        await modes.apply(db, user.id, app)
    await db.commit()
    return await _changed(db, user)


class PrefsIn(BaseModel):
    grouped: bool | None = None


@router.patch("/apps/prefs")
async def set_prefs(body: PrefsIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    prefs = await modes.prefs(db, user.id)
    if body.grouped is not None:
        prefs.grouped = body.grouped
    await db.commit()
    return await _changed(db, user)


class AccountIn(BaseModel):
    read_marks: bool


@router.patch("/apps/{app}")
async def set_account(app: str, body: AccountIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    acc = await modes.account(db, user.id, _kind(app).id)
    if acc is None:
        raise core.not_found("App")
    acc.read_marks = body.read_marks
    await db.commit()
    return await _changed(db, user)


# ------------------------------------------------------------------ signing in and out


@router.get("/apps/{app}/ways")
async def ways(app: str, user: User = Depends(get_current_user)) -> dict[str, Any]:
    kind = _kind(app)
    return {"ways": await provision.ways(kind, user.id), "warnings": list(kind.warnings), "program": {"name": kind.program, "licence": kind.licence, "source": kind.source}}


class WayIn(BaseModel):
    way: str = Field(max_length=80)


@router.post("/apps/{app}/login")
async def login(app: str, body: WayIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    return await provision.begin(db, _kind(app), user, body.way)


@router.post("/apps/{app}/login/step")
async def login_step(app: str, request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """The answers to a step. Read by hand: a checking model's own error would
    say back what was typed."""
    kind = _kind(app)
    raw = await request.body()
    try:
        got = json.loads(raw or b"{}") if len(raw) <= 60_000 else None
    except ValueError:
        got = None
    if not isinstance(got, dict) or len(got) > 40 or not all(isinstance(k, str) and isinstance(v, str) for k, v in got.items()):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="That can't be sent.")
    return await provision.go_on(db, kind, user, got)


@router.post("/apps/{app}/login/wait")
async def login_wait(app: str, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    return await provision.wait(db, _kind(app), user)


@router.post("/apps/{app}/login/back")
async def login_back(app: str, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    return await provision.back(db, _kind(app), user)


@router.delete("/apps/{app}/login", status_code=204)
async def login_stop(app: str, user: User = Depends(get_current_user)) -> None:
    await provision.stop(_kind(app), user.id)


class DisconnectIn(BaseModel):
    forget: bool = False


@router.post("/apps/{app}/disconnect")
async def disconnect(app: str, body: DisconnectIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    await provision.disconnect(db, _kind(app), user, forget=body.forget)
    return await _changed(db, user)


# ------------------------------------------------------------------ chats


async def _chat(db: AsyncSession, user: User, room_id: uuid.UUID) -> BridgeChat:
    room, _ = await core.load_room(db, room_id, user, outside=True)
    chat = await db.get(BridgeChat, room.id)
    if chat is None:
        raise core.not_found()
    return chat


class ChatModeIn(BaseModel):
    # None: as its app.
    mode: Mode | None = None


@router.put("/rooms/{room_id}/mode")
async def chat_mode(room_id: uuid.UUID, body: ChatModeIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    chat = await _chat(db, user, room_id)
    chat.mode = body.mode
    await db.flush()
    await modes.apply(db, user.id, chat.app, room_id)
    await db.commit()
    room, _ = await core.load_room(db, room_id, user, outside=True)
    got = await core.room_out(db, room, user)
    await core.publish([user.id], {"type": "room", "room": got})
    return got


@router.post("/rooms/{room_id}/older")
async def older(room_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, bool]:
    """Further back than what is here: one small piece, asked of the other app
    because somebody scrolled up to the end."""
    chat = await _chat(db, user, room_id)
    return {"came": await provision.older(db, chat, _kind(chat.app)), "no_older": bool(chat.no_older)}


@router.post("/messages/{message_id}/again")
async def again(message_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    msg, room, _ = await core.load_message(db, message_id, user, outside=True)
    chat = await db.get(BridgeChat, room.id)
    if chat is None or msg.author_id != user.id or msg.deleted_at is not None:
        raise core.not_found("Message")
    await outbound.again(db, chat, msg)
    await db.commit()
    outbound.kick()
    got = await core.message_out(db, msg, user.id)
    await core.publish([user.id], {"type": "message_edit", "message": got})
    return got


class RoomsIn(BaseModel):
    room_ids: list[uuid.UUID] = Field(min_length=1, max_length=500)


@router.post("/apps/read", status_code=204)
async def read_all(body: RoomsIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    """"Mark all read" on Quiet. Here only: nobody at another app is told that
    you've read what you haven't opened."""
    me = user.id
    mine = set(await core.visible_room_ids(db, me, outside=True))
    for rid in body.room_ids:
        if rid not in mine:
            continue
        room, _ = await core.load_room(db, rid, user, outside=True)
        st = await core.my_state(db, rid, me)
        if room.last_seq > st.last_read_seq:
            st.last_read_seq = room.last_seq
            await db.commit()
            await core.publish([me], {"type": "read", "room_id": str(rid), "seq": room.last_seq})
            await receipts.after_read(db, room, me, room.last_seq)


# ------------------------------------------------------------------ one person, one chat


@router.get("/apps/suggestions")
async def suggestions(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> list[dict[str, Any]]:
    return await people.suggest(db, user)


@router.post("/apps/joins")
async def join(body: RoomsIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    await people.join(db, user, body.room_ids)
    return await _changed(db, user)


@router.delete("/apps/joins/{room_id}")
async def split(room_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    await people.split(db, user, room_id)
    return await _changed(db, user)


class PairIn(BaseModel):
    rooms: tuple[uuid.UUID, uuid.UUID]


@router.post("/apps/not-same", status_code=204)
async def not_same(body: PairIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    await people.not_same(db, user, *body.rooms)


# ------------------------------------------------------------------ save as contact


@router.get("/rooms/{room_id}/contact-card")
async def contact_card(room_id: uuid.UUID, person_id: uuid.UUID | None = None, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    return await people.card(db, user, room_id, person_id)


@router.get("/rooms/{room_id}/reach")
async def reach(room_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """How to call whoever this chat is with."""
    return await people.reach(db, user, room_id)


class ContactIn(BaseModel):
    person_id: uuid.UUID | None = None
    name: str = Field(default="", max_length=200)
    phones: list[str] = Field(default_factory=list, max_length=5)
    link: bool = True
    picture: bool = True
    # Add to this contact instead of making a new one.
    into: str | None = Field(default=None, max_length=120)


@router.post("/rooms/{room_id}/contact", status_code=201)
async def save_contact(room_id: uuid.UUID, body: ContactIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    return await people.save(db, user, room_id, body.person_id, name=body.name, phones=[p.strip()[:40] for p in body.phones if p.strip()], link=body.link, picture=body.picture, into=body.into)


# ------------------------------------------------------------------ pictures

_NAME = re.compile(r"^[0-9a-f]{32}\.webp$")


@pictures.get("/apps/pictures/{name}")
async def picture(name: str, exp: int, sig: str) -> FileResponse:
    """Signed, for ``<img>``: only somebody who was shown the person has it."""
    if not _NAME.match(name) or not core.verify("roomoutside", name, exp, sig):
        raise core.not_found("Picture")
    path = absolute_path(f"{out.PICTURES}/{name}")
    if not path.is_file():
        raise core.not_found("Picture")
    return FileResponse(path, media_type="image/webp", headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=86400"})


router.include_router(pictures)
