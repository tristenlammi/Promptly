"""Invites: what a link is, what it lets someone become, and using it.

The link is ``<address>/join#<secret>``. The part after ``#`` is never sent
to a server by a browser: not to Promptly's own access log, not to a site
opened next, not by a messenger that fetches the page to draw a preview. The
page takes it out of the address and sends it in the body of a POST. Only a
SHA-256 of it is stored, so a link can be shown once and never read back.

Everything that makes a link stop working (used, taken back, too old, the
person who made it is gone or no longer an admin) is one condition,
:func:`_open`, and an outsider gets one answer for all of them.
"""
from __future__ import annotations

import base64
import hashlib
import re
import secrets
import unicodedata
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import HTTPException, Request, status
from limits import parse
from sqlalchemy import and_, exists, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings
from app.auth.models import User

from .models import Invite

DAYS = 7
EXPIRES = timedelta(days=DAYS)
# Links or codes that don't work, from one address.
_WRONG = parse("15 per 10 minutes")
KINDS = ("adult", "child", "guest")

# One answer for a link that never was, was used, was taken back or is too old.
DEAD = "This link doesn't work any more."

# In the order they're shown (a picture of them comes before). "app" is only
# shown where nothing works without it: on an iPhone, and where a phone has to
# have it for notifications. What else is there waits until they've looked
# around: it's offered on Today some days later, one thing at a time.
ORDER = ("app", "notifications", "hi")
STEPS: dict[str, tuple[str, ...]] = {"adult": ORDER, "child": ORDER, "guest": ORDER}
# A guest doesn't keep their photos or passwords here; a child has no vault.
OFFERS: dict[str, tuple[str, ...]] = {"adult": ("photos", "passwords"), "child": ("photos",), "guest": ()}
OFFER_ORDER = ("notifications", "photos", "passwords")

# A child's or guest's AI use in a day, unless the server's own limit is lower.
CHILD_DAILY_TOKENS = 300_000
GUEST_DAILY_TOKENS = 100_000
GUEST_STORAGE = 5 * 1024**3

_LANGS = {"en", "en-gb", "en-au", "es", "fr", "pt"}


def new_token() -> str:
    """26 letters and digits: 130 random bits, and nothing a messenger
    would leave out of a link (``-``, ``_`` or ``.`` at its end)."""
    return base64.b32encode(secrets.token_bytes(17)).decode()[:26].lower()


def token_hash(token: str) -> str:
    return hashlib.sha256(token.strip().lower().encode("utf-8", "replace")).hexdigest()


def now() -> datetime:
    return datetime.now(timezone.utc)


def dead() -> HTTPException:
    return HTTPException(status.HTTP_404_NOT_FOUND, DEAD)


def clean_words(raw: str) -> str:
    """One line of plain text: no control or direction-changing characters."""
    kept = "".join(c for c in raw if c.isspace() or unicodedata.category(c)[0] != "C" or c == "\u200d")
    return " ".join(kept.split())


def _open(at: datetime) -> Any:
    """A link that still works. The person who made it has to be an admin
    who can still sign in: a link doesn't outlive the right to send it."""
    return and_(
        Invite.used_at.is_(None),
        Invite.revoked_at.is_(None),
        Invite.expires_at > at,
        exists().where(User.id == Invite.created_by, User.role == "admin", User.disabled.is_(False)),
    )


async def find(db: AsyncSession, token: str) -> Invite | None:
    """Look, without using it up."""
    return (
        await db.execute(select(Invite).where(Invite.token_hash == token_hash(token), _open(now())))
    ).scalar_one_or_none()


async def claim(db: AsyncSession, token: str) -> Invite | None:
    """Use it, once. In the caller's transaction, so an account that can't be
    made gives the link back. Two people at the same moment: the second
    waits for the first's row, then no longer matches."""
    at = now()
    return (
        await db.execute(
            update(Invite)
            .where(Invite.token_hash == token_hash(token), _open(at))
            .values(used_at=at)
            .returning(Invite)
            .execution_options(synchronize_session=False)
        )
    ).scalar_one_or_none()


def state(inv: Invite) -> str:
    if inv.used_at is not None:
        return "joined"
    if inv.revoked_at is not None:
        return "taken_back"
    return "expired" if inv.expires_at <= now() else "waiting"


# ------------------------------------------------------------------ names


def username_from(name: str) -> str:
    """"Zoë van Dijk" → "Zoe.van.Dijk"; "" when nothing of it is usable."""
    plain = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    out = re.sub(r"[^A-Za-z0-9_.-]+", ".", plain).strip("._-")
    if not out:
        return ""
    out = out[:40].rstrip("._-")
    return out if len(out) >= 3 else f"{out}{'123'[: 3 - len(out)]}"


async def taken(db: AsyncSession, username: str) -> bool:
    """Is that name someone's, whatever its capitals?"""
    return bool(await db.scalar(select(func.count(User.id)).where(func.lower(User.username) == username.lower())))


async def free_username(db: AsyncSession, name: str) -> str:
    base = username_from(name)
    if not base or not await taken(db, base):
        return base
    for n in range(2, 60):
        if not await taken(db, f"{base}{n}"):
            return f"{base}{n}"
    return ""


async def family_name(db: AsyncSession, user: User) -> str:
    """What this place is called: the name an admin gave Porch's Everyone
    ("Lammi Clan") when there is one, else "Tristen's family"."""
    from app.porch.core import EVERYONE_NAME
    from app.porch.models import PorchGroup

    name = await db.scalar(select(PorchGroup.name).where(PorchGroup.kind == "everyone").limit(1))
    if name and name != EVERYONE_NAME:
        return name[:80]
    return f"{user.username}'s family"


# ------------------------------------------------------------------ what they may do


def _lower(ours: int, server: int | None) -> int | None:
    """Our limit, or None (the server's own) where that's already lower."""
    return None if server is not None and server <= ours else ours


async def allowances(db: AsyncSession, kind: str) -> dict[str, Any]:
    """What an adult, a child or a guest starts with. All of it is ordinary
    account settings an admin can change afterwards in Users."""
    cfg = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
    if kind == "adult":
        return {"can_use_automations": True}
    out: dict[str, Any] = {
        "can_generate_images": False,
        "can_use_automations": False,
        "can_reach_private_network": False,
    }
    # One model, the one the admin chose for everyone; without a choice, the
    # same models as anyone else.
    if cfg is not None and cfg.default_chat_model_id:
        out["allowed_models"] = [cfg.default_chat_model_id]
        out["model_locked"] = True
    daily = cfg.default_daily_token_budget if cfg else None
    if kind == "child":
        out["study_level_lock"] = "child"
        out["daily_token_budget"] = _lower(CHILD_DAILY_TOKENS, daily)
    else:
        out["lives_here"] = False
        out["daily_token_budget"] = _lower(GUEST_DAILY_TOKENS, daily)
        out["storage_cap_bytes"] = _lower(GUEST_STORAGE, cfg.default_storage_cap_bytes if cfg else None)
    return out


def phone_settings(tz: str | None, language: str | None) -> dict[str, Any]:
    """The time zone and spelling language the phone says it has, when we
    know them. Anything else is left out, never an error."""
    out: dict[str, Any] = {}
    if tz:
        try:
            ZoneInfo(tz)
            out["timezone"] = tz
        except Exception:  # noqa: BLE001 - whatever a browser sends
            pass
    if language:
        lang = language.strip().lower().replace("_", "-")
        pick = lang if lang in _LANGS else lang.split("-")[0]
        if pick in _LANGS:
            out["spellcheck_lang"] = pick
    return out


# ------------------------------------------------------------------ calendars


async def own_shared_calendars(db: AsyncSession, user_id: uuid.UUID) -> list[Any]:
    """The shared calendars this person made (nobody else's: an admin only
    ever sees their own)."""
    from app.calendars.models import CalCalendar

    return list(
        (
            await db.execute(
                select(CalCalendar)
                .where(CalCalendar.owner_id == user_id, CalCalendar.personal.is_(False))
                .order_by(CalCalendar.name)
            )
        ).scalars()
    )


async def put_on_calendars(db: AsyncSession, inv: Invite, user: User) -> None:
    """Their own calendar, and the inviter's shared ones that were ticked
    and are still the inviter's."""
    from app.calendars import core as cal
    from app.calendars.models import CalMember

    await cal.ensure_personal(db, user)
    if inv.calendar_ids and inv.created_by:
        wanted = set(inv.calendar_ids)
        role = "editor" if inv.kind == "adult" else "viewer"
        for c in await own_shared_calendars(db, inv.created_by):
            if str(c.id) in wanted:
                db.add(CalMember(calendar_id=c.id, user_id=user.id, role=role))
    await db.flush()


# ------------------------------------------------------------------ groups in Rooms


async def own_groups(db: AsyncSession, user_id: uuid.UUID) -> list[tuple[Any, int]]:
    """The groups in Rooms this person may put somebody in, and how many
    people each has: the ones they look after (``rooms/groups.py``)."""
    from app.rooms.models import RoomSpace, RoomSpaceMember

    anyone = aliased(RoomSpaceMember)
    people = (
        select(func.count()).select_from(anyone).where(anyone.space_id == RoomSpace.id).correlate(RoomSpace).scalar_subquery()
    )
    rows = await db.execute(
        select(RoomSpace, people)
        .join(RoomSpaceMember, RoomSpaceMember.space_id == RoomSpace.id)
        .where(
            RoomSpaceMember.user_id == user_id,
            RoomSpaceMember.role.in_(("owner", "admin")),
            RoomSpace.gone.is_(None),
        )
        .order_by(RoomSpace.created_at)
    )
    return [(space, n) for space, n in rows.all()]


async def put_in_groups(db: AsyncSession, inv: Invite, user: User) -> None:
    """Into the groups that were ticked, as if the inviter did it by hand now:
    only what they still look after, with the same line in the chat."""
    from app.rooms import groups

    wanted = {g["id"]: bool(g.get("history")) for g in inv.groups or []}
    inviter = await db.get(User, inv.created_by) if inv.created_by else None
    if not wanted or inviter is None:
        return
    for space, _ in await own_groups(db, inviter.id):
        if str(space.id) in wanted:
            try:
                await groups.put_in(db, space, inviter, [user.id], history=wanted[str(space.id)], welcome=False)
            except HTTPException:  # full by now; the others still count
                continue


# ------------------------------------------------------------------ tries


async def enough_tries(request: Request, bucket: str) -> None:
    """429 once an address has sent too many links that don't work. Links
    that work don't count, so a whole family can join from one home."""
    from app import rate_limit

    if rate_limit._settings.RATE_LIMIT_ENABLED and not await rate_limit._limiter.test(
        _WRONG, bucket, rate_limit._client_ip(request)
    ):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Too many tries. Wait a few minutes.")


async def wrong_try(request: Request, bucket: str) -> None:
    from app import rate_limit

    if rate_limit._settings.RATE_LIMIT_ENABLED:
        await rate_limit._limiter.hit(_WRONG, bucket, rate_limit._client_ip(request))


