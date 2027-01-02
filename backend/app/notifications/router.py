"""HTTP surface for the Web Push notifications feature.

Endpoints (mounted under ``/api/notifications``):

* ``GET  /public-key``          — VAPID application-server key so the
  frontend can ``pushManager.subscribe`` with it.
* ``GET  /subscriptions``       — list the caller's registered
  browsers / devices.
* ``POST /subscriptions``       — register a new device (idempotent
  via the ``(user_id, endpoint)`` unique constraint).
* ``PATCH /subscriptions/{id}`` — rename a device, or turn its switch
  on or off.
* ``DELETE /subscriptions/{id}``— unsubscribe one device.
* ``GET  /preferences``         — read per-user category toggles.
* ``PATCH /preferences``        — update one or more toggles.
* ``POST /test``                — fire a diagnostic push to every
  active subscription on the caller. Bypasses the per-category
  toggles (still honours the master switch) so the user can always
  confirm the round-trip works."""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings
from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db
from app.notifications.devices import starts_on
from app.notifications.dispatch import notify_user
from app.notifications.models import (
    Notification,
    PushPreferences,
    PushSubscription,
)
from app.notifications.schemas import (
    InboxResponse,
    NotificationActor,
    NotificationRow,
    PreferencesSchema,
    PreferencesUpdate,
    PublicKeyResponse,
    SubscribePayload,
    SubscriptionSummary,
    SubscriptionUpdate,
    TestPushResponse,
)

logger = logging.getLogger("promptly.notifications.router")

router = APIRouter()


# ---------------------------------------------------------------------
# Inbox — the durable notification list (0133). Promptly's own pages show the
# bell instead (``app/bell``), which also has what waits in the apps; this
# stays for pages opened before it.
# ---------------------------------------------------------------------


@router.get("/inbox", response_model=InboxResponse)
async def get_inbox(
    limit: int = 30,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> InboxResponse:
    """Newest-first inbox page + the unread badge count."""
    limit = max(1, min(100, limit))
    rows = (
        await db.execute(
            select(Notification, User)
            .outerjoin(User, User.id == Notification.actor_user_id)
            .where(Notification.user_id == user.id, Notification.dealt_at.is_(None))
            .order_by(Notification.created_at.desc())
            .limit(limit)
        )
    ).all()
    from sqlalchemy import func as sa_func

    unread = await db.scalar(
        select(sa_func.count())
        .select_from(Notification)
        .where(Notification.user_id == user.id, Notification.read_at.is_(None), Notification.dealt_at.is_(None))
    )
    return InboxResponse(
        items=[
            NotificationRow(
                id=n.id,
                category=n.category,
                title=n.title,
                body=n.body,
                url=n.url,
                workspace_id=n.workspace_id,
                actor=(
                    NotificationActor(
                        username=actor.username,
                        avatar_url=actor.avatar_url,
                        avatar_color=actor.avatar_color,
                    )
                    if actor is not None
                    else None
                ),
                read_at=n.read_at,
                created_at=n.created_at,
            )
            for n, actor in rows
        ],
        unread_count=int(unread or 0),
    )


@router.post("/inbox/{notification_id}/read", response_model=InboxResponse)
async def mark_read(
    notification_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> InboxResponse:
    row = await db.get(Notification, notification_id)
    if row is None or row.user_id != user.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    if row.read_at is None:
        row.read_at = datetime.now(timezone.utc)
        await db.commit()
    return await get_inbox(db=db, user=user)


@router.post("/inbox/read-all", response_model=InboxResponse)
async def mark_all_read(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> InboxResponse:
    from sqlalchemy import update as sa_update

    await db.execute(
        sa_update(Notification)
        .where(Notification.user_id == user.id, Notification.read_at.is_(None))
        .values(read_at=datetime.now(timezone.utc))
    )
    await db.commit()
    return await get_inbox(db=db, user=user)


# ---------------------------------------------------------------------
# VAPID public key
# ---------------------------------------------------------------------


@router.get("/public-key", response_model=PublicKeyResponse)
async def get_public_key(
    db: AsyncSession = Depends(get_db),
) -> PublicKeyResponse:
    """Return the server's VAPID application-server key.

    Reads from the ``app_settings`` row, where the bootstrap
    auto-generates a keypair on first boot if none was pre-set. 503
    only if both DB and env are empty (which shouldn't happen on a
    healthy install — see ``provision_vapid_keys``); the frontend uses
    the 503 to hide the Subscribe button and show a "ask your admin to
    set up push" hint instead of silently failing.
    """
    row = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
    public_key = row.vapid_public_key if row else None
    if not public_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Push notifications aren't configured on this server.",
        )
    return PublicKeyResponse(public_key=public_key)


# ---------------------------------------------------------------------
# Subscriptions
# ---------------------------------------------------------------------


def _summary(row: PushSubscription, quiet: frozenset | set = frozenset()) -> SubscriptionSummary:
    from app.notifications import devices

    out = SubscriptionSummary.model_validate(row)
    out.mobile = devices.is_mobile(row.user_agent)
    out.endpoint_hash = devices.endpoint_hash(row.endpoint)
    out.app = devices.is_native(row.user_agent)
    out.covered = row.id in quiet
    out.desktop = devices.is_desktop(row.endpoint)
    return out


async def _one(db: AsyncSession, user: User, row: PushSubscription) -> SubscriptionSummary:
    """A row's summary, knowing whether the app on its phone covers it."""
    from app.notifications import devices

    mine = (
        await db.execute(select(PushSubscription).where(PushSubscription.user_id == user.id))
    ).scalars().all()
    return _summary(row, devices.covered(mine))


async def _cover(db: AsyncSession, user: User, row: PushSubscription, covered_by: str | None) -> None:
    """Mark a browser's subscription as on a phone the app covers. Only
    for an app subscription this person really has; anything else is ignored
    (a stale address from the launcher: the browser carries on as it was)."""
    from app.notifications import devices

    if covered_by is None or devices.is_native(row.user_agent):
        return
    if covered_by == "":
        row.covered_by = None
        return
    mine = (
        await db.execute(select(PushSubscription).where(PushSubscription.user_id == user.id))
    ).scalars().all()
    if any(devices.is_native(r.user_agent) and devices.endpoint_hash(r.endpoint) == covered_by for r in mine):
        row.covered_by = covered_by


@router.get("/subscriptions", response_model=list[SubscriptionSummary])
async def list_subscriptions(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[SubscriptionSummary]:
    rows = (
        (
            await db.execute(
                select(PushSubscription)
                .where(PushSubscription.user_id == user.id)
                .order_by(PushSubscription.created_at.desc())
            )
        )
        .scalars()
        .all()
    )
    from app.notifications import devices

    quiet = devices.covered(rows)
    return [_summary(r, quiet) for r in rows]


@router.post(
    "/subscriptions",
    response_model=SubscriptionSummary,
    status_code=status.HTTP_201_CREATED,
)
async def create_subscription(
    payload: SubscribePayload,
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> SubscriptionSummary:
    """Register a new browser / device subscription.

    Idempotent: re-subscribing from the same browser (same endpoint)
    updates the existing row in place rather than creating a
    duplicate — otherwise a user who clicks "Enable" twice ends up
    receiving every notification twice.
    """
    return await _upsert_subscription(
        db,
        user,
        endpoint=payload.endpoint,
        keys=payload.keys,
        user_agent=payload.user_agent or request.headers.get("user-agent"),
        label=payload.label,
        covered_by=payload.covered_by,
    )


async def _push_address_ok(endpoint: str) -> None:
    """A push address is somewhere this server will POST to on its own,
    again and again, so it has to be a real push service out on the
    internet: https, and not this machine, the home network or the
    deployment's own services (anyone signed in could otherwise point the
    server at them)."""
    import asyncio

    from app.net.safe_fetch import UnsafeURLError, assert_url_is_safe

    bad = HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="That isn't a push service address.")
    if not isinstance(endpoint, str) or not endpoint.lower().startswith("https://") or len(endpoint) > 2000:
        raise bad
    try:
        await asyncio.to_thread(assert_url_is_safe, endpoint)
    except UnsafeURLError as e:
        if getattr(e, "reason", "") == "dns_failure":
            return  # a name that goes nowhere can't be reached either
        raise bad from e


async def _upsert_subscription(
    db: AsyncSession,
    user: User,
    *,
    endpoint: str,
    keys: dict[str, str],
    user_agent: str | None,
    label: str | None,
    covered_by: str | None = None,
) -> SubscriptionSummary:
    """One row per (person, endpoint): a repeat updates it in place."""
    await _push_address_ok(endpoint)
    p256dh = keys.get("p256dh")
    auth = keys.get("auth")
    if not p256dh or not auth:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Subscription payload is missing p256dh / auth keys.",
        )

    # Fast upsert — look first, update if found, else insert.
    existing = (
        await db.execute(
            select(PushSubscription).where(
                PushSubscription.user_id == user.id,
                PushSubscription.endpoint == endpoint,
            )
        )
    ).scalar_one_or_none()

    if existing is not None:
        existing.p256dh = p256dh
        existing.auth = auth
        if user_agent:
            existing.user_agent = user_agent
        if label:
            existing.label = label
        existing.last_used_at = datetime.now(timezone.utc)
        await _cover(db, user, existing, covered_by)
        await db.commit()
        await db.refresh(existing)
        return await _one(db, user, existing)

    row = PushSubscription(
        user_id=user.id,
        endpoint=endpoint,
        p256dh=p256dh,
        auth=auth,
        user_agent=user_agent,
        label=label,
        # Phones and tablets start on; a computer stays off until its
        # switch is turned on (Settings, Notifications).
        enabled=starts_on(user_agent),
    )
    db.add(row)
    try:
        await db.commit()
    except IntegrityError:
        # Lost the upsert race — someone else inserted the same
        # endpoint between our SELECT and INSERT. Recover cleanly.
        await db.rollback()
        row = (
            await db.execute(
                select(PushSubscription).where(
                    PushSubscription.user_id == user.id,
                    PushSubscription.endpoint == endpoint,
                )
            )
        ).scalar_one()
    if covered_by:
        await _cover(db, user, row, covered_by)
        await db.commit()
    await db.refresh(row)
    return await _one(db, user, row)


# ---------------------------------------------------------------------
# The Android app's own notifications
# ---------------------------------------------------------------------


class NativeSubscribe(BaseModel):
    """What the Android app sends once Google's push service gave it an
    address: the same three values a browser sends, plus the phone's name
    and the address this one replaces (Google changes them now and then)."""

    endpoint: str = Field(max_length=2000)
    keys: dict[str, str]
    device: str = Field(default="", max_length=80)
    version: str = Field(default="", max_length=20)
    replaces: str | None = Field(default=None, max_length=2000)
    #: Which phone (``devices.native_install``): 12 hex characters.
    install: str = Field(default="", max_length=12)


async def _phone_user(request: Request, db: AsyncSession) -> User:
    """The paired phone, by its app password (every pairing has ``upload``)."""
    from app.auth.basic import client_ip, user_from_basic

    return await user_from_basic(db, request.headers.get("authorization"), scope="upload", ip=client_ip(request))


@router.post("/native", response_model=SubscriptionSummary, status_code=status.HTTP_201_CREATED)
async def register_native(
    payload: NativeSubscribe,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> SubscriptionSummary:
    """The Promptly Android app registers to show notifications itself
    (its name, its icon, no browser in between). It is a push subscription
    like any other: same encryption, same device switch."""
    from app.notifications import devices

    user = await _phone_user(request, db)
    if not devices.is_push_service(payload.endpoint):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="That isn't a push service address.")
    if payload.replaces and payload.replaces != payload.endpoint:
        await db.execute(
            delete(PushSubscription).where(
                PushSubscription.user_id == user.id, PushSubscription.endpoint == payload.replaces
            )
        )
    # The same phone again with a new address and nothing remembered (the app
    # was reinstalled): its old row goes, with the owner's switch carried over.
    was_off = False
    if devices.native_install(devices.native_user_agent("0", "x", payload.install)):
        mine = (
            await db.execute(select(PushSubscription).where(PushSubscription.user_id == user.id))
        ).scalars().all()
        for old in mine:
            if old.endpoint != payload.endpoint and devices.native_install(old.user_agent) == payload.install:
                was_off = was_off or not old.enabled
                await db.delete(old)
    name = payload.device.strip() or "Android phone"
    out = await _upsert_subscription(
        db,
        user,
        endpoint=payload.endpoint,
        keys=payload.keys,
        user_agent=devices.native_user_agent(payload.version, name, payload.install),
        label=name,
    )
    if was_off and out.enabled:
        row = await db.get(PushSubscription, out.id)
        row.enabled = False
        await db.commit()
        out.enabled = False
    return out


class NativeGone(BaseModel):
    endpoint: str = Field(max_length=2000)


@router.post("/native/gone", status_code=status.HTTP_204_NO_CONTENT)
async def unregister_native(
    payload: NativeGone,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> Response:
    user = await _phone_user(request, db)
    await db.execute(
        delete(PushSubscription).where(PushSubscription.user_id == user.id, PushSubscription.endpoint == payload.endpoint)
    )
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch("/subscriptions/{sub_id}", response_model=SubscriptionSummary)
async def update_subscription(
    sub_id: uuid.UUID,
    payload: SubscriptionUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> SubscriptionSummary:
    row = await db.get(PushSubscription, sub_id)
    if row is None or row.user_id != user.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)

    data = payload.model_dump(exclude_unset=True)
    if "label" in data:
        row.label = data["label"]
    if data.get("enabled") is not None:
        row.enabled = data["enabled"]
    await _cover(db, user, row, data.get("covered_by"))
    await db.commit()
    await db.refresh(row)
    return await _one(db, user, row)


@router.delete(
    "/subscriptions/{sub_id}", status_code=status.HTTP_204_NO_CONTENT
)
async def delete_subscription(
    sub_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> Response:
    row = await db.get(PushSubscription, sub_id)
    if row is None or row.user_id != user.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    await db.delete(row)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------------
# Promptly for desktop: the installed app's window collects its own
# ---------------------------------------------------------------------


class DesktopDevice(BaseModel):
    #: An id the app's page made up and keeps (32 hex characters).
    device: str = Field(min_length=32, max_length=32)


class DesktopNext(DesktopDevice):
    #: Where the page had got to (the ``cursor`` of its last answer). Left
    #: out on a first ask: only what is sent from now on.
    after: str | None = Field(default=None, pattern=r"^\d{1,20}-\d{1,20}$")


async def _desktop_row(db: AsyncSession, user: User, device: str) -> PushSubscription | None:
    from app.notifications import devices

    endpoint = devices.desktop_endpoint(device)
    if endpoint is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="That isn't a desktop app's id.")
    return (
        await db.execute(
            select(PushSubscription).where(PushSubscription.user_id == user.id, PushSubscription.endpoint == endpoint)
        )
    ).scalar_one_or_none()


@router.post("/desktop", response_model=SubscriptionSummary, status_code=status.HTTP_201_CREATED)
async def register_desktop(
    request: Request,
    payload: DesktopDevice,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> SubscriptionSummary:
    """Turn on, in Promptly for desktop. An ordinary device row with no
    push address (``devices.DESKTOP_PREFIX``). It starts **on**: there is no
    browser permission question in the app, so pressing Turn on is the yes.
    Doing it again leaves the row, and its switch, as they were."""
    from app.notifications import devices

    row = await _desktop_row(db, user, payload.device)
    mac = "Mac OS X" in (request.headers.get("user-agent") or "")
    if row is None:
        row = PushSubscription(
            user_id=user.id,
            endpoint=devices.desktop_endpoint(payload.device),
            p256dh="-",
            auth="-",
            user_agent=f"PromptlyDesktop ({'Mac OS X' if mac else 'Windows'})",
            label=f"Promptly for {'Mac' if mac else 'Windows'}",
            enabled=True,
            last_used_at=datetime.now(timezone.utc),
        )
        db.add(row)
        try:
            await db.commit()
        except IntegrityError:
            await db.rollback()
            row = await _desktop_row(db, user, payload.device)
            if row is None:
                raise
    await db.refresh(row)
    return await _one(db, user, row)


#: How long ``/desktop/next`` waits for something to show before answering
#: with nothing (the page asks again straight away). Under nginx's 60 s.
DESKTOP_WAIT_SECONDS = 25


@router.post("/desktop/next")
async def desktop_next(
    payload: DesktopNext,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    """What to show on this desktop app, as it arrives: waits up to
    ``DESKTOP_WAIT_SECONDS`` and answers ``{"items": [...], "cursor": "..."}``
    (each item the same JSON a push carries, plus ``at``, when it was sent).
    The page sends ``cursor`` back as ``after`` next time. Reading takes
    nothing away, so a wait left behind by a page that was reloaded can't
    swallow what the new page is waiting for. 404: this app isn't set up for
    notifications (never turned on, or removed from the device list), so the
    page stops asking."""
    import json

    from app.notifications import devices
    from app.redis_client import redis

    row = await _desktop_row(db, user, payload.device)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    now = datetime.now(timezone.utc)
    # "Still here", at most once a day (``devices.DESKTOP_GONE_DAYS``).
    if row.last_used_at is None or (now - row.last_used_at).total_seconds() > 86400:
        row.last_used_at = now
        await db.commit()
    key = devices.desktop_queue(row.id)
    # Waiting must not hold a database connection (see the streaming endpoints).
    await db.close()

    items: list[dict] = []
    cursor = payload.after
    try:
        if cursor is None:
            # A first ask: from the newest thing there is, so only news.
            last = await redis.xrevrange(key, count=1)
            cursor = last[0][0] if last else "0-0"
        got = await redis.xread({key: cursor}, count=devices.DESKTOP_KEEP, block=DESKTOP_WAIT_SECONDS * 1000)
        for _stream, entries in got or []:
            for entry_id, fields in entries:
                cursor = entry_id
                try:
                    item = json.loads(fields.get("p", ""))
                except ValueError:
                    continue
                if isinstance(item, dict):
                    items.append(item)
    except Exception:  # noqa: BLE001 - Redis away: nothing now, the page asks again
        logger.warning("desktop notifications: couldn't read the list", exc_info=True)
    return {"items": items, "cursor": cursor}


# ---------------------------------------------------------------------
# Preferences
# ---------------------------------------------------------------------


async def _get_or_create_prefs(
    db: AsyncSession, user: User
) -> PushPreferences:
    row = await db.get(PushPreferences, user.id)
    if row is None:
        row = PushPreferences(user_id=user.id)
        db.add(row)
        await db.flush()
    return row


def _hhmm(t) -> str | None:  # noqa: ANN001
    return t.strftime("%H:%M") if t is not None else None


def _clock(v: str):  # noqa: ANN202
    from datetime import time as _time

    hh, mm = (int(x) for x in v.split(":"))
    return _time(hh, mm)


async def _prefs_out(db: AsyncSession, user: User, prefs: PushPreferences) -> PreferencesSchema:
    """The toggles plus quiet hours, the daily-summary choices, and the
    context the page shows (summary time, time zone, quiet right now)."""
    from app.notifications import quiet
    from app.notifications.dispatch import RULES, SUMMARY_CATEGORIES, way_of
    from app.today.push import prefs as today_prefs

    try:
        summary_time = (await today_prefs(db, user))["time"]
    except Exception:  # noqa: BLE001 — the page still works without it
        logger.warning("couldn't read the Today summary time", exc_info=True)
        summary_time = "08:00"
    tz = quiet.zone_of(user.settings)
    base = {c.key: getattr(prefs, c.key) for c in PushPreferences.__table__.columns if isinstance(getattr(prefs, c.key), bool)}
    weekend = prefs.quiet_weekend_start is not None and prefs.quiet_weekend_end is not None
    return PreferencesSchema(
        **base,
        quiet_start=_hhmm(prefs.quiet_start) or "22:00",
        quiet_end=_hhmm(prefs.quiet_end) or "07:00",
        quiet_weekend=weekend,
        quiet_weekend_start=_hhmm(prefs.quiet_weekend_start) if weekend else None,
        quiet_weekend_end=_hhmm(prefs.quiet_weekend_end) if weekend else None,
        summary_categories=[c for c in (prefs.summary_categories or []) if c in SUMMARY_CATEGORIES],
        summary_capable=list(SUMMARY_CATEGORIES),
        summary_time=summary_time,
        timezone=str(tz.key),
        ways={c: way_of(prefs, c) for c in RULES if isinstance(getattr(prefs, c, None), bool)},
        quiet_now=quiet.is_quiet(prefs, datetime.now(timezone.utc), tz),
    )


@router.get("/preferences", response_model=PreferencesSchema)
async def get_preferences(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> PreferencesSchema:
    prefs = await _get_or_create_prefs(db, user)
    await db.commit()
    return await _prefs_out(db, user, prefs)


@router.patch("/preferences", response_model=PreferencesSchema)
async def update_preferences(
    payload: PreferencesUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> PreferencesSchema:
    from app.notifications.dispatch import SUMMARY_CATEGORIES, set_way

    prefs = await _get_or_create_prefs(db, user)
    data = payload.model_dump(exclude_unset=True)
    for category, way in (data.pop("ways", None) or {}).items():
        try:
            set_way(prefs, category, way)
        except ValueError as exc:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, detail=f"{category} can't be told that way.") from exc
    if "summary_categories" in data:
        cats = data.pop("summary_categories") or []
        bad = [c for c in cats if c not in SUMMARY_CATEGORIES]
        if bad:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"These can't go in the daily summary: {', '.join(bad)}",
            )
        prefs.summary_categories = list(dict.fromkeys(cats))
    for key in ("quiet_start", "quiet_end"):
        if key in data:
            value = data.pop(key)
            if value is not None:
                setattr(prefs, key, _clock(value))
    weekend = data.pop("quiet_weekend", None)
    w_start = data.pop("quiet_weekend_start", None)
    w_end = data.pop("quiet_weekend_end", None)
    if weekend is False:
        prefs.quiet_weekend_start = prefs.quiet_weekend_end = None
    elif weekend is True or w_start or w_end:
        on = weekend is True or prefs.quiet_weekend_start is not None
        if on:
            prefs.quiet_weekend_start = _clock(w_start) if w_start else (prefs.quiet_weekend_start or prefs.quiet_start)
            prefs.quiet_weekend_end = _clock(w_end) if w_end else (prefs.quiet_weekend_end or prefs.quiet_end)
    for key, value in data.items():
        if value is not None:
            setattr(prefs, key, value)
    await db.commit()
    await db.refresh(prefs)
    from app.bell import changed

    await changed([user.id])
    return await _prefs_out(db, user, prefs)


# ---------------------------------------------------------------------
# Test push
# ---------------------------------------------------------------------


@router.post("/test", response_model=TestPushResponse)
async def send_test_push(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> TestPushResponse:
    """Push to every device the caller registered and report what the push
    services accepted — delivered, failed, or gone (an unsubscribed
    browser, now removed)."""
    from app.notifications.dispatch import send_test_push as _send

    outcome = await _send(user.id)
    return TestPushResponse(
        sent=outcome["delivered"],
        failed=outcome["failed"],
        removed=outcome["removed"],
    )


# ---------------------------------------------------------------------
# Admin endpoint to wipe all pushes for the current user (panic button)
# ---------------------------------------------------------------------


@router.delete("/subscriptions", status_code=status.HTTP_204_NO_CONTENT)
async def unsubscribe_all(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> Response:
    """One-click "unsubscribe everything" for the Account page.

    Useful when the user has installed Promptly on half a dozen
    machines over the years and just wants a clean slate without
    renaming each device first."""
    await db.execute(
        delete(PushSubscription).where(PushSubscription.user_id == user.id)
    )
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------------
# A push's button ("Going", "Done", "Snooze 1 hour") — no session
# ---------------------------------------------------------------------


class _ActionIn(BaseModel):
    token: str = Field(min_length=10, max_length=2000)
    # What was typed into the notification (a Rooms reply).
    text: str | None = Field(default=None, max_length=4000)


async def _action_limit(request: Request) -> None:
    from limits import parse

    from app.rate_limit import rate_limit

    await rate_limit(parse("60/minute"), bucket="notification_action")(request)


@router.post("/action", dependencies=[Depends(_action_limit)])
async def notification_action(body: _ActionIn, db: AsyncSession = Depends(get_db)) -> dict:
    """Tapped from a notification. The service worker can't sign in, so the
    signed token (one person, one action, one target, a week) is the key —
    see ``app/notifications/actions.py``."""
    from app.notifications.actions import ActionRefused, perform

    try:
        message = await perform(db, body.token, body.text)
    except ActionRefused as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_410_GONE if str(exc) == "gone" else status.HTTP_401_UNAUTHORIZED,
            detail="That button doesn't work any more — open Promptly instead.",
        ) from exc
    return {"ok": True, "message": message}
