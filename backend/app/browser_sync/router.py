"""/api/browser-sync: what a person's own devices say to each other about tabs.

The whole contract, with the formats and what this server could and couldn't do if it turned on
its owner, is app/docs/browser-sync.md. In short: every blob here is encrypted on the device with
a key made from the person's vault, bound to its kind, device and slot.

**A device token is what lets a device in, with no vault session** (``passwords/deps.py``): a phone
whose vault is locked can still fetch a tab that was sent to it, and what it gets opens only with a
key that device was given while its vault was open. A signed-in page alone gets no blob.

Bodies aren't logged, as for the vault's API.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from limits import parse
from pydantic import Field, field_validator
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.background import spawn
from app.bell import changed as bell_changed
from app.browser_sync import notify
from app.browser_sync.models import BrowserSyncDevice, BrowserSyncRecord, BrowserSyncState
from app.database import get_db
from app.passwords import live
from app.passwords import schemas as s
from app.passwords.deps import SCOPE_VAULT, VaultIdentity, get_vault_user, parse_uuid, require_enabled
from app.passwords.models import PwDevice
from app.passwords.router import _QuietRoute
from app.rate_limit import rate_limit

router = APIRouter(route_class=_QuietRoute, dependencies=[Depends(require_enabled)])

# A blob is a padded bucket (a power of two) plus 30 bytes of header, nonce and tag.
_OVERHEAD = 64
MAX_SENT_BYTES = 64 * 1024 + _OVERHEAD
MAX_OPEN_BYTES = 256 * 1024 + _OVERHEAD
MAX_SHARED_BYTES = 512 * 1024 + _OVERHEAD
#: Waiting for one device, and for all of a person's.
MAX_SENT_PENDING = 100
MAX_SENT_PERSON = 300
#: How many a single answer carries; the rest come with the next one, once these are thanked for.
SENT_AT_ONCE = 25
SENT_DAYS = 30
OPEN_STALE_DAYS = 30

PARTS = ("tabs", "settings")
#: What can be sent a tab: the desktop app, the phone app, and browsers with the extension.
TARGETS = ("chromium", "firefox", "android")

_READ = rate_limit(parse("240/minute"), bucket="browser_sync_read")
_WRITE = rate_limit(parse("120/minute"), bucket="browser_sync_write")
_SEND = rate_limit(parse("40/minute"), bucket="browser_sync_send")


def _now() -> datetime:
    return datetime.now(timezone.utc)


# ------------------------------------------------------------------ who, and the counter


class Me:
    """The device that asks, known by its token."""

    def __init__(self, user: User, device: PwDevice) -> None:
        self.user = user
        self.device = device


async def own_device(identity: VaultIdentity = Depends(get_vault_user)) -> Me:
    if identity.device is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the Promptly apps can do this.")
    return Me(identity.user, identity.device)


async def _state(db: AsyncSession, user_id: uuid.UUID, lock: bool = False) -> BrowserSyncState:
    await db.execute(insert(BrowserSyncState).values(user_id=user_id, rev=0).on_conflict_do_nothing(index_elements=["user_id"]))
    q = select(BrowserSyncState).where(BrowserSyncState.user_id == user_id)
    row = await db.scalar(q.with_for_update().execution_options(populate_existing=True) if lock else q)
    assert row is not None
    return row


async def current_rev(db: AsyncSession, user_id: uuid.UUID) -> int:
    """For the live channel's hello."""
    return int(await db.scalar(select(BrowserSyncState.rev).where(BrowserSyncState.user_id == user_id)) or 0)


async def _tell(user_id: uuid.UUID, rev: int) -> None:
    """The person's connected devices look again. A number, nothing else."""
    await live.publish([user_id], {"t": "tabs", "rev": rev})


class WroteOut(s._Base):
    """``before`` is what the counter said before this write: a device that knew that much has
    missed nothing, and one that knew less looks again."""

    rev: int
    before: int


async def _done(db: AsyncSession, state: BrowserSyncState, before: int) -> WroteOut:
    user_id, rev = state.user_id, state.rev
    await db.commit()
    await _tell(user_id, rev)
    return WroteOut(rev=rev, before=before)


# ------------------------------------------------------------------ devices


class DeviceOut(s._Base):
    id: uuid.UUID
    name: str
    platform: str
    #: ``computer``, ``phone``, or ``browser`` for one that only has the Passwords extension.
    kind: str
    #: It takes tabs the way described here. If not, only the older way reaches it.
    ready: bool
    shares: bool
    last_seen_at: datetime | None
    current: bool


def _live_devices(user: User):
    return (
        PwDevice.user_id == user.id,
        PwDevice.revoked_at.is_(None),
        # "Sign out everywhere" reaches these too.
        PwDevice.token_version == user.token_version,
        PwDevice.platform.in_(TARGETS),
    )


async def _devices(db: AsyncSession, me: Me) -> list[DeviceOut]:
    rows = (
        await db.execute(
            select(PwDevice, BrowserSyncDevice)
            .outerjoin(BrowserSyncDevice, BrowserSyncDevice.device_id == PwDevice.id)
            .where(*_live_devices(me.user))
            .order_by(PwDevice.created_at)
        )
    ).all()
    return [
        DeviceOut(
            id=d.id,
            name=d.name,
            platform=d.platform,
            kind=r.kind if r else ("phone" if d.platform == "android" else "browser"),
            ready=r is not None,
            shares=bool(r and r.shares),
            last_seen_at=d.last_seen_at,
            current=d.id == me.device.id,
        )
        for d, r in rows
        if SCOPE_VAULT in (d.scopes or [])
    ]


class MeIn(s._Base):
    kind: Literal["computer", "phone"]
    #: A phone: the id it registered its notifications with.
    install: str | None = Field(default=None, pattern=r"^[0-9a-f]{12}$")
    #: Leave out to keep what it was.
    shares: bool | None = None


@router.put("/me", status_code=status.HTTP_204_NO_CONTENT)
async def put_me(body: MeIn, me: Me = Depends(own_device), db: AsyncSession = Depends(get_db), _: None = Depends(_WRITE)) -> Response:
    """This device can be sent tabs. Said again whenever something about it changed."""
    state = await _state(db, me.user.id, lock=True)
    row = await db.get(BrowserSyncDevice, me.device.id)
    shares = body.shares if body.shares is not None else bool(row and row.shares)
    if row is not None and (row.kind, row.install, row.shares) == (body.kind, body.install, shares):
        await db.commit()
        return Response(status_code=status.HTTP_204_NO_CONTENT)
    if row is None:
        row = BrowserSyncDevice(device_id=me.device.id, user_id=me.user.id, kind=body.kind)
        db.add(row)
    row.kind, row.install, row.shares = body.kind, body.install, shares
    before = state.rev
    state.rev += 1
    await _done(db, state, before)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


class NameIn(s._Base):
    name: str = Field(min_length=1, max_length=60)

    @field_validator("name")
    @classmethod
    def _plain(cls, v: str) -> str:
        v = " ".join("".join(c if c.isprintable() else " " for c in v).split())
        if not v:
            raise ValueError("empty")
        return v


@router.patch("/devices/{device_id}", status_code=status.HTTP_204_NO_CONTENT)
async def rename_device(device_id: str, body: NameIn, identity: VaultIdentity = Depends(get_vault_user), db: AsyncSession = Depends(get_db), _: None = Depends(_WRITE)) -> Response:
    """The name is the vault's own for that device, so it changes there as well. Removing one is
    ``DELETE /api/passwords/devices/{id}``, from where the person is signed in."""
    row = await db.get(PwDevice, parse_uuid(device_id))
    if row is None or row.user_id != identity.user.id or row.revoked_at is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    row.name = body.name
    state = await _state(db, identity.user.id, lock=True)
    before = state.rev
    state.rev += 1
    await _done(db, state, before)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


async def forget_device(db: AsyncSession, user_id: uuid.UUID, device_id: uuid.UUID) -> int | None:
    """A device was removed from the vault: what was from it or for it goes with it. Doesn't
    commit. Says the new counter, for ``told`` after the commit; None when there was nothing."""
    r = await db.execute(delete(BrowserSyncRecord).where(BrowserSyncRecord.device_id == device_id))
    d = await db.execute(delete(BrowserSyncDevice).where(BrowserSyncDevice.device_id == device_id))
    if not (r.rowcount or d.rowcount):
        return None
    await _drop_unshared(db, user_id)
    state = await _state(db, user_id, lock=True)
    state.rev += 1
    return state.rev


told = _tell


async def _drop_unshared(db: AsyncSession, user_id: uuid.UUID) -> None:
    """Nobody keeps anything in step any more: the shared copy goes too."""
    await db.flush()
    left = await db.scalar(
        select(func.count())
        .select_from(BrowserSyncDevice)
        .join(PwDevice, PwDevice.id == BrowserSyncDevice.device_id)
        .where(BrowserSyncDevice.user_id == user_id, BrowserSyncDevice.shares.is_(True), PwDevice.revoked_at.is_(None))
    )
    if not left:
        await db.execute(delete(BrowserSyncRecord).where(BrowserSyncRecord.user_id == user_id, BrowserSyncRecord.kind == "shared"))


# ------------------------------------------------------------------ looking


class SentOut(s._Base):
    id: uuid.UUID
    blob: s.B64
    created_at: datetime


class SharedOut(s._Base):
    part: str
    rev: int
    blob: s.B64


class LookOut(s._Base):
    rev: int
    me: uuid.UUID
    devices: list[DeviceOut]
    #: Tabs sent to this device, oldest first; ``more``: others wait behind them.
    sent: list[SentOut]
    more: bool
    #: The shared parts that are newer than ``since``, and every part there is.
    shared: list[SharedOut]
    parts: dict[str, int]


@router.get("", response_model=LookOut)
async def look(since: int = 0, me: Me = Depends(own_device), db: AsyncSession = Depends(get_db), _: None = Depends(_READ)) -> LookOut:
    """Everything a device needs to know in one answer, whenever the counter has moved."""
    state = await _state(db, me.user.id)
    sent = (
        await db.execute(
            select(BrowserSyncRecord)
            .where(BrowserSyncRecord.user_id == me.user.id, BrowserSyncRecord.kind == "sent", BrowserSyncRecord.device_id == me.device.id)
            .where(BrowserSyncRecord.created_at > _now() - timedelta(days=SENT_DAYS))
            .order_by(BrowserSyncRecord.rev)
            .limit(SENT_AT_ONCE + 1)
        )
    ).scalars().all()
    mine = (BrowserSyncRecord.user_id == me.user.id, BrowserSyncRecord.kind == "shared")
    parts = {slot: int(rev) for slot, rev in (await db.execute(select(BrowserSyncRecord.slot, BrowserSyncRecord.rev).where(*mine))).all()}
    shared = (await db.execute(select(BrowserSyncRecord).where(*mine, BrowserSyncRecord.rev > since))).scalars().all()
    out = LookOut(
        rev=state.rev,
        me=me.device.id,
        devices=await _devices(db, me),
        sent=[SentOut(id=r.id, blob=r.blob, created_at=r.created_at) for r in sent[:SENT_AT_ONCE]],
        more=len(sent) > SENT_AT_ONCE,
        shared=[SharedOut(part=r.slot, rev=r.rev, blob=r.blob) for r in shared],
        parts=parts,
    )
    await db.commit()
    return out


# ------------------------------------------------------------------ sending


class SentIn(s._Base):
    id: uuid.UUID
    target: uuid.UUID
    blob: s.B64 = Field(min_length=30, max_length=MAX_SENT_BYTES)


@router.post("/sent", response_model=WroteOut)
async def send(body: SentIn, me: Me = Depends(own_device), db: AsyncSession = Depends(get_db), _: None = Depends(_SEND)) -> WroteOut:
    target = await db.scalar(select(PwDevice).where(PwDevice.id == body.target, *_live_devices(me.user)))
    there = await db.get(BrowserSyncDevice, body.target) if target else None
    if target is None or SCOPE_VAULT not in (target.scopes or []):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That device isn't there any more.")
    if there is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "older_device")
    state = await _state(db, me.user.id, lock=True)
    before = state.rev
    had = await db.get(BrowserSyncRecord, body.id)
    if had is not None:
        # The same send again, after a lost answer, is fine. Anything else with that id isn't.
        if (had.user_id, had.kind, had.device_id) != (me.user.id, "sent", target.id):
            raise HTTPException(status.HTTP_409_CONFLICT, "That id is taken.")
        await db.commit()
        return WroteOut(rev=before, before=before)
    waiting = select(func.count()).select_from(BrowserSyncRecord).where(BrowserSyncRecord.user_id == me.user.id, BrowserSyncRecord.kind == "sent")
    if int(await db.scalar(waiting.where(BrowserSyncRecord.device_id == target.id)) or 0) >= MAX_SENT_PENDING or int(await db.scalar(waiting) or 0) >= MAX_SENT_PERSON:
        raise HTTPException(status.HTTP_409_CONFLICT, "A lot of tabs are waiting there already. Open that device first.")
    state.rev += 1
    db.add(BrowserSyncRecord(id=body.id, user_id=me.user.id, kind="sent", device_id=target.id, slot=str(body.id), blob=body.blob, rev=state.rev))
    install, sender = there.install, me.device.name
    out = await _done(db, state, before)
    # It waits in the bell until that device has it.
    await bell_changed([me.user.id])
    if there.kind == "phone" and install:
        spawn(notify.sent(me.user.id, install, sender, body.id), name="browser-sync-sent")
    return out


@router.delete("/sent/{record_id}", status_code=status.HTTP_204_NO_CONTENT)
async def received(record_id: str, me: Me = Depends(own_device), db: AsyncSession = Depends(get_db), _: None = Depends(_WRITE)) -> Response:
    """The device it was for has it. Nobody else hears of that: nothing changed for them."""
    await db.execute(
        delete(BrowserSyncRecord).where(
            BrowserSyncRecord.id == parse_uuid(record_id),
            BrowserSyncRecord.user_id == me.user.id,
            BrowserSyncRecord.kind == "sent",
            BrowserSyncRecord.device_id == me.device.id,
        )
    )
    await db.commit()
    await bell_changed([me.user.id])
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ------------------------------------------------------------------ open tabs


class OpenIn(s._Base):
    blob: s.B64 = Field(min_length=30, max_length=MAX_OPEN_BYTES)


class OpenOut(s._Base):
    device: uuid.UUID
    blob: s.B64
    updated_at: datetime


class OpenList(s._Base):
    rev: int
    open: list[OpenOut]


async def _put(db: AsyncSession, state: BrowserSyncState, kind: str, device_id: uuid.UUID | None, slot: str, blob: bytes) -> None:
    same = BrowserSyncRecord.device_id.is_(None) if device_id is None else BrowserSyncRecord.device_id == device_id
    row = await db.scalar(select(BrowserSyncRecord).where(BrowserSyncRecord.user_id == state.user_id, BrowserSyncRecord.kind == kind, BrowserSyncRecord.slot == slot, same))
    state.rev += 1
    if row is None:
        db.add(BrowserSyncRecord(user_id=state.user_id, kind=kind, device_id=device_id, slot=slot, blob=blob, rev=state.rev))
    else:
        row.blob, row.rev, row.updated_at = blob, state.rev, _now()


@router.get("/open", response_model=OpenList)
async def open_tabs(me: Me = Depends(own_device), db: AsyncSession = Depends(get_db), _: None = Depends(_READ)) -> OpenList:
    """What is open on the person's other devices, of those that keep their tabs in step."""
    state = await _state(db, me.user.id)
    rows = (
        await db.execute(
            select(BrowserSyncRecord)
            .join(PwDevice, PwDevice.id == BrowserSyncRecord.device_id)
            .where(BrowserSyncRecord.user_id == me.user.id, BrowserSyncRecord.kind == "open", BrowserSyncRecord.device_id != me.device.id, *_live_devices(me.user))
            .order_by(BrowserSyncRecord.updated_at.desc())
        )
    ).scalars().all()
    out = OpenList(rev=state.rev, open=[OpenOut(device=r.device_id, blob=r.blob, updated_at=r.updated_at) for r in rows if r.device_id])
    await db.commit()
    return out


@router.put("/open", response_model=WroteOut)
async def put_open(body: OpenIn, me: Me = Depends(own_device), db: AsyncSession = Depends(get_db), _: None = Depends(_WRITE)) -> WroteOut:
    """This device's own open tabs. They are looked at when somebody asks, so nobody is told."""
    state = await _state(db, me.user.id, lock=True)
    before = state.rev
    await _put(db, state, "open", me.device.id, "", body.blob)
    rev = state.rev
    await db.commit()
    return WroteOut(rev=rev, before=before)


# ------------------------------------------------------------------ what is the same everywhere


class SharedIn(s._Base):
    #: The part's ``rev`` this was made from, 0 for a part that isn't there.
    base: int = Field(ge=0)
    blob: s.B64 = Field(min_length=30, max_length=MAX_SHARED_BYTES)


@router.put("/shared/{part}", response_model=WroteOut)
async def put_shared(part: str, body: SharedIn, me: Me = Depends(own_device), db: AsyncSession = Depends(get_db), _: None = Depends(_WRITE)) -> WroteOut:
    """Takes the new copy only if nobody wrote since the one it was made from. The server can't
    merge what it can't read: the device looks again, merges, and comes back."""
    if part not in PARTS:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    state = await _state(db, me.user.id, lock=True)
    before = state.rev
    row = await db.get(BrowserSyncDevice, me.device.id)
    if row is None or not row.shares:
        # A late write of one that has just been turned off would bring the copy back.
        raise HTTPException(status.HTTP_403_FORBIDDEN, "not_sharing")
    now = await db.scalar(
        select(BrowserSyncRecord.rev).where(BrowserSyncRecord.user_id == me.user.id, BrowserSyncRecord.kind == "shared", BrowserSyncRecord.slot == part)
    )
    if int(now or 0) != body.base:
        raise HTTPException(status.HTTP_409_CONFLICT, "moved_on")
    await _put(db, state, "shared", None, part, body.blob)
    return await _done(db, state, before)


@router.delete("/mine", status_code=status.HTTP_204_NO_CONTENT)
async def delete_mine(me: Me = Depends(own_device), db: AsyncSession = Depends(get_db), _: None = Depends(_WRITE)) -> Response:
    """This device's copy goes: its open tabs, and the shared part if nobody else keeps in step."""
    state = await _state(db, me.user.id, lock=True)
    before = state.rev
    await db.execute(delete(BrowserSyncRecord).where(BrowserSyncRecord.user_id == me.user.id, BrowserSyncRecord.kind == "open", BrowserSyncRecord.device_id == me.device.id))
    row = await db.get(BrowserSyncDevice, me.device.id)
    if row is not None:
        row.shares = False
    await _drop_unshared(db, me.user.id)
    state.rev += 1
    await _done(db, state, before)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ------------------------------------------------------------------ sweeping


async def sweep(db: AsyncSession) -> dict[str, int]:
    """Sent tabs nobody collected in a month, and open tabs of a device that has said nothing for
    as long. Hourly, with the vault's own sweep."""
    now = _now()
    out: dict[str, int] = {}
    r = await db.execute(delete(BrowserSyncRecord).where(BrowserSyncRecord.kind == "sent", BrowserSyncRecord.created_at < now - timedelta(days=SENT_DAYS)))
    out["tabs_sent"] = r.rowcount or 0
    r = await db.execute(delete(BrowserSyncRecord).where(BrowserSyncRecord.kind == "open", BrowserSyncRecord.updated_at < now - timedelta(days=OPEN_STALE_DAYS)))
    out["tabs_open"] = r.rowcount or 0
    await db.commit()
    return out


__all__ = ["current_rev", "forget_device", "router", "sweep", "told"]
