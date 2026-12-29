"""How you feel, once: a mood in Journal shows in Health, and the other way.

* A day's last mood in Journal is that day's mood in Health, unless somebody
  wrote one in Health for that day themselves: then theirs stands.
* A new Journal entry without a mood, on a day that has one in Health, starts
  with it. Health never makes a Journal entry.

Like ``body.py``: only the person's own files, and only what this save
changed. Nothing of an entry but its mood ever leaves Journal.
"""
from __future__ import annotations

import copy
import hashlib
import logging
from contextvars import ContextVar
from datetime import datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

logger = logging.getLogger("promptly.items.mood")

SRC = "journal"
_SYNCING: ContextVar[bool] = ContextVar("mood_syncing", default=False)


def journal_moods(data: dict) -> dict[str, tuple[int, str]]:
    """Day → (that day's last mood, its time)."""
    out: dict[str, tuple[int, str]] = {}
    for e in data.get("entries") or []:
        if e.get("mood") and (e["date"] not in out or (e.get("time") or "") >= out[e["date"]][1]):
            out[e["date"]] = (int(e["mood"]), e.get("time") or "12:00")
    return out


def health_moods(data: dict) -> dict[str, int]:
    """Day → the last mood somebody wrote in Health itself."""
    out: dict[str, tuple[str, int]] = {}
    for r in data.get("readings") or []:
        if r.get("metric") == "mood" and r.get("value") is not None and r.get("src") != SRC:
            day = r["at"][:10]
            if day not in out or r["at"] >= out[day][0]:
                out[day] = (r["at"], round(r["value"]))
    return {d: v for d, (_at, v) in out.items()}


def into_health(data: dict, changed: dict[str, tuple[int, str] | None], tz: Any) -> bool:
    """Bring these days' moods into Health's file (in place)."""
    typed = health_moods(data)
    rows = [r for r in data.get("readings") or [] if not (r.get("src") == SRC and r["at"][:10] in changed)]
    for day, got in changed.items():
        if got is None or day in typed:
            continue
        value, clock = got
        at = datetime.fromisoformat(f"{day}T{clock}").replace(tzinfo=tz).isoformat(timespec="seconds")
        rows.append({"id": "j" + hashlib.sha1(day.encode()).hexdigest()[:10], "metric": "mood", "at": at, "value": value, "note": "", "src": SRC})
    if rows == (data.get("readings") or []):
        return False
    rows.sort(key=lambda r: r["at"])
    data["readings"] = rows
    return True


async def _write(db: AsyncSession, owner: User, row: Any, doc: Any, data: dict) -> None:
    from app.items.service import save_data

    token = _SYNCING.set(True)
    try:
        await save_data(db, owner, row, doc, data, base_revision=None, source="sync", trash_removed=False)
    finally:
        _SYNCING.reset(token)


async def after_save(db: AsyncSession, user: User | None, row: Any, doc: Any, before: dict, after: dict) -> None:
    """Called by ``save_data``. Only the owner's own save, of their own app."""
    kind = doc.kind
    if _SYNCING.get() or kind not in ("journal", "health") or user is None or user.id != row.user_id:
        return
    from app.items.service import load, primary_file, zone_for

    mine = await primary_file(db, user, kind)
    if mine is None or mine[0].id != row.id:
        return  # an archive, or a second one
    try:
        async with db.begin_nested():
            if kind == "health":
                await _from_health(db, user, before, after)
                return
            old, new = journal_moods(before), journal_moods(after)
            changed = {d: new.get(d) for d in old.keys() | new.keys() if old.get(d) != new.get(d)}
            known = {e["id"] for e in before.get("entries") or []}
            blank = [e["id"] for e in after.get("entries") or [] if e["id"] not in known and not e.get("mood")]
            if not changed and not blank:
                return
            health = await primary_file(db, user, "health")
            if health is None:
                return
            if blank:
                there = health_moods(health[1].data or {})
                data = copy.deepcopy(doc.data)
                hit = False
                for e in data["entries"]:
                    if e["id"] in blank and e["date"] in there:
                        e["mood"] = there[e["date"]]
                        hit = True
                if hit:
                    await _write(db, user, row, doc, data)
            if changed:
                h_row, h_doc, _ = await load(db, user, health[0].id, need="edit", lock=True)
                data = copy.deepcopy(h_doc.data)
                if into_health(data, changed, zone_for(user)):
                    await _write(db, user, h_row, h_doc, data)
    except Exception:  # noqa: BLE001 — a mood never costs anybody their entry
        logger.exception("carrying a mood from %s failed", kind)


async def _from_health(db: AsyncSession, user: User, before: dict, after: dict) -> None:
    """A mood written in Health: today's entries without one get it."""
    from app.items.service import load, primary_file

    old, new = health_moods(before), health_moods(after)
    changed = {d: v for d, v in new.items() if old.get(d) != v}
    if not changed:
        return
    found = await primary_file(db, user, "journal")
    if found is None or not any(e["date"] in changed and not e.get("mood") for e in (found[1].data or {}).get("entries") or []):
        return
    j_row, j_doc, _ = await load(db, user, found[0].id, need="edit", lock=True)
    data = copy.deepcopy(j_doc.data)
    for e in data["entries"]:
        if e["date"] in changed and not e.get("mood"):
            e["mood"] = changed[e["date"]]
    await _write(db, user, j_row, j_doc, data)
