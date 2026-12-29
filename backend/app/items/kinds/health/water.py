"""Water lives in Macros. What Health still has of it goes there once.

Health kept every glass as a reading of its own, Macros keeps one number a
day. A person may have written the same glass in both, so where a day has both
the larger one stays: never the sum. Migration 0591 did this for everybody who
had both apps (with a frozen copy of :func:`move`); here it's for who gets
Macros later. Days are compared by the calendar, as both apps wrote them then:
Macros now files a glass at half past midnight under the evening before, but a
glass moved that way could meet itself on the other day. Nothing moved twice: what is moved isn't in Health any more.
"""
from __future__ import annotations

MOST_DAYS = 4000  # what Macros can hold
MOST_ML = 20_000


def move(health: dict, macros: dict) -> int:
    """Move every glass out of ``health`` into ``macros`` (both in place).
    Returns how many. A day Macros has no room for stays in Health."""
    readings = health.get("readings") or []
    glasses = [r for r in readings if r.get("metric") == "water" and r.get("value") is not None]
    if not glasses:
        return 0
    by_day: dict[str, list[dict]] = {}
    for r in glasses:
        # A reading's time has the person's own offset, so this is their day.
        by_day.setdefault(str(r["at"])[:10], []).append(r)
    days = macros.setdefault("days", {})
    gone: set[str] = set()
    for day in sorted(by_day, reverse=True):
        if day not in days and len(days) >= MOST_DAYS:
            continue
        ml = min(MOST_ML, round(sum(float(r["value"]) for r in by_day[day])))
        d = days.setdefault(day, {"entries": [], "water_ml": 0, "note": "", "complete": False})
        d["water_ml"] = max(int(d.get("water_ml") or 0), ml)
        notes = [str(r.get("note") or "").strip() for r in by_day[day]]
        for n in dict.fromkeys(n for n in notes if n):
            if n not in (d.get("note") or "") and len(d.get("note") or "") + len(n) < 1990:
                d["note"] = "\n".join(x for x in (d.get("note") or "", n) if x)
        gone.update(r["id"] for r in by_day[day])
    health["readings"] = [r for r in readings if r["id"] not in gone or r.get("metric") != "water"]
    return len(gone)
