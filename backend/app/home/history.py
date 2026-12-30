"""What a device said before now: the lines and bars on the Home page.

Home Assistant keeps it, Promptly doesn't. Somebody opens a card, one device
is asked about for one span of time (``day``, ``week``, ``month``), and what
comes back is thinned to what a graph can draw. It's kept in this process's
memory for a minute or so (:data:`KEEP_S`), so a page with ten graphs, or two
people looking, ask once. Nothing here is stored or logged.

Two places it comes from: every change of the last ten days or so
(``history/history_during_period``), and for what Home Assistant keeps
averages of, those (``recorder/statistics_during_period``), which go back for
good. A week and a month use the averages when there are any.

What a graph gets (:func:`fetch`), times in seconds::

    {"kind": "line" | "bars" | "steps", "range", "start", "end",
     "from": when what we have begins (later than "start" when Home Assistant
             hasn't got it all), or None when there's nothing,
     "step": how much time one point stands for (0: the moment itself),
     "points": line:  [t, value] or [t, average, lowest, highest]; a value
                      None is a gap (it wasn't answering)
               bars:  [t, how much in that step]
               steps: [t, 1 or 0 or None], each until the next one,
     "low", "high": [t, value] (a line),
     "sum": all the bars together,
     "times": how often it went on or was opened, "for": seconds it was (steps)}
"""
from __future__ import annotations

import asyncio
import math
import time
import uuid
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from datetime import datetime, timezone
from typing import Any

DAY = 86400
SPANS: dict[str, int] = {"day": DAY, "week": 7 * DAY, "month": 30 * DAY}
KEEP_S = {"day": 60.0, "week": 300.0, "month": 1800.0}
MAX_KEPT = 400
# A day of a chatty sensor is thinned to the lowest and highest of each ten minutes.
MOST_POINTS = 300
THIN_S = 600
MOST_STEPS = 400
# Every change, asked for a day at a time, newest first; and enough is enough.
MOST_DAYS = 10
MOST_ROWS = 60_000
# A sensor only speaks up when something changed: until shortly before that it was what it had been.
HOLD_S = 1200
RAMP_S = 600
ASK_S = 25.0

NONE_KEPT = "Home Assistant isn't keeping any history."
NOT_THIS = "There's no graph for this one."

# What can be drawn as when it was on or open, and which of its words mean so.
ON: dict[str, frozenset[str]] = {
    **{d: frozenset({"on"}) for d in ("light", "switch", "input_boolean", "fan", "humidifier", "remote", "binary_sensor")},
    "cover": frozenset({"open", "opening", "closing"}),
    "valve": frozenset({"open", "opening", "closing"}),
    "lock": frozenset({"unlocked", "unlocking", "locking", "open", "opening", "jammed"}),
    "media_player": frozenset({"on", "playing", "paused", "buffering"}),
}
UNKNOWN = ("unavailable", "unknown", "", "None")

Ask = Callable[..., Awaitable[Any]]


def number(v: Any) -> float | None:
    if isinstance(v, bool):
        return None
    try:
        n = float(v)
    except (TypeError, ValueError):
        return None
    return n if math.isfinite(n) and abs(n) < 1e15 else None


def kind_of(e: dict[str, Any]) -> str | None:
    """How this device's past is drawn, or None."""
    domain = e.get("domain")
    if domain == "sensor":
        if e.get("tot") is True:
            return "bars"
        return "line" if e.get("unit") or number(e.get("state")) is not None else None
    if domain == "climate":
        return "line" if "cur" in (e.get("x") or {}) else None
    return "steps" if domain in ON else None


def allowed(e: dict[str, Any], span: str) -> bool:
    kind = kind_of(e)
    return kind is not None and span in SPANS and not (kind == "steps" and span == "month")


# ------------------------------------------------------------------ asking


def _iso(t: float) -> str:
    return datetime.fromtimestamp(t, timezone.utc).isoformat()


async def _changes(ask: Ask, e: dict[str, Any], start: float, end: float) -> list[tuple[float, str]]:
    """Every (when, what it said) between the two, oldest first. The first
    one is what it already was at ``start``, when that's known."""
    eid, air = str(e["id"]), e.get("domain") == "climate"
    parts: list[list[tuple[float, str]]] = []
    rows, until = 0, end
    while until > start and rows < MOST_ROWS and len(parts) < MOST_DAYS:
        since = max(start, until - DAY)
        try:
            got = await ask({
                "type": "history/history_during_period", "start_time": _iso(since), "end_time": _iso(until), "entity_ids": [eid],
                "minimal_response": not air, "no_attributes": not air, "significant_changes_only": not air,
            })
        except RuntimeError as err:
            if parts:
                break
            raise RuntimeError(NONE_KEPT) from err
        part: list[tuple[float, str]] = []
        for row in (got or {}).get(eid) or [] if isinstance(got, dict) else []:
            t = number(row.get("lu")) if isinstance(row, dict) else None
            if t is None:
                continue
            said = (row.get("a") or {}).get("current_temperature") if air else row.get("s")
            part.append((min(max(t, since), until), "" if said is None else str(said)))
        if not part:
            break  # further back it knows nothing
        part.sort(key=lambda p: p[0])
        parts.append(part)
        rows += len(part)
        until = since
    out: list[tuple[float, str]] = []
    for part in reversed(parts):
        for t, said in part:
            if not out or out[-1][1] != said:
                out.append((t, said))
    return out


async def _averages(ask: Ask, eid: str, start: float, period: str) -> list[dict[str, Any]]:
    """Home Assistant's own averages (or, for a meter, how much), if it keeps them."""
    try:
        got = await ask({
            "type": "recorder/statistics_during_period", "start_time": _iso(start), "statistic_ids": [eid],
            "period": period, "types": ["mean", "min", "max", "change"],
        })
    except RuntimeError:
        return []
    rows = (got or {}).get(eid) if isinstance(got, dict) else None
    return [r for r in rows or [] if isinstance(r, dict) and number(r.get("start")) is not None]


# ------------------------------------------------------------------ making it small


def _tidy(v: float) -> float:
    return round(v, 3 if abs(v) < 10 else 2 if abs(v) < 1000 else 1)


def line(rows: list[tuple[float, str]]) -> list[list[Any]]:
    """The changes themselves, thinned when there are too many. A gap is where it wasn't answering."""
    pts: list[list[Any]] = [[t, number(said) if said not in UNKNOWN else None] for t, said in rows]
    if len(pts) > MOST_POINTS:
        thin: list[list[Any]] = []
        bucket: list[list[Any]] = []

        def close() -> None:
            known = [p for p in bucket if p[1] is not None]
            if known:
                two = {id(p): p for p in (min(known, key=lambda p: p[1]), max(known, key=lambda p: p[1]))}
                thin.extend(sorted(two.values(), key=lambda p: p[0]))
            if bucket and bucket[-1][1] is None and (not thin or thin[-1][1] is not None):
                thin.append(bucket[-1])
            bucket.clear()

        for p in pts:
            if bucket and int(bucket[0][0] // THIN_S) != int(p[0] // THIN_S):
                close()
            bucket.append(p)
        close()
        pts = thin
    out: list[list[Any]] = []
    for p in pts:
        last = out[-1] if out else None
        if last is not None and last[1] is not None and p[1] is not None and p[0] - last[0] > HOLD_S:
            out.append([p[0] - RAMP_S, last[1]])
        elif last is not None and p[1] is None and last[1] is not None and p[0] - last[0] > 1:
            out.append([p[0] - 1, last[1]])  # it held until it went
        out.append(p)
    return [[round(t), None if v is None else _tidy(v)] for t, v in out]


def by_step(rows: list[tuple[float, str]], start: float, end: float, step: int) -> list[list[Any]]:
    """Averages of our own, for what Home Assistant keeps none of: each step's
    average (by how long it was what), lowest and highest."""
    out: list[list[Any]] = []
    t = start - start % step
    i, now = 0, None
    while t < end:
        stop = min(t + step, end)
        total = weight = 0.0
        low = high = None
        at = max(t, start)
        while True:
            upto = min(rows[i][0], stop) if i < len(rows) else stop
            if now is not None and upto > at:
                total, weight = total + now * (upto - at), weight + (upto - at)
                low, high = now if low is None else min(low, now), now if high is None else max(high, now)
            at = max(at, upto)
            if i < len(rows) and rows[i][0] < stop:
                now = None if rows[i][1] in UNKNOWN else number(rows[i][1])
                i += 1
            else:
                break
        out.append([round(t), None, None, None] if low is None or high is None else [round(t), _tidy(total / weight if weight else low), _tidy(low), _tidy(high)])
        t += step
    while out and out[0][1] is None:
        out.pop(0)
    return out


def used(rows: list[tuple[float, str]], start: float, end: float, step: int) -> list[list[Any]]:
    """How much a meter went up in each step. One that starts again from nothing counts from there."""
    sums: dict[int, float] = {}
    last: float | None = None
    for t, said in rows:
        v = number(said) if said not in UNKNOWN else None
        if v is None:
            continue
        if last is not None:
            at = int(t - t % step)
            sums[at] = sums.get(at, 0.0) + (v - last if v >= last else v)
        last = v
    if last is None:
        return []
    first = int(rows[0][0] - rows[0][0] % step)
    return [[t, _tidy(sums.get(t, 0.0))] for t in range(first, int(end), step)]


def gaps(pts: list[list[Any]], step: int) -> list[list[Any]]:
    """An hour or a day that's missing is a gap, not a straight line across it."""
    out: list[list[Any]] = []
    for p in pts:
        if out and out[-1][1] is not None and p[0] - out[-1][0] > step * 2.5:
            out.append([out[-1][0] + step, None, None, None])
        out.append(p)
    return out


def ends(pts: list[list[Any]]) -> dict[str, Any]:
    known = [p for p in pts if p[1] is not None]
    if not known:
        return {"low": None, "high": None}
    low = min(known, key=lambda p: p[2] if len(p) > 2 else p[1])
    high = max(known, key=lambda p: p[3] if len(p) > 2 else p[1])
    return {"low": [low[0], low[2] if len(low) > 2 else low[1]], "high": [high[0], high[3] if len(high) > 2 else high[1]]}


def steps(rows: list[tuple[float, str]], on: frozenset[str], start: float, end: float, *, off_when_away: bool = False) -> dict[str, Any]:
    """When it was on or open."""

    def said(s: str) -> int | None:
        return (0 if off_when_away else None) if s in UNKNOWN else int(s in on)

    pts: list[list[Any]] = []
    for t, s in rows:
        v = said(s)
        if not pts or pts[-1][1] != v:
            pts.append([t, v])
    was, times, total = None, 0, 0.0
    for i, (t, v) in enumerate(pts):
        if v == 1:
            times += i > 0 and was is not None
            total += (pts[i + 1][0] if i + 1 < len(pts) else end) - t
        was = v if v is not None else was
    if len(pts) > MOST_STEPS:
        # Too fine to see: what counts is that it was on at all in that little while.
        size, seen = (end - start) / MOST_STEPS, {}
        for i, (t, v) in enumerate(pts):
            last = pts[i + 1][0] if i + 1 < len(pts) else end
            for b in range(int((t - start) // size), int((last - start) // size) + 1):
                have = seen.get(b, -1)
                seen[b] = max(have, -0.5 if v is None else v)
        pts = []
        for b in sorted(seen):
            v = None if seen[b] == -0.5 else int(seen[b])
            if not pts or pts[-1][1] != v:
                pts.append([start + b * size, v])
    return {"points": [[round(t), v] for t, v in pts], "times": times, "for": round(total)}


# ------------------------------------------------------------------ one graph


async def fetch(ask: Ask, e: dict[str, Any], span: str, now: float | None = None) -> dict[str, Any]:
    """One device's past, as a graph gets it. ``ask`` is the connection's."""
    kind = kind_of(e)
    if kind is None or not allowed(e, span):
        raise RuntimeError(NOT_THIS)
    end = time.time() if now is None else now
    start = end - SPANS[span]
    eid = str(e["id"])
    out: dict[str, Any] = {"kind": kind, "range": span, "start": round(start), "end": round(end), "step": 0, "from": None, "points": []}

    if kind == "steps":
        rows = await _changes(ask, e, start, end)
        out.update(steps(rows, ON[str(e["domain"])], start, end, off_when_away=e.get("domain") == "media_player"))
    elif kind == "bars":
        step = DAY if span == "month" else 3600
        # (The first one would be only part of an hour or a day.)
        kept = await _averages(ask, eid, start, "day" if span == "month" else "hour")
        pts = [[round(r["start"] / 1000), _tidy(v)] for r in kept if (v := number(r.get("change"))) is not None]
        if not pts:
            pts = used(await _changes(ask, e, start, end), start, end, step)
        pts = [p for p in pts if p[0] + step > start]
        out.update(step=step, points=pts, sum=_tidy(sum(p[1] for p in pts)))
    elif span == "day":
        pts = line(await _changes(ask, e, start, end))
        here = number((e.get("x") or {}).get("cur") if e.get("domain") == "climate" else e.get("state"))
        if pts and here is not None:
            if pts[-1][1] is not None and end - pts[-1][0] > HOLD_S:
                pts.append([round(end - RAMP_S), pts[-1][1]])
            pts.append([round(end), _tidy(here)])
        out.update(points=pts, **ends(pts))
    else:
        step, period = (3600, "hour") if span == "week" else (DAY, "day")
        kept = [] if e.get("domain") == "climate" else await _averages(ask, eid, start, period)
        pts = []
        for r in kept:
            mean, low, high = (number(r.get(k)) for k in ("mean", "min", "max"))
            if mean is not None:
                pts.append([round(r["start"] / 1000), _tidy(mean), _tidy(mean if low is None else low), _tidy(mean if high is None else high)])
        if not pts:
            step = 3600 if span == "week" else 4 * 3600
            pts = by_step(await _changes(ask, e, start, end), start, end, step)
        out.update(step=step, points=gaps(pts, step), **ends(pts))
    if out["points"]:
        out["from"] = max(out["points"][0][0], out["start"])
    return out


# ------------------------------------------------------------------ one question at a time

Key = tuple[uuid.UUID, str, str]
_kept: OrderedDict[Key, tuple[float, dict[str, Any]]] = OrderedDict()
_flying: dict[Key, asyncio.Task[dict[str, Any]]] = {}


def forget(box_id: uuid.UUID | None = None) -> None:
    """This home connected another Home Assistant, or none (and for tests)."""
    for key in [k for k in _kept if box_id is None or k[0] == box_id]:
        _kept.pop(key, None)


async def look(box_id: uuid.UUID, entity_id: str, span: str) -> dict[str, Any]:
    """The graph for one device, kept from a moment ago or asked for. Whoever
    asks the same meanwhile waits for the same answer. The caller has checked
    that this person may see this device, and holds no database connection."""
    from . import relay

    key = (box_id, entity_id, span)
    kept = _kept.get(key)
    if kept is not None and kept[0] > time.monotonic():
        _kept.move_to_end(key)
        return kept[1]
    flying = _flying.get(key)
    if flying is None:

        async def ask() -> dict[str, Any]:
            try:
                got = await relay.request(box_id, "history", {"entity": entity_id, "range": span}, timeout=ASK_S)
                _kept[key] = (time.monotonic() + KEEP_S[span], got)
                _kept.move_to_end(key)
                while len(_kept) > MAX_KEPT:
                    _kept.popitem(last=False)
                return got
            finally:
                _flying.pop(key, None)

        flying = _flying[key] = asyncio.create_task(ask())
        # (Everybody who asked may have gone by the time it fails.)
        flying.add_done_callback(lambda t: t.cancelled() or t.exception())
    return await asyncio.shield(flying)
