"""One sentence on how somebody is going.

Fixed rules: the same numbers always give the same words. No model, nothing
leaves the server, and the page says exactly the same on its own, without a
connection (``frontend/src/items/kinds/health/how.ts``; the cases both have to
pass are in ``tests/health_how_cases.json``).

What it holds itself to:

* It only speaks about what the person follows, and only when there's enough:
  seven days with something written down in the last five weeks, some of them
  this week. For blood pressure four days (what the guidelines ask for before
  an average means anything). Otherwise it says there's too little to go by.
* It says what the numbers did, never why, and never what to do.
* It doesn't worry anybody over one reading: averages only.
* It never sounds calm on a day with a real warning. Then it only points to
  the warning, which stands above it in its own words.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Any

from . import science as S
from .lines import line_for

SPAN = 35  # days looked at: this week, and the four before it
RECENT = 7
ENOUGH = 7
BP_DAYS = 4
OLD = 14  # days without anything: "it's been a while"
MOST = 3  # things named in one sentence

# What can be said about, in one place with the words for it. Everything else
# somebody follows still has its row and its chart.
WORDS = {
    "weight": "weight", "body_fat": "body fat", "bp": "blood pressure", "sleep": "sleep", "mood": "mood", "energy": "energy", "steps": "steps",
    "resting_hr": "resting heart rate", "glucose": "blood glucose", "spo2": "blood oxygen", "temperature": "temperature",
}
PLURAL = {"steps"}

RED_FLAG_WORDS = (
    "chest pain", "chest tightness", "crushing", "stroke", "face droop", "slurred", "can't speak",
    "one side", "numb", "weakness on", "suicid", "kill myself", "self harm", "self-harm", "overdose",
    "can't breathe", "cannot breathe", "short of breath", "anaphyla", "throat swelling", "unconscious",
    "fainted", "seizure", "worst headache", "coughing blood", "vomiting blood",
)


def red_flags(text: str) -> bool:
    t = text.lower()
    return any(w in t for w in RED_FLAG_WORDS)


def urgent(data: dict, now: datetime) -> list[str]:
    """What there's a real warning about right now, as metric ids (or
    "symptom:<name>"). Only the newest reading of its kind: measured again and
    fine is fine."""
    out: list[str] = []
    today = now.date().isoformat()

    def last(mid: str) -> dict | None:
        # Two at the same minute: the one written down last.
        rows = [r for r in reversed(data.get("readings") or []) if r["metric"] == mid]
        return max(rows, key=lambda r: r["at"]) if rows else None

    bp = last("bp")
    at = S.parse_moment(bp["at"]) if bp else None
    if bp and at is not None and at.tzinfo is not None and now - at <= timedelta(hours=24) and S.bp_is_crisis(bp["sys"], bp["dia"]):
        out.append("bp")
    g = last("glucose")
    if g and g["at"][:10] == today and g.get("value") is not None:
        unit = S.display_unit(data.get("settings", {}), "glucose")
        if S.glucose_band(g["value"], g.get("context"), unit)["id"] in ("very_low", "low", "very_high"):
            out.append("glucose")
    # What a watch thinks of the oxygen in somebody's blood is a guess, not a
    # measurement: no alarm from that one.
    ox = last("spo2")
    if ox and ox["at"][:10] == today and ox.get("value") is not None and not ox.get("src") and round(ox["value"]) <= 92:
        out.append("spo2")
    t = last("temperature")
    if t and t["at"][:10] == today and t.get("value") is not None and (t["value"] >= 39.5 or t["value"] < 35):
        out.append("temperature")
    for s in data.get("symptoms") or []:
        if s["at"][:10] == today and red_flags(f"{s['name']} {s.get('note', '')} {' '.join(s.get('tags') or [])}"):
            out.append(f"symptom:{s['name']}")
            break
    return out


def _avg(vals: list[float]) -> float:
    return sum(vals) / len(vals)


def _middle(vals: list[float]) -> float:
    s = sorted(vals)
    n = len(s) // 2
    return s[n] if len(s) % 2 else (s[n - 1] + s[n]) / 2


def _shown(v: float) -> int:
    """Rounded half up, as the page rounds."""
    return int(v + 0.5)


def look(data: dict, mid: str, today: date, line: dict) -> dict[str, Any]:
    """What the numbers of one thing did.

    ``state``: ``none`` (nothing ever), ``old`` (nothing for two weeks), ``few``
    (``more`` days to go), or ``ok`` with ``say`` (the rest of the sentence after
    its name) and ``level``: 0 steady, 1 changed, 2 worth knowing.
    """
    if mid == "steps":
        today -= timedelta(days=1)  # today isn't over: only whole days are compared
    whole = S.daily(data, "bp_sys" if mid == "bp" else mid)
    if not whole:
        return {"state": "none"}
    last_day = next(reversed(whole))
    d = lambda n: (today - timedelta(days=n)).isoformat()  # noqa: E731
    if last_day < d(OLD):
        return {"state": "old", "last": last_day}
    span = {k: v for k, v in whole.items() if d(SPAN - 1) <= k <= d(0)}
    recent = [v for k, v in span.items() if k > d(RECENT)]
    before = [v for k, v in span.items() if k <= d(RECENT)]

    if mid == "bp":
        dia = S.daily(data, "bp_dia")
        days = list(span)[-RECENT:]
        if len(days) < BP_DAYS:
            return {"state": "few", "more": BP_DAYS - len(days)}
        a, b = _shown(_avg([span[k] for k in days])), _shown(_avg([dia[k] for k in days]))
        earlier = [v for k, v in span.items() if k not in days]
        move = a - _avg(earlier) if len(earlier) >= BP_DAYS else 0.0
        out = {"state": "ok", "sys": a, "dia": b, "days": len(days)}
        if a >= line["sys"] or b >= line["dia"]:
            say = f"is coming down, but still over {line['words']}" if move <= -7 else f"has lately been over {line['words']}"
            return {**out, "level": 2, "say": say, "over": True}
        if a < 90 or b < 60:
            return {**out, "level": 1, "say": "has been on the low side"}
        if move >= 7:
            return {**out, "level": 1, "say": "is a little higher than before"}
        if move <= -7:
            return {**out, "level": 1, "say": "has come down"}
        return {**out, "level": 0, "say": "is steady"}

    more = max(ENOUGH - len(span), 3 - len(recent), 4 - len(before))
    if more > 0:
        return {"state": "few", "more": more}
    now_, was = _avg(recent), _avg(before)
    out = {"state": "ok", "avg": now_, "was": was}

    if mid in ("weight", "body_fat"):
        trend = S.ewma({k: v for k, v in whole.items() if k <= d(0)}, data.get("settings", {}).get("smoothing", 0.1))
        days = list(trend)
        start = next((k for k in reversed(days) if k <= d(28)), None) or next(k for k in days if k > d(28))
        t0, t1 = trend[start], trend[days[-1]]
        part = 100 * (t1 - t0) / t0
        out.update(change=t1 - t0, trend=t1)
        # One odd morning on the scale moves the trend a little. It's only said
        # when the usual day moved the same way.
        usual = 100 * (_middle(recent) - _middle(before)) / _middle(before)
        if part * usual <= 0 or abs(usual) < abs(part) / 5:
            return {**out, "level": 0, "say": "is steady"}
        if mid == "weight" and part <= -4:
            return {**out, "level": 2, "say": "is going down fast"}
        if mid == "weight" and part >= 4:
            return {**out, "level": 2, "say": "is going up fast"}
        edge = 0.5 if mid == "weight" else 3
        if part <= -edge:
            return {**out, "level": 1, "say": "is easing down"}
        if part >= edge:
            return {**out, "level": 1, "say": "is creeping up"}
        return {**out, "level": 0, "say": "is steady"}

    if mid == "sleep":
        if now_ < 6:
            return {**out, "level": 2, "say": "has been under six hours a night this week"}
        if now_ - was <= -0.5:
            return {**out, "level": 1, "say": "has been shorter this week"}
        if now_ - was >= 0.5:
            return {**out, "level": 1, "say": "has been longer this week"}
        return {**out, "level": 0, "say": "is steady"}

    if mid in ("mood", "energy"):
        if now_ <= 2:
            return {**out, "level": 2, "say": "has been low this week"}
        if now_ - was <= -0.7:
            return {**out, "level": 1, "say": "has been lower this week"}
        if now_ - was >= 0.7:
            return {**out, "level": 1, "say": "has been better this week"}
        return {**out, "level": 0, "say": "is steady"}

    if mid == "steps":
        if now_ <= was * 0.8:
            return {**out, "level": 1, "say": "are down this week"}
        if now_ >= was * 1.2:
            return {**out, "level": 1, "say": "are up this week"}
        return {**out, "level": 0, "say": "are steady"}

    if mid == "resting_hr":
        if now_ > 100:
            return {**out, "level": 2, "say": "has been over 100 this week"}
        if now_ - was >= 5:
            return {**out, "level": 1, "say": "is higher this week"}
        if now_ - was <= -5:
            return {**out, "level": 1, "say": "is lower this week"}
        return {**out, "level": 0, "say": "is steady"}

    if mid == "glucose":
        unit = S.display_unit(data.get("settings", {}), "glucose")
        week = [r for r in data.get("readings") or [] if r["metric"] == "glucose" and d(RECENT) < r["at"][:10] <= d(0) and r.get("value") is not None]
        if any(S.glucose_band(r["value"], r.get("context"), unit)["id"] in ("low", "very_low") for r in week):
            return {**out, "level": 2, "say": "has been low at times this week"}
        if any(S.glucose_band(r["value"], r.get("context"), unit)["id"] == "very_high" for r in week):
            return {**out, "level": 2, "say": "has been very high at times this week"}
        if now_ - was >= 1:
            return {**out, "level": 1, "say": "is higher this week"}
        if now_ - was <= -1:
            return {**out, "level": 1, "say": "is lower this week"}
        return {**out, "level": 0, "say": "is steady"}

    if mid == "spo2":
        if now_ < 95:
            return {**out, "level": 2, "say": "has been a little low this week"}
        return {**out, "level": 0, "say": "is steady"}

    return {**out, "level": 0, "say": "is steady"}


def _cap(s: str) -> str:
    return s[:1].upper() + s[1:]


_MONTHS = ("January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December")


def _day_words(day: str, today: date) -> str:
    d = date.fromisoformat(day)
    return f"{d.day} {_MONTHS[d.month - 1]}" + (f" {d.year}" if d.year != today.year else "")


def how(data: dict, now: datetime, country: str = "") -> dict[str, Any]:
    """``{tone, parts: [{t, m?}], text}``. ``m`` is the metric whose chart that
    word opens. Tone: ``warn`` (a real warning stands above), ``know`` (there's
    something worth knowing), ``calm``, or ``little`` (not enough to go by)."""
    today = now.date()
    parts: list[dict[str, str]] = []

    def say(*bits: Any) -> None:
        for b in bits:
            parts.append({"t": b} if isinstance(b, str) else b)

    def name(mid: str, first: bool = False) -> dict[str, str]:
        return {"t": _cap(WORDS[mid]) if first else WORDS[mid], "m": mid}

    def done(tone: str) -> dict[str, Any]:
        return {"tone": tone, "parts": parts, "text": "".join(p["t"] for p in parts)}

    warn = urgent(data, now)
    if warn:
        about = [name(m) if m in WORDS else {"t": m.partition(":")[2].lower()} for m in warn]
        say("First, the warning above. It’s about your ", *_and(about), ".")
        return done("warn")

    follow = [m for m in data.get("settings", {}).get("today_tiles") or [] if m in WORDS]
    line = line_for(data, country, today)
    looks = {m: look(data, m, today, line) for m in follow if m != "temperature"}
    said = [m for m in looks if looks[m]["state"] == "ok"]
    if not said:
        few = [m for m in looks if looks[m]["state"] == "few"]
        old = [m for m in looks if looks[m]["state"] == "old"]
        if few:
            m = min(few, key=lambda m: looks[m]["more"])
            n = looks[m]["more"]
            say("Not enough yet to say how you’re going. ", name(m, True), f" {'need' if m in PLURAL else 'needs'} {n} more day{'' if n == 1 else 's'}.")
            return done("little")
        if old:
            m = max(old, key=lambda m: looks[m]["last"])
            say("It’s been a while. The last thing you wrote down was your ", name(m), f", on {_day_words(looks[m]['last'], today)}.")
            return done("little")
        say("Write down a few things, and this tells you how you’re going.")
        return done("little")

    know = [m for m in said if looks[m]["level"] == 2][:MOST]
    changed = [m for m in said if looks[m]["level"] == 1][: MOST - len(know)]
    steady = [m for m in said if looks[m]["level"] == 0][: MOST - len(know) - len(changed)]
    first = True

    def gap() -> None:
        nonlocal first
        if not first:
            say(" ")
        first = False

    for m in know:
        gap()
        say(name(m, True), f" {looks[m]['say']}.")
    if len(steady) > 1:
        rest, together = changed, steady
    else:
        rest, together = [m for m in said if m in changed or m in steady], []
    for i in range(0, len(rest), 2):
        gap()
        pair = rest[i : i + 2]
        say(name(pair[0], True), f" {looks[pair[0]]['say']}")
        if len(pair) == 2:
            say(", and ", name(pair[1]), f" {looks[pair[1]]['say']}")
        say(".")
    if together:
        gap()
        names = [name(m, i == 0) for i, m in enumerate(together)]
        say(*_and(names), " are steady." if know or changed or len(together) > 2 else " are both steady.")
    return done("know" if know else "calm")


def _and(names: list[dict]) -> list[Any]:
    out: list[Any] = []
    for i, n in enumerate(names):
        if i:
            out.append(" and " if i == len(names) - 1 else ", ")
        out.append(n)
    return out
