"""The home's PIN (``/api/home/{home}/pin``): is there one, set or change it,
turn it off. What it's for and what it guards: ``pin.py``.

Everyone in the home is told whether there is one (the page has to ask for
it). Setting, changing and turning it off is for whoever looks after the
home, and once there is one, only with it. Forgotten, they can prove it's
them with their own password or sign-in code instead.
"""
from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db

from . import pin, relay
from .router import _act_limit, _manager, _membership, _on

router = APIRouter()


class PinBody(BaseModel):
    # SecretStr: shown as stars wherever this is printed.
    pin: SecretStr = SecretStr("")
    current: SecretStr = SecretStr("")
    # Their password or sign-in code, when the PIN is forgotten.
    proof: SecretStr = SecretStr("")


def refused(e: Exception) -> HTTPException:
    if isinstance(e, pin.Wait):
        return HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, str(e))
    return HTTPException(status.HTTP_403_FORBIDDEN, str(e))


async def _may_change(db: AsyncSession, home_id: uuid.UUID, user: User, body: PinBody) -> None:
    if not await pin.is_set(db, home_id):
        return
    current, proof = body.current.get_secret_value(), body.proof.get_secret_value()
    if not current and not proof:
        raise HTTPException(status.HTTP_428_PRECONDITION_REQUIRED, "Type the PIN you have now.")
    try:
        if current:
            await pin.check(db, home_id, user.id, current)
        else:
            await pin.prove(db, home_id, user, proof)
    except (pin.Wrong, pin.Wait) as e:
        raise refused(e) from None


@router.get("/{home_id}/pin", dependencies=[Depends(_on)])
async def pin_status(home_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    await _membership(db, user, home_id)
    return {"set": await pin.is_set(db, home_id), "forgot": await pin.way_back(db, user)}


@router.put("/{home_id}/pin", dependencies=[Depends(_on), Depends(_act_limit)])
async def set_pin(home_id: uuid.UUID, body: PinBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, bool]:
    await _manager(db, user, home_id)
    typed = body.pin.get_secret_value()
    if not pin.SHAPE.match(typed):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, pin.RULES)
    await _may_change(db, home_id, user, body)
    await pin.save(db, home_id, typed)
    await db.commit()
    relay.bump(home_id)
    return {"set": True}


@router.post("/{home_id}/pin/off", dependencies=[Depends(_on), Depends(_act_limit)])
async def pin_off(home_id: uuid.UUID, body: PinBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, bool]:
    """(A POST: the PIN it takes goes in the body, never in an address.)"""
    await _manager(db, user, home_id)
    await _may_change(db, home_id, user, body)
    await pin.turn_off(db, home_id)
    await db.commit()
    relay.bump(home_id)
    return {"set": False}
