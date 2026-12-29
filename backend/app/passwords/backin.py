"""Back in with a trusted person (D189, CRYPTO_SPEC.md section 14).

Somebody forgot their vault password. The person they named beforehand helps
them choose a new one, and never sees anything of the vault:

* the owner's device sealed its keys in a box (``keyset_box``) and locked the
  box's key to the trusted person (``share``). This server has both, and can
  open neither;
* the owner asks, signed in to Promptly, from any device. All their devices and
  the trusted person hear of it at once, and a wait of three days starts;
* after the wait the trusted person gets the ``share`` (never the box), compares
  six words with the owner, and passes the key on, sealed to the device that asked;
* that device gets the box as well, and the owner chooses a new vault password.
  It proves it has the keys with a signature, checked here against the account's
  own public key.

The wait and the notices are this server's to keep, so whoever controls it can
skip both. That alone opens nothing. SECURITY.md says what's left.
"""
from __future__ import annotations

import logging
import secrets
import uuid
from datetime import datetime, timedelta

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from fastapi import APIRouter, Depends, HTTPException, Response, status
from limits import parse
from pydantic import Field
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.database import get_db
from app.notifications.dispatch import notify_user
from app.passwords import live, service
from app.passwords import schemas as s
from app.passwords.deps import VaultIdentity, VaultSession, get_vault_user, hash_token, now, parse_uuid, policy, require_enabled, require_session
from app.passwords.models import PwAccount, PwBackin, PwEmergency, PwJoin, PwSession
from app.passwords.router import _check_kdf, _QuietRoute
from app.rate_limit import rate_limit

logger = logging.getLogger("promptly.passwords.backin")

router = APIRouter(route_class=_QuietRoute, dependencies=[Depends(require_enabled)])

WAIT_DAYS = 3
# How long it can still be finished once the wait is over.
OPEN_DAYS = 7
MAX_ASKS_A_DAY = 3
OPEN_STATES = ("waiting", "given")
KEEP_DAYS = 90

_LIMIT_ASK = rate_limit(parse("10/minute"), bucket="pw_backin")
_LIMIT_POLL = rate_limit(parse("60/minute"), bucket="pw_backin_poll")


class Kit(s._Base):
    keyset_box: s.B64 = Field(min_length=64, max_length=1024)
    share: s.B64 = Field(min_length=64, max_length=1024)
    signature: s.B64 = Field(min_length=64, max_length=64)


class Helper(s._Base):
    id: uuid.UUID
    user_id: uuid.UUID
    name: str
    wait_days: int


class Asked(s._Base):
    """The owner's own request. Nothing in it opens anything."""

    id: uuid.UUID
    helper: str
    helper_id: uuid.UUID
    device_name: str
    state: str
    asked_at: datetime
    opens_at: datetime
    expires_at: datetime


class Mine(s._Base):
    helpers: list[Helper]
    request: Asked | None


class Ask(s._Base):
    emergency_id: uuid.UUID
    device_pub: s.B64 = Field(min_length=32, max_length=32)
    name: str = Field(min_length=1, max_length=120)


class AskOut(Asked):
    poll_secret: str


class Poll(s._Base):
    poll_secret: str = Field(max_length=200)


class PollOut(Asked):
    account_id: uuid.UUID
    # Only for the device that asked, and only once the trusted person passed the key on.
    payload: s.B64 | None = None
    keyset_box: s.B64 | None = None


class ForMe(s._Base):
    """What the trusted person's device sees. ``share`` only once the wait is over."""

    id: uuid.UUID
    owner_id: uuid.UUID
    owner: str
    device_name: str
    device_pub: s.B64
    state: str
    asked_at: datetime
    opens_at: datetime
    expires_at: datetime
    account_id: uuid.UUID | None = None
    share: s.B64 | None = None
    signature: s.B64 | None = None


class Give(s._Base):
    payload: s.B64 = Field(min_length=64, max_length=2048)


class Finish(s._Base):
    poll_secret: str = Field(max_length=200)
    new_kdf: s.Kdf
    new_salt: s.B64 = Field(min_length=16, max_length=64)
    new_auth_key: s.B64 = Field(min_length=32, max_length=64)
    new_wrapped_keyset: s.B64 = Field(max_length=4096)
    signature: s.B64 = Field(min_length=64, max_length=64)


def _lp(field: str | bytes) -> bytes:
    raw = field.encode() if isinstance(field, str) else bytes(field)
    return len(raw).to_bytes(2, "big") + raw


def signing_input(purpose: str, fields: list[str | bytes]) -> bytes:
    """As ``signingInput`` in frontend/src/passwords/core/format.ts."""
    return b"promptly-pw/v1/sig\x00" + _lp(purpose) + b"".join(_lp(f) for f in fields)


def finish_input(account_id: uuid.UUID, request_id: uuid.UUID, body: Finish) -> bytes:
    kdf = f"{body.new_kdf.alg}:{body.new_kdf.m}:{body.new_kdf.t}:{body.new_kdf.p}"
    return signing_input("backin_finish", [str(account_id), str(request_id), kdf, body.new_salt, body.new_auth_key, body.new_wrapped_keyset])


def _signed(pub: bytes, signature: bytes, data: bytes) -> bool:
    try:
        Ed25519PublicKey.from_public_bytes(pub).verify(signature, data)
        return True
    except (InvalidSignature, ValueError):
        return False


async def _expire(db: AsyncSession) -> None:
    """Late is over, whether or not the hourly sweep has been by."""
    res = await db.execute(update(PwBackin).where(PwBackin.state.in_(OPEN_STATES), PwBackin.expires_at <= now()).values(state="expired", payload=None))
    if res.rowcount:
        await db.commit()


async def _asked(db: AsyncSession, row: PwBackin) -> dict:
    em = await db.get(PwEmergency, row.emergency_id)
    helper = await db.get(User, em.grantee_id) if em else None
    return dict(
        id=row.id,
        helper=helper.username if helper else "",
        helper_id=em.grantee_id if em else uuid.UUID(int=0),
        device_name=row.device_name,
        state=row.state,
        asked_at=row.asked_at,
        opens_at=row.opens_at,
        expires_at=row.expires_at,
    )


async def _open_of(db: AsyncSession, user_id: uuid.UUID) -> PwBackin | None:
    return await db.scalar(select(PwBackin).where(PwBackin.user_id == user_id, PwBackin.state.in_(OPEN_STATES)))


async def _tell_devices(user_ids: list[uuid.UUID]) -> None:
    """Open vaults look again now, not at their next sync."""
    await live.publish(user_ids, {"t": "backin"})


async def _email(db: AsyncSession, user: User | None, subject: str, text: str) -> None:
    if user is None or not user.email:
        return
    try:
        from app.mfa.smtp import send_message

        await send_message(db, to=user.email, subject=subject, text_body=text)
    except Exception:  # noqa: BLE001 — no mail server set up mustn't stop it; the pushes went
        logger.warning("Couldn't email about getting back in")


# ------------------------------------------------------------------ setting it up


@router.put("/emergency/{emergency_id}/kit", status_code=status.HTTP_204_NO_CONTENT)
async def put_kit(emergency_id: str, body: Kit, session: VaultSession = Depends(require_session), db: AsyncSession = Depends(get_db)) -> Response:
    """The owner's device, once it compared words with the trusted person's keys."""
    row = await db.get(PwEmergency, parse_uuid(emergency_id), with_for_update=True)
    if row is None or row.grantor_id != session.user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    if row.state not in ("accepted", "ready"):
        raise HTTPException(status.HTTP_409_CONFLICT, "They haven't said yes yet.")
    if await _open_of(db, session.user.id):
        # The key somebody is waiting for mustn't change under them.
        raise HTTPException(status.HTTP_409_CONFLICT, "Somebody is getting back in just now.")
    row.keyset_box, row.share, row.share_sig = body.keyset_box, body.share, body.signature
    row.state = "ready"
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ------------------------------------------------------------------ the owner


@router.get("/backin", response_model=Mine)
async def mine(identity: VaultIdentity = Depends(get_vault_user), db: AsyncSession = Depends(get_db)) -> Mine:
    """Who can help, and what's been asked. For a locked device too: that's who needs it."""
    await _expire(db)
    rows = (
        await db.execute(
            select(PwEmergency, User)
            .join(User, User.id == PwEmergency.grantee_id)
            .where(PwEmergency.grantor_id == identity.user.id, PwEmergency.state == "ready", PwEmergency.share.is_not(None), User.disabled.is_(False))
            .order_by(User.username)
        )
    ).all()
    row = await _open_of(db, identity.user.id)
    return Mine(
        helpers=[Helper(id=e.id, user_id=u.id, name=u.username, wait_days=max(WAIT_DAYS, e.wait_days)) for e, u in rows],
        request=Asked(**await _asked(db, row)) if row else None,
    )


@router.post("/backin", response_model=AskOut, status_code=status.HTTP_201_CREATED)
async def ask(body: Ask, identity: VaultIdentity = Depends(get_vault_user), db: AsyncSession = Depends(get_db), _: None = Depends(_LIMIT_ASK)) -> AskOut:
    user = identity.user
    await _expire(db)
    # One at a time per person, also when two devices ask at once.
    if await db.scalar(select(PwAccount.id).where(PwAccount.user_id == user.id).with_for_update()) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No vault yet.")
    em = await db.get(PwEmergency, body.emergency_id)
    if em is None or em.grantor_id != user.id or em.state != "ready" or em.share is None or em.keyset_box is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That person can't help you back in.")
    helper = await db.get(User, em.grantee_id)
    if helper is None or helper.disabled:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That person can't help you back in.")
    if await _open_of(db, user.id):
        raise HTTPException(status.HTTP_409_CONFLICT, "You've already asked. Stop that one first.")
    current = now()
    lately = await db.scalar(select(func.count()).select_from(PwBackin).where(PwBackin.user_id == user.id, PwBackin.asked_at > current - timedelta(days=1)))
    if int(lately or 0) >= MAX_ASKS_A_DAY:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "You've asked three times today. Try again tomorrow.", headers={"Retry-After": "86400"})
    poll = secrets.token_urlsafe(32)
    opens = current + timedelta(days=max(WAIT_DAYS, em.wait_days))
    row = PwBackin(
        id=uuid.uuid4(), user_id=user.id, emergency_id=em.id, device_name=body.name, device_pub=body.device_pub, poll_hash=hash_token(poll),
        state="waiting", asked_at=current, opens_at=opens, expires_at=opens + timedelta(days=OPEN_DAYS),
    )
    db.add(row)
    await service.activity(db, user.id, "backin_asked", identity.device.id if identity.device else None)
    await db.commit()
    out = AskOut(poll_secret=poll, **await _asked(db, row))
    days = (opens - current).days
    device = body.name[:60]
    await notify_user(
        user_id=user.id, category="passwords", title="Someone wants back into your vault",
        body=f"{device} asked {helper.username} to let you back in. It takes {days} days. Not you? Press here and stop it.",
        url="/passwords#/settings/backin", tag=f"pw-backin-{row.id}", urgency="high", must=True,
    )
    await notify_user(
        user_id=helper.id, category="passwords", title=f"{user.username} asks for your help",
        body=f"They forgot their vault password. You can let them back in in {days} days. Call them to be sure it's them.",
        url="/passwords#/family", tag=f"pw-backin-{row.id}", actor_user_id=user.id,
    )
    await _tell_devices([user.id, helper.id])
    await _email(
        db, user, "Someone wants back into your Promptly vault",
        f"{device} asked {helper.username} to let you back into Promptly Passwords.\n\n"
        f"If that was you, there's nothing to do: {helper.username} can help you in {days} days.\n\n"
        "If it wasn't you, open Passwords in Promptly on any of your devices and press Stop. Then change your Promptly password, because someone is signed in as you.",
    )
    return out


async def _own(db: AsyncSession, request_id: str, user: User) -> PwBackin:
    row = await db.get(PwBackin, parse_uuid(request_id), with_for_update=True)
    if row is None or row.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    return row


@router.post("/backin/{request_id}/poll", response_model=PollOut)
async def poll(request_id: str, body: Poll, identity: VaultIdentity = Depends(get_vault_user), db: AsyncSession = Depends(get_db), _: None = Depends(_LIMIT_POLL)) -> PollOut:
    await _expire(db)
    row = await _own(db, request_id, identity.user)
    if not secrets.compare_digest(row.poll_hash, hash_token(body.poll_secret)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    account_id = await db.scalar(select(PwAccount.id).where(PwAccount.user_id == identity.user.id))
    if account_id is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No vault yet.")
    out = PollOut(account_id=account_id, **await _asked(db, row))
    if row.state == "given":
        em = await db.get(PwEmergency, row.emergency_id)
        out.payload = row.payload
        out.keyset_box = em.keyset_box if em else None
    return out


@router.post("/backin/{request_id}/stop", status_code=status.HTTP_204_NO_CONTENT)
async def stop(request_id: str, identity: VaultIdentity = Depends(get_vault_user), db: AsyncSession = Depends(get_db)) -> Response:
    """Any device signed in as the person, its vault open or not (D190)."""
    row = await _own(db, request_id, identity.user)
    if row.state not in OPEN_STATES:
        raise HTTPException(status.HTTP_409_CONFLICT, "That's already over.")
    row.state, row.payload = "stopped", None
    await service.activity(db, identity.user.id, "backin_stopped", identity.device.id if identity.device else None)
    em = await db.get(PwEmergency, row.emergency_id)
    helper_id = em.grantee_id if em else None
    await db.commit()
    await notify_user(user_id=identity.user.id, category="passwords", title="Stopped", body="Nobody is being let into your vault. If you didn't ask for it, change your Promptly password.", url="/passwords", tag=f"pw-backin-{row.id}", must=True)
    if helper_id:
        await notify_user(user_id=helper_id, category="passwords", title="Your help isn't needed any more", body=f"{identity.user.username} stopped getting back in.", url="/passwords#/family", tag=f"pw-backin-{row.id}", actor_user_id=identity.user.id)
        await _tell_devices([identity.user.id, helper_id])
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/backin/{request_id}/finish", status_code=status.HTTP_204_NO_CONTENT)
async def finish(request_id: str, body: Finish, identity: VaultIdentity = Depends(get_vault_user), db: AsyncSession = Depends(get_db), _: None = Depends(_LIMIT_ASK)) -> Response:
    """The new vault password. Whoever sends it has to hold the account's own keys."""
    user = identity.user
    await _expire(db)
    account = await db.scalar(select(PwAccount).where(PwAccount.user_id == user.id).with_for_update())
    row = await _own(db, request_id, user)
    if account is None or not secrets.compare_digest(row.poll_hash, hash_token(body.poll_secret)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    if row.state != "given":
        raise HTTPException(status.HTTP_409_CONFLICT, "This can't be finished now.")
    if not _signed(account.ed25519_pub, body.signature, finish_input(account.id, row.id, body)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "That isn't signed with this vault's key.")
    _check_kdf(body.new_kdf, await policy(db))
    if body.new_kdf.m < account.kdf["m"] or body.new_kdf.t < account.kdf["t"]:
        # Devices refuse settings lower than they've seen, so this would lock them out.
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "KDF parameters are outside what this server allows.")
    salt = secrets.token_bytes(16)
    account.kdf = body.new_kdf.model_dump()
    account.salt = body.new_salt
    account.auth_salt = salt
    account.auth_hash = service.verifier(salt, body.new_auth_key)
    account.wrapped_keyset = body.new_wrapped_keyset
    account.failed_attempts = 0
    account.locked_until = None
    # The recovery sheet has the old Secret Key on it.
    account.kit_confirmed_at = None
    # It holds the old one too. The owner's device makes a new copy once it's in, if they want one.
    await db.execute(delete(PwJoin).where(PwJoin.account_id == account.id))
    await db.execute(update(PwSession).where(PwSession.user_id == user.id, PwSession.revoked_at.is_(None)).values(revoked_at=now()))
    row.state, row.payload = "done", None
    # Used up. The owner's device makes a new one, also for anybody else they named.
    em = await db.get(PwEmergency, row.emergency_id)
    helper_id = em.grantee_id if em else None
    if em is not None:
        em.keyset_box = em.share = em.share_sig = None
        em.state = "accepted"
    await service.activity(db, user.id, "backin_done", identity.device.id if identity.device else None)
    await db.commit()
    await notify_user(
        user_id=user.id, category="passwords", title="Your vault has a new password",
        body="You're back in. Your other devices ask for the new vault password once. If this wasn't you, tell your admin straight away.",
        url="/passwords", tag=f"pw-backin-{row.id}", urgency="high", must=True,
    )
    await _email(
        db, user, "Your Promptly vault has a new password",
        "A new vault password was chosen with the help of your trusted person. Your other devices ask for it once.\n\n"
        "If this wasn't you, change your Promptly password now and tell whoever runs your Promptly.",
    )
    if helper_id:
        await notify_user(user_id=helper_id, category="passwords", title=f"{user.username} is back in", body="Thank you for helping.", url="/passwords#/family", tag=f"pw-backin-{row.id}", actor_user_id=user.id)
        await _tell_devices([user.id, helper_id])
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ------------------------------------------------------------------ the trusted person


@router.get("/backin/for-me", response_model=list[ForMe])
async def for_me(session: VaultSession = Depends(require_session), db: AsyncSession = Depends(get_db)) -> list[ForMe]:
    await _expire(db)
    rows = (
        await db.execute(
            select(PwBackin, PwEmergency, User, PwAccount.id)
            .join(PwEmergency, PwEmergency.id == PwBackin.emergency_id)
            .join(User, User.id == PwBackin.user_id)
            .join(PwAccount, PwAccount.user_id == PwBackin.user_id)
            .where(PwEmergency.grantee_id == session.user.id, PwBackin.state.in_(OPEN_STATES))
            .order_by(PwBackin.asked_at)
        )
    ).all()
    current = now()
    out = []
    for r, e, u, account_id in rows:
        row = ForMe(id=r.id, owner_id=u.id, owner=u.username, device_name=r.device_name, device_pub=r.device_pub, state=r.state, asked_at=r.asked_at, opens_at=r.opens_at, expires_at=r.expires_at)
        if r.opens_at <= current and r.state == "waiting":
            row.account_id, row.share, row.signature = account_id, e.share, e.share_sig
        out.append(row)
    return out


async def _helping(db: AsyncSession, request_id: str, user: User) -> PwBackin:
    row = await db.get(PwBackin, parse_uuid(request_id), with_for_update=True)
    em = await db.get(PwEmergency, row.emergency_id) if row else None
    if row is None or em is None or em.grantee_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    return row


@router.post("/backin/{request_id}/give", status_code=status.HTTP_204_NO_CONTENT)
async def give(request_id: str, body: Give, session: VaultSession = Depends(require_session), db: AsyncSession = Depends(get_db)) -> Response:
    await _expire(db)
    row = await _helping(db, request_id, session.user)
    if row.state != "waiting":
        raise HTTPException(status.HTTP_409_CONFLICT, "That's already over.")
    if now() < row.opens_at:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "The wait isn't over yet.")
    row.payload, row.state = body.payload, "given"
    owner_id = row.user_id
    await service.activity(db, owner_id, "backin_given")
    await db.commit()
    await notify_user(
        user_id=owner_id, category="passwords", title="You can choose a new vault password",
        body=f"{session.user.username} let you back in. Open Passwords on the device you asked from.",
        url="/passwords", tag=f"pw-backin-{row.id}", urgency="high", must=True,
    )
    await _tell_devices([owner_id, session.user.id])
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/backin/{request_id}/refuse", status_code=status.HTTP_204_NO_CONTENT)
async def refuse(request_id: str, session: VaultSession = Depends(require_session), db: AsyncSession = Depends(get_db)) -> Response:
    row = await _helping(db, request_id, session.user)
    if row.state not in OPEN_STATES:
        raise HTTPException(status.HTTP_409_CONFLICT, "That's already over.")
    row.state, row.payload = "refused", None
    owner_id = row.user_id
    await service.activity(db, owner_id, "backin_refused")
    await db.commit()
    await notify_user(
        user_id=owner_id, category="passwords", title=f"{session.user.username} said no",
        body="They didn't let you back in. If you did ask, call them.", url="/passwords", tag=f"pw-backin-{row.id}",
    )
    await _tell_devices([owner_id, session.user.id])
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ------------------------------------------------------------------ keeping it tidy


async def on_reset(db: AsyncSession, user_id: uuid.UUID) -> list[uuid.UUID]:
    """Their vault goes, and its keys with it: nobody can help them back into it, and what was
    locked to them for others can't be opened any more. Returns who has to look for somebody
    again. The caller commits."""
    await db.execute(delete(PwEmergency).where(PwEmergency.grantor_id == user_id))
    rows = (await db.execute(select(PwEmergency).where(PwEmergency.grantee_id == user_id, PwEmergency.state.in_(("accepted", "ready"))))).scalars().all()
    for row in rows:
        row.keyset_box = row.share = row.share_sig = None
        row.state = "accepted"
        await db.execute(update(PwBackin).where(PwBackin.emergency_id == row.id, PwBackin.state.in_(OPEN_STATES)).values(state="expired", payload=None))
    return [row.grantor_id for row in rows]


async def sweep(db: AsyncSession) -> int:
    await _expire(db)
    res = await db.execute(delete(PwBackin).where(PwBackin.state.not_in(OPEN_STATES), PwBackin.asked_at < now() - timedelta(days=KEEP_DAYS)))
    await db.commit()
    return res.rowcount or 0
