"""Groups: their people, who looks after them, their topics and voice rooms.

A group is a ``RoomSpace`` with a main chat (``main_room_id``) and, if it wants
them, topics and voice rooms: other rooms of the same group, for the same
people. Topics are written in, voice rooms talked in. Whoever
started it manages it (``owner``), with the people they choose (``admin``):
its name, its picture, who's in it, its topics. If they leave, or their account
goes, somebody else always gets to (:func:`heal`).

Who's in a group is one list; a topic never has people of its own, so making
one can't show anybody something they couldn't see.

* Somebody **added** sees what's said from then on (``from_seq``), or all of it
  when who adds them says so. The line in the chat tells everybody which.
* Somebody who **leaves** or is removed is out of every topic at once, and out
  of a call that's on.
* A group **deleted** for everyone, and a topic, can be put back for a minute
  and are wiped a day later (:func:`purge_gone`)."""
from __future__ import annotations

import io
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.background import spawn
from app.database import get_db
from app.files.storage import absolute_path

from . import core, media, names, receipts, service
from .models import Room, RoomMember, RoomMessage, RoomSpace, RoomSpaceMember

router = APIRouter()

_HEX = r"^#[0-9a-fA-F]{6}$"
MAX_TOPICS = 20
MAX_VOICE_ROOMS = 10
MAX_PEOPLE = 100
KEEP_GONE = timedelta(days=1)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _one_line(s: str, limit: int = 80) -> str:
    return " ".join((s or "").split())[:limit]


# ================================================================== events


async def changed(db: AsyncSession, space_id: uuid.UUID, extra: list[uuid.UUID] | None = None) -> None:
    """The group is different: everybody's open pages fetch it again."""
    await core.publish(await core.space_member_ids(db, space_id) + (extra or []), {"type": "space", "space_id": str(space_id)})


async def tell_room(db: AsyncSession, room: Room, only: list[uuid.UUID] | None = None) -> None:
    """Each member gets the chat as they see it (unread and names are personal)."""
    for uid in only if only is not None else await core.member_ids(db, room):
        u = await db.get(User, uid)
        if u is not None and not u.disabled:
            await core.publish([uid], {"type": "room", "room": await core.room_out(db, room, u)})


async def line(db: AsyncSession, room: Room, by: User, act: str, *, people: list[uuid.UUID] | None = None, text: str = "", unread_for: list[uuid.UUID] | None = None) -> RoomMessage:
    """A small centred line: "Ann added Sam". ``meta.who`` holds the ids, so
    each reader's page writes it with their own names; the body is the plain
    version, for anything that only has the words. It isn't news: somebody who
    was up to date stays so (``unread_for``: but it is for these)."""
    people = people or []
    usernames = dict((await db.execute(select(User.id, User.username).where(User.id.in_([by.id, *people])))).all())
    them = names.people_words([usernames.get(p, "someone") for p in people])
    me = usernames.get(by.id, "Someone")
    body = {
        "started": f"{me} started the group",
        "added": f"{me} added {them}" + (", who can see earlier messages" if text else ""),
        "left": f"{me} left",
        "removed": f"{me} removed {them}",
        "renamed": f"{me} named it {text}" if text else f"{me} took the name off",
        "picture": f"{me} changed the picture",
        "topic": f"{me} made the topic {text}",
        "voice": f"{me} made the voice room {text}",
    }[act]
    locked = await db.get(Room, room.id, with_for_update=True, populate_existing=True)
    seq = service.next_seq(locked)
    msg = RoomMessage(room_id=room.id, seq=seq, author_id=None, kind="system", body=body, meta={"who": {"act": act, "by": str(by.id), "people": [str(p) for p in people], "text": text}})
    db.add(msg)
    await db.flush()
    await db.execute(
        update(RoomMember)
        .where(RoomMember.room_id == room.id, RoomMember.last_read_seq == seq - 1, RoomMember.user_id.not_in(unread_for or [uuid.UUID(int=0)]))
        .values(last_read_seq=seq, delivered_seq=seq)
    )
    return msg


async def _say(db: AsyncSession, room: Room, msg: RoomMessage) -> None:
    await core.tell(db, room, {"type": "message", "message": await core.message_out(db, msg)}, msg.seq)


async def main_room(db: AsyncSession, space: RoomSpace) -> Room:
    room = await db.get(Room, space.main_room_id) if space.main_room_id else None
    if room is None:
        # Shouldn't happen; a group without a chat is no use to anybody.
        room = (await db.execute(select(Room).where(Room.space_id == space.id, Room.archived_at.is_(None), Room.kind == "text").order_by(Room.position, Room.created_at).limit(1))).scalar_one_or_none()
        if room is None:
            room = Room(space_id=space.id, kind="text", name="general", created_by=space.created_by)
            db.add(room)
            await db.flush()
        space.main_room_id = room.id
        await db.flush()
    return room


# ================================================================== people


async def heal(db: AsyncSession, space_id: uuid.UUID) -> uuid.UUID | None:
    """Somebody who can still sign in owns the group: if not, whoever already
    helped manage it, else whoever has been in it longest. Returns the new
    owner; the caller commits."""
    q = select(RoomSpaceMember.user_id).join(User, User.id == RoomSpaceMember.user_id).where(RoomSpaceMember.space_id == space_id, User.disabled.is_(False))
    if (await db.execute(q.where(RoomSpaceMember.role == "owner").limit(1))).first() is not None:
        return None
    nxt = await db.scalar(q.order_by((RoomSpaceMember.role == "admin").desc(), RoomSpaceMember.joined_at, RoomSpaceMember.user_id).limit(1))
    if nxt is not None:
        # (An account that's switched off keeps a hand in it, for when it's back.)
        await db.execute(update(RoomSpaceMember).where(RoomSpaceMember.space_id == space_id, RoomSpaceMember.role == "owner").values(role="admin"))
        await db.execute(update(RoomSpaceMember).where(RoomSpaceMember.space_id == space_id, RoomSpaceMember.user_id == nxt).values(role="owner"))
    return nxt


async def same_people(db: AsyncSession, user: User, user_ids: set[uuid.UUID]) -> list[RoomSpace]:
    """The groups with exactly these people (and you), most recently used first."""
    everyone = {user.id, *user_ids}
    mine = select(RoomSpaceMember.space_id).where(RoomSpaceMember.user_id == user.id)
    exact = (
        select(RoomSpaceMember.space_id)
        .where(RoomSpaceMember.space_id.in_(mine))
        .group_by(RoomSpaceMember.space_id)
        .having(func.count() == len(everyone), func.bool_and(RoomSpaceMember.user_id.in_(everyone)))
    )
    q = select(RoomSpace).join(Room, Room.id == RoomSpace.main_room_id).where(RoomSpace.id.in_(exact)).order_by(Room.last_message_at.desc().nulls_last(), RoomSpace.created_at.desc())
    return list((await db.execute(q)).scalars())


async def _addable(db: AsyncSession, user: User, ids: set[uuid.UUID]) -> set[uuid.UUID]:
    """Accounts that are on. Somebody who blocked you isn't put in a group by
    you: that reads like any other person who can't be added."""
    from app.people.blocks import UserBlock

    said_no = select(UserBlock.blocker_id).where(UserBlock.blocked_id == user.id)
    q = select(User.id).where(User.id.in_(ids), User.disabled.is_(False), User.id.not_in(said_no))
    return set((await db.execute(q)).scalars())


async def _join(db: AsyncSession, space: RoomSpace, ids: list[uuid.UUID], *, history: bool = False) -> None:
    """Put people in: they see each of its chats from this moment on, or from
    the start (``history``). What was there before is never news to them."""
    start = (await receipts.server(db))[1]
    rooms = (await db.execute(select(Room).where(Room.space_id == space.id).order_by(Room.id).with_for_update().execution_options(populate_existing=True))).scalars().all()
    for uid in ids:
        await db.execute(insert(RoomSpaceMember).values(space_id=space.id, user_id=uid, role="member", notify=start).on_conflict_do_nothing())
        for r in rooms:
            now_at = {"from_seq": 0 if history else r.last_seq, "last_read_seq": r.last_seq, "delivered_seq": r.last_seq, "hidden": False, "pinned_at": None, "notify": None, "muted_until": None}
            await db.execute(insert(RoomMember).values(room_id=r.id, user_id=uid, **now_at).on_conflict_do_update(index_elements=["room_id", "user_id"], set_=now_at))


async def start(db: AsyncSession, user: User, ids: set[uuid.UUID], *, name: str = "", emoji: str = "", color: str = "#5B6DD9") -> tuple[RoomSpace, Room]:
    """A new group of these people and you. Commits, and tells them."""
    ids = ids - {user.id}
    if len(ids) >= MAX_PEOPLE:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"A group has at most {MAX_PEOPLE} people")
    no = ids - await _addable(db, user, ids)
    if no:
        known = await names.of(db, user.id, no)
        who = [known[u].full for u in no if u in known]
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"{names.people_words(sorted(who))} can't be added to a group" if who else "One of these people can't be added")
    space = RoomSpace(name=_one_line(name), emoji=emoji.strip(), color=color, created_by=user.id)
    db.add(space)
    await db.flush()
    level = (await receipts.server(db))[1]
    db.add(RoomSpaceMember(space_id=space.id, user_id=user.id, role="owner", notify=level))
    room = Room(space_id=space.id, kind="text", name="general", position=0, created_by=user.id)
    db.add(room)
    await db.flush()
    space.main_room_id = room.id
    db.add(RoomMember(room_id=room.id, user_id=user.id))
    await db.flush()
    msg = None
    if ids:
        await _join(db, space, sorted(ids))
        msg = await line(db, room, user, "started", unread_for=sorted(ids))
    await db.commit()
    await changed(db, space.id)
    if msg is not None:
        await _say(db, room, msg)
        spawn(_welcome(space.id, sorted(ids), user.id), name=f"rooms-welcome-{space.id}")
    return space, room


async def _welcome(space_id: uuid.UUID, ids: list[uuid.UUID], by: uuid.UUID) -> None:
    """"You're in a group now": one notification each, by the names they use."""
    from app.database import SessionLocal
    from app.notifications.dispatch import notify_user

    async with SessionLocal() as db:
        space = await db.get(RoomSpace, space_id)
        room = await db.get(Room, space.main_room_id) if space and space.main_room_id else None
        if room is None:
            return
        for uid in ids:
            called = await names.label(db, uid, room)
            who = await names.one(db, uid, by)
            await notify_user(
                user_id=uid, category="room_message", title=called.name[:120], body=f"{who.full} added you", url=f"/rooms/r/{room.id}",
                tag=f"room:{room.id}", actor_user_id=by, inbox=False, extra={"icon": "/item-icons/rooms-192.png"},
            )


# ================================================================== the group


class SpaceIn(BaseModel):
    # Empty: it goes by the names of the people in it.
    name: str = Field(default="", max_length=80)
    emoji: str = Field(default="", max_length=16)
    color: str = Field(default="#5B6DD9", pattern=_HEX)
    user_ids: list[uuid.UUID] = Field(default_factory=list, max_length=MAX_PEOPLE)
    # "Start a new one anyway", when there's a group with the same people.
    again: bool = False


class SpacePatch(BaseModel):
    name: str | None = Field(default=None, max_length=80)
    emoji: str | None = Field(default=None, max_length=16)
    color: str | None = Field(default=None, pattern=_HEX)


@router.post("/spaces", status_code=201)
async def create_space(body: SpaceIn, response: Response, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    ids = set(body.user_ids) - {user.id}
    if not ids and not body.name.strip():
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Pick someone, or give it a name")
    if ids and not body.again:
        same = await same_people(db, user, ids)
        if same:
            response.status_code = 200
            return {"same": [{"id": str(s.id), "room_id": str(s.main_room_id), "name": s.name} for s in same]}
    space, room = await start(db, user, ids, name=body.name, emoji=body.emoji, color=body.color)
    roles = {str(user.id): "owner", **{str(u): "member" for u in ids}}
    return {
        "id": str(space.id),
        "name": space.name,
        "emoji": space.emoji,
        "color": space.color,
        "role": "owner",
        "main_room_id": str(room.id),
        "member_ids": list(roles),
        "member_roles": roles,
        "rooms": [await core.room_out(db, room, user)],
        "room_id": str(room.id),
    }


async def _managed(db: AsyncSession, space_id: uuid.UUID, user: User, what: str) -> tuple[RoomSpace, RoomSpaceMember]:
    space, me = await core.load_space(db, space_id, user)
    if not core.is_admin(me):
        raise core.forbidden(f"Only the people who manage this group can {what}")
    return space, me


@router.patch("/spaces/{space_id}")
async def update_space(space_id: uuid.UUID, body: SpacePatch, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    space, _me = await _managed(db, space_id, user, "change it")
    data = {k: _one_line(v) if k == "name" else v.strip() for k, v in body.model_dump(exclude_unset=True).items() if v is not None}
    renamed = "name" in data and data["name"] != space.name
    for k, v in data.items():
        setattr(space, k, v)
    room = msg = None
    if renamed:
        room = await main_room(db, space)
        msg = await line(db, room, user, "renamed", text=space.name)
    await db.commit()
    await changed(db, space.id)
    if msg is not None:
        await _say(db, room, msg)
    return {"ok": True}


@router.delete("/spaces/{space_id}", status_code=204)
async def delete_space(space_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    space, me = await core.load_space(db, space_id, user)
    if me.role != "owner":
        raise core.forbidden("Only the person who looks after this group can delete it")
    await _dissolve(db, space, user)


async def _dissolve(db: AsyncSession, space: RoomSpace, user: User) -> None:
    """Gone for everyone. Its people's rows are lifted out and kept beside it:
    from this moment no list, search or address can reach a word of it, and
    :func:`restore_space` puts them back exactly."""
    from app.calls import dm as calls_dm
    from app.calls import voice as calls_voice

    from . import live

    rows = (await db.execute(select(RoomSpaceMember).where(RoomSpaceMember.space_id == space.id))).scalars().all()
    room_ids = list((await db.execute(select(Room.id).where(Room.space_id == space.id))).scalars())
    await calls_voice.rooms_gone(db, room_ids, space.id)
    await calls_dm.rooms_gone(db, room_ids)
    await live.stop_in(db, room_ids)
    members = [m.user_id for m in rows]
    space.gone = {
        "at": _now().isoformat(),
        "by": str(user.id),
        "members": [{"user_id": str(m.user_id), "role": m.role, "notify": m.notify, "muted_until": m.muted_until.isoformat() if m.muted_until else None, "joined_at": m.joined_at.isoformat()} for m in rows],
    }
    await db.execute(delete(RoomSpaceMember).where(RoomSpaceMember.space_id == space.id))
    sid = space.id
    await db.commit()
    await core.publish(members, {"type": "space_delete", "space_id": str(sid)})


@router.post("/spaces/{space_id}/restore")
async def restore_space(space_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """Undo a delete, for a moment, by whoever deleted it."""
    space = (await db.execute(select(RoomSpace).where(RoomSpace.id == space_id).with_for_update())).scalar_one_or_none()
    gone = space.gone if space is not None else None
    if not gone or gone.get("by") != str(user.id):
        raise core.not_found("Group")
    if _now() - datetime.fromisoformat(gone["at"]) > service.RESTORE_WINDOW:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="It's too late to bring that group back")
    still = set((await db.execute(select(User.id).where(User.id.in_([uuid.UUID(m["user_id"]) for m in gone["members"]])))).scalars())
    for m in gone["members"]:
        if uuid.UUID(m["user_id"]) in still:
            db.add(
                RoomSpaceMember(
                    space_id=space.id, user_id=uuid.UUID(m["user_id"]), role=m["role"], notify=m["notify"],
                    muted_until=datetime.fromisoformat(m["muted_until"]) if m["muted_until"] else None, joined_at=datetime.fromisoformat(m["joined_at"]),
                )
            )
    space.gone = None
    await db.commit()
    await changed(db, space.id)
    return {"ok": True, "room_id": str(space.main_room_id)}


async def purge_gone(db: AsyncSession, *, older_than: timedelta = KEEP_GONE) -> int:
    """Wipe groups and topics deleted a day ago: rows, files, emoji, picture."""
    cutoff = _now() - older_than
    n = 0
    for space in (await db.execute(select(RoomSpace).where(RoomSpace.gone.is_not(None)))).scalars().all():
        if datetime.fromisoformat(space.gone["at"]) > cutoff:
            continue
        room_ids = list((await db.execute(select(Room.id).where(Room.space_id == space.id))).scalars())
        sid = space.id
        await db.delete(space)
        await db.commit()
        for rid in room_ids:
            service.remove_room_files(rid)
        media.remove_space_emoji_files(sid)
        _remove_pictures(sid)
        n += 1
    for room in (await db.execute(select(Room).where(Room.removed_at.is_not(None), Room.removed_at < cutoff))).scalars().all():
        rid = room.id
        await db.delete(room)
        await db.commit()
        service.remove_room_files(rid)
        n += 1
    return n


# ================================================================== its people


class MembersIn(BaseModel):
    user_ids: list[uuid.UUID] = Field(min_length=1, max_length=MAX_PEOPLE)
    # May they read what was said before they came?
    history: bool = False


@router.post("/spaces/{space_id}/members")
async def add_members(space_id: uuid.UUID, body: MembersIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    space, _me = await _managed(db, space_id, user, "add people")
    added, ok = await put_in(db, space, user, body.user_ids, history=body.history)
    return {"added": [str(u) for u in added], "skipped": [str(u) for u in body.user_ids if u not in ok]}


async def put_in(
    db: AsyncSession, space: RoomSpace, user: User, user_ids: list[uuid.UUID], *, history: bool, welcome: bool = True
) -> tuple[list[uuid.UUID], set[uuid.UUID]]:
    """``user``, who looks after the group, adds these people. Commits, and
    says so in the chat (``welcome=False``: no notification each, for somebody
    who's joining Promptly this minute). Who was added, and who could be."""
    existing = set(await core.space_member_ids(db, space.id))
    ok = await _addable(db, user, set(user_ids))
    added = [u for u in dict.fromkeys(user_ids) if u in ok and u not in existing]
    if len(existing) + len(added) > MAX_PEOPLE:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"A group has at most {MAX_PEOPLE} people")
    msg = room = None
    if added:
        room = await main_room(db, space)
        await _join(db, space, added, history=history)
        msg = await line(db, room, user, "added", people=added, text="history" if history else "", unread_for=added)
    await db.commit()
    await changed(db, space.id)
    if msg is not None:
        await _say(db, room, msg)
        if welcome:
            spawn(_welcome(space.id, added, user.id), name=f"rooms-welcome-{space.id}")
    return added, ok


class RoleIn(BaseModel):
    role: str

    @field_validator("role")
    @classmethod
    def _r(cls, v: str) -> str:
        if v not in core.ROLES:
            raise ValueError("role is owner, admin or member")
        return v


@router.patch("/spaces/{space_id}/members/{user_id}")
async def set_role(space_id: uuid.UUID, user_id: uuid.UUID, body: RoleIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    space, me = await core.load_space(db, space_id, user)
    target = await core.space_member(db, space.id, user_id)
    if target is None:
        raise core.not_found("Member")
    if body.role == "owner" or target.role == "owner":
        # Handing it over: only the owner, who goes on helping to manage it.
        if me.role != "owner" or body.role != "owner" or target.user_id == user.id:
            raise core.forbidden("Only the person who looks after this group can hand it over")
        me.role = "admin"
    elif not core.is_admin(me):
        raise core.forbidden("Only the people who manage this group can choose who helps")
    target.role = body.role
    await db.commit()
    from app.calls import voice as calls_voice

    await calls_voice.regrant(db, space.id, target.user_id)
    if body.role == "owner":
        await calls_voice.regrant(db, space.id, user.id)
    await changed(db, space.id)
    return {"ok": True}


@router.delete("/spaces/{space_id}/members/{user_id}", status_code=204)
async def remove_member(space_id: uuid.UUID, user_id: uuid.UUID, next: uuid.UUID | None = None, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:  # noqa: A002
    """Leave (yourself), or take somebody out. ``next``: who looks after the
    group from now on, when the one leaving did; not said, it's picked. The
    last one out closes the door: the group goes."""
    space, me = await core.load_space(db, space_id, user)
    target = await core.space_member(db, space.id, user_id)
    if target is None:
        raise core.not_found("Member")
    leaving = user_id == user.id
    if not leaving and not (core.is_admin(me) and target.role != "owner" and (me.role == "owner" or target.role == "member")):
        raise core.forbidden("You can't take that person out")
    others = [u for u in await core.space_member_ids(db, space.id) if u != user_id]
    if not others:
        await _dissolve(db, space, user)
        return
    if leaving and target.role == "owner" and next is not None:
        heir = await core.space_member(db, space.id, next)
        if heir is None or heir.user_id == user_id:
            raise core.not_found("Member")
        heir.role = "owner"
        await db.flush()
    room = await main_room(db, space)
    room_ids = list((await db.execute(select(Room.id).where(Room.space_id == space.id))).scalars())
    from app.calls import dm as calls_dm
    from app.calls import voice as calls_voice

    from . import live

    await live.stop_in(db, room_ids, user_id)
    await live.hide_from(db, room_ids, user_id)
    await db.execute(delete(RoomSpaceMember).where(RoomSpaceMember.space_id == space.id, RoomSpaceMember.user_id == user_id))
    await db.execute(delete(RoomMember).where(RoomMember.user_id == user_id, RoomMember.room_id.in_(room_ids)))
    await heal(db, space.id)
    msg = await line(db, room, user, "left" if leaving else "removed", people=[] if leaving else [user_id])
    await db.commit()
    await calls_voice.space_member_removed(db, space.id, user_id)
    await calls_dm.member_gone(db, room_ids, user_id)
    await changed(db, space.id)
    await _say(db, room, msg)
    await core.publish([user_id], {"type": "space_delete", "space_id": str(space.id)})


class NotifyIn(BaseModel):
    notify: str | None = None
    # Quiet until then (a week at most); null ends a mute.
    muted_until: datetime | None = None

    @field_validator("notify")
    @classmethod
    def _n(cls, v: str | None) -> str | None:
        if v is not None and v not in core.NOTIFY:
            raise ValueError("notify is all, mentions or none")
        return v


async def set_bell(db: AsyncSession, space_id: uuid.UUID, user_id: uuid.UUID, data: dict[str, Any]) -> None:
    """What you hear from the group: its chat and its topics (a topic can
    still have a bell of its own). The caller commits."""
    me = await core.space_member(db, space_id, user_id)
    space = await db.get(RoomSpace, space_id)
    if me is None or space is None:
        raise core.not_found("Group")
    if data.get("notify") is not None:
        me.notify = data["notify"]
        # Choosing a level ends a "mute for a while".
        me.muted_until = None
    if "muted_until" in data:
        me.muted_until = receipts.mute_until(data["muted_until"])
    # The main chat has no second bell that could say something else.
    await db.execute(update(RoomMember).where(RoomMember.room_id == space.main_room_id, RoomMember.user_id == user_id).values(notify=None, muted_until=None).execution_options(synchronize_session="fetch"))


@router.patch("/spaces/{space_id}/me")
async def space_me(space_id: uuid.UUID, body: NotifyIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    await core.load_space(db, space_id, user)
    await set_bell(db, space_id, user.id, body.model_dump(exclude_unset=True))
    await db.commit()
    await core.publish([user.id], {"type": "space", "space_id": str(space_id)})
    return {"ok": True}


# ================================================================== its picture


def _picture_path(space_id: uuid.UUID, picture: str) -> str:
    return f"rooms/groups/{space_id}/{picture}"


def picture_url(space: RoomSpace) -> str | None:
    if not space.picture:
        return None
    return core.signed_url("roomgroup", f"{space.id}/{space.picture}", f"/api/rooms/spaces/{space.id}/picture/{space.picture}")


def _remove_pictures(space_id: uuid.UUID, *, but: str | None = None) -> None:
    try:
        folder = absolute_path(f"rooms/groups/{space_id}")
        for f in folder.glob("*") if folder.is_dir() else []:
            if f.name != but:
                f.unlink(missing_ok=True)
    except (OSError, ValueError):
        pass


@router.put("/spaces/{space_id}/picture")
async def set_picture(space_id: uuid.UUID, file: UploadFile = File(...), db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    space, _me = await _managed(db, space_id, user, "change its picture")
    raw = await file.read(service.MAX_ATTACHMENT_BYTES + 1)
    if len(raw) > service.MAX_ATTACHMENT_BYTES:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="That picture is too big")
    try:
        from PIL import Image, ImageOps

        try:
            import pillow_heif  # type: ignore[import-not-found]

            pillow_heif.register_heif_opener()
        except Exception:  # noqa: BLE001
            pass
        with Image.open(io.BytesIO(raw)) as img:
            if img.width * img.height > service.THUMB_MAX_PIXELS:
                raise ValueError("too big")
            img = ImageOps.fit(ImageOps.exif_transpose(img).convert("RGB"), (512, 512))
            buf = io.BytesIO()
            img.save(buf, format="WEBP", quality=84, method=4)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, detail="That isn't a picture Promptly can read") from e
    space.picture = uuid.uuid4().hex
    path = absolute_path(_picture_path(space.id, space.picture))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(buf.getvalue())
    room = await main_room(db, space)
    msg = await line(db, room, user, "picture")
    await db.commit()
    _remove_pictures(space.id, but=space.picture)
    await changed(db, space.id)
    await _say(db, room, msg)
    return {"picture_url": picture_url(space)}


@router.delete("/spaces/{space_id}/picture", status_code=204)
async def remove_picture(space_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    space, _me = await _managed(db, space_id, user, "change its picture")
    space.picture = None
    await db.commit()
    _remove_pictures(space.id)
    await changed(db, space.id)


@router.get("/spaces/{space_id}/picture/{picture}")
async def get_picture(space_id: uuid.UUID, picture: str, exp: int, sig: str, db: AsyncSession = Depends(get_db)) -> FileResponse:
    """Signed (for ``<img src>``): the link is only given to its members."""
    if not picture.isalnum() or not core.verify("roomgroup", f"{space_id}/{picture}", exp, sig):
        raise core.not_found("Picture")
    path = absolute_path(_picture_path(space_id, picture))
    if not path.exists():
        raise core.not_found("Picture")
    return FileResponse(path, media_type="image/webp", headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=3600"})


# ================================================================== topics


class RoomIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    topic: str = Field(default="", max_length=300)
    # "voice": a voice room, a place to talk that you go in and out of.
    kind: Literal["text", "voice"] = "text"


class RoomPatch(BaseModel):
    name: str | None = Field(default=None, max_length=80)
    topic: str | None = Field(default=None, max_length=300)
    position: int | None = Field(default=None, ge=0, le=10_000)


@router.post("/spaces/{space_id}/rooms", status_code=201)
async def create_room(space_id: uuid.UUID, body: RoomIn, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """A topic: a side room for one thing. Or a voice room, where whoever goes
    in talks with whoever is there. Both for the same people."""
    voice = body.kind == core.VOICE
    space, _me = await _managed(db, space_id, user, "add voice rooms" if voice else "add topics")
    if voice:
        from app.calls import access as calls_access

        if not await calls_access.voice_allowed(db, user):
            raise core.forbidden("Calls are off, so there can't be a voice room")
    name = _one_line(body.name.lstrip("#"))
    if not name:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Give it a name")
    have = await _side_rooms(db, space, body.kind)
    _free_name(have, name, body.kind)
    most = MAX_VOICE_ROOMS if voice else MAX_TOPICS
    if len(have) >= most:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"A group has at most {most} {'voice rooms' if voice else 'topics'}")
    room = Room(space_id=space.id, kind=body.kind, name=name, topic=body.topic.strip(), position=max((r.position for r in have), default=0) + 1, created_by=user.id)
    db.add(room)
    await db.flush()
    main = await main_room(db, space)
    msg = await line(db, main, user, "voice" if voice else "topic", text=name)
    await db.commit()
    await tell_room(db, room)
    await _say(db, main, msg)
    return await core.room_out(db, room, user)


async def _side_rooms(db: AsyncSession, space: RoomSpace, kind: str) -> list[Room]:
    """A group's topics, or its voice rooms."""
    q = select(Room).where(Room.space_id == space.id, Room.archived_at.is_(None), Room.kind == kind)
    return [r for r in (await db.execute(q)).scalars() if r.id != space.main_room_id]


def _free_name(have: list[Room], name: str, kind: str) -> None:
    if any(r.name.lower() == name.lower() for r in have):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"There's already a {'voice room' if kind == core.VOICE else 'topic'} called {name}")


@router.patch("/rooms/{room_id}")
async def update_room(room_id: uuid.UUID, body: RoomPatch, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    room, sm = await core.load_room(db, room_id, user, voice=True)
    if room.space_id is None:
        raise core.forbidden("A chat between two people goes by their names")
    data = body.model_dump(exclude_unset=True)
    space, _me = await _managed(db, room.space_id, user, "change it")
    if room.id == space.main_room_id and "name" in data:
        # The main chat has no name of its own: this is the group's.
        await update_space(space.id, SpacePatch(name=data.pop("name") or ""), db, user)
    if data.get("name") and (name := _one_line(data["name"].lstrip("#"))):
        _free_name([r for r in await _side_rooms(db, space, room.kind) if r.id != room.id], name, room.kind)
        room.name = name
    if data.get("topic") is not None:
        room.topic = data["topic"].strip()
    if data.get("position") is not None:
        room.position = data["position"]
    await db.commit()
    await tell_room(db, room)
    return await core.room_out(db, room, user)


@router.delete("/rooms/{room_id}", status_code=204)
async def delete_room(room_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    """A topic, or a voice room (whoever is in it is disconnected)."""
    room, sm = await core.load_room(db, room_id, user, voice=True)
    space = await db.get(RoomSpace, room.space_id) if room.space_id else None
    if space is None or not core.is_admin(sm):
        raise core.forbidden(f"Only the people who manage this group can remove a {'voice room' if room.kind == core.VOICE else 'topic'}")
    if room.id == space.main_room_id:
        raise core.forbidden("That's the group's own chat. Delete the group instead.")
    from . import live

    if room.kind == core.VOICE:
        from app.calls import voice as calls_voice

        await calls_voice.rooms_gone(db, [room.id])
    await live.stop_in(db, [room.id])
    room.archived_at = room.removed_at = _now()
    await db.commit()
    await core.publish(await core.space_member_ids(db, space.id), {"type": "room_delete", "room_id": str(room_id)})


@router.post("/rooms/{room_id}/restore")
async def restore_room(room_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """Undo removing a topic or a voice room, for a moment."""
    room = await db.get(Room, room_id)
    sm = await core.space_member(db, room.space_id, user.id) if room is not None and room.space_id else None
    if room is None or room.removed_at is None or not core.is_admin(sm):
        raise core.not_found()
    if _now() - room.removed_at > service.RESTORE_WINDOW:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"It's too late to bring that {'voice room' if room.kind == core.VOICE else 'topic'} back")
    room.archived_at = room.removed_at = None
    await db.commit()
    await tell_room(db, room)
    return await core.room_out(db, room, user)
