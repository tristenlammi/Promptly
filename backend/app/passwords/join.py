"""A new device with only the vault password (D150).

The vault opens with the master password and the Secret Key together. This keeps a locked copy
of the Secret Key here, so that someone's new device needs nothing but the password.

Two locks are on the copy:

* the device locks it with a key made from the master password (Argon2id), so this server never
  has the Secret Key itself;
* the server locks that again, and the check on the password too, with a key of its own in a
  file (``join.key``). That file is not in the database and in no backup, so a stolen dump or
  backup holds nothing a password can be guessed against.

What it gives up: someone who takes over the whole server, file and all, can guess at the
password without limit. Without a copy here they'd need the Secret Key as well. So each person
can turn it off, and then a new device needs another device or the recovery kit, as before.

Wrong passwords: a few are free, then each means a wait, and after ``LOCK_AT`` it's locked. Only
this way in is locked: devices already in go on working. Someone guessing here is signed in to
the person's Promptly account, so it's that password which leaked. An admin lifts the lock by
setting a temporary one, which signs everything out and makes the person choose another. One of
the person's own unlocked devices can lift it too.
"""
from __future__ import annotations

import hashlib
import hmac
import logging
import os
import uuid
from datetime import datetime, timedelta
from functools import lru_cache
from pathlib import Path

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.admin.schemas import PasswordResetRequest
from app.auth.deps import require_admin
from app.auth.models import User
from app.database import get_db
from app.notifications.dispatch import notify_user
from app.passwords import schemas as s
from app.passwords import service
from app.passwords.deps import VaultIdentity, VaultSession, get_vault_user, now, policy, require_enabled, require_session
from app.passwords.models import PwAccount, PwJoin
from app.passwords.router import _check_kdf, _QuietRoute

logger = logging.getLogger("promptly.passwords.join")

router = APIRouter(route_class=_QuietRoute, dependencies=[Depends(require_enabled)])
# Plain, as Admin's own password reset is, so a password that's too weak says why.
admin_router = APIRouter()

LOCK_AT = 10
# After this many wrong ones in a row, this long before the next try, in minutes.
WAITS = {5: 1, 6: 5, 7: 15, 8: 30, 9: 60}

LOCKED = "vault_join_locked"


def _key_file() -> Path:
    return Path(os.environ.get("PASSWORDS_JOIN_KEY_DIR", "/app/pw-join")) / "join.key"


@lru_cache(maxsize=4)
def _key_at(path: Path) -> bytes:
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        # Made whole and then given its name, so nobody ever reads half a key.
        tmp = path.with_name(f".{uuid.uuid4().hex}")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            os.write(fd, os.urandom(32))
            os.fsync(fd)
        finally:
            os.close(fd)
        try:
            os.link(tmp, path)
        finally:
            tmp.unlink()
    except FileExistsError:
        pass
    key = path.read_bytes()
    if len(key) != 32:
        raise OSError("join.key is damaged")
    return key


def server_key() -> bytes | None:
    """None when it can't be kept here: then a new device joins the other ways."""
    path = _key_file()
    if path.is_file():
        # Read once and kept; the file itself says whether it was taken away.
        try:
            return _key_at(path)
        except OSError:
            logger.warning("join.key can't be read, so new devices need another device or the recovery kit")
            return None
    _key_at.cache_clear()
    try:
        return _key_at(path)
    except OSError:
        logger.warning("join.key can't be made in %s, so new devices need another device or the recovery kit", path.parent)
        return None


def _part(key: bytes, what: bytes) -> bytes:
    return hmac.new(key, b"promptly-pw/v1/join/" + what, hashlib.sha256).digest()


def _key_id(key: bytes) -> str:
    return _part(key, b"id").hex()[:16]


def _check(key: bytes, account_id: uuid.UUID, auth: bytes) -> bytes:
    return hmac.new(_part(key, b"check"), account_id.bytes + auth, hashlib.sha256).digest()


def _seal(key: bytes, account_id: uuid.UUID, box: bytes) -> bytes:
    nonce = os.urandom(12)
    return nonce + AESGCM(_part(key, b"box")).encrypt(nonce, box, account_id.bytes)


def _open(key: bytes, account_id: uuid.UUID, sealed: bytes) -> bytes | None:
    try:
        return AESGCM(_part(key, b"box")).decrypt(sealed[:12], sealed[12:], account_id.bytes)
    except InvalidTag:
        return None


def usable(row: PwJoin | None) -> bytes | None:
    """The key, when this copy was locked with the one this server has now. A server restored
    from a backup has a new one: the copy is then as good as none, until a device sends it again."""
    if row is None:
        return None
    key = server_key()
    return key if key is not None and row.key_id == _key_id(key) else None


async def row_of(db: AsyncSession, user_id: uuid.UUID, *, lock: bool = False) -> PwJoin | None:
    q = select(PwJoin).join(PwAccount, PwAccount.id == PwJoin.account_id).where(PwAccount.user_id == user_id)
    return await db.scalar(q.with_for_update(of=PwJoin) if lock else q)


def offer(row: PwJoin | None) -> s.JoinOffer | None:
    """What a new device is told before it asks for the password."""
    if usable(row) is None:
        return None
    return s.JoinOffer(kdf=s.Kdf(**row.kdf), salt=row.salt, locked=row.locked_at is not None, wait_until=row.wait_until)


async def put(db: AsyncSession, account: PwAccount, body: s.JoinPut) -> bool:
    """Saves the copy. The count of wrong passwords and a lock stay as they are."""
    _check_kdf(body.kdf, await policy(db))
    key = server_key()
    if key is None:
        return False
    row = await db.get(PwJoin, account.id, with_for_update=True)
    if row is None:
        row = PwJoin(account_id=account.id, failed=0)
        db.add(row)
    row.kdf = body.kdf.model_dump()
    row.salt = body.salt
    row.auth_mac = _check(key, account.id, body.auth)
    row.box = _seal(key, account.id, body.box)
    row.key_id = _key_id(key)
    return True


async def _account(db: AsyncSession, user_id: uuid.UUID) -> PwAccount:
    account = await db.scalar(select(PwAccount).where(PwAccount.user_id == user_id))
    if account is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No vault yet.")
    return account


# ------------------------------------------------------------------ the person's own devices


@router.get("/account/join", response_model=s.JoinStatus)
async def join_status(session: VaultSession = Depends(require_session), db: AsyncSession = Depends(get_db)) -> s.JoinStatus:
    row = await row_of(db, session.user.id)
    return s.JoinStatus(
        available=server_key() is not None,
        saved=usable(row) is not None,
        failed=row.failed if row else 0,
        locked_at=row.locked_at if row else None,
    )


@router.put("/account/join", status_code=status.HTTP_204_NO_CONTENT)
async def join_put(body: s.JoinPut, session: VaultSession = Depends(require_session), db: AsyncSession = Depends(get_db)) -> Response:
    account = await _account(db, session.user.id)
    fresh = usable(await row_of(db, session.user.id)) is None
    if not await put(db, account, body):
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "This server can't keep it just now.")
    if fresh:
        await service.activity(db, session.user.id, "join_password_on", session.device.id if session.device else None)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/account/join", status_code=status.HTTP_204_NO_CONTENT)
async def join_delete(session: VaultSession = Depends(require_session), db: AsyncSession = Depends(get_db)) -> Response:
    row = await row_of(db, session.user.id, lock=True)
    if row is not None:
        await db.delete(row)
        await service.activity(db, session.user.id, "join_password_off", session.device.id if session.device else None)
        await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _lift(row: PwJoin) -> None:
    row.failed = 0
    row.wait_until = None
    row.locked_at = None


@router.post("/account/join/lift", status_code=status.HTTP_204_NO_CONTENT)
async def join_lift(session: VaultSession = Depends(require_session), db: AsyncSession = Depends(get_db)) -> Response:
    """From a device that has the vault open: it has proved more than this lock asks for."""
    row = await row_of(db, session.user.id, lock=True)
    if row is not None and (row.locked_at or row.failed):
        _lift(row)
        await service.activity(db, session.user.id, "join_password_unlocked", session.device.id if session.device else None)
        await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ------------------------------------------------------------------ a new device


def _wait(until: datetime, current: datetime) -> HTTPException:
    left = int((until - current).total_seconds()) + 1
    minutes = max(1, round(left / 60))
    return HTTPException(
        status.HTTP_429_TOO_MANY_REQUESTS,
        f"Too many wrong passwords. Try again in {minutes} minute{'' if minutes == 1 else 's'}.",
        headers={"Retry-After": str(left)},
    )


@router.post("/account/join/open", response_model=s.JoinBox)
async def join_open(
    body: s.JoinOpen,
    request: Request,
    identity: VaultIdentity = Depends(get_vault_user),
    db: AsyncSession = Depends(get_db),
) -> s.JoinBox:
    """The locked copy, for someone who's signed in and has the right vault password.

    Counted here only, which is stricter than the limit on unlocking. That one goes by person and
    address, so guesses made here would also stop the person's own devices on the same network."""
    user = identity.user
    device_id = identity.device.id if identity.device else None
    row = await row_of(db, user.id, lock=True)
    key = usable(row)
    if row is None or key is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This vault needs another device or the recovery kit.")
    if row.locked_at is not None:
        raise HTTPException(status.HTTP_423_LOCKED, LOCKED)
    current = now()
    if row.wait_until and row.wait_until > current:
        raise _wait(row.wait_until, current)
    if hmac.compare_digest(_check(key, row.account_id, body.auth), row.auth_mac):
        box = _open(key, row.account_id, row.box)
        if box is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "This vault needs another device or the recovery kit.")
        _lift(row)
        await service.activity(db, user.id, "joined_with_password", device_id)
        await db.commit()
        await notify_user(
            user_id=user.id, category="passwords", title="A new device opened your vault",
            body="Your vault password was used to add a device. If that wasn't you, change your vault password and your Promptly password, and remove the device in Passwords, Devices.",
            url="/passwords#/devices", tag="pw-joined",
        )
        return s.JoinBox(box=box)

    row.failed += 1
    locked = row.failed >= LOCK_AT
    if locked:
        row.locked_at = current
        row.wait_until = None
        await service.activity(db, user.id, "join_password_locked", device_id)
    elif row.failed in WAITS:
        row.wait_until = current + timedelta(minutes=WAITS[row.failed])
    left = LOCK_AT - row.failed
    wait_until = row.wait_until
    await db.commit()
    if locked:
        await _tell_locked(db, user)
        raise HTTPException(status.HTTP_423_LOCKED, LOCKED)
    # Said early enough to stop and look the password up.
    detail = {"code": "wrong_password", "left": left}
    if wait_until:
        detail["wait_until"] = wait_until.isoformat()
    raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail)


async def _tell_locked(db: AsyncSession, user: User) -> None:
    name = user.username
    admins = (await db.execute(select(User.id).where(User.role == "admin", User.disabled.is_(False), User.id != user.id))).scalars().all()
    await notify_user(
        user_id=user.id, category="passwords", title="Adding devices to your vault is locked",
        body=f"{LOCK_AT} wrong vault passwords were tried on a new device. Your other devices still work. If it wasn't you, someone is signed in as you: change your Promptly password. Unlock it in Passwords, Settings on one of your devices, or ask your admin.",
        url="/passwords#/settings", tag="pw-join-locked",
    )
    for admin in admins:
        await notify_user(
            user_id=admin, category="passwords", title=f"{name} can't add devices to their vault",
            body="Too many wrong vault passwords. Check with them, then unlock it in Admin, Passwords.",
            url="/settings/server/passwords", tag=f"pw-join-locked-{user.id}",
        )


# ------------------------------------------------------------------ admins


@admin_router.get("/admin/join-locks", response_model=list[s.JoinLock])
async def join_locks(admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)) -> list[s.JoinLock]:
    """Who's locked out of adding devices. Says nothing about anyone's vault."""
    rows = await db.execute(
        select(User.id, User.username, PwJoin.locked_at)
        .join(PwAccount, PwAccount.user_id == User.id)
        .join(PwJoin, PwJoin.account_id == PwAccount.id)
        .where(PwJoin.locked_at.is_not(None))
        .order_by(PwJoin.locked_at)
    )
    return [s.JoinLock(user_id=u, username=n, locked_at=at, yourself=u == admin.id) for u, n, at in rows]


@admin_router.post("/admin/join-locks/{user_id}/lift", status_code=status.HTTP_204_NO_CONTENT)
async def admin_lift(
    user_id: uuid.UUID,
    body: PasswordResetRequest,
    request: Request,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Lifts the lock by resetting the person's Promptly password, since that's the one whoever
    was guessing had. Not for yourself: whoever is guessing may be signed in as you."""
    if user_id == admin.id:
        raise HTTPException(status.HTTP_409_CONFLICT, "You can't unlock your own from here. Use one of your devices that has the vault open, or ask another admin.")
    row = await row_of(db, user_id, lock=True)
    if row is None or row.locked_at is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That isn't locked.")
    from app.admin.router import reset_password

    _lift(row)
    await service.activity(db, user_id, "join_password_unlocked")
    # In one transaction: it commits both.
    await reset_password(user_id, body, request, db, admin)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
