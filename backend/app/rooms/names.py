"""What to call people and chats, for one reader.

A person goes by what the reader's own Contacts call them ("Dad"), else by
their sign-in name. So two people can know the same person by two names, and
neither ever learns the other's: a name made here is only ever sent to the one
it was made for. Anything sent to several people at once (a live event, the
words of a message) carries ids and ``@sign-in`` names, never these.

A chat goes by its name, or by the people in it when it has none. A topic says
its group first: "Family, Holidays"."""
from __future__ import annotations

import uuid
from collections.abc import Iterable
from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

from . import core
from .models import Room, RoomMember, RoomSpace, RoomSpaceMember


@dataclass(frozen=True)
class Name:
    full: str
    short: str


def _of_contact(c: dict) -> Name | None:
    from app.items.kinds.contacts.logic import display_name

    nick = str(c.get("nickname") or "").strip()
    if nick:
        return Name(nick, nick)
    if not any(str(c.get(k) or "").strip() for k in ("first", "last", "company")):
        return None
    full = display_name(c)
    return Name(full, str(c.get("first") or "").strip() or full)


async def known(db: AsyncSession, viewer: User) -> dict[uuid.UUID, Name]:
    """The people here this reader has a name of their own for."""
    from app.people.directory import directory

    out: dict[uuid.UUID, tuple[int, Name]] = {}
    for p in await directory(db, viewer):
        if p.user is None or p.user.id == viewer.id:
            continue
        # The account they chose on a contact beats a matching email, and
        # Contacts beats a name in Photos.
        rank = (0 if p.match == "linked" else 1) if p.contact else 2
        name = _of_contact(p.contact) if p.contact else None
        if name is None and p.person_name:
            name = Name(p.person_name, p.person_name.split()[0])
        if name is not None and (p.user.id not in out or rank < out[p.user.id][0]):
            out[p.user.id] = (rank, name)
    return {uid: n for uid, (_r, n) in out.items()}


async def of(db: AsyncSession, viewer: User | uuid.UUID, ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, Name]:
    """A name for each of ``ids``, as ``viewer`` knows them."""
    wanted = {i for i in ids if i is not None}
    if not wanted:
        return {}
    if not isinstance(viewer, User):
        viewer = await db.get(User, viewer)  # type: ignore[assignment]
    mine = await known(db, viewer) if viewer is not None else {}
    rows = await db.execute(select(User.id, User.username).where(User.id.in_(wanted)))
    return {uid: mine.get(uid) or Name(username, username) for uid, username in rows.all()}


async def one(db: AsyncSession, viewer: User | uuid.UUID, user_id: uuid.UUID | None) -> Name:
    found = await of(db, viewer, [user_id] if user_id else [])
    return next(iter(found.values()), Name("Someone", "Someone"))


def people_words(names: list[str], limit: int = 3) -> str:
    """"Dad, Sam and 2 more"."""
    if len(names) <= limit:
        return " and ".join([", ".join(names[:-1]), names[-1]]) if len(names) > 1 else (names[0] if names else "")
    return f"{', '.join(names[:limit])} and {len(names) - limit} more"


@dataclass
class Label:
    """One chat, for one reader."""

    name: str  # "Family", "Dad", "Dad and Sam"; a topic: "Family, Holidays"
    group: str | None = None  # the group's own name, when it's a group
    topic: str | None = None  # the topic's, when it's one
    people: list[uuid.UUID] = field(default_factory=list)  # the others in it


async def labels(db: AsyncSession, viewer: User | uuid.UUID, rooms: list[Room]) -> dict[uuid.UUID, Label]:
    """What to call each of these chats. (Access is the caller's.)"""
    if not rooms:
        return {}
    me = viewer.id if isinstance(viewer, User) else viewer
    space_ids = {r.space_id for r in rooms if r.space_id}
    spaces = {s.id: s for s in (await db.execute(select(RoomSpace).where(RoomSpace.id.in_(space_ids)))).scalars()} if space_ids else {}
    members: dict[uuid.UUID, list[uuid.UUID]] = {}
    if space_ids:
        q = select(RoomSpaceMember.space_id, RoomSpaceMember.user_id).where(RoomSpaceMember.space_id.in_(space_ids), RoomSpaceMember.user_id != me).order_by(RoomSpaceMember.joined_at, RoomSpaceMember.user_id)
        for sid, uid in (await db.execute(q)).all():
            members.setdefault(sid, []).append(uid)
    from .bridges import titles

    other_apps = await titles(db, me, [r for r in rooms if r.kind == core.OUTSIDE])
    dms = [r.id for r in rooms if r.space_id is None and r.kind != core.OUTSIDE]
    if dms:
        q = select(RoomMember.room_id, RoomMember.user_id).where(RoomMember.room_id.in_(dms), RoomMember.user_id != me).order_by(RoomMember.joined_at, RoomMember.user_id)
        for rid, uid in (await db.execute(q)).all():
            members.setdefault(rid, []).append(uid)
    nameless = {i for r in rooms for i in members.get(r.space_id or r.id, []) if r.space_id is None or not getattr(spaces.get(r.space_id), "name", "")}
    who = await of(db, viewer, nameless)
    out: dict[uuid.UUID, Label] = {}
    for r in rooms:
        if r.kind == core.OUTSIDE:
            out[r.id] = Label(name=other_apps.get(r.id) or "Somebody at another app")
            continue
        others = members.get(r.space_id or r.id, [])
        named = [who[i] for i in others if i in who]
        if r.space_id is None:
            out[r.id] = Label(name=people_words([n.full for n in named]) or "Somebody who left", people=others)
            continue
        space = spaces.get(r.space_id)
        group = (space.name if space else "") or people_words([n.short for n in named]) or "Just you"
        topic = r.name if space is not None and space.main_room_id not in (None, r.id) else None
        out[r.id] = Label(name=f"{group}, {topic}" if topic else group, group=group, topic=topic, people=others)
    return out


async def label(db: AsyncSession, viewer: User | uuid.UUID, room: Room) -> Label:
    return (await labels(db, viewer, [room]))[room.id]
