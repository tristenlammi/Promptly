"""One person, one chat; and saving somebody from another app in Contacts.

Both only ever propose. Who is who is the person's to say: a name is a hint
("Is this the same Sam?"), a phone number or their own link a good one."""
from __future__ import annotations

import base64
import copy
import uuid
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.files.storage import absolute_path
from app.items.kinds.contacts import logic as L
from app.people import house
from app.rooms import core, names
from app.rooms.models import Room, RoomMember

from . import modes
from .kinds import KINDS
from .models import BridgeChat, BridgeJoin, BridgeMember, BridgePerson
from .out import PICTURES, picture_url


def phones_of(p: BridgePerson) -> list[str]:
    return [i.removeprefix("tel:") for i in p.idents or [] if i.startswith("tel:")]


def emails_of(p: BridgePerson) -> list[str]:
    return [i.removeprefix("mailto:") for i in p.idents or [] if i.startswith("mailto:")]


def link_of(p: BridgePerson) -> str | None:
    return KINDS[p.app].profile_link(p.remote_id)


def _card(p: BridgePerson) -> dict[str, Any]:
    """What we know of them, the way a contact has it (for matching)."""
    link = link_of(p)
    return {
        "id": "", "first": p.name, "last": "", "uid": f"{p.app}:{p.remote_id}",
        "phones": [{"label": KINDS[p.app].name, "value": v} for v in phones_of(p)],
        "emails": [{"label": KINDS[p.app].name, "value": v} for v in emails_of(p)],
        "websites": [{"label": KINDS[p.app].name, "value": link}] if link else [],
    }


def _site(v: str) -> str:
    return v.casefold().rstrip("/")


def _sure(contact: dict, p: BridgePerson, country: str) -> str | None:
    """Why this contact is surely them, or None."""
    mine = _card(p)
    if (contact.get("uid") or "").casefold() == mine["uid"].casefold() or {_site(w["value"]) for w in contact.get("websites", [])} & {_site(w["value"]) for w in mine["websites"]}:
        return "link"
    if keys := L.strong_keys(contact, country) & L.strong_keys(mine, country):
        return "number" if any(k.startswith("p:") for k in keys) else "email"
    return None


def _same_name(a: str, b: str) -> bool:
    return bool(a.strip()) and L.fold(a) == L.fold(b)


# ------------------------------------------------------------------ save as contact


async def _person(db: AsyncSession, user: User, room_id: uuid.UUID, person_id: uuid.UUID | None) -> BridgePerson:
    """Somebody in one of your own chats; never anybody else."""
    room, _ = await core.load_room(db, room_id, user, outside=True)
    chat = await db.get(BridgeChat, room.id)
    who = person_id or (chat.person_id if chat else None)
    p = None
    if chat is not None and who is not None:
        p = (await db.execute(select(BridgePerson).join(BridgeMember, BridgeMember.person_id == BridgePerson.id).where(BridgeMember.room_id == room.id, BridgePerson.id == who))).scalar_one_or_none()
    if p is None:
        raise core.not_found("Person")
    return p


async def _contacts(db: AsyncSession, user: User, *, lock: bool = False):  # noqa: ANN202
    from app.items import service as items

    row, _ = await items.open_app(db, user, "contacts")
    row, doc, _access = await items.load(db, user, row.id, lock=lock)
    return row, doc


async def card(db: AsyncSession, user: User, room_id: uuid.UUID, person_id: uuid.UUID | None) -> dict[str, Any]:
    """The small card to look over before saving, and who they may be already."""
    p = await _person(db, user, room_id, person_id)
    row, doc = await _contacts(db, user)
    country = L.home_country(doc.data, user)
    found = []
    for c in house.joined(doc.data.get("contacts", []), await house.cards(db, user)):
        why = _sure(c, p, country)
        if why is None and _same_name(L.display_name(c), p.name):
            why = "name"
        if why:
            found.append({"id": c["id"], "name": L.display_name(c), "why": why, "photo": bool(c.get("photo"))})
    found.sort(key=lambda f: f["why"] == "name")
    await db.commit()
    return {"person_id": str(p.id), "app": p.app, "name": p.name, "picture_url": picture_url(p.avatar), "link": link_of(p), "phones": phones_of(p), "emails": emails_of(p), "already": found[:5], "file_id": str(row.id)}


def _photo(p: BridgePerson) -> str | None:
    path = absolute_path(f"{PICTURES}/{p.avatar}") if p.avatar else None
    if path is None or not path.is_file():
        return None
    from app.items.kinds.contacts.models import photo_problem

    url = f"data:image/webp;base64,{base64.b64encode(path.read_bytes()).decode()}"
    return None if photo_problem(url) else url


async def save(db: AsyncSession, user: User, room_id: uuid.UUID, person_id: uuid.UUID | None, *, name: str, phones: list[str], link: bool, picture: bool, into: str | None) -> dict[str, Any]:
    """Into Contacts, by its own actions: a new contact, or what's missing
    added to one that's there (a picture they have stays theirs)."""
    from app.items import service as items
    from app.items.registry import get_spec
    from app.items.spec import ActionError

    p = await _person(db, user, room_id, person_id)
    label = KINDS[p.app].name
    here = link_of(p) if link else None
    new: dict[str, Any] = {
        "full_name": " ".join(name.split()) or p.name,
        "uid": f"{p.app}:{p.remote_id}",
        "phones": [{"label": label, "value": v} for v in phones],
        "emails": [{"label": label, "value": v} for v in emails_of(p)],
        "websites": [{"label": label, "value": here}] if here else [],
        "photo": _photo(p) if picture else None,
    }
    try:
        row, doc = await _contacts(db, user, lock=True)
        spec = get_spec("contacts")
        data = copy.deepcopy(doc.data)
        ctx = items.make_context(db, user, row.id, spec)
        # Somebody from House you wrote nothing about yet: a contact of your own
        # that points at their card, as saving anything else about them makes.
        shared = next((i for i, d in (await house.cards(db, user)).items() if house.virtual(i, d)["id"] == into), None) if into else None
        if into is not None and shared is None and not any(c["id"] == into for c in data["contacts"]):
            raise core.not_found("Contact")
        got = await items.run_action(ctx, spec, data, "add_contacts", {"contacts": [new], "on_duplicate": "add"})
        cid = got.result["added"][0]["id"]
        if shared is not None:
            next(c for c in data["contacts"] if c["id"] == cid)["house_id"] = shared
        elif into is not None:
            await items.run_action(ctx, spec, data, "merge_contacts", {"keep_id": into, "merge_ids": [cid]})
            cid = into
        await items.save_data(db, user, row, doc, data, base_revision=None)
    except (ActionError, items.ItemError, items.ItemNotFound) as e:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e) or "Couldn't save that contact.") from e
    fid = row.id
    await db.commit()
    return {"contact_id": cid, "file_id": str(fid), "name": next(L.display_name(c) for c in data["contacts"] if c["id"] == cid), "added_to": into is not None}


# ------------------------------------------------------------------ calling them


_NO_CALLS = ("fax", "pager")


async def reach(db: AsyncSession, user: User, room_id: uuid.UUID) -> dict[str, Any]:
    """The ways to call whoever a chat is with: the numbers you have for them
    in Contacts, and their account here. By a name alone nobody is called:
    that contact is only a question (``maybe``)."""
    from app.people.directory import directory

    nobody: dict[str, Any] = {"name": "", "phones": [], "country": "", "account": None, "maybe": None}
    room, _ = await core.load_room(db, room_id, user, outside=True)
    p, account = None, None
    if room.space_id is not None:
        return nobody
    if room.kind == "bridge":
        chat = await db.get(BridgeChat, room.id)
        p = await db.get(BridgePerson, chat.person_id) if chat is not None and not chat.is_group and chat.person_id else None
        if p is None:
            return nobody
        # Joined with your own chat with somebody: that's who they are here.
        joined = await joins(db, user.id)
        if key := joined.get(str(room.id)):
            account = next((u for r, u in (await _two_of_us(db, user)).items() if joined.get(str(r)) == key), None)
    else:
        account = (await _two_of_us(db, user)).get(room.id)
        if account is None:
            return nobody
    known = [q for q in await directory(db, user) if q.contact]
    country = L.home_country({"contacts": [q.contact for q in known]}, user)
    them, maybe = None, None
    if account is not None:
        them = next((q for q in sorted(known, key=lambda q: q.match != "linked") if q.user is not None and q.user.id == account), None)
    if them is None and p is not None:
        rank = {"link": 0, "number": 1, "email": 2}
        sure = sorted(((rank[w], i) for i, q in enumerate(known) if (w := _sure(q.contact, p, country))))
        if sure:
            them = known[sure[0][1]]
        elif len(named := [q for q in known if _same_name(L.display_name(q.contact), p.name)]) == 1:
            maybe = {"id": named[0].contact["id"], "name": L.display_name(named[0].contact)}
    phones = [{"label": (x.get("label") or "").strip(), "value": x["value"].strip()} for x in (them.contact.get("phones", []) if them else []) if (x.get("value") or "").strip()]
    # A number saved from another app has that app's name on it: "Call Messenger"
    # would say the wrong thing, as it's their own phone that rings.
    kinds = {k.name.casefold() for k in KINDS.values()}
    phones = [{**x, "label": "" if x["label"].casefold() in kinds else x["label"]} for x in phones]
    # What the other app itself says their number is.
    have = {L.phone_key(x["value"], country) for x in phones}
    phones += [{"label": "", "value": v} for v in (phones_of(p) if p is not None else []) if L.phone_key(v, country) not in have]
    phones = [x for x in phones if not any(w in x["label"].casefold() for w in _NO_CALLS)]
    who = account or (them.user.id if them is not None and them.user is not None and them.user.id != user.id else None)
    return {**nobody, "name": L.display_name(them.contact) if them else p.name if p is not None else "", "phones": phones[:5], "country": country, "account": str(who) if who else None, "maybe": maybe}


# ------------------------------------------------------------------ one person, one chat


async def _two_of_us(db: AsyncSession, user: User) -> dict[uuid.UUID, uuid.UUID]:
    """Your own chats with one other person: room -> them."""
    mine = select(RoomMember.room_id).where(RoomMember.user_id == user.id)
    rows = (await db.execute(select(RoomMember.room_id, RoomMember.user_id).join(Room, Room.id == RoomMember.room_id).where(Room.kind == "dm", Room.space_id.is_(None), Room.archived_at.is_(None), RoomMember.room_id.in_(mine), RoomMember.user_id != user.id))).all()
    out: dict[uuid.UUID, list[uuid.UUID]] = {}
    for rid, uid in rows:
        out.setdefault(rid, []).append(uid)
    return {r: u[0] for r, u in out.items() if len(u) == 1}


async def _of_other_apps(db: AsyncSession, user: User) -> dict[uuid.UUID, BridgePerson]:
    q = select(BridgeChat.room_id, BridgePerson).join(BridgePerson, BridgePerson.id == BridgeChat.person_id).join(Room, Room.id == BridgeChat.room_id).where(BridgeChat.user_id == user.id, BridgeChat.is_group.is_(False), Room.archived_at.is_(None))
    return {rid: p for rid, p in (await db.execute(q)).all()}


async def joins(db: AsyncSession, user_id: uuid.UUID) -> dict[str, str]:
    return {str(r): str(k) for r, k in (await db.execute(select(BridgeJoin.room_id, BridgeJoin.person_key).where(BridgeJoin.user_id == user_id))).all()}


def _pair(a: uuid.UUID | str, b: uuid.UUID | str) -> str:
    return "|".join(sorted((str(a), str(b))))


async def suggest(db: AsyncSession, user: User) -> list[dict[str, Any]]:
    """Chats that may be with one person: one of Rooms and one of another app,
    or two of different apps. The surest first; never one they said no to."""
    from app.people.directory import directory

    ours, theirs = await _two_of_us(db, user), await _of_other_apps(db, user)
    if not theirs:
        return []
    joined = await joins(db, user.id)
    no = set((await modes.prefs(db, user.id)).not_same or [])
    called = await names.of(db, user, ours.values())
    contacts = {p.user.id: p.contact for p in await directory(db, user) if p.user is not None and p.contact}
    country = L.home_country({"contacts": list(contacts.values())}, user)
    out = []

    def offer(a: uuid.UUID, b: uuid.UUID, why: str | None, name: str) -> None:
        if why and _pair(a, b) not in no and not (str(a) in joined and joined.get(str(a)) == joined.get(str(b))):
            # One chat of each app per person: a second "Sam" there is another Sam.
            if not (_apps(a) & _apps(b)):
                out.append({"rooms": [str(a), str(b)], "why": why, "name": name})

    app_of = {**{r: "rooms" for r in ours}, **{r: p.app for r, p in theirs.items()}}

    def _apps(r: uuid.UUID) -> set[str]:
        k = joined.get(str(r))
        return {app_of[r]} | {app_of[uuid.UUID(o)] for o, ok in joined.items() if k and ok == k and uuid.UUID(o) in app_of}

    for rid, p in theirs.items():
        for mine, uid in ours.items():
            c, n = contacts.get(uid), called.get(uid)
            why = (_sure(c, p, country) if c else None) or ("name" if n and _same_name(n.full, p.name) else None)
            offer(mine, rid, why, p.name)
        for rid2, p2 in theirs.items():
            if str(rid) < str(rid2) and p.app != p2.app:
                same = L.strong_keys(_card(p), country) & L.strong_keys(_card(p2), country)
                offer(rid, rid2, "number" if same else "name" if _same_name(p.name, p2.name) else None, p.name)
    out.sort(key=lambda s: s["why"] == "name")
    return out[:20]


async def join(db: AsyncSession, user: User, room_ids: list[uuid.UUID]) -> None:
    """These chats are one person. Only chats of yours with one other person."""
    ours, theirs = await _two_of_us(db, user), await _of_other_apps(db, user)
    ids = list(dict.fromkeys(room_ids))
    if len(ids) < 2 or any(i not in ours and i not in theirs for i in ids):
        raise core.not_found("Chat")
    rows = (await db.execute(select(BridgeJoin).where(BridgeJoin.user_id == user.id))).scalars().all()
    keys = {r.person_key for r in rows if r.room_id in ids}
    whole = set(ids) | {r.room_id for r in rows if r.person_key in keys}
    apps = ["rooms" if i in ours else theirs[i].app for i in whole if i in ours or i in theirs]
    if len(apps) != len(set(apps)):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="One person has one chat of each app. Take the other one out first.")
    key = next(iter(keys), uuid.uuid4())
    await db.execute(delete(BridgeJoin).where(BridgeJoin.user_id == user.id, BridgeJoin.room_id.in_(whole)))
    for i in whole:
        db.add(BridgeJoin(user_id=user.id, room_id=i, person_key=key))
    prefs = await modes.prefs(db, user.id)
    prefs.not_same = [n for n in prefs.not_same or [] if not set(n.split("|")) <= {str(i) for i in whole}]
    await db.commit()


async def split(db: AsyncSession, user: User, room_id: uuid.UUID) -> None:
    """Take one chat out again. It isn't proposed anew."""
    j = await db.get(BridgeJoin, (user.id, room_id))
    if j is None:
        return
    rest = [r for r in (await db.execute(select(BridgeJoin).where(BridgeJoin.user_id == user.id, BridgeJoin.person_key == j.person_key))).scalars() if r.room_id != room_id]
    await db.delete(j)
    if len(rest) == 1:
        await db.delete(rest[0])
    await _never(db, user, [(room_id, r.room_id) for r in rest])
    await db.commit()


async def _never(db: AsyncSession, user: User, pairs: list[tuple[uuid.UUID, uuid.UUID]]) -> None:
    prefs = await modes.prefs(db, user.id)
    prefs.not_same = list(dict.fromkeys([*(prefs.not_same or []), *(_pair(a, b) for a, b in pairs)]))[-500:]


async def not_same(db: AsyncSession, user: User, a: uuid.UUID, b: uuid.UUID) -> None:
    await _never(db, user, [(a, b)])
    await db.commit()
