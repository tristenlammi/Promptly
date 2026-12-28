"""Connecting a Home Assistant somebody already has (``/api/home/own`` and
``/api/home/{home}/boxes/{box}/own``; what happens then: ``own.py``), and
opening the bundled one's own screens on the home network.

Both are for whoever looks after the home. The access token comes in, is
sealed, and never goes out again: not in an answer, a log line or an error.
Letting one go is taking its box out of the home (``router.release_box``).
"""
from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, SecretStr
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db
from app.net.internal_hosts import may_reach_private_network

from . import builtin, own, relay
from .models import Home, HomeBox, HomeMember, HomeOwn
from .router import MAX_HOMES, _ask_box, _box_to_set_up, _manager, _name, _on, _with_pin

router = APIRouter()


async def _try_limit(request: Request) -> None:
    from limits import parse

    from app.rate_limit import rate_limit

    await rate_limit(parse("10/minute"), bucket="home_own")(request)


TRYING = [Depends(_on), Depends(_try_limit)]


class OwnBody(BaseModel):
    # Everything has a default, so an answer about a missing part never
    # repeats the parts that were there.
    address: str = ""
    token: SecretStr = SecretStr("")


class ConnectBody(OwnBody):
    # Into a home they already have; otherwise a new one is made.
    home_id: uuid.UUID | None = None


async def _tried(body: OwnBody, *, private: bool) -> tuple[str, str]:
    """The address as it's kept and the token, once they've worked."""
    token = "".join(body.token.get_secret_value().split())
    try:
        address = own.tidy(body.address[:500])
        await own.try_out(address, token, private=private)
    except own.Trouble as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(e)) from None
    return address, token


@router.post("/own", dependencies=TRYING)
async def connect(body: ConnectBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, str]:
    """Sign in to it once, and if that works keep it."""
    home_id = body.home_id
    if home_id is not None:
        await _manager(db, user, home_id)
        if (await db.execute(select(HomeOwn.box_id).where(HomeOwn.home_id == home_id).limit(1))).first() is not None:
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
    box = await own.connect(db, home_id, user, address, token)
    box_id = box.id
    await db.commit()
    own.start(box_id)
    relay.bump(home_id)
    return {"home_id": str(home_id), "box_id": str(box_id)}


async def _own(db: AsyncSession, user: User, home_id: uuid.UUID, box_id: uuid.UUID) -> tuple[HomeBox, HomeOwn]:
    box = await _box_to_set_up(db, user, home_id, box_id)
    row = await db.get(HomeOwn, box_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    return box, row


@router.get("/{home_id}/boxes/{box_id}/own", dependencies=[Depends(_on)])
async def where(home_id: uuid.UUID, box_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """Where it is and how it's going. Never the token."""
    _box, row = await _own(db, user, home_id, box_id)
    return {"address": row.address, "trouble": own.trouble(box_id)}


@router.put("/{home_id}/boxes/{box_id}/own", dependencies=TRYING)
async def change(home_id: uuid.UUID, box_id: uuid.UUID, body: OwnBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, bool]:
    """A new token, or a new address. The token is always typed again: the
    saved one is never sent to an address somebody has just typed."""
    await _own(db, user, home_id, box_id)
    private = may_reach_private_network(user)
    await db.commit()
    address, token = await _tried(body, private=private)
    row = await db.get(HomeOwn, box_id, populate_existing=True)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    await own.change(db, row, user, address, token)
    await db.commit()
    await db.close()
    await own.stop(box_id)
    own.start(box_id)
    relay.bump(home_id)
    return {"ok": True}


class OpenBody(BaseModel):
    on: bool = False
    # What they'll sign in to it with. Passed to Home Assistant and not kept.
    password: SecretStr = SecretStr("")
    # The home's PIN: there are no PINs in there, so opening it up is as good as one.
    pin: SecretStr = SecretStr("")


@router.put("/{home_id}/boxes/{box_id}/open", dependencies=TRYING)
async def open_up(home_id: uuid.UUID, box_id: uuid.UUID, body: OpenBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """Let the bundled Home Assistant's own screens be opened on the home
    network, or stop that. Off unless somebody asks for it, never from the
    internet, and behind its own sign-in (the connector's ``Door``)."""
    box = await _box_to_set_up(db, user, home_id, box_id)
    live = relay.link(box.id)
    if not builtin.is_builtin(box.id) or live is None or live.open is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "This isn't possible here.")
    if body.on:
        await _with_pin(db, home_id, user.id, body.pin)
    got = await _ask_box(db, box.id, "ha.open", {"on": body.on, "password": body.password.get_secret_value()}, timeout=relay.SETUP_S)
    live.open = relay.clean_open(got) or live.open
    relay.bump(home_id)
    return {"open": live.open}
