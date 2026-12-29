"""How a person's devices end up with the same timers and alarms.

The phone is the truth for ringing: it sets its own wake-ups and rings with no connection,
before its first unlock, whatever this server thinks. This is the meeting place. A device sends
what changed on it and gets back everything as it now is.

**Clocks that disagree.** No device ever says what time it is. A timer travels as the time it
has *left*, and a change as how long *ago* it was made; the server puts both on its own clock,
and answers the same way. A laptop that is ten minutes wrong shows the right countdown, and a
change made offline three hours ago counts as three hours old. (An alarm is a time on the clock,
"6:30", and stays that.)

**Two devices, two versions.** Each timer and alarm has a number (``rev``) that goes up with
every change here, and a device says which one its change was made to. If that is still the
newest, the change is taken: nobody else touched it. If not, the later change wins, whole. Being
*stopped* wins for good: a timer stopped on one device never comes back because another, offline
until now, still had it running or added a minute to it. So what is stopped is kept as a mark
(``gone_at``) until every device has had time to hear.

**Offline.** A device keeps what it changed until it has been sent, and sends it again after a
lost answer: the same change twice is one change. A phone that was off while its timer ran out
says so with the age of what it last knew, so a minute added elsewhere since still counts.

**Ringing isn't sent.** Every device knows when a timer ends. It rings on the phone it was
started on (``device``); one from a browser rings in the page and on the person's phones, since
the page may be long closed. The others show it as done. Stopping it anywhere is a change like
any other, and :mod:`live` tells the rest, so the phone that is ringing goes quiet. An alarm
rings on its own phone only.

**Soft.** A rest between sets (``soft``) is a buzz and one short sound where it would have rung,
and is over by itself: nobody has to stop it. A phone or page that doesn't say it knows them
(``SyncIn.soft``) isn't told of any, or it would ring for minutes.

**Shared.** A timer can be shown to one Porch group. The people in it see its name, what's left
and whose it is, never the owner's other timers, alarms or devices, and can only put it out of
sight. Leaving the group, or blocking one another, ends it at once: who may see it is worked out
each time it's asked for.
"""
from __future__ import annotations

import re
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any
from zoneinfo import available_timezones

from pydantic import BaseModel, Field, field_validator
from sqlalchemy import and_, delete, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

from . import routines
from .models import ClockAlarm, ClockPerson, ClockTimer

WEB = "web"
_PHONE = re.compile(r"[0-9a-f]{12}")
LONGEST_MS = 24 * 3600 * 1000
#: A timer that ran out this long ago is over: nobody is waiting for it to be stopped.
DONE_FOR = timedelta(minutes=15)
#: How long a stopped timer, and a deleted alarm, are remembered for devices that are offline.
KEEP_TIMER = timedelta(days=7)
KEEP_ALARM = timedelta(days=60)
#: A soft one makes one sound and is over: a whole session of them shouldn't pile up.
SOFT_DONE_FOR, KEEP_SOFT = timedelta(minutes=1), timedelta(days=1)
MAX_TIMERS, MAX_ALARMS, MAX_CITIES, MAX_DEVICES = 50, 100, 12, 12
_AGO_MAX = int(KEEP_ALARM.total_seconds() * 1000)


def is_device(v: str) -> bool:
    return v == WEB or _PHONE.fullmatch(v) is not None


# ------------------------------------------------------------------ what a device says


class _Change(BaseModel):
    id: uuid.UUID
    #: How long ago it was changed, by the device's own clock.
    ago_ms: int = 0
    #: The version this was a change to (0: the device never heard of it from here).
    rev: int = 0

    @field_validator("ago_ms")
    @classmethod
    def _past(cls, v: int) -> int:
        return min(max(v, 0), _AGO_MAX)


class TimerIn(_Change):
    label: str = Field(default="", max_length=60)
    total_ms: int = Field(ge=1000, le=LONGEST_MS)
    #: Below zero: it ran out that long ago.
    left_ms: int = Field(ge=-LONGEST_MS, le=LONGEST_MS)
    paused: bool = False
    device: str = WEB
    group: uuid.UUID | None = None
    #: None: this device doesn't know about soft ones, so it stays what it was.
    soft: bool | None = None

    @field_validator("device")
    @classmethod
    def _device(cls, v: str) -> str:
        if not is_device(v):
            raise ValueError("not a device")
        return v


class AlarmIn(_Change):
    label: str = Field(default="", max_length=60)
    hour: int = Field(ge=0, le=23)
    minute: int = Field(ge=0, le=59)
    days: list[int] = Field(default_factory=list, max_length=7)
    on: bool = True
    skip: date | None = None
    sound: str = Field(default="", max_length=20, pattern=r"^[a-z]*$")
    routine: uuid.UUID | None = None
    device: str

    @field_validator("days")
    @classmethod
    def _days(cls, v: list[int]) -> list[int]:
        if any(d not in range(1, 8) for d in v):
            raise ValueError("days are 1 (Monday) to 7")
        return sorted(set(v))

    @field_validator("device")
    @classmethod
    def _device(cls, v: str) -> str:
        if not _PHONE.fullmatch(v):
            raise ValueError("an alarm rings on a phone")
        return v


class CityIn(BaseModel):
    zone: str = Field(max_length=64)
    name: str = Field(min_length=1, max_length=60)
    who: str = Field(default="", max_length=60)


class CitiesIn(BaseModel):
    ago_ms: int = Field(default=0, ge=0)
    rev: int = 0
    places: list[CityIn] = Field(max_length=MAX_CITIES)


class SyncIn(BaseModel):
    device: str = WEB
    device_name: str = Field(default="", max_length=60)
    timers: list[TimerIn] = Field(default_factory=list, max_length=200)
    alarms: list[AlarmIn] = Field(default_factory=list, max_length=200)
    gone_timers: list[_Change] = Field(default_factory=list, max_length=400)
    gone_alarms: list[_Change] = Field(default_factory=list, max_length=400)
    cities: CitiesIn | None = None
    #: This device knows soft timers.
    soft: bool = False

    @field_validator("device")
    @classmethod
    def _device(cls, v: str) -> str:
        if not is_device(v):
            raise ValueError("not a device")
        return v


# ------------------------------------------------------------------ putting it together


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _ms(d: timedelta) -> int:
    return round(d.total_seconds() * 1000)


async def _person(db: AsyncSession, user_id: uuid.UUID) -> ClockPerson:
    """Their row, locked: two of their devices at once take turns."""
    await db.execute(insert(ClockPerson).values(user_id=user_id).on_conflict_do_nothing())
    q = select(ClockPerson).where(ClockPerson.user_id == user_id).with_for_update().execution_options(populate_existing=True)
    return (await db.execute(q)).scalar_one()


async def merge(db: AsyncSession, user: User, said: SyncIn, now: datetime | None = None) -> set[uuid.UUID]:
    """Take in what a device changed. Returns the people to tell (empty: nothing is different)."""
    now = now or _now()
    me = await _person(db, user.id)
    changed = False
    if said.device != WEB:
        known = dict(me.devices or {})
        was = known.get(said.device) or {}
        name = " ".join(said.device_name.split()) or was.get("name") or "Phone"
        # A page that's open was saying "open the Clock on your phone once": it hears that you did.
        changed = was.get("name") != name or bool(was.get("soft")) != said.soft
        if changed or was.get("seen") != now.date().isoformat():
            known[said.device] = {"name": name, "seen": now.date().isoformat(), **({"soft": True} if said.soft else {})}
            newest = sorted(known.items(), key=lambda kv: str(kv[1].get("seen")), reverse=True)[:MAX_DEVICES]
            me.devices = dict(newest)
    await db.execute(delete(ClockTimer).where(ClockTimer.user_id == user.id, or_(
        ClockTimer.gone_at < now - KEEP_TIMER, and_(ClockTimer.left_ms.is_(None), ClockTimer.ends_at < now - KEEP_TIMER),
        and_(ClockTimer.soft, or_(ClockTimer.gone_at < now - KEEP_SOFT, and_(ClockTimer.gone_at.is_(None), ClockTimer.left_ms.is_(None), ClockTimer.ends_at < now - DONE_FOR))))))
    await db.execute(delete(ClockAlarm).where(ClockAlarm.user_id == user.id, ClockAlarm.gone_at < now - KEEP_ALARM))
    timers = {t.id: t for t in (await db.execute(select(ClockTimer).where(ClockTimer.user_id == user.id))).scalars()}
    alarms = {a.id: a for a in (await db.execute(select(ClockAlarm).where(ClockAlarm.user_id == user.id))).scalars()}
    groups: set[uuid.UUID] = set()  # whose people see a difference

    def at(c: _Change) -> datetime:
        return now - timedelta(milliseconds=c.ago_ms)

    def newer(c: _Change, x: ClockTimer | ClockAlarm) -> bool:
        return x.gone_at is None and (c.rev == x.rev or at(c) > x.changed_at)

    # Stopped first: nothing sent in the same breath brings it back.
    for g in said.gone_timers:
        t = timers.get(g.id)
        if t is None:
            # Started and stopped before this server ever heard of it: remembered, in case another device has it.
            timers[g.id] = t = ClockTimer(user_id=user.id, id=g.id, total_ms=1000, ends_at=now, device=said.device, changed_at=at(g), gone_at=now)
            db.add(t)
        elif newer(g, t):
            t.gone_at, t.rev, changed = now, t.rev + 1, True
            if t.group_id:
                groups.add(t.group_id)
    for g in said.gone_alarms:
        a = alarms.get(g.id)
        if a is None:
            alarms[g.id] = a = ClockAlarm(user_id=user.id, id=g.id, hour=0, minute=0, on=False, device=said.device if said.device != WEB else "", changed_at=at(g), gone_at=now)
            db.add(a)
        elif newer(g, a):
            a.gone_at, a.rev, changed = now, a.rev + 1, True

    mine: set[uuid.UUID] | None = None
    for c in said.timers:
        t = timers.get(c.id)
        ends = now + timedelta(milliseconds=c.left_ms)
        if t is not None and not newer(c, t):
            continue
        if t is None and (sum(x.gone_at is None for x in timers.values()) >= MAX_TIMERS or (not c.paused and ends < now - DONE_FOR)):
            continue
        group = c.group
        if group is not None and (t is None or t.group_id != group):
            if mine is None:
                mine = {g.id for g in await my_groups(db, user)}
            group = group if group in mine else None
        if t is None:
            timers[c.id] = t = ClockTimer(user_id=user.id, id=c.id, rev=0)
            db.add(t)
        elif t.group_id:
            groups.add(t.group_id)
        t.label, t.total_ms, t.ends_at, t.left_ms = _plain(c.label), max(c.total_ms, c.left_ms), ends, max(0, c.left_ms) if c.paused else None
        if c.soft is not None:
            t.soft = c.soft
        t.device, t.group_id, t.changed_at, t.rev, changed = c.device, group, at(c), t.rev + 1, True
        if group:
            groups.add(group)
    for c in said.alarms:
        a = alarms.get(c.id)
        if a is not None and not newer(c, a):
            continue
        if a is None and sum(x.gone_at is None for x in alarms.values()) >= MAX_ALARMS:
            continue
        if c.device not in (me.devices or {}):
            continue  # it would ring nowhere
        routine = c.routine
        if routine is not None and (a is None or a.routine_id != routine):
            routine = routine if await routines.allowed(db, user, routine) is not None else None
        if a is None:
            alarms[c.id] = a = ClockAlarm(user_id=user.id, id=c.id, rev=0)
            db.add(a)
        a.label, a.hour, a.minute, a.days, a.on, a.skip = _plain(c.label), c.hour, c.minute, c.days, c.on, c.skip
        a.sound, a.routine_id, a.device, a.changed_at, a.rev, changed = c.sound, routine, c.device, at(c), a.rev + 1, True
    if said.cities is not None:
        when = now - timedelta(milliseconds=min(said.cities.ago_ms, _AGO_MAX))
        if me.cities_at is None or said.cities.rev == me.cities_rev or when > me.cities_at:
            zones = available_timezones()
            me.cities = [{"zone": c.zone, "name": _plain(c.name), "who": _plain(c.who)} for c in said.cities.places if c.zone in zones]
            me.cities_at, me.cities_rev, changed = when, me.cities_rev + 1, True
    tell = {user.id} if changed else set()
    for g in groups:
        tell |= await _people(db, g)
    await db.commit()
    return tell


def _plain(s: str) -> str:
    return " ".join("".join(ch if ch.isprintable() else " " for ch in s).split())


# ------------------------------------------------------------------ what a device is told


async def everything(db: AsyncSession, user: User, now: datetime | None = None, *, soft: bool = False) -> dict[str, Any]:
    """``soft``: whoever asks knows soft timers. Else they're left out."""
    now = now or _now()
    me = await db.get(ClockPerson, user.id)
    names = {k: str(v.get("name") or "Phone") for k, v in ((me.devices if me else None) or {}).items()}
    groups = await my_groups(db, user)
    called = {g.id: g.name for g in groups}
    timers = list((await db.execute(select(ClockTimer).where(ClockTimer.user_id == user.id).order_by(ClockTimer.ends_at))).scalars())
    alarms = list((await db.execute(select(ClockAlarm).where(ClockAlarm.user_id == user.id).order_by(ClockAlarm.hour, ClockAlarm.minute))).scalars())
    titles = await _routine_names(db, [a.routine_id for a in alarms if a.routine_id and a.gone_at is None])

    def base(t: ClockTimer) -> dict[str, Any]:
        return {
            "id": str(t.id), "label": t.label, "total_ms": t.total_ms, "paused": t.left_ms is not None,
            "left_ms": t.left_ms if t.left_ms is not None else _ms(t.ends_at - now), "ago_ms": max(0, _ms(now - t.changed_at)), "rev": t.rev,
            **({"soft": t.soft} if soft else {}),
        }

    return {
        "timers": [
            {**base(t), "device": t.device, "device_name": names.get(t.device, ""), "group": str(t.group_id or ""), "group_name": called.get(t.group_id, "") if t.group_id else "", "owner": ""}
            for t in timers if t.gone_at is None and _going(t, now) and (soft or not t.soft)
        ] + [
            {**base(t), "device": "", "device_name": "", "group": str(t.group_id), "group_name": called.get(t.group_id, ""), "owner": owner}
            for t, owner in await _shown_to(db, user, list(called), now) if soft or not t.soft
        ],
        "alarms": [
            {
                "id": str(a.id), "label": a.label, "hour": a.hour, "minute": a.minute, "days": a.days, "on": a.on,
                "skip": a.skip.isoformat() if a.skip else None, "sound": a.sound, "ago_ms": max(0, _ms(now - a.changed_at)), "rev": a.rev,
                "routine": str(a.routine_id) if a.routine_id in titles else "", "routine_name": titles.get(a.routine_id, ""),
                "device": a.device, "device_name": names.get(a.device, ""),
            }
            for a in alarms if a.gone_at is None
        ],
        # Told apart from "never heard of it", which a phone answers by sending its alarm again.
        "gone": [str(x.id) for x in (*timers, *alarms) if x.gone_at is not None],
        "cities": {"places": me.cities, "ago_ms": max(0, _ms(now - me.cities_at)), "rev": me.cities_rev} if me is not None and me.cities_at is not None else None,
        "groups": [{"id": str(g.id), "name": g.name} for g in groups],
        "devices": [{"id": k, "name": v, "soft": bool(((me.devices if me else None) or {}).get(k, {}).get("soft"))} for k, v in names.items()],
    }


def _going(t: ClockTimer, now: datetime) -> bool:
    return t.left_ms is not None or t.ends_at > now - (SOFT_DONE_FOR if t.soft else DONE_FOR)


async def _routine_names(db: AsyncSession, ids: list[uuid.UUID]) -> dict[uuid.UUID | None, str]:
    from app.tasks.models import Task

    if not ids:
        return {}
    return {i: title for i, title in (await db.execute(select(Task.id, Task.title).where(Task.id.in_(ids)))).all()}


async def my_groups(db: AsyncSession, user: User) -> list[Any]:
    """The Porch groups a timer can be shown to: the ones they're in."""
    from app.porch import access, deps

    if not await deps.allowed(db, user):
        return []
    return [m.group for m in await access.my_groups(db, user)]


async def _people(db: AsyncSession, group_id: uuid.UUID) -> set[uuid.UUID]:
    from app.porch import access
    from app.porch.models import PorchGroup

    g = await db.get(PorchGroup, group_id)
    return set(await access.group_member_ids(db, g)) if g is not None and g.deleted_at is None else set()


async def _shown_to(db: AsyncSession, user: User, groups: list[uuid.UUID], now: datetime) -> list[tuple[ClockTimer, str]]:
    """Other people's timers this person may see, with whose they are."""
    from app.people import blocks
    from app.porch.core import display_name

    if not groups:
        return []
    rows = (
        await db.execute(
            select(ClockTimer, User).join(User, User.id == ClockTimer.user_id)
            .where(ClockTimer.group_id.in_(groups), ClockTimer.user_id != user.id, ClockTimer.gone_at.is_(None), User.disabled.is_(False))
            .order_by(ClockTimer.ends_at).limit(100)
        )
    ).all()
    if not rows:
        return []
    hidden = await blocks.hidden_ids(db, user.id)
    still = {g: await _people(db, g) for g in {t.group_id for t, _u in rows} if g is not None}
    return [(t, display_name(u)) for t, u in rows if _going(t, now) and u.id not in hidden and u.id in still.get(t.group_id, set())]
