"""What can be said of one night, and of one day's heart rate.

Fixed rules, like ``how.py``: the same numbers always give the same words, no
model. The page, the brief on Today and the assistant all get it from here, so
they never say different things.

What it holds itself to:

* It only speaks about a night that was recorded. No watch on, a flat battery,
  a phone that hasn't sent anything yet: that is *not known*, never a bad night.
  ``night`` gives None then, and everything that reads it says nothing.
* A recording that looks cut short (``whole`` is False) gets no verdict either.
* "Usual" is their own: the thirty nights before, and only from seven on.
* It says how the night was, never why, and never what to do about it.
* It's ours: no watch's own score is in here.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Any

from .science import age_years
from .watch import _moment, rows

SPAN, ENOUGH = 30, 7
STAGES = ("deep", "rem", "light", "awake")
SHORTEST = 3.0  # hours: less than this from a watch isn't a night, it's a piece of one
UP = 120  # seconds awake before it counts as having been up
# At night, in the order the page has them: the name, the least its usual range is wide, to each side.
BESIDE = {"hrv": ("Variability", 4.0), "breathing": ("Breathing", 0.5), "skin": ("Skin temperature", 0.3)}


def _clock(iso: str) -> float:
    return int(iso[11:13]) + int(iso[14:16]) / 60


def _of_the_night(r: dict) -> bool:
    """Not the nap after lunch. Somebody who works nights sleeps by day: long is long."""
    return not r.get("bed") or _clock(r["at"]) < 15 or (r["value"] or 0) >= 4


def by_day(data: dict, first: str, last: str) -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {}
    for r in rows(data, "sleep"):
        if r.get("value") and first <= r["at"][:10] <= last and _of_the_night(r):
            out.setdefault(r["at"][:10], []).append(r)
    return out


def _main(parts: list[dict]) -> dict:
    return max(parts, key=lambda r: r["value"])


def _mean(v: list[float]) -> float:
    return sum(v) / len(v)


def _band(v: list[float], least: float) -> dict[str, float] | None:
    """Where theirs usually is."""
    if len(v) < ENOUGH:
        return None
    m = _mean(v)
    half = max(least, 1.3 * (sum((x - m) ** 2 for x in v) / len(v)) ** 0.5)
    return {"low": round(m - half, 2), "high": round(m + half, 2)}


def _bed(r: dict) -> float | None:
    """When they fell asleep, in hours from midnight: before it, below nought."""
    if not r.get("bed"):
        return None
    h = _clock(r["bed"])
    return h - 24 if h >= 12 else h


def usual(data: dict, day: date) -> dict[str, Any] | None:
    before = by_day(data, (day - timedelta(days=SPAN)).isoformat(), (day - timedelta(days=1)).isoformat())
    hours = [sum(r["value"] for r in parts) for parts in before.values()]
    if len(hours) < ENOUGH:
        return None
    out: dict[str, Any] = {"h": round(_mean(hours), 2)}
    phased = [parts for parts in before.values() if any(r.get(k) for r in parts for k in STAGES[:3])]
    if len(phased) >= ENOUGH:
        out.update({k: round(_mean([sum(r.get(k) or 0 for r in parts) for parts in phased])) for k in STAGES})
    beds = [b for parts in before.values() if (b := _bed(_main(parts))) is not None]
    out["bed"] = _band(beds, 0.4)
    return out


def _beside(data: dict, day: date) -> list[dict[str, Any]]:
    watch = data.get("watch") or {}
    now = watch.get(day.isoformat()) or {}
    out = []
    for k, (name, least) in BESIDE.items():
        t = now.get(k)
        if not t:
            continue
        vals = [w[k]["v"] for i in range(1, SPAN + 1) if (w := watch.get((day - timedelta(days=i)).isoformat())) and w.get(k)]
        band = _band(vals, least)
        # As it's shown: "-0.2, lower than your usual -0.2" would be nonsense.
        v, lo, hi = (None, 0, 0) if band is None else (round(x, 0 if k == "hrv" else 1) for x in (t["v"], band["low"], band["high"]))
        where = None if v is None else "low" if v < lo else "high" if v > hi else "usual"
        out.append({"metric": k, "name": name, "value": t["v"], "usual": band, "where": where})
    return out


def _through(detail: dict | None, main: dict) -> list[list] | None:
    return ((detail or {}).get("sleep") or {}).get(main["id"]) or None


def _heart_in(detail: dict | None, main: dict) -> list[int]:
    """The heart rate of each minute of it, 0 where there's none."""
    if not detail or not main.get("bed"):
        return []
    a, b = _moment(main["bed"]), _moment(main["at"])
    if a is None or b is None or not a < b:
        return []
    day = main["at"][:10]
    at = round(_clock(main["bed"]) * 60) - (1440 if main["bed"][:10] < day else 0)
    return [_minute(detail, at + i) for i in range(min(1440, int((b - a).total_seconds() // 60)))]


def _minute(detail: dict, m: int) -> int:
    """A minute of the day, or of the evening before (below nought)."""
    side = detail.get("heart") if m >= 0 else detail.get("before")
    m = m if m >= 0 else m + 1440
    return side[m] if side and 0 <= m < len(side) else 0


def _cut_short(h: float, main: dict, detail: dict | None, now: datetime | None) -> bool:
    if not main.get("src"):
        return False  # they wrote it down themselves
    if h < SHORTEST:
        return True
    if h >= 5.5 or not detail or not any(_heart_in(detail, main)):
        return False
    # A short one, and the watch stops measuring right where it ends: off, or empty.
    end = _moment(main["at"])
    if now is not None and end is not None and end.tzinfo is not None and now - end < timedelta(minutes=80):
        return False
    at = round(_clock(main["at"]) * 60)
    return not any(_minute(detail, at + i) for i in range(10, 70))


def said(minutes: float) -> str:
    """A difference the way people say it."""
    m = abs(minutes)
    if m < 52:
        return f"{max(5, round(m / 10) * 10)} minutes"
    half = round(m / 30) / 2
    words = {1: "an hour", 1.5: "an hour and a half", 2: "two hours", 2.5: "two and a half hours", 3: "three hours", 3.5: "three and a half hours", 4: "four hours"}
    return words.get(half) or f"{round(m / 60)} hours"


def long(h: float) -> str:
    """ "7 hours 40 minutes", also to read out. """
    m = round(h * 60)
    a, b = divmod(m, 60)
    return " ".join(x for x in (f"{a} hour{'' if a == 1 else 's'}" if a else "", f"{b} minute{'' if b == 1 else 's'}" if b else "") if x) or "no time"


def _level(h: float, asleep: float | None, diff: float | None) -> tuple[str, str]:
    """("good" / "fair" / "poor", what it was most of all)."""
    if h < 5 or (h < 6.25 and diff is not None and diff <= -1):
        return "poor", "short"
    if asleep is not None and asleep < 0.78:
        return "poor", "restless"
    if h >= 7 and (asleep is None or asleep >= 0.86) and (diff is None or diff > -1):
        return "good", ""
    if h < 6:
        return "fair", "short"
    return "fair", ""


def night(data: dict, day: date, detail: dict | None = None, now: datetime | None = None) -> dict[str, Any] | None:
    """The night they woke up from on ``day``, or None when nothing recorded it."""
    parts = by_day(data, day.isoformat(), day.isoformat()).get(day.isoformat())
    if not parts:
        return None
    main = _main(parts)
    h = sum(r["value"] for r in parts)
    phases = {k: sum(r.get(k) or 0 for r in parts) for k in STAGES}
    known = any(phases[k] for k in STAGES[:3])
    use = usual(data, day)
    diff = h - use["h"] if use else None
    asleep = h * 60 / (h * 60 + phases["awake"]) if known else None
    whole = not _cut_short(h, main, detail, now)
    level, why = _level(h, asleep, diff) if whole else (None, "")

    through = _through(detail, main)
    after = ups = longest = None
    if through:
        i = next((n for n, (k, _s) in enumerate(through) if k in STAGES[:3]), 0)
        j = max((n for n, (k, _s) in enumerate(through) if k in STAGES[:3]), default=0)
        after = round(sum(s for _k, s in through[:i]) / 60)
        awake = [s for k, s in through[i:j] if k == "awake" and s >= UP]
        ups, longest = len(awake), round(max(awake, default=0) / 60)

    beats = _heart_in(detail, main)
    heart = None
    if sum(1 for b in beats if b) >= max(30, len(beats) / 2):  # a few minutes of it are no picture of the night
        low = min(b for b in beats if b)
        heart = {"values": beats, "low": low, "at": beats.index(low), "avg": round(_mean([b for b in beats if b]))}

    out = {
        "day": day.isoformat(), "id": main["id"], "src": main.get("src") or "", "start": main.get("bed"), "end": main["at"], "h": round(h, 2), "parts": len(parts),
        "phases": phases if known else None, "through": through, "after": after, "ups": ups, "longest": longest, "heart": heart,
        "usual": use, "beside": _beside(data, day), "whole": whole, "level": level, "why": why,
    }
    out["say"], out["more"] = _say(out, diff), _more(out)
    return out


def _than(diff: float | None) -> str:
    return "" if diff is None or abs(diff) < 0.5 else f"{said(diff * 60)} {'longer' if diff > 0 else 'less'} than usual"


def _say(n: dict[str, Any], diff: float | None) -> str:
    """One or two short sentences for the top of Health."""
    if not n["whole"]:
        return f"Only {long(n['h'])} was recorded, so this may not be the whole night."
    first = {"good": "A good night.", "fair": "A short night." if n["why"] == "short" else "A shorter night." if diff is not None and diff <= -1 else "An ordinary night.", "poor": "A restless night." if n["why"] == "restless" else "A short night."}[n["level"]]
    than = _than(diff)
    use, ph = n["usual"] or {}, n["phases"] or {}
    deep = ""
    if use.get("deep") and ph.get("deep") is not None:
        share = ph["deep"] / use["deep"]
        deep = "more deep sleep than usual" if share >= 1.25 else "less deep sleep than usual" if share <= 0.7 else ""
    if than and deep:
        return f"{first} {than[0].upper()}{than[1:]}, with {deep}."
    if than:
        return f"{first} {than[0].upper()}{than[1:]}."
    if deep:
        return f"{first} {deep[0].upper()}{deep[1:]}."
    return f"{first} About as long as usual." if use else first


def _more(n: dict[str, Any]) -> str:
    """What the night itself was like, for its own page."""
    if not n["whole"] or n["ups"] is None:
        return ""
    times = {0: "not up once", 1: "up once", 2: "up twice"}.get(n["ups"], f"up {_num(n['ups'])} times")
    if n["ups"]:
        brief = n["longest"] < 10
        times += (", and not for long" if n["ups"] == 1 else " but never for long") if brief else f", for {n['longest']} minutes" if n["ups"] == 1 else f", the longest for {n['longest']} minutes"
    if n["after"] and n["after"] >= 2:
        return f"Asleep after {n['after']} minutes, {times}."
    return f"{times[0].upper()}{times[1:]}."


def _num(n: int) -> str:
    return ("no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine")[n] if n < 10 else str(n)


# -------------------------------------------------------------- the heart rate


def zones(data: dict, beats: list[int], day: date) -> list[dict[str, Any]] | None:
    """Minutes in each zone, by the shares of the highest heart rate for their
    age (220 less their age; the CDC's 64% and 76%). None without an age."""
    age = age_years((data.get("profile") or {}).get("birth_date"), day)
    if not age or age < 5:
        return None
    most = 220 - age
    edges = [round(most * x) for x in (0.5, 0.64, 0.77)]
    names = ("resting", "light", "moderate", "hard")
    lows = [0, *edges]
    highs = [*[e - 1 for e in edges], None]
    return [{"id": n, "low": lo or None, "high": hi, "minutes": sum(1 for b in beats if b and b >= lo and (hi is None or b <= hi))} for n, lo, hi in zip(names, lows, highs)]


def heart_day(data: dict, day: date, detail: dict | None) -> dict[str, Any] | None:
    """One day's heart rate: what there is of it, or None."""
    iso = day.isoformat()
    w = (data.get("watch") or {}).get(iso) or {}
    beats = (detail or {}).get("heart") or []
    if not w.get("heart") and not w.get("resting_hr") and not beats:
        return None
    there = [i for i, b in enumerate(beats) if b]
    rest = (w.get("resting_hr") or {}).get("v")
    before = [r["value"] for r in rows(data, "resting_hr") if (day - timedelta(days=SPAN)).isoformat() <= r["at"][:10] < iso and r.get("value")]
    usual_rest = round(_mean(before), 1) if len(before) >= ENOUGH else None
    moves = [{"what": m["what"] or "Exercise", "start": m["at"], "min": m["value"]} for m in rows(data, "exercise") if m["at"][:10] == iso]
    out: dict[str, Any] = {
        "low": (w.get("heart") or {}).get("low"), "high": (w.get("heart") or {}).get("high"), "resting": rest, "usual_resting": usual_rest,
        "last": {"at": there[-1], "v": beats[there[-1]]} if there else None, "moves": moves, "zones": zones(data, beats, day) if there else None,
    }
    if there:
        lo, hi = min(there, key=lambda i: beats[i]), max(there, key=lambda i: beats[i])
        out.update(low_at=lo, high_at=hi, low=out["low"] or beats[lo], high=out["high"] or beats[hi])
        out["during"] = next((m["what"] for m in moves if 0 <= hi - round(_clock(m["start"]) * 60) <= m["min"] + 2), None)
    out["say"] = _heart_says(out)
    return out


def _heart_says(h: dict[str, Any]) -> str:
    bits = []
    if h["resting"] and h["usual_resting"]:
        d = round(h["resting"] - h["usual_resting"])
        bits.append("Your resting heart rate is about the same as usual." if abs(d) < 2 else f"Your resting heart rate is {abs(d)} {'higher' if d > 0 else 'lower'} than usual.")
    if h.get("during") and h["high"]:
        bits.append(f"The highest was {round(h['high'])}, during {_a(h['during'])}.")
    return " ".join(bits)


def _a(what: str) -> str:
    w = what.lower()
    return w if w in ("exercise", "strength", "weights", "intervals", "yoga", "dance", "australian football", "american football") else f"{'an' if w[0] in 'aeiou' else 'a'} {w}"
