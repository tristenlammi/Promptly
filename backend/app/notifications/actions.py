"""Buttons on a push ("Going" / "Can't go", "Done" / "Snooze 1 hour").

The service worker shows each push's ``actions``; tapping one POSTs that
action's token to ``/api/notifications/action``. The worker has no session
(it can't read the app's sign-in), so the token is the key: an HMAC of
(user, action, target, expiry, token version) under the app's secret. It
does exactly one thing for one person, stops working after a week, and dies
with "sign out everywhere" (the user's token version moves on).

A platform without notification buttons just opens the push's link, as before.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.config import get_settings

logger = logging.getLogger("promptly.notifications.actions")

TTL_S = 7 * 24 * 3600
_DOMAIN = b"promptly-notification-action:v1:"

# action id → what the button says
LABELS = {
    "cal_going": "Going",
    "cal_declined": "Can't go",
    "cal_snooze": "Snooze 10 min",
    "task_done": "Done",
    "task_snooze": "Snooze 1 hour",
    "habit_done": "Done",
    "habit_snooze": "Later",
    # Health: this dose, of this day, at this time.
    "dose_taken": "Taken",
    "dose_skipped": "Skip",
    # Calls (0282): a ringing DM call. Decline works from the push alone;
    # Answer needs media, so its token is redeemed by the page or the
    # Android incoming-call screen at /api/calls/answer (never here).
    "call_decline": "Decline",
    "call_answer": "Answer",
    # A missed call: the Android app's "Call back" starts a call with it at
    # /api/calls/callback (never here; a browser's notification has no such button).
    "call_back": "Call back",
    # Porch (WP-P1.7): a group invite, a tag waiting for your yes.
    "porch_join": "Join",
    "porch_decline": "Not now",
    "porch_tag_yes": "Show it",
    "porch_tag_no": "Not me",
    # A workspace, or a habit to do together, you were asked to join.
    "ws_join": "Join",
    "ws_decline": "Not now",
    "habit_join": "Join",
    "habit_decline": "Not now",
    # Rooms: answer a message, or mark its room read, from the notification.
    "room_reply": "Reply",
    "room_read": "Mark as read",
    # Mail: put it away, back tomorrow morning, or open it with a reply started. Reply
    # sends nothing by itself, so it never comes back here.
    "mail_done": "Done",
    "mail_later": "Later",
    "mail_reply": "Reply",
}


class ActionRefused(Exception):
    """The token is bad, expired, or the thing it points at is gone."""


def _key() -> bytes:
    return _DOMAIN + get_settings().SECRET_KEY.encode("utf-8")


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def sign(user: User, action: str, target: str, *, ttl_s: int = TTL_S, now: float | None = None) -> str:
    body = {"u": str(user.id), "a": action, "t": target, "e": int((now or time.time()) + ttl_s), "v": int(user.token_version or 0)}
    raw = json.dumps(body, separators=(",", ":"), sort_keys=True).encode("utf-8")
    mac = hmac.new(_key(), raw, hashlib.sha256).digest()
    return f"{_b64(raw)}.{_b64(mac)}"


def verify(token: str, *, now: float | None = None) -> dict[str, Any]:
    """The token's claims, or :class:`ActionRefused`. Doesn't check the user
    (see :func:`perform`)."""
    try:
        raw_b64, mac_b64 = token.split(".", 1)
        raw = _unb64(raw_b64)
        mac = _unb64(mac_b64)
    except (ValueError, TypeError) as exc:
        raise ActionRefused("bad token") from exc
    if not hmac.compare_digest(mac, hmac.new(_key(), raw, hashlib.sha256).digest()):
        raise ActionRefused("bad token")
    try:
        body = json.loads(raw)
    except ValueError as exc:
        raise ActionRefused("bad token") from exc
    if not isinstance(body, dict) or body.get("a") not in LABELS:
        raise ActionRefused("bad token")
    if int(body.get("e") or 0) < (now or time.time()):
        raise ActionRefused("expired")
    return body


def buttons(user: User, *pairs: tuple[str, str]) -> dict[str, Any]:
    """``extra`` for :func:`notify_user`: [(action, target), …] → the
    worker's ``actions`` (each with its own token)."""
    return {"actions": [{"action": a, "title": LABELS[a], "token": sign(user, a, t)} for a, t in pairs]}


def task_buttons(user: User, file_id: uuid.UUID, key: str) -> dict[str, Any] | None:
    """A Tasks reminder's buttons, from its reminder key — ``task:<id>:<due>:<min>``
    (or a snoozed one, ``snooze:<ts>:task:…``). None for anything else."""
    orig = key.split(":", 2)[2] if key.startswith("snooze:") and key.count(":") >= 2 else key
    parts = orig.split(":")
    if len(parts) < 2 or parts[0] != "task" or not parts[1]:
        return None
    return buttons(user, ("task_done", f"{file_id}|{parts[1]}"), ("task_snooze", f"{file_id}|{key}"))


def habit_buttons(user: User, file_id: uuid.UUID, key: str) -> dict[str, Any] | None:
    """A habit reminder's buttons, from its key ``habit:<id>:<day>:<clock>``
    (or a later one, ``snooze:<ts>:habit:…``). Done ticks the day the reminder
    was for, also when it's pressed after midnight."""
    orig = key.split(":", 2)[2] if key.startswith("snooze:") and key.count(":") >= 2 else key
    parts = orig.split(":")
    if len(parts) < 3 or parts[0] != "habit" or not parts[1]:
        return None
    return buttons(user, ("habit_done", f"{file_id}|{parts[1]}|{parts[2]}"), ("habit_snooze", f"{file_id}|{key}"))


def dose_buttons(user: User, file_id: uuid.UUID, key: str) -> dict[str, Any] | None:
    """A medicine reminder's buttons, from its key ``dose:<med>:<day>T<HH:MM>``
    (or its second nudge, ``…:again``). They name the very dose the reminder was
    about, so they're right the next morning and in another time zone."""
    parts = key.removesuffix(":again").split(":", 2)
    if len(parts) != 3 or parts[0] != "dose" or "T" not in parts[2]:
        return None
    day, _, slot = parts[2].partition("T")
    target = f"{file_id}|{parts[1]}|{day}|{slot}"
    return buttons(user, ("dose_taken", target), ("dose_skipped", target))


# ------------------------------------------------------------------ doing it


async def perform(db: AsyncSession, token: str, text: str | None = None) -> str:
    """Do what the token says, as its person. Returns a short line for the
    worker to show ("You're going to Dinner"). Commits. ``text``: what was
    typed into the notification (a Rooms reply)."""
    claims = verify(token)
    try:
        uid = uuid.UUID(str(claims["u"]))
    except ValueError as exc:
        raise ActionRefused("bad token") from exc
    user = await db.get(User, uid)
    if user is None or user.disabled or int(user.token_version or 0) != int(claims.get("v") or 0):
        raise ActionRefused("bad token")
    action, target = claims["a"], str(claims.get("t") or "")
    if action in ("cal_going", "cal_declined"):
        return await _rsvp(db, user, target, "going" if action == "cal_going" else "declined")
    if action == "cal_snooze":
        return await _cal_snooze(db, user, target)
    if action == "task_done":
        return await _task_done(db, user, target)
    if action in ("task_snooze", "habit_snooze"):
        return await _item_snooze(db, user, target)
    if action == "habit_done":
        return await _habit_done(db, user, target)
    if action in ("dose_taken", "dose_skipped"):
        return await _dose(db, user, target, "taken" if action == "dose_taken" else "skipped")
    if action in ("ws_join", "ws_decline"):
        return await _workspace(db, user, target, action == "ws_join")
    if action in ("habit_join", "habit_decline"):
        return await _circle(db, user, target, action == "habit_join")
    if action == "call_decline":
        return await _call_decline(db, user, target)
    if action in ("room_reply", "room_read"):
        return await _room(db, user, action, target, text)
    if action in ("mail_done", "mail_later"):
        return await _mail(db, user, action, target)
    if action.startswith("porch_"):
        from app.porch import push as porch_push

        try:
            return await porch_push.do_action(db, user, action, target)
        except LookupError as exc:
            raise ActionRefused("gone") from exc
    raise ActionRefused("bad token")


def _uuid(s: str) -> uuid.UUID:
    try:
        return uuid.UUID(s)
    except ValueError as exc:
        raise ActionRefused("bad target") from exc


async def _rsvp(db: AsyncSession, user: User, target: str, status: str) -> str:
    from fastapi import HTTPException

    from app.calendars import service
    from app.calendars.models import CalEvent

    eid = _uuid(target)
    try:
        await service.rsvp(db, user, eid, status)
    except HTTPException as exc:
        raise ActionRefused("gone") from exc
    await db.commit()
    ev = await db.get(CalEvent, eid)
    title = ev.title if ev else "the event"
    return f"You're going to {title}" if status == "going" else f"You can't make {title}"


SNOOZE_CAL = timedelta(minutes=10)


async def _cal_snooze(db: AsyncSession, user: User, target: str) -> str:
    """Remind again in 10 minutes. Saved in ``cal_event_snoozes`` (so a
    restart doesn't lose it); the calendar reminder loop sends it when it's
    due and deletes the row. Snoozing the same one again moves it."""
    from fastapi import HTTPException
    from sqlalchemy.dialects.postgresql import insert

    from app.calendars import core
    from app.calendars.models import CalEventSnooze

    eid_s, _, occ_s = target.partition("|")
    eid = _uuid(eid_s)
    try:
        ev, _m, _att = await core.load_event(db, eid, user)
        start = datetime.fromisoformat(occ_s.replace("Z", "+00:00")).astimezone(timezone.utc)
    except (HTTPException, ValueError) as exc:
        raise ActionRefused("gone") from exc
    until = datetime.now(timezone.utc) + SNOOZE_CAL
    await db.execute(
        insert(CalEventSnooze)
        .values(user_id=user.id, event_id=ev.id, occurrence=start, until=until)
        .on_conflict_do_update(constraint="uq_cal_event_snoozes", set_={"until": until})
    )
    title = ev.title
    await db.commit()
    return f"I'll remind you about {title} in 10 minutes"


async def _task_done(db: AsyncSession, user: User, target: str) -> str:
    import copy

    from app.items import service as items
    from app.items.registry import get_spec
    from app.items.spec import ActionError

    fid_s, _, task_id = target.partition("|")
    fid = _uuid(fid_s)
    try:
        row, doc, _access = await items.load(db, user, fid, need="edit", lock=True)
    except items.ItemNotFound as exc:
        raise ActionRefused("gone") from exc
    spec = get_spec(doc.kind)
    if spec is None or doc.kind != "tasks":
        raise ActionRefused("gone")
    data = copy.deepcopy(doc.data)
    ctx = items.make_context(db, user, row.id, spec)
    try:
        out = await items.run_action(ctx, spec, data, "complete_tasks", {"tasks": [task_id]})
        await items.save_data(db, user, row, doc, data, base_revision=None)
    except (ActionError, items.ItemError) as exc:
        raise ActionRefused("gone") from exc
    await db.commit()
    return out.summary if out.summary != "Nothing to change" else "Already done"


async def _workspace(db: AsyncSession, user: User, target: str, yes: bool) -> str:
    """Yes or no to a workspace: the same two calls the page makes."""
    from sqlalchemy import select

    from app.workspaces import shares
    from app.workspaces.models import Workspace, WorkspaceShare

    row = await db.scalar(select(WorkspaceShare).where(WorkspaceShare.workspace_id == _uuid(target), WorkspaceShare.invitee_user_id == user.id))
    if row is None or row.status != "pending":
        raise ActionRefused("gone")
    if yes:
        await shares.accept_workspace_share_invite(row.id, db, user)
    else:
        await shares.decline_workspace_share_invite(row.id, db, user)
    ws = await db.get(Workspace, row.workspace_id)
    name = ws.title if ws else "the workspace"
    return f"You joined {name}" if yes else f"You said not now to {name}"


async def _circle(db: AsyncSession, user: User, target: str, yes: bool) -> str:
    from app.items.kinds.habits import together

    try:
        if yes:
            await together.join(db, user, _uuid(target))
        else:
            await together.decline(db, user, _uuid(target))
    except together.Refused as exc:
        raise ActionRefused("gone") from exc
    await db.commit()
    return "You're doing it together" if yes else "You said not now"


SNOOZE_TASK = timedelta(hours=1)


async def _habit_done(db: AsyncSession, user: User, target: str) -> str:
    """One tick, the same as a tap on its circle: a count goes up by one. A
    habit that's already done stays done."""
    import copy

    from app.items import service as items
    from app.items.kinds.habits import engine
    from app.items.registry import get_spec
    from app.items.spec import ActionError

    fid_s, _, rest = target.partition("|")
    hid, _, day = rest.partition("|")
    try:
        row, doc, _access = await items.load(db, user, _uuid(fid_s), need="edit", lock=True)
    except items.ItemNotFound as exc:
        raise ActionRefused("gone") from exc
    spec = get_spec(doc.kind)
    habit = next((h for h in engine.active(doc.data or {}) if h.get("id") == hid), None) if doc.kind == "habits" else None
    if spec is None or habit is None:
        raise ActionRefused("gone")
    on = engine.parse_day(day)
    if engine.is_met(engine.config_on(habit, on), engine.logs_by_day(habit).get(on), on, on):
        return f"{habit['name']} is already done"
    data = copy.deepcopy(doc.data)
    try:
        out = await items.run_action(items.make_context(db, user, row.id, spec), spec, data, "log_habit", {"habit": hid, "day": day})
        await items.save_data(db, user, row, doc, data, base_revision=None)
    except (ActionError, items.ItemError) as exc:
        raise ActionRefused("gone") from exc
    await db.commit()
    return out.summary.split(" on 2")[0]


async def _dose(db: AsyncSession, user: User, target: str, status: str) -> str:
    """Taken or Skip on a medicine's reminder. A dose that's been marked since
    (on another device, or by the first of two nudges) stays as it was: never
    twice. The answer names no medicine when their reminders don't either."""
    import copy

    from app.items import service as items
    from app.items.kinds.health import meds
    from app.items.registry import get_spec
    from app.items.spec import ActionError

    fid_s, mid, day, slot = (target.split("|") + ["", "", "", ""])[:4]
    try:
        row, doc, _access = await items.load(db, user, _uuid(fid_s), need="edit", lock=True)
    except items.ItemNotFound as exc:
        raise ActionRefused("gone") from exc
    spec = get_spec(doc.kind)
    data = doc.data or {}
    med = next((m for m in data.get("medications") or [] if m.get("id") == mid), None) if doc.kind == "health" else None
    if spec is None or med is None or row.user_id != user.id or not slot:
        raise ActionRefused("gone")
    what = f"Your {slot} dose" if (data.get("settings") or {}).get("discreet_reminders") else med["name"]
    done = meds.doses_by_slot(data).get((mid, day, slot))
    if done is not None:
        return f"{what} was already marked {'skipped' if done['status'] == 'skipped' else 'taken'}"
    data = copy.deepcopy(data)
    ctx = items.make_context(db, user, row.id, spec)
    try:
        await items.run_action(ctx, spec, data, "log_dose", {"doses": [{"med": mid, "day": day, "slot": slot, "status": status}]})
        await items.save_data(db, user, row, doc, data, base_revision=None)
    except (ActionError, items.ItemError) as exc:
        raise ActionRefused("gone") from exc
    await db.commit()
    return f"{what} is marked {status}"


async def _item_snooze(db: AsyncSession, user: User, target: str) -> str:
    """The same reminder again in an hour — a reminder row of its own
    (``snooze:…``), which a recompute of the file leaves alone."""
    from sqlalchemy import select

    from app.items.models import ItemReminder

    fid_s, _, key = target.partition("|")
    fid = _uuid(fid_s)
    sent = (
        await db.execute(
            select(ItemReminder)
            .where(ItemReminder.file_id == fid, ItemReminder.user_id == user.id, ItemReminder.key == key)
            .limit(1)
        )
    ).scalar_one_or_none()
    if sent is None:
        raise ActionRefused("gone")
    now = datetime.now(timezone.utc)
    orig = key.split(":", 2)[2] if key.startswith("snooze:") else key
    db.add(
        ItemReminder(
            file_id=fid, user_id=user.id, key=f"snooze:{int(now.timestamp())}:{orig}"[:200],
            due_at=now + SNOOZE_TASK, title=sent.title, body=sent.body,
        )
    )
    await db.commit()
    return f"I'll remind you about {sent.title} in an hour"


async def _room(db: AsyncSession, user: User, action: str, target: str, text: str | None) -> str:
    """A Rooms message's notification: reply to it, or mark the room read up
    to it. Membership is checked again now (you may have left since)."""
    from fastapi import HTTPException

    from app.rooms import router as rooms

    room_s, _, seq_s = target.partition("|")
    room_id = _uuid(room_s)
    try:
        if action == "room_read":
            await rooms.read_from_notification(db, user, room_id, int(seq_s) if seq_s.isdigit() else 0)
            return "Marked as read"
        words = (text or "").strip()
        if not words:
            raise ActionRefused("gone")
        await rooms.reply_from_notification(db, user, room_id, words[:4000])
        return "Sent"
    except HTTPException as exc:
        raise ActionRefused("gone") from exc


async def _call_decline(db: AsyncSession, user: User, target: str) -> str:
    """Decline a ringing DM call from its push (Calls)."""
    from app.calls import dm

    try:
        await dm.decline_by_id(db, user, _uuid(target))
    except dm.CallError as exc:
        raise ActionRefused("gone") from exc
    return "Call declined"


async def _mail(db: AsyncSession, user: User, action: str, target: str) -> str:
    """An email's notification: put the conversation away, or have it back tomorrow
    morning at eight, where you are."""
    from fastapi import HTTPException

    from app.items.service import zone_for
    from app.mail import router as mail

    account_s, _, key = target.partition("/")
    account_id = _uuid(account_s)
    try:
        if action == "mail_done":
            await mail.act(account_id, key, mail.ThreadAction(action="read"), db, user)
            await mail.act(account_id, key, mail.ThreadAction(action="archive"), db, user)
            return "Put away"
        day = datetime.now(zone_for(user)).date() + timedelta(days=1)
        await mail.snooze(account_id, key, mail.SnoozeBody(until=datetime(day.year, day.month, day.day, 8, tzinfo=zone_for(user))), db, user)
        return "Back tomorrow at 8 am"
    except HTTPException as exc:
        raise ActionRefused("gone") from exc
