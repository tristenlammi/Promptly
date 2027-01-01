"""What a watch measured through a day, kept beside the Health file (``HealthDetail``).

Three things: the heart rate of each minute, the steps of each hour, and the
phases of a sleep one after the other. They follow what is in the file. A day
or a night that isn't there (taken out by the person, or never taken because
another watch has it) has no detail either: nothing is stored without its
counterpart, nothing is read without it, and ``sweep`` removes what was left
behind. That runs with the next import rather than at once, so Undo still
finds everything.

Always the owner's own. Nobody a file is shared with gets this.
"""
from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta
from typing import Any

from pydantic import ValidationError
from sqlalchemy import delete, func, select, tuple_, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.items.models import HealthDetail

from .nights import night
from .watch import DetailIn, Import, RecordIn, _source_id, our_id

MINUTES, HOURS = 1440, 24
HEART = (20, 260)


def _tidy(d: DetailIn) -> list[int] | None:
    """Zeros where nothing was measured, none at the end, or None when it's all nothing."""
    n, lo, hi = (MINUTES, *HEART) if d.metric == "heart" else (HOURS, 1, 30_000)
    out = [v if lo <= v <= hi else 0 for v in d.values[:n]]
    while out and not out[-1]:
        out.pop()
    return out or None


def _ours(data: dict, day: str, metric: str) -> str | None:
    return ((((data.get("watch") or {}).get(day)) or {}).get(metric) or {}).get("src")


def taken(data: dict, got: Import) -> list[dict[str, Any]]:
    """What of it belongs to something the file (already merged) has."""
    out: dict[tuple[str, str], Any] = {}
    for raw in got.details:
        try:
            d = DetailIn.model_validate(raw)
            day = date.fromisoformat(d.day)
        except (ValidationError, ValueError):
            continue
        values = _tidy(d)
        if values and _ours(data, d.day, d.metric) == _source_id(d.source):
            out[(day.isoformat(), d.metric)] = values
    sleeps = {s["id"]: day for day, w in (data.get("watch") or {}).items() for s in w.get("sleep") or []}
    for raw in got.records:
        if not raw.get("stages") or our_id(str(raw.get("id") or "")) not in sleeps:
            continue
        try:
            r = RecordIn.model_validate(raw)
        except ValidationError:
            continue
        parts = [[what, int(s)] for what, s in r.stages if s > 0]
        if r.end is None or not any(what in ("deep", "rem", "light") for what, _s in parts) or sum(s for _w, s in parts) > (r.end - r.start).total_seconds() + 60:
            continue
        rid = our_id(r.id)
        out[(sleeps[rid], rid)] = parts
    return [{"day": date.fromisoformat(day), "what": what, "value": v} for (day, what), v in out.items()]


async def keep(db: AsyncSession, file_id: uuid.UUID, rows: list[dict[str, Any]]) -> None:
    for i in range(0, len(rows), 200):
        q = insert(HealthDetail).values([{"file_id": file_id, **r} for r in rows[i:i + 200]])
        await db.execute(q.on_conflict_do_update(index_elements=["file_id", "day", "what"], set_={"value": q.excluded.value, "updated_at": func.now()}))


def _has(data: dict, day: str, what: str) -> bool:
    w = (data.get("watch") or {}).get(day) or {}
    return bool(w.get(what)) if what in ("heart", "steps") else any(s["id"] == what for s in w.get("sleep") or [])


async def sweep(db: AsyncSession, file_id: uuid.UUID, data: dict) -> int:
    """Take away the detail of what isn't in the file any more."""
    there = (await db.execute(select(HealthDetail.day, HealthDetail.what).where(HealthDetail.file_id == file_id))).all()
    old = [(d, w) for d, w in there if not _has(data, d.isoformat(), w)]
    for i in range(0, len(old), 500):
        await db.execute(delete(HealthDetail).where(HealthDetail.file_id == file_id, tuple_(HealthDetail.day, HealthDetail.what).in_(old[i:i + 500])))
    return len(old)


async def move(db: AsyncSession, file_id: uuid.UUID, to: uuid.UUID, before: str) -> None:
    """Older days go to an archive of their own, with their detail."""
    await db.execute(update(HealthDetail).where(HealthDetail.file_id == file_id, HealthDetail.day < date.fromisoformat(before)).values(file_id=to).execution_options(synchronize_session=False))


async def any_heart(db: AsyncSession, file_id: uuid.UUID) -> bool:
    return (await db.execute(select(HealthDetail.day).where(HealthDetail.file_id == file_id, HealthDetail.what == "heart").limit(1))).first() is not None


async def read(db: AsyncSession, file_id: uuid.UUID, data: dict, day: date) -> dict[str, Any]:
    """One day: ``heart`` and ``steps``, ``before`` (the heart rate of the day
    before, for the evening a night began in) and ``sleep`` by id."""
    eve = day - timedelta(days=1)
    rows = (await db.execute(select(HealthDetail.day, HealthDetail.what, HealthDetail.value).where(HealthDetail.file_id == file_id, HealthDetail.day.in_([eve, day])))).all()
    out: dict[str, Any] = {"heart": None, "steps": None, "before": None, "sleep": {}}
    for d, what, value in rows:
        if not _has(data, d.isoformat(), what):
            continue
        if d == day and what in ("heart", "steps"):
            out[what] = value
        elif d == day:
            out["sleep"][what] = value
        elif what == "heart":
            out["before"] = value
    return out


async def night_of(db: AsyncSession, file_id: uuid.UUID, data: dict, day: date, now: datetime) -> dict[str, Any] | None:
    """The night they woke up from on ``day``, for the other apps, or None:
    nothing recorded it, and then nothing may be said about it."""
    return night(data, day, await read(db, file_id, data, day), now) if data.get("sources") else None
