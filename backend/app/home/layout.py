"""Promptly Home: each person's own layout of a home's page.

A layout is a list of widgets (``widget.py``: a device, a room, some scenes,
a group of devices, music, the lights that are on, doors, batteries,
automations, and "everything else": the rooms with no widget of their own),
in order, each with a size, and with where it was put on each kind of screen
(``at``). One from before the page was a grid has no places: the page works
them out from the order and the sizes, and keeps them once something is
moved. It belongs to one person in one home: two people in a home each arrange their
own page.

It holds ids and the person's own titles, nothing a device reported, and the
server never looks the ids up: the page draws a widget from the home's
devices as it already has them (which are only ever that home's), so a
widget naming something that isn't in the home shows as "no longer in this
home" and nothing else. No row means the page as it comes.
"""
from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db

from .models import HomeLayout
from .router import _membership, _on
from .widget import Widget

router = APIRouter()

MAX_WIDGETS = 60
MAX_ITEMS_IN_ALL = 400


class LayoutBody(BaseModel):
    widgets: list[Widget] = Field(max_length=MAX_WIDGETS)


def _clean(widgets: list[Widget]) -> list[dict[str, Any]]:
    seen: set[str] = set()
    out: list[dict[str, Any]] = []
    items = 0
    for w in widgets:
        if w.id in seen:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Two widgets have the same id.")
        seen.add(w.id)
        items += len(w.items or [])
        out.append(w.model_dump(exclude_none=True))
    if items > MAX_ITEMS_IN_ALL:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "That's too many devices on one page.")
    return out


@router.get("/{home_id}/layout", dependencies=[Depends(_on)])
async def get_layout(home_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """``widgets`` is ``null`` until this person has customised this home's page."""
    await _membership(db, user, home_id)
    row = await db.get(HomeLayout, (home_id, user.id))
    return {"widgets": row.widgets if row is not None else None}


@router.put("/{home_id}/layout", dependencies=[Depends(_on)])
async def put_layout(home_id: uuid.UUID, body: LayoutBody, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    await _membership(db, user, home_id)
    widgets = _clean(body.widgets)
    row = await db.get(HomeLayout, (home_id, user.id))
    if row is None:
        db.add(HomeLayout(home_id=home_id, user_id=user.id, widgets=widgets))
    else:
        row.widgets = widgets
    await db.commit()
    return {"widgets": widgets}


@router.delete("/{home_id}/layout", dependencies=[Depends(_on)])
async def reset_layout(home_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    """Back to the page as it comes."""
    await _membership(db, user, home_id)
    row = await db.get(HomeLayout, (home_id, user.id))
    if row is not None:
        await db.delete(row)
        await db.commit()
    return {"widgets": None}
