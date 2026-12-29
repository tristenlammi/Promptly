"""House: one group of people everybody at home sees and can add to.

A card holds only what you'd write on the fridge: name, numbers, email,
address, birthday, picture. **What someone writes about a person never comes
here**: the things to remember, gift ideas, nudges, tags and logged calls stay
in that person's own Contacts file, on a contact whose ``house_id`` is the card.

"At home" is what ``home.py`` says: everybody with an account here but guests.
For anybody else House doesn't exist: :func:`cards` is empty and every route
here refuses.

Two ways a card is somebody in your list:

* you have no contact of your own for them: they show as they are, with the id
  ``house-<card>`` (:func:`virtual`), read-only until you write something;
* a contact of yours points at the card: your contact, with the card's details
  over it (:func:`overlay`), so a number someone corrects is right for everyone.

The rest of the server asks :func:`contacts_of` for "this person's contacts"
and gets both, so the House people can be called, written to and found too.
"""
from __future__ import annotations

import copy
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import DateTime, ForeignKey, Integer, delete, func, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.auth.models import User
from app.database import Base, get_db
from app.db_types import UUIDPKMixin

from .home import at_home, require_home

PREFIX = "house-"
MAX_CARDS = 500
#: How long a removed card can be put back.
KEEP = timedelta(days=30)

SCALARS = ("prefix", "first", "middle", "last", "suffix", "company", "title", "birthday", "photo", "promptly_user_id", "promptly_username")
LISTS = ("phones", "emails", "addresses", "websites")


class HouseContact(UUIDPKMixin, Base):
    __tablename__ = "house_contacts"

    data: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    rev: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    added_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    changed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    changed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    gone_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    gone_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)


# ------------------------------------------------------------------ cards and contacts


def clean(raw: dict[str, Any]) -> dict[str, Any]:
    """What may be shared of a contact, checked like any contact. Everything
    else about them is dropped here, whatever was sent."""
    from app.items.kinds.contacts.models import Contact

    sent = {k: raw.get(k) for k in (*SCALARS, *LISTS) if raw.get(k) is not None}
    full = Contact.model_validate({"id": "x", **sent}).model_dump(mode="json")
    out = {k: full[k] for k in (*SCALARS, *LISTS)}
    if not any(out[k] for k in ("first", "last", "company", "phones", "emails")):
        raise ValueError("Give them a name, a number or an email.")
    return out


def _key(kind: str, x: dict[str, Any]) -> str:
    from app.items.kinds.contacts import logic as L

    if kind == "addresses":
        return L.fold(f"{x.get('street', '')} {x.get('city', '')}")
    v = str(x.get("value") or "")
    return L.phone_key(v) or v if kind == "phones" else v.casefold().rstrip("/")


def _dropped(old: dict[str, Any], new: dict[str, Any]) -> list[str]:
    """Numbers and addresses the card had and no longer has: an old number on
    somebody's own contact then doesn't come back beside the new one."""
    out = list(old.get("former") or [])
    for kind in LISTS:
        now = {_key(kind, x) for x in new.get(kind, [])}
        out += [k for x in old.get(kind, []) if (k := _key(kind, x)) and k not in now]
    have = {_key(kind, x) for kind in LISTS for x in new.get(kind, [])}
    return [k for k in dict.fromkeys(out) if k not in have][-60:]


def virtual(card_id: uuid.UUID | str, card: dict[str, Any]) -> dict[str, Any]:
    """A card as a contact, for people who have none of their own for them."""
    from app.items.kinds.contacts.models import Contact

    data = {k: v for k, v in card.items() if k != "former"}
    return {**Contact(id="x").model_dump(mode="json"), **copy.deepcopy(data), "id": f"{PREFIX}{uuid.UUID(str(card_id)).hex}", "house_id": str(card_id)}


def overlay(mine: dict[str, Any], card: dict[str, Any]) -> dict[str, Any]:
    """Your contact with the card's details over it. Your own name for them
    stays, and so does a number only you have."""
    out = {**mine}
    named = any(mine.get(k) for k in ("first", "last"))
    for k in SCALARS:
        if card.get(k) and not (named and k in ("prefix", "first", "middle", "last", "suffix")):
            if k in ("promptly_user_id", "promptly_username") and (mine.get("promptly_user_id") or card.get("promptly_user_id") in (mine.get("not_user_ids") or [])):
                continue
            out[k] = card[k]
    former = set(card.get("former") or [])
    for kind in LISTS:
        shared = copy.deepcopy(card.get(kind) or [])
        have = {_key(kind, x) for x in shared}
        out[kind] = shared + [x for x in mine.get(kind) or [] if _key(kind, x) not in have | former]
    return out


async def cards(db: AsyncSession, viewer: User) -> dict[str, dict[str, Any]]:
    """Card id → its details, for everything in House now. Nothing for
    somebody who doesn't live here: every reader comes through this."""
    if not await at_home(db, viewer):
        return {}
    rows = await db.execute(select(HouseContact.id, HouseContact.data).where(HouseContact.gone_at.is_(None)).order_by(HouseContact.created_at).limit(MAX_CARDS))
    return {str(i): d for i, d in rows}


def _shown(c: dict[str, Any], house: dict[str, dict[str, Any]]) -> dict[str, Any]:
    if not c.get("house_id"):
        return c
    # Taken out of House since, or not theirs to see: just their own contact.
    return overlay(c, house[c["house_id"]]) if c["house_id"] in house else {**c, "house_id": ""}


def joined(contacts: list[dict[str, Any]], house: dict[str, dict[str, Any]], *, add: bool = True) -> list[dict[str, Any]]:
    """A person's contacts with House over them, and (``add``) the House
    people they have no contact of their own for."""
    used = {c.get("house_id") for c in contacts}
    out = [_shown(c, house) for c in contacts]
    return out + ([virtual(i, d) for i, d in house.items() if i not in used] if add else [])


async def contacts_of(db: AsyncSession, user: User) -> list[tuple[uuid.UUID, dict[str, Any]]]:
    """(their Contacts file, contact) for everyone in their contacts and in House."""
    from app.items import service as items

    house = await cards(db, user)
    rows = await items.list_items(db, user, "contacts", archives=False)
    out: list[tuple[uuid.UUID, dict[str, Any]]] = []
    for i, (row, doc) in enumerate(rows):
        out += [(row.id, c) for c in joined([c for c in (doc.data or {}).get("contacts", []) if c.get("id")], house, add=i == 0)]
    return out


async def find(db: AsyncSession, viewer: User, file_id: uuid.UUID, contact_id: str) -> dict[str, Any] | None:
    """One contact in a file the viewer may read, or a House person. Raises
    ``items.ItemNotFound`` for a file they can't."""
    from app.items import service as items

    row, doc, _access = await items.load(db, viewer, file_id)
    if doc.kind != "contacts":
        return None
    mine = (doc.data or {}).get("contacts", [])
    c = next((c for c in mine if c.get("id") == contact_id), None)
    house = await cards(db, viewer) if contact_id.startswith(PREFIX) or (c or {}).get("house_id") else {}
    if c is not None:
        return _shown(c, house)
    # Someone from House: your own contact for them if you've made one since.
    if row.user_id != viewer.id:
        return None
    return next((c for c in joined(mine, house) if c["id"] == contact_id or f"{PREFIX}{str(c.get('house_id') or '').replace('-', '')}" == contact_id), None)


# ------------------------------------------------------------------ routes

router = APIRouter()


class CardIn(BaseModel):
    card: dict[str, Any]
    #: The version this change was made on; the newer one comes back when it's old.
    rev: int | None = Field(default=None, ge=1)


def _out(row: HouseContact) -> dict[str, Any]:
    return {"id": str(row.id), "rev": row.rev, "card": {k: v for k, v in row.data.items() if k != "former"}, "former": row.data.get("former") or [],
            "added_by": str(row.added_by) if row.added_by else None, "gone_at": row.gone_at.isoformat() if row.gone_at else None}


def _checked(raw: dict[str, Any]) -> dict[str, Any]:
    try:
        return clean(raw)
    except ValidationError as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, detail=f"That isn't right: {e.errors()[0].get('msg')}") from e
    except ValueError as e:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail=str(e)) from e


async def _row(db: AsyncSession, card_id: uuid.UUID, *, gone: bool = False) -> HouseContact:
    row = await db.get(HouseContact, card_id, with_for_update=True, populate_existing=True)
    if row is None or (row.gone_at is not None) != gone:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="They're not in House any more.")
    return row


@router.get("")
async def everyone(db: AsyncSession = Depends(get_db), user: User = Depends(require_home)) -> dict[str, Any]:
    """Everybody in House, and who was taken out in the last 30 days."""
    _ = user
    since = datetime.now(timezone.utc) - KEEP
    rows = (await db.execute(select(HouseContact).where((HouseContact.gone_at.is_(None)) | (HouseContact.gone_at > since)).order_by(HouseContact.created_at).limit(2 * MAX_CARDS))).scalars().all()
    return {"people": [_out(r) for r in rows if r.gone_at is None], "gone": [_out(r) for r in rows if r.gone_at is not None][-50:]}


@router.post("", status_code=status.HTTP_201_CREATED)
async def add(body: CardIn, db: AsyncSession = Depends(get_db), user: User = Depends(require_home)) -> dict[str, Any]:
    from sqlalchemy import text

    card = _checked(body.card)
    await db.execute(delete(HouseContact).where(HouseContact.gone_at < datetime.now(timezone.utc) - KEEP))
    # One at a time, so two people adding the same plumber at once make one card.
    await db.execute(text("SELECT pg_advisory_xact_lock(hashtext('house_contacts'))"))
    from app.items.kinds.contacts import logic as L

    have = {i: {**d, "id": i} for i, d in (await cards(db, user)).items()}
    hit = L.DupeIndex(list(have.values())).match({**card, "id": ""})
    if hit is not None and hit[0] in have:
        # Already there: what's new about them joins the card, nothing is replaced.
        row = await _row(db, uuid.UUID(hit[0]))
        merged = L.merge_into({**virtual(row.id, row.data)}, {**virtual(row.id, card), "id": "x"})
        row.data = {**clean(merged), "former": row.data.get("former") or []}
        row.rev, row.changed_by, row.changed_at = row.rev + 1, user.id, datetime.now(timezone.utc)
        await db.commit()
        return {**_out(row), "joined": True}
    if len(have) >= MAX_CARDS:
        raise HTTPException(status.HTTP_409_CONFLICT, detail=f"House holds up to {MAX_CARDS} people.")
    row = HouseContact(data=card, added_by=user.id, changed_by=user.id)
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return {**_out(row), "joined": False}


@router.put("/{card_id}")
async def change(card_id: uuid.UUID, body: CardIn, db: AsyncSession = Depends(get_db), user: User = Depends(require_home)) -> dict[str, Any]:
    card = _checked(body.card)
    row = await _row(db, card_id)
    if body.rev is not None and body.rev != row.rev:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="Someone else at home just changed them. Look again, then change what's left.")
    row.data = {**card, "former": _dropped(row.data, card)}
    row.rev, row.changed_by, row.changed_at = row.rev + 1, user.id, datetime.now(timezone.utc)
    await db.commit()
    return _out(row)


@router.delete("/{card_id}")
async def remove(card_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(require_home)) -> dict[str, Any]:
    """Out of House, for everyone. Whoever has a contact of their own for them keeps it."""
    row = await _row(db, card_id)
    row.gone_at, row.gone_by = datetime.now(timezone.utc), user.id
    await db.commit()
    return _out(row)


@router.post("/{card_id}/back")
async def put_back(card_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(require_home)) -> dict[str, Any]:
    _ = user
    row = await _row(db, card_id, gone=True)
    row.gone_at = row.gone_by = None
    await db.commit()
    return _out(row)


__all__ = ["HouseContact", "PREFIX", "cards", "clean", "contacts_of", "find", "joined", "overlay", "router", "virtual"]
