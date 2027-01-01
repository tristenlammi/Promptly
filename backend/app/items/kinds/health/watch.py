"""Readings that come from a watch, a scale or a phone instead of a person.

The phone sends what it has (``merge``), as often as it likes and in any
order. What makes that safe:

* Everything has the source's own id, and ours is made from it, so the same
  thing sent twice is the same thing.
* ``rev`` is the source's own clock. A correction replaces what was there; an
  older copy that arrives late doesn't.
* What the source takes back disappears here, also when its kind isn't known
  any more (Health Connect only says the id).
* What the *person* takes out is remembered (``gone``) and never comes back,
  and what they correct is theirs from then on.
* What the person typed counts before what a watch saw: the same night, or the
  same measurement, is never there twice (``rows``, ``without_twins``).

A day's own numbers, its sleeps and its walks go in the file
(``models.WatchDay``). What was measured through the day (each minute's heart
rate, each hour's steps, a night's phases) is kept beside it (``detail.py``).

The page works out the same in ``frontend/src/items/kinds/health/watch.ts``.
"""
from __future__ import annotations

import hashlib
from datetime import date, datetime, timedelta
from typing import Any, Literal

from pydantic import BaseModel, Field, ValidationError

from .models import DAY, MAX_GONE, MAX_READINGS, MAX_WATCH_DAYS

DAY_METRICS = ("steps", "resting_hr", "heart", "spo2", "hrv", "breathing", "skin")
# What there can be of each (steps: anything a person can walk).
POSSIBLE = {"resting_hr": (20, 250), "heart": (20, 260), "spo2": (50, 100), "hrv": (1, 400), "breathing": (3, 60), "skin": (-15, 15)}
# What a watch shows by itself, in this order, for who hasn't chosen anything.
BY_ITSELF = ("sleep", "heart", "steps", "resting_hr", "hrv")
MOST_TILES = 24
# What comes as one measurement at one moment, and is an ordinary reading here.
POINTS = ("weight", "body_fat", "bp", "glucose", "temperature", "spo2", "resting_hr")
MAX_AHEAD = timedelta(hours=26)  # a watch in a later time zone, not a wrong clock


# --------------------------------------------------------------- what arrives


class From(BaseModel):
    """Who measured it, as the phone knows it ("Pixel Watch 4")."""

    name: str = Field(default="", max_length=60)
    kind: Literal["watch", "phone", "scale", "other"] = "other"


class DayIn(BaseModel):
    """A day's number, added up by the source. Sent again when it changes, and
    without a value when there's nothing left of that day."""

    day: str = Field(pattern=DAY)
    metric: Literal["steps", "resting_hr", "heart", "spo2", "hrv", "breathing", "skin"]
    value: float | None = Field(ge=-15, le=200_000)
    low: float | None = Field(default=None, ge=0, le=300)
    high: float | None = Field(default=None, ge=0, le=300)
    source: From = Field(default_factory=From)
    changed: datetime | None = None


class RecordIn(BaseModel):
    """One thing with a time of its own. Times carry their own offset, so a
    night abroad is on the day it was there."""

    id: str = Field(min_length=1, max_length=200)
    type: Literal["sleep", "move", "weight", "body_fat", "bp", "glucose", "temperature", "spo2", "resting_hr"]
    start: datetime
    end: datetime | None = None
    value: float | None = None  # kg, %, mmol/L, °C, beats a minute; hours for sleep
    sys: int | None = Field(default=None, ge=40, le=320)
    dia: int | None = Field(default=None, ge=20, le=220)
    pulse: int | None = Field(default=None, ge=20, le=260)
    context: Literal["fasting", "pre_meal", "post_meal", "bedtime", "random"] | None = None
    # sleep: minutes in each phase, when the watch knows them
    deep: int = Field(default=0, ge=0, le=1440)
    rem: int = Field(default=0, ge=0, le=1440)
    light: int = Field(default=0, ge=0, le=1440)
    awake: int = Field(default=0, ge=0, le=1440)
    # … and one after the other, each in seconds ("gap": nothing known)
    stages: list[tuple[Literal["deep", "rem", "light", "awake", "gap"], int]] = Field(default_factory=list, max_length=1_500)
    # move
    what: str = Field(default="", max_length=40)
    km: float | None = Field(default=None, ge=0, le=2000)
    kcal: float | None = Field(default=None, ge=0, le=20_000)
    source: From = Field(default_factory=From)
    changed: datetime | None = None


class DetailIn(BaseModel):
    """What was measured through one day, on the clock of where it was: the
    average of each minute (``heart``) or the count of each hour (``steps``);
    0 where there's nothing. Comes along with that day's own number."""

    day: str = Field(pattern=DAY)
    metric: Literal["heart", "steps"]
    values: list[int] = Field(max_length=1440)
    source: From = Field(default_factory=From)


class Import(BaseModel):
    days: list[dict] = Field(default_factory=list, max_length=4_000)
    details: list[dict] = Field(default_factory=list, max_length=400)
    records: list[dict] = Field(default_factory=list, max_length=4_000)
    deleted: list[str] = Field(default_factory=list, max_length=4_000)


# ----------------------------------------------------------------- small things


def our_id(ext: str) -> str:
    return "w" + hashlib.sha256(ext.encode()).hexdigest()[:16]


def day_id(day: str, metric: str) -> str:
    return f"{metric}:{day}"


def _rev(changed: datetime | None) -> int:
    return int(changed.timestamp()) if changed is not None and changed.tzinfo is not None else 0


def _source_id(src: From) -> str:
    return hashlib.sha256(f"{src.kind}|{' '.join(src.name.split()).casefold()}".encode()).hexdigest()[:8]


def _source(data: dict, src: From) -> dict | None:
    """Its entry in ``sources`` (made when it's new), or None when the person
    said no more of this one."""
    name = " ".join(src.name.split())
    sid = _source_id(src)
    for s in data["sources"]:
        if s["id"] == sid:
            return None if s.get("off") else s
    if len(data["sources"]) >= 20:
        return next((s for s in data["sources"] if s["kind"] == src.kind and not s.get("off")), None)
    s = {"id": sid, "name": name, "kind": src.kind, "off": False}
    data["sources"].append(s)
    return s


def _moment(s: str | None) -> datetime | None:
    try:
        return datetime.fromisoformat((s or "").replace("Z", "+00:00"))
    except ValueError:
        return None


def _iso(at: datetime) -> str:
    return at.isoformat(timespec="seconds")


# ---------------------------------------------------------------- the same thing twice


def _same(a: dict, b: dict) -> bool:
    """``a`` typed, ``b`` from a device: one measurement?"""
    m = a["metric"]
    if m != b["metric"]:
        return False
    if m == "weight" and a["at"][:10] == b["at"][:10]:
        # Read off the scale in the bathroom, sent by the scale hours later.
        return a.get("value") is not None and b.get("value") is not None and abs(a["value"] - b["value"]) < 0.1
    ta, tb = _moment(a["at"]), _moment(b["at"])
    if ta is None or tb is None or ta.tzinfo is None or tb.tzinfo is None or abs(ta - tb) > timedelta(minutes=15):
        return False
    if m == "bp":
        return a.get("sys") == b.get("sys") and a.get("dia") == b.get("dia")
    if a.get("value") is None or b.get("value") is None:
        return False
    return abs(a["value"] - b["value"]) < (0.1 if m in ("glucose", "temperature", "body_fat") else 1)


def without_twins(readings: list[Any]) -> list[Any]:
    """The readings without the device's copy of what the person typed."""
    typed: dict[tuple[str, str], list[dict]] = {}
    rows = [r if isinstance(r, dict) else r.model_dump() for r in readings]
    for r in rows:
        if not r.get("src"):
            typed.setdefault((r["metric"], r["at"][:10]), []).append(r)

    def twin(d: dict) -> bool:
        near = typed.get((d["metric"], d["at"][:10]), [])
        return bool(near) if d["src"] == "journal" else any(_same(t, d) for t in near)

    return [r for r, d in zip(readings, rows) if not d.get("src") or not twin(d)]


def _overlaps(typed: dict, span: dict) -> bool:
    """Is what the person wrote about this same sleep?"""
    end = _moment(typed["at"])
    start = _moment(typed.get("bed"))
    if start is None or end is None or end.tzinfo is None or start.tzinfo is None:
        return True  # "7 hours", without times: it's about the night
    s, e = _moment(span["start"]), _moment(span["end"])
    return s is not None and e is not None and s < end and start < e


def _apart(spans: list[dict], end: Any) -> list[dict]:
    """A phone and a watch that both saw the same sleep or the same walk: the
    one that knows more about it."""
    out: list[tuple[datetime, datetime, dict]] = []
    for s in sorted(spans, key=lambda s: (bool(s.get("deep") or s.get("rem") or s.get("km")), s.get("h") or s.get("min") or 0), reverse=True):
        a, b = _moment(s["start"]), end(s)
        if a is not None and b is not None and not any(a < y and x < b for x, y, _s in out):
            out.append((a, b, s))
    return [s for _a, _b, s in out]


def rows(data: dict, metric: str) -> list[dict]:
    """Every reading of one kind, typed and measured, oldest first, each once.
    Measured days look like readings here (``src`` says where they're from)."""
    out = [r for r in data.get("readings") or [] if r["metric"] == metric]
    watch = data.get("watch") or {}
    if watch and metric in DAY_METRICS:
        # A day the person has a number for already: steps take the higher of
        # the two (below, ``science.daily``), the others keep theirs.
        have = {r["at"][:10] for r in out} if metric != "steps" else set()
        for day, w in watch.items():
            t = w.get(metric)
            if t and day not in have:
                out.append({"id": day_id(day, metric), "metric": metric, "at": f"{day}T23:59", "value": t["v"], "low": t.get("low"), "high": t.get("high"), "src": t.get("src", "")})
    elif watch and metric == "sleep":
        typed: dict[str, list[dict]] = {}
        for r in out:
            if r.get("value") is not None:
                typed.setdefault(r["at"][:10], []).append(r)
        for day, w in watch.items():
            for s in _apart(w.get("sleep") or [], lambda s: _moment(s["end"])):
                if not any(_overlaps(r, s) for r in typed.get(day, [])):
                    out.append({"id": s["id"], "metric": "sleep", "at": s["end"], "value": s["h"], "bed": s["start"], "src": s.get("src", ""), **{k: s[k] for k in ("deep", "rem", "light", "awake") if s.get(k)}})
    elif watch and metric == "exercise":
        for w in watch.values():
            out += [{"id": m["id"], "metric": "exercise", "at": m["start"], "value": m["min"], "what": m.get("what", ""), "src": m.get("src", "")} for m in _apart(w.get("moves") or [], lambda m: (_moment(m["start"]) or datetime.min) + timedelta(minutes=m["min"]))]
    out.sort(key=lambda r: r["at"])
    return out


# ------------------------------------------------------------------- merging


class Skip(Exception):
    """This one thing can't be kept. The rest still is."""


def _drop(data: dict, rid: str, day: str | None = None) -> bool:
    """Take one thing out: under ``day``, among the readings (""), or wherever it is."""
    found = False
    if not day:
        n = len(data["readings"])
        data["readings"] = [r for r in data["readings"] if r["id"] != rid]
        found = len(data["readings"]) != n
    for day, w in [(d, data["watch"][d]) for d in ([day] if day else list(data["watch"]) if day is None else [])]:
        for k in ("sleep", "moves"):
            rows_ = w.get(k)
            if rows_ and any(x["id"] == rid for x in rows_):
                w[k] = [x for x in rows_ if x["id"] != rid]
                found = True
        if not any(w.values()):
            del data["watch"][day]
    return found


def _where(data: dict) -> dict[str, tuple[str, int]]:
    """Everything a source sent that's here: our id → (day it's under or "", rev)."""
    out = {r["id"]: ("", int(r.get("rev") or 0)) for r in data["readings"] if r.get("src") and r["src"] != "journal"}
    for day, w in data["watch"].items():
        for k in ("sleep", "moves"):
            for x in w.get(k) or []:
                out[x["id"]] = (day, int(x.get("rev") or 0))
    return out


def _empty_day(data: dict, d: DayIn) -> bool:
    """The source took back all it had of a day. Only its own number goes."""
    day = data["watch"].get(d.day) or {}
    old = day.get(d.metric)
    if not old or old.get("src") != _source_id(d.source) or _rev(d.changed) < int(old.get("rev") or 0):
        return False
    del day[d.metric]
    if not any(day.values()):
        del data["watch"][d.day]
    return True


def _take_day(data: dict, d: DayIn, now: datetime, gone: set[str]) -> bool:
    if date.fromisoformat(d.day) > (now + MAX_AHEAD).date():
        raise Skip("that day hasn't been yet")
    lo, hi = POSSIBLE.get(d.metric, (0, 200_000))
    if not lo <= d.value <= hi:
        raise Skip("that number isn't possible")
    if day_id(d.day, d.metric) in gone:
        return False
    src = _source(data, d.source)
    if src is None:
        return False
    if d.day not in data["watch"] and len(data["watch"]) >= MAX_WATCH_DAYS:
        raise Skip("there's no room for more days")
    rev = _rev(d.changed)
    day = data["watch"].get(d.day) or {}
    old = day.get(d.metric)
    if old:
        if old.get("src") == src["id"]:
            if rev < int(old.get("rev") or 0):
                return False
        elif d.metric != "steps" or d.value <= old["v"]:
            return False  # a second device: only its higher count of steps says more
    new = {"v": round(d.value, 2 if d.metric == "skin" else 1), "low": d.low, "high": d.high, "src": src["id"], "rev": rev}
    if old and {k: old.get(k) for k in ("v", "low", "high")} == {k: new[k] for k in ("v", "low", "high")}:
        return False
    data["watch"].setdefault(d.day, day)[d.metric] = {k: v for k, v in new.items() if v}
    data["watch"][d.day][d.metric].setdefault("v", 0)
    return True


_BOUNDS = {"weight": (2, 400), "body_fat": (2, 75), "glucose": (0.5, 50), "temperature": (30, 45), "spo2": (50, 100), "resting_hr": (20, 250)}


def _shape(r: RecordIn, rid: str, src: str, now: datetime) -> tuple[str, str, dict]:
    """(which list, the day it's under, the row)."""
    if r.start.tzinfo is None or (r.end is not None and r.end.tzinfo is None):
        raise Skip("a time without its time zone")
    if (r.end or r.start) > now + timedelta(hours=1):
        raise Skip("that hasn't been yet")
    rev = _rev(r.changed)
    if r.type in ("sleep", "move"):
        if r.end is None or r.end <= r.start or r.end - r.start > timedelta(hours=24):
            raise Skip("those times don't fit")
        minutes = (r.end - r.start).total_seconds() / 60
        if r.type == "move":
            return "moves", r.start.date().isoformat(), {
                "id": rid, "what": r.what.strip(), "start": _iso(r.start), "min": round(minutes, 1), "km": round(r.km, 2) if r.km else None,
                "kcal": round(r.kcal) if r.kcal else None, "src": src, "rev": rev}
        asleep = min(minutes, r.deep + r.rem + r.light) or minutes - min(r.awake, minutes)
        if asleep < 1:
            raise Skip("no sleep in it")
        return "sleep", r.end.date().isoformat(), {
            "id": rid, "start": _iso(r.start), "end": _iso(r.end), "h": round(asleep / 60, 2), "deep": r.deep, "rem": r.rem, "light": r.light,
            "awake": r.awake, "src": src, "rev": rev}
    row = {"id": rid, "metric": r.type, "at": _iso(r.start), "value": None, "sys": None, "dia": None, "pulse": None, "arm": None, "position": None,
           "context": None, "bed": None, "quality": None, "note": "", "src": src, "rev": rev}
    if r.type == "bp":
        if r.sys is None or r.dia is None or r.sys <= r.dia:
            raise Skip("blood pressure needs both numbers")
        row.update(sys=r.sys, dia=r.dia, pulse=r.pulse)
        return "readings", "", row
    lo, hi = _BOUNDS[r.type]
    if r.value is None or not lo <= r.value <= hi:
        raise Skip("that number isn't possible")
    row.update(value=round(r.value, 3), context=r.context if r.type == "glucose" else None)
    return "readings", "", row


def _take_record(data: dict, r: RecordIn, now: datetime, gone: set[str], here: dict[str, tuple[str, int]], theirs: set[str]) -> bool:
    rid = our_id(r.id)
    if rid in gone or rid in theirs:
        return False
    src = _source(data, r.source)
    if src is None:
        return False
    where, day, row = _shape(r, rid, src["id"], now)
    if rid in here:
        if row["rev"] < here[rid][1]:
            return False
        old = _find(data, rid, here[rid][0])
        slim = {k: v for k, v in row.items() if k != "rev" and v not in (None, "", 0)}
        if old is not None and slim == {k: v for k, v in old.items() if k != "rev" and v not in (None, "", 0)}:
            return False
        _drop(data, rid, here[rid][0])
    if where == "readings":
        if len(data["readings"]) >= MAX_READINGS:
            raise Skip("there's no room for more readings")
        data["readings"].append(row)
    else:
        if day not in data["watch"] and len(data["watch"]) >= MAX_WATCH_DAYS:
            raise Skip("there's no room for more days")
        kept = data["watch"].setdefault(day, {}).setdefault(where, [])
        if len(kept) >= (12 if where == "sleep" else 40):
            raise Skip("that day is full")
        kept.append({k: v for k, v in row.items() if v is not None})
        kept.sort(key=lambda x: x["start"])
    here[rid] = (day, row["rev"])
    return True


def _find(data: dict, rid: str, day: str) -> dict | None:
    if not day:
        return next((r for r in data["readings"] if r["id"] == rid), None)
    w = data["watch"].get(day) or {}
    return next((x for k in ("sleep", "moves") for x in w.get(k) or [] if x["id"] == rid), None)


def _hear(data: dict, src: From, heard: list[str]) -> None:
    s = _source(data, src)
    if s is not None and s["id"] not in heard:
        heard.append(s["id"])


def merge(data: dict, got: Import, now: datetime) -> dict[str, Any]:
    """Bring what the phone sent into the file (in place). One thing that
    can't be kept never costs the rest. ``{saved, removed, skipped: [{at, why}]}``:
    no values in it, so it can be said anywhere."""
    for k, empty in (("watch", {}), ("sources", []), ("gone", [])):
        data.setdefault(k, empty)
    first = not data["sources"]
    had = {m for m in BY_ITSELF if any(w.get(m) for w in data["watch"].values())}
    gone = set(data["gone"])
    here = _where(data)
    # Corrected by hand since it came: it's the person's now.
    theirs = {r["id"] for r in data["readings"] if r["id"].startswith("w") and not r.get("src")}
    saved, removed, skipped, heard = 0, 0, [], []
    for i, raw in enumerate(got.days):
        try:
            d = DayIn.model_validate(raw)
            if d.value is None:
                removed += _empty_day(data, d)
                continue
            saved += _take_day(data, d, now, gone)
            _hear(data, d.source, heard)
        except (Skip, ValidationError) as e:
            skipped.append({"at": f"days/{i}", "why": str(e) if isinstance(e, Skip) else "that isn't a day's number"})
    for i, raw in enumerate(got.records):
        try:
            r = RecordIn.model_validate(raw)
            saved += _take_record(data, r, now, gone, here, theirs)
            _hear(data, r.source, heard)
        except (Skip, ValidationError) as e:
            skipped.append({"at": f"records/{i}", "why": str(e) if isinstance(e, Skip) else "that isn't a record we know"})
    for rid in dict.fromkeys(our_id(ext) for ext in got.deleted):
        removed += rid in here and _drop(data, rid, here[rid][0])
    data["readings"].sort(key=lambda r: r["at"])
    if first and saved and not data["settings"]["today_tiles"]:
        # A watch, and nothing chosen to keep an eye on: what it measures by itself.
        data["settings"]["today_tiles"] = [m for m in BY_ITSELF if any(w.get(m) for w in data["watch"].values())]
    elif not first:
        # A first send comes in parts, and a watch learns to measure more. Who
        # chose their own only gets what no watch could send them before.
        tiles = data["settings"]["today_tiles"]
        theirs = not tiles or not set(tiles) <= set(BY_ITSELF)
        for m in BY_ITSELF:
            if m not in had and (m == "hrv" or not theirs) and any(w.get(m) for w in data["watch"].values()):
                show(data, m)
    return {"saved": saved, "removed": removed, "skipped": skipped, "heard": heard}


def show(data: dict, metric: str) -> bool:
    """Something the watch didn't send before: it shows itself once, among what
    they follow. Taken away again, it stays away."""
    tiles = data["settings"]["today_tiles"]
    if metric in tiles or metric in (data["settings"].get("hidden_tiles") or []) or len(tiles) >= MOST_TILES:
        return False
    tiles.append(metric)
    if set(tiles) <= set(BY_ITSELF):
        tiles.sort(key=BY_ITSELF.index)
    return True


def take_out(data: dict, rid: str) -> bool:
    """The person deletes something a device measured: gone, and it stays gone."""
    if ":" in rid:
        metric, _, day = rid.partition(":")
        w = (data.get("watch") or {}).get(day) or {}
        found = metric in DAY_METRICS and w.pop(metric, None) is not None
        if found and not any(w.values()):
            data["watch"].pop(day, None)
    else:
        found = _drop(data, rid)
    if found and rid not in data["gone"]:
        data["gone"] = (data["gone"] + [rid])[-MAX_GONE:]
    return found


def forget(data: dict, source_id: str) -> int:
    """No more from this source, and what it sent is taken out."""
    src = next((s for s in data.get("sources") or [] if s["id"] == source_id), None)
    if src is None:
        return 0
    src["off"] = True
    n = len(data["readings"])
    data["readings"] = [r for r in data["readings"] if r.get("src") != source_id]
    n -= len(data["readings"])
    for day, w in list(data["watch"].items()):
        for k in DAY_METRICS:
            if (w.get(k) or {}).get("src") == source_id:
                del w[k]
                n += 1
        for k in ("sleep", "moves"):
            kept = [x for x in w.get(k) or [] if x.get("src") != source_id]
            n += len(w.get(k) or []) - len(kept)
            w[k] = kept
        if not any(w.values()):
            del data["watch"][day]
    return n
