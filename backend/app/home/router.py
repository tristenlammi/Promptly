"""Promptly Home for the people who live there (``/api/home``).

Off for the whole server until an admin turns it on (``app_settings.
home_enabled``); until then everything here is a 404. A home's devices are
seen only by its members: not by other homes, and not by an admin.

A home is connected to somebody's own Home Assistant (``connection.py``).
Its access token comes in once, is sealed, and never goes out again: not in
an answer, a log line or an error.
"""
from __future__ import annotations

import asyncio
import base64
import re
import time
import uuid
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, Field, SecretStr, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db
from app.net.internal_hosts import may_reach_private_network

from . import access, connection, history, manage, ours, pin, relay, undo
from .models import Home, HomeBox, HomeMember

router = APIRouter()

OFF = "Promptly Home isn't turned on"
MAX_HOMES = 5
AWAY = "Home Assistant can't be reached right now. Check it's running."
NO_ANSWER = "Home Assistant didn't answer. Check it's running, then try again."


async def enabled(db: AsyncSession) -> bool:
    from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings

    row = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
    return bool(row is not None and getattr(row, "home_enabled", False))


async def _on(db: AsyncSession = Depends(get_db)) -> None:
    if not await enabled(db):
        raise HTTPException(status.HTTP_404_NOT_FOUND, OFF)


async def _try_limit(request: Request) -> None:
    from limits import parse

    from app.rate_limit import rate_limit

    await rate_limit(parse("10/minute"), bucket="home_connect")(request)


async def _act_limit(request: Request) -> None:
    from limits import parse

    from app.rate_limit import rate_limit

    await rate_limit(parse("240/minute"), bucket="home_act")(request)


@router.get("/available")
async def available(db: AsyncSession = Depends(get_db), _user: User = Depends(get_current_user)) -> dict[str, bool]:
    return {"available": await enabled(db)}


# ------------------------------------------------------------------ reading


async def _membership(db: AsyncSession, user: User, home_id: uuid.UUID) -> HomeMember:
    """This person's place in this home, or a 404 that says nothing about
    whether the home exists."""
    row = await db.get(HomeMember, (home_id, user.id))
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Home not found")
    return row


def _name(u: User) -> str:
    return (getattr(u, "display_name", None) or getattr(u, "full_name", None) or u.username or "").strip() or u.username


async def _devices(db: AsyncSession, home_id: uuid.UUID) -> dict[str, Any]:
    box = (await db.execute(select(HomeBox).where(HomeBox.home_id == home_id))).scalar_one_or_none()
    boxes: list[dict[str, Any]] = []
    entities: list[dict[str, Any]] = []
    areas: list[dict[str, str]] = []
    shows = None
    if box is not None:
        live, ents, areas = relay.view(box)
        known = ours.read(box.ours)
        shows = ours.shows(known, areas, ents)
        boxes.append(
            {
                "id": str(box.id),
                "name": "Home Assistant",
                "online": live,
                "last_seen_at": box.last_seen_at.isoformat() if box.last_seen_at else None,
                "added_at": box.created_at.isoformat() if box.created_at else None,
                # Why it isn't connected, in words.
                "trouble": None if live else connection.trouble(box.id),
                "waits": not live and connection.waits(box.id),
            }
        )
        entities = [
            {
                **e,
                "box_id": str(box.id),
                "online": live,
                "can_switch": relay.switchable(e),
                # "This is a door" can be said of it (or was). Not of a
                # group that's one because of what's in it.
                "markable": ours.markable(known, e),
                # Unlocking, or opening a garage door: the page asks first
                # (and so must anything that acts for a person later).
                "careful": relay.ask_first(e),
            }
            for e in ents
        ]
        entities.sort(key=lambda e: (str(e.get("area") or "~"), str(e.get("name") or "").lower()))
    return {
        "rev": relay.rev(home_id),
        "boxes": boxes,
        "areas": [{"id": a["id"], "name": a["name"]} for a in areas],
        "entities": entities,
        # What each room's numbers come from (``ours.shows``).
        "shows": shows or {"rooms": {}, "home": ours.shows(ours.read(None), [], [])["home"]},
        # Whether the home asks for a PIN to unlock or open (never the PIN).
        "pin": await pin.is_set(db, home_id),
        # The server's clock, which "changed at" (``at``) is told by.
        "now": int(time.time()),
    }


@router.get("", dependencies=[Depends(_on)])
async def my_homes(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    mine = (
        await db.execute(
            select(Home, HomeMember.role)
            .join(HomeMember, HomeMember.home_id == Home.id)
            .where(HomeMember.user_id == user.id)
            .order_by(Home.created_at)
        )
    ).all()
    homes: list[dict[str, Any]] = []
    for home, role in mine:
        members = (
            await db.execute(
                select(User, HomeMember.role)
                .join(HomeMember, HomeMember.user_id == User.id)
                .where(HomeMember.home_id == home.id)
                .order_by(HomeMember.created_at)
            )
        ).all()
        homes.append(
            {
                "id": str(home.id),
                "name": home.name,
                "role": role,
                # Owners and co-owners look after the home; members use it.
                "can_manage": manage.can_manage(role),
                "members": [{"id": str(u.id), "name": _name(u), "username": u.username, "role": r} for u, r in members],
                **await _devices(db, home.id),
            }
        )
    # ``near``: this person may connect an address on the server's own network.
    return {"homes": homes, "near": may_reach_private_network(user)}


@router.get("/{home_id}/state", dependencies=[Depends(_on)])
async def state(
    home_id: uuid.UUID,
    after: int = Query(default=-1, ge=-1),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """What the page asks every couple of seconds while it's in front:
    nothing but the number when nothing changed."""
    await _membership(db, user, home_id)
    now = relay.rev(home_id)
    if after == now:
        return {"rev": now, "changed": False}
    return {"changed": True, **await _devices(db, home_id)}


# ------------------------------------------------------------------ connecting Home Assistant


class ConnectBody(BaseModel):
    # An answer about a missing or wrong part repeats what was sent, so here
    # nothing is ever missing or of the wrong kind: it's just empty.
    address: str = ""
    token: SecretStr = SecretStr("")

    @field_validator("address", "token", mode="before")
    @classmethod
    def _text(cls, v: Any) -> Any:
        return v if isinstance(v, str) else ""


class FirstBody(ConnectBody):
    # Into a home they already have; otherwise a new one is made.
    home_id: uuid.UUID | None = None


async def _tried(body: ConnectBody, *, private: bool) -> tuple[str, str]:
    """The address as it's kept and the token, once they've worked."""
    token = "".join(body.token.get_secret_value().split())
    try:
        address = connection.tidy(body.address[:500])
        await connection.try_out(address, token, private=private)
    except connection.Trouble as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(e)) from None
    return address, token


TRYING = [Depends(_on), Depends(_try_limit)]


@router.post("/connect", dependencies=TRYING)
async def connect(body: FirstBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, str]:
    """Sign in to it once, and if that works keep it."""
    home_id = body.home_id
    if home_id is not None:
        await _manager(db, user, home_id)
        if (await db.execute(select(HomeBox.id).where(HomeBox.home_id == home_id))).first() is not None:
            raise HTTPException(status.HTTP_409_CONFLICT, "This home already has a Home Assistant connected.")
    elif len((await db.execute(select(HomeMember.home_id).where(HomeMember.user_id == user.id))).all()) >= MAX_HOMES:
        raise HTTPException(status.HTTP_409_CONFLICT, "That's the most homes one person can be in.")
    private = may_reach_private_network(user)
    await db.commit()  # nothing holds a database connection while it's tried
    address, token = await _tried(body, private=private)
    if home_id is None:
        home = Home(name=f"{_name(user)}'s home", owner_id=user.id)
        db.add(home)
        await db.flush()
        db.add(HomeMember(home_id=home.id, user_id=user.id, role="owner"))
        home_id = home.id
    try:
        box_id = (await connection.connect(db, home_id, user, address, token)).id
        await db.commit()
    except IntegrityError:  # two at once, or the home went meanwhile
        await db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "This home already has a Home Assistant connected.") from None
    connection.start(box_id)
    relay.bump(home_id)
    return {"home_id": str(home_id), "box_id": str(box_id)}


@router.get("/{home_id}/boxes/{box_id}/connection", dependencies=[Depends(_on)])
async def where(home_id: uuid.UUID, box_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """Where it is and how it's going. Never the token."""
    box = await _box_to_set_up(db, user, home_id, box_id)
    return {"address": box.address, "trouble": None if relay.ready(box_id) else connection.trouble(box_id)}


@router.put("/{home_id}/boxes/{box_id}/connection", dependencies=TRYING)
async def change_connection(home_id: uuid.UUID, box_id: uuid.UUID, body: ConnectBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, bool]:
    """A new token, or a new address. The token is always typed again: the
    saved one is never sent to an address somebody has just typed.
    Automations that open something have to be allowed again."""
    await _box_to_set_up(db, user, home_id, box_id)
    private = may_reach_private_network(user)
    await db.commit()
    address, token = await _tried(body, private=private)
    box = await db.get(HomeBox, box_id, populate_existing=True)
    if box is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    await connection.change(db, box, user, address, token)
    await db.commit()
    await db.close()
    await connection.stop(box_id)
    connection.start(box_id)
    relay.bump(home_id)
    return {"ok": True}


@router.delete("/{home_id}/boxes/{box_id}", dependencies=[Depends(_on)])
async def disconnect(home_id: uuid.UUID, box_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, bool]:
    """The token and what was known about the devices are forgotten. The home,
    its people, their pages and its automations stay. Home Assistant is told
    nothing and keeps everything."""
    box = await _box_to_set_up(db, user, home_id, box_id)
    await connection.forget(db, box)
    await db.commit()
    await db.close()
    await connection.stop(box_id)
    relay.bump(home_id)
    return {"ok": True}


# ------------------------------------------------------------------ switching things


class ActBody(BaseModel):
    box_id: uuid.UUID
    entity_id: str = Field(min_length=3, max_length=200, pattern=r"^[a-z0-9_]+\.[a-z0-9_]+$")
    action: str = Field(max_length=24)
    # What goes with it: a brightness, a temperature, a mode…
    value: Any = None
    # "Yes, unlock it": asked for by the page before a lock or a garage door.
    confirm: bool = False
    # The home's PIN, when it has one and this unlocks or opens something.
    pin: SecretStr = SecretStr("")


@router.post("/{home_id}/act", dependencies=[Depends(_on), Depends(_act_limit)])
async def act(home_id: uuid.UUID, body: ActBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """Switch or set one device. ``undo`` comes back after a scene: a token
    for putting the lights as they were (``undo.py``)."""
    await _membership(db, user, home_id)
    box = await db.get(HomeBox, body.box_id)
    if box is None or box.home_id != home_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Device not found")
    domain = body.entity_id.split(".", 1)[0]
    if body.action not in relay.ACTIONS.get(domain, ()):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That can't be done from here yet.")
    live = relay.ready(box.id)
    entity = live.entities.get(body.entity_id) if live is not None else None
    if live is None or entity is None:
        raise HTTPException(status.HTTP_409_CONFLICT, AWAY)
    if relay.already(entity, body.action):
        return {"ok": True}
    if not relay.can_do(entity, body.action):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, relay.cant(entity))
    try:
        value = relay.clean_value(domain, body.action, body.value, entity, live.entities)
    except ValueError as e:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"That needs {e}.") from e
    box_id, user_id = box.id, user.id
    if relay.needs_confirm(entity, body.action):
        if not body.confirm:
            raise HTTPException(status.HTTP_428_PRECONDITION_REQUIRED, "Say you're sure first.")
        await _with_pin(db, home_id, user_id, body.pin)
    was = undo.before_scene(live, entity) if domain == "scene" else {}
    await _ask_box(db, box_id, "do", {"entity": body.entity_id, "action": body.action, "value": value})
    token = undo.keep(home_id, user_id, {box_id: was}) if was else None
    return {"ok": True, "undo": token} if token else {"ok": True}


async def _with_pin(db: AsyncSession, home_id: uuid.UUID, user_id: uuid.UUID, typed: SecretStr) -> None:
    """Goes on only when the home has no PIN, or this is it."""
    if not await pin.is_set(db, home_id):
        return
    if not typed.get_secret_value():
        raise HTTPException(status.HTTP_428_PRECONDITION_REQUIRED, pin.NEEDED)
    try:
        await pin.check(db, home_id, user_id, typed.get_secret_value())
    except pin.Wait as e:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, str(e)) from None
    except pin.Wrong as e:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(e)) from None


class UndoBody(BaseModel):
    token: str = Field(min_length=8, max_length=40)


@router.post("/{home_id}/undo", dependencies=[Depends(_on), Depends(_act_limit)])
async def put_back(home_id: uuid.UUID, body: UndoBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """Lights as they were before a scene, or before a room or the home was
    switched. Never unlocks or opens anything (``undo.py``)."""
    await _membership(db, user, home_id)
    kept = undo.take(body.token, home_id, user.id)
    if kept is None:
        raise HTTPException(status.HTTP_410_GONE, "It's too late to undo that.")
    await db.close()
    done, failed = await undo.put_back(kept)
    if failed and not done:
        raise HTTPException(status.HTTP_504_GATEWAY_TIMEOUT, "Home Assistant didn't answer, so nothing was put back.")
    return {"ok": True, "put_back": done, "failed": failed}


@router.post("/{home_id}/lights/off", dependencies=[Depends(_on), Depends(_act_limit)])
async def lights_off(home_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """Every light in the home, off."""
    await _membership(db, user, home_id)
    user_id = user.id
    box_id = (await db.execute(select(HomeBox.id).where(HomeBox.home_id == home_id))).scalar_one_or_none()
    await db.close()
    live = relay.ready(box_id) if box_id is not None else None
    if box_id is None or live is None:
        raise HTTPException(status.HTTP_409_CONFLICT, AWAY)
    lit = [live.entities[i] for i in relay.all_lights(live) if live.entities[i].get("state") == "on"]
    was: dict[uuid.UUID, undo.Before] = {box_id: {e["id"]: e for e in lit[: undo.MAX_THINGS]}}
    rooms: dict[str, list[str]] = {}
    for e in lit:
        rooms.setdefault(str(e.get("area") or ""), []).append(e["id"])
    asks = [relay.request(box_id, "room.lights", {"entities": ids, "action": "turn_off"}) for ids in rooms.values()]
    done = await asyncio.gather(*asks, return_exceptions=True)
    if asks and all(isinstance(d, BaseException) for d in done):
        if isinstance(done[0], relay.BoxSaidNo):
            raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(done[0]))
        raise HTTPException(status.HTTP_504_GATEWAY_TIMEOUT, NO_ANSWER)
    return {"ok": True, "failed": sum(isinstance(d, BaseException) for d in done), "undo": undo.keep(home_id, user_id, was)}


@router.get("/{home_id}/boxes/{box_id}/art/{entity_id}", dependencies=[Depends(_on), Depends(_act_limit)])
async def art(home_id: uuid.UUID, box_id: uuid.UUID, entity_id: str, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> Response:
    """The picture of what a speaker is playing. Home Assistant fetches it; only a
    small image of a kind we know comes back, and never as anything else."""
    box = await _box_of(db, user, home_id, box_id)
    live = relay.ready(box.id)
    entity = live.entities.get(entity_id) if live is not None and re.match(r"^media_player\.[a-z0-9_]+$", entity_id) else None
    if entity is None or not (entity.get("x") or {}).get("art"):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No picture")
    try:
        got = await _ask_box(db, box.id, "art", {"entity": entity_id})
        kind = str((got or {}).get("type") or "")
        data = base64.b64decode(str((got or {}).get("b64") or ""), validate=True)
    except (HTTPException, ValueError):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No picture") from None
    if kind not in relay.ART_TYPES or not data or len(data) > relay.ART_MAX:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No picture")
    return Response(content=data, media_type=kind, headers={"Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'"})


async def _history_limit(request: Request) -> None:
    from limits import parse

    from app.rate_limit import rate_limit

    await rate_limit(parse("120/minute"), bucket="home_history")(request)


@router.get("/{home_id}/boxes/{box_id}/history/{entity_id}", dependencies=[Depends(_on), Depends(_history_limit)])
async def past(
    home_id: uuid.UUID, box_id: uuid.UUID, entity_id: str,
    span: Literal["day", "week", "month"] = Query("day", alias="range"),
    db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """What one of the home's devices said over the last day, week or month,
    ready for a graph (``history.py`` says how it looks)."""
    box = await _box_of(db, user, home_id, box_id)
    live = relay.ready(box.id)
    if live is None:
        raise HTTPException(status.HTTP_409_CONFLICT, AWAY)
    entity = live.entities.get(entity_id)
    if entity is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Device not found")
    if not history.allowed(entity, span):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, history.NOT_THIS)
    await db.close()  # the wait holds no database connection
    try:
        return await history.look(box_id, entity_id, span)
    except relay.BoxOffline as e:
        raise HTTPException(status.HTTP_504_GATEWAY_TIMEOUT, NO_ANSWER) from e
    except relay.BoxSaidNo as e:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(e)) from e


async def _ask_box(db: AsyncSession, box_id: uuid.UUID, op: str, args: dict[str, Any], *, timeout: float = relay.CALL_S) -> Any:
    """One question to Home Assistant. The wait mustn't hold a database connection,
    so the session is closed first: do every check before calling this."""
    await db.close()
    try:
        return await relay.request(box_id, op, args, timeout=timeout)
    except relay.BoxOffline as e:
        raise HTTPException(status.HTTP_504_GATEWAY_TIMEOUT, NO_ANSWER) from e
    except relay.BoxSaidNo as e:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(e)) from e


# ------------------------------------------------------------------ looking after a home


OWNER_ONLY = "Only the home's owner can do that."
RUNS_IT_ONLY = access.ONLY_MANAGER


async def _owner(db: AsyncSession, user: User, home_id: uuid.UUID) -> Home:
    """Choosing co-owners, passing the home on, deleting it."""
    member = await _membership(db, user, home_id)
    if member.role != manage.OWNER:
        raise HTTPException(status.HTTP_403_FORBIDDEN, OWNER_ONLY)
    home = await db.get(Home, home_id)
    assert home is not None
    return home


async def _manager(db: AsyncSession, user: User, home_id: uuid.UUID) -> Home:
    """Looking after the home: the owner, or a co-owner the owner picked."""
    member = await _membership(db, user, home_id)
    if not manage.can_manage(member.role):
        raise HTTPException(status.HTTP_403_FORBIDDEN, RUNS_IT_ONLY)
    home = await db.get(Home, home_id)
    assert home is not None
    return home


class HomePatch(BaseModel):
    name: str = Field(min_length=1, max_length=80)


@router.patch("/{home_id}", dependencies=[Depends(_on)])
async def rename_home(home_id: uuid.UUID, body: HomePatch, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, bool]:
    home = await _manager(db, user, home_id)
    home.name = body.name.strip()
    await db.commit()
    relay.bump(home_id)
    return {"ok": True}


class MemberBody(BaseModel):
    username: str = Field(min_length=1, max_length=64)


@router.post("/{home_id}/members", dependencies=[Depends(_on)])
async def add_member(home_id: uuid.UUID, body: MemberBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, bool]:
    await _manager(db, user, home_id)
    other = (await db.execute(select(User).where(User.username == body.username.strip().lstrip("@")))).scalar_one_or_none()
    if other is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Nobody here has that username.")
    row = await db.get(HomeMember, (home_id, other.id))
    if row is None:
        count = len((await db.execute(select(HomeMember.home_id).where(HomeMember.user_id == other.id))).all())
        if count >= MAX_HOMES:
            raise HTTPException(status.HTTP_409_CONFLICT, "They're already in as many homes as one person can be.")
        db.add(HomeMember(home_id=home_id, user_id=other.id, role="member"))
    await db.commit()
    relay.bump(home_id)
    return {"ok": True}


@router.delete("/{home_id}/members/{user_id}", dependencies=[Depends(_on)])
async def remove_member(home_id: uuid.UUID, user_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, bool]:
    """Anyone but the owner can leave. The owner removes anyone; a co-owner
    removes members (not the owner, and not another co-owner). The owner
    goes by passing the home on or deleting it."""
    me = await _membership(db, user, home_id)
    row = await db.get(HomeMember, (home_id, user_id)) if user_id != user.id else me
    if user_id != user.id:
        if not manage.can_manage(me.role):
            raise HTTPException(status.HTTP_403_FORBIDDEN, RUNS_IT_ONLY)
        if row is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "They aren't in this home.")
        if me.role != manage.OWNER and row.role != manage.MEMBER:
            raise HTTPException(status.HTTP_403_FORBIDDEN, OWNER_ONLY)
    assert row is not None
    if row.role == manage.OWNER:
        raise HTTPException(status.HTTP_409_CONFLICT, "The owner can't just leave. Pass the home to someone in it, or delete it.")
    await db.delete(row)
    await db.commit()
    relay.bump(home_id)
    return {"ok": True}


class RoleBody(BaseModel):
    role: str = Field(pattern=r"^(coowner|member)$")


@router.patch("/{home_id}/members/{user_id}", dependencies=[Depends(_on)])
async def set_role(home_id: uuid.UUID, user_id: uuid.UUID, body: RoleBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, bool]:
    """The owner makes someone a co-owner, or takes that back."""
    await _owner(db, user, home_id)
    row = await db.get(HomeMember, (home_id, user_id))
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "They aren't in this home.")
    if row.role == manage.OWNER:
        raise HTTPException(status.HTTP_409_CONFLICT, "That's the owner. To change the owner, pass the home on.")
    row.role = body.role
    await db.commit()
    relay.bump(home_id)
    return {"ok": True}


class PassBody(BaseModel):
    user_id: uuid.UUID
    # Stay on as a co-owner, or leave the home as well.
    leave: bool = False


@router.put("/{home_id}/owner", dependencies=[Depends(_on)])
async def pass_home(home_id: uuid.UUID, body: PassBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, bool]:
    """The owner hands the home to someone in it."""
    home = await _owner(db, user, home_id)
    try:
        await manage.pass_on(db, home, body.user_id, stay=not body.leave)
    except LookupError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "They aren't in this home.") from None
    await db.commit()
    relay.bump(home_id)
    return {"ok": True}


@router.delete("/{home_id}", dependencies=[Depends(_on)])
async def delete_home(home_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, bool]:
    """The owner deletes the home: everyone is out of it, and its Home
    Assistant is disconnected, with everything in it left as it is."""
    home = await _owner(db, user, home_id)
    box_id = await manage.delete_home(db, home)
    await db.commit()
    await db.close()
    await manage.after_delete(home_id, box_id)
    return {"ok": True}


# ------------------------------------------------------------------ the home's devices
#
# Names and rooms are Home Assistant's own, and are changed there. What's set
# here is kept by Promptly (``ours.py``) and is the same for everyone in the
# home: the order of the rooms, what each card shows, and "this is a door".


async def _setup_limit(request: Request) -> None:
    from limits import parse

    from app.rate_limit import rate_limit

    await rate_limit(parse("120/minute"), bucket="home_setup")(request)


async def _box_of(db: AsyncSession, user: User, home_id: uuid.UUID, box_id: uuid.UUID) -> HomeBox:
    """The connection of a home this person is in: for using the home."""
    await _membership(db, user, home_id)
    box = await db.get(HomeBox, box_id)
    if box is None or box.home_id != home_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    return box


async def _box_to_set_up(db: AsyncSession, user: User, home_id: uuid.UUID, box_id: uuid.UUID) -> HomeBox:
    """The connection of a home this person looks after (owner or co-owner)."""
    await _manager(db, user, home_id)
    box = await db.get(HomeBox, box_id)
    if box is None or box.home_id != home_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    return box


# A room's id, as Home Assistant makes them.
_ID = r"^[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}$"
SETUP = [Depends(_on), Depends(_setup_limit)]


async def _keep_here(db: AsyncSession, box: HomeBox, change: Any) -> None:
    """Change what Promptly keeps about this home's devices: ``change`` takes
    what's stored and gives what to store."""
    row = await db.get(HomeBox, box.id, with_for_update=True, populate_existing=True)
    assert row is not None
    try:
        row.ours = change(row.ours)
    except ValueError as e:
        await db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, str(e)) from None
    known, home_id = row.ours, row.home_id
    await db.commit()
    relay.redress(box.id, known)
    relay.bump(home_id)


class OrderBody(BaseModel):
    order: list[str] = Field(max_length=300)


@router.put("/{home_id}/boxes/{box_id}/rooms/order", dependencies=SETUP)
async def order_rooms(home_id: uuid.UUID, box_id: uuid.UUID, body: OrderBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, bool]:
    """The order rooms are shown in, for everyone in the home."""
    box = await _box_to_set_up(db, user, home_id, box_id)
    if any(not re.match(_ID, a) for a in body.order):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That order can't be saved.")
    await _keep_here(db, box, lambda raw: ours.order_rooms(raw, body.order))
    return {"ok": True}


class ShowsBody(BaseModel):
    # A room's id; "" is the whole home (the facts and the headline).
    area: str = Field(max_length=80)
    what: str = Field(max_length=16)
    # A device's id, "" for nothing, null for "as it comes"; or the list of what's left out.
    value: str | list[str] | None = None


@router.put("/{home_id}/boxes/{box_id}/shows", dependencies=SETUP)
async def choose_shows(home_id: uuid.UUID, box_id: uuid.UUID, body: ShowsBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, bool]:
    """What one value on the page comes from (``ours.choose``), for everyone
    in the home."""
    box = await _box_to_set_up(db, user, home_id, box_id)
    _live, entities, areas = relay.view(box)
    if body.area and not any(a["id"] == body.area for a in areas):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Room not found")
    by = {e["id"]: e for e in entities}
    picked = [body.value] if isinstance(body.value, str) and body.value else body.value if isinstance(body.value, list) else []
    before = ours.read(box.ours)["shows"]
    had = (before["rooms"].get(body.area) or {} if body.area else before["home"]).get(body.what) or []
    # (One that was left out and is gone from the home may stay left out.)
    if any(i not in had and (i not in by or not ours.fits(body.what, by[i])) for i in picked):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That device can't be used for this.")
    await _keep_here(db, box, lambda raw: ours.choose(raw, body.area, body.what, body.value))
    return {"ok": True}


class LightsBody(BaseModel):
    """On or off; or how bright (which switches on, of course)."""

    on: bool | None = None
    bri: int | None = Field(default=None, ge=1, le=100)


@router.post("/{home_id}/boxes/{box_id}/rooms/{area_id}/lights", dependencies=[Depends(_on), Depends(_act_limit)])
async def room_lights(home_id: uuid.UUID, box_id: uuid.UUID, area_id: str, body: LightsBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """All of a room's lights, on or off, or its lit ones to one brightness."""
    if body.on is None and body.bri is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Say on, off or how bright.")
    box = await _box_of(db, user, home_id, box_id)
    user_id = user.id
    live = relay.ready(box.id)
    if live is None:
        raise HTTPException(status.HTTP_409_CONFLICT, AWAY)
    lights = relay.lights_in(live, area_id)
    if not lights:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "There are no lights in that room.")
    was = undo.note(live, area=area_id)
    if body.bri is None or body.on is False:
        await _ask_box(db, box.id, "room.lights", {"entities": lights, "action": "turn_on" if body.on else "turn_off"})
    else:
        await _ask_box(db, box.id, "room.dim", {"entities": lights, "bri": body.bri})
    return {"ok": True, "undo": undo.keep(home_id, user_id, {box_id: was})}


class DoorBody(BaseModel):
    entity_id: str = Field(min_length=3, max_length=200, pattern=r"^[a-z0-9_]+\.[a-z0-9_]+$")
    on: bool
    # The home's PIN, to stop treating it as a door.
    pin: SecretStr = SecretStr("")


@router.put("/{home_id}/boxes/{box_id}/door", dependencies=[Depends(_on), Depends(_act_limit)])
async def mark_door(home_id: uuid.UUID, box_id: uuid.UUID, body: DoorBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, bool]:
    """"This is a door": a garage door, gate or door that's wired as a plain
    switch, or a cover that doesn't say what it is. From then on it's an
    entrance everywhere. Taking that back lowers the guard, so it takes the
    home's PIN where there is one."""
    box = await _box_to_set_up(db, user, home_id, box_id)
    found = next((e for e in relay.view(box)[1] if e["id"] == body.entity_id), None)
    marked = body.entity_id in ours.read(box.ours)["doors"]
    if found is None and not (marked and not body.on):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Device not found")
    if body.on and (found is None or found["domain"] not in ours.MARKABLE or ours.plain_entrance(found)):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That can't be said of this device.")
    if marked and not body.on:
        await _with_pin(db, home_id, user.id, body.pin)
    await _keep_here(db, box, lambda raw: ours.mark_door(raw, body.entity_id, body.on))
    return {"ok": True}
