"""What a change does to somebody's training, before and after, in a few short
lines: "Bench press: 4 sets → 2 sets". The coach shows these before anything
is changed (``chat/tools/training.py``)."""
from __future__ import annotations

from datetime import date
from typing import Any

from . import science as sci

MOST = 12


def short_name(ex: dict | None, eid: str = "") -> str:
    """As somebody at the gym says it: "Bench press", "Cable curl"."""
    return (ex or {}).get("short") or (ex or {}).get("name") or eid.replace("_", " ").capitalize()


def say_day(iso: str, today: date) -> str:
    d = date.fromisoformat(iso)
    n = (d - today).days
    if n in (0, 1, -1):
        return {0: "today", 1: "tomorrow", -1: "yesterday"}[n]
    return f"{d:%A}" if 0 < n < 7 else f"{d:%A} {d.day} {d:%B}"


def _work(rx: dict, ex: dict | None) -> str:
    n = rx.get("sets", 3)
    if ex and ex["log"] in ("duration", "distance"):
        s = rx.get("seconds") or 0
        if sci.is_cardio(ex):
            return f"{round(s / 60)} minutes" if s else "once"
        return f"{n} × {s} seconds" if s else f"{n} sets"
    lo, hi = rx.get("reps_min", 8), rx.get("reps_max", 12)
    return f"{n} × {lo}" if lo == hi else f"{n} × {lo}–{hi}"


def _rows(items: list[dict]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for x in items:
        out.setdefault(x["exercise_id"], x)
    return out


def _session_lines(was: dict, now: dict, exs: dict[str, dict], today: date) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    if was["date"] != now["date"]:
        out.append({"name": now["name"], "was": say_day(was["date"], today), "now": say_day(now["date"], today)})
    if was.get("status") != now.get("status") and now.get("status") == "skipped":
        out.append({"name": now["name"], "was": say_day(was["date"], today), "now": "left out"})
    a, b = _rows(was.get("exercises", [])), _rows(now.get("exercises", []))
    # The same place in the session with another exercise in it is a swap.
    by_rx = {rx["id"]: rx for rx in now.get("exercises", [])}
    came = set()
    for eid, rx in a.items():
        name = short_name(exs.get(eid), eid)
        if eid in b:
            one, two = _work(rx, exs.get(eid)), _work(b[eid], exs.get(eid))
            if one != two:
                out.append({"name": name, "was": one, "now": two})
            continue
        other = by_rx.get(rx["id"])
        if other is not None and other["exercise_id"] not in a:
            came.add(other["exercise_id"])
            out.append({"name": name, "was": _work(rx, exs.get(eid)), "now": short_name(exs.get(other["exercise_id"]), other["exercise_id"])})
        else:
            out.append({"name": name, "was": _work(rx, exs.get(eid)), "now": "left out"})
    for eid, rx in b.items():
        if eid not in a and eid not in came:
            out.append({"name": short_name(exs.get(eid), eid), "was": "", "now": _work(rx, exs.get(eid))})
    return out


def _live(w: dict) -> dict:
    """The live workout as a session, to compare."""
    return {
        "id": w["id"], "name": w["name"], "date": w["date"], "status": "planned",
        "exercises": [
            {**(we.get("rx") or {}), "id": we["id"], "exercise_id": we["exercise_id"], "sets": sum(1 for s in we["sets"] if s.get("type", "working") != "warmup")}
            for we in w["exercises"]
        ],
    }


def lines(before: dict, after: dict, today: date) -> list[dict[str, Any]]:
    """``[{session, name, was, now}]`` for the plan, the workout that's going
    and what is set. An empty ``was`` is new."""
    exs = {**sci.all_exercises(before), **sci.all_exercises(after)}
    out: list[dict[str, Any]] = []
    was = {s["id"]: s for s in before.get("planned", [])}
    now = {s["id"]: s for s in after.get("planned", [])}
    if before.get("active") and after.get("active"):
        out += [{"session": after["active"]["name"], **x} for x in _session_lines(_live(before["active"]), _live(after["active"]), exs, today)]
    for sid, s in now.items():
        if sid in was:
            out += [{"session": f"{s['name']}, {say_day(s['date'], today)}", **x} for x in _session_lines(was[sid], s, exs, today)]
        else:
            n = len(s.get("exercises", []))
            out.append({"session": "", "name": s["name"], "was": "", "now": f"{say_day(s['date'], today)}, {n} exercise{'s' if n != 1 else ''}"})
    out += [{"session": "", "name": s["name"], "was": say_day(s["date"], today), "now": "taken out"} for sid, s in was.items() if sid not in now and s.get("status") == "planned"]
    a, b = before.get("settings", {}), after.get("settings", {})
    words = {"days_per_week": ("Days a week", ""), "session_minutes": ("Minutes each time", ""), "goal": ("Goal", ""), "injuries": ("To look after", "nothing")}
    for key, (name, none) in words.items():
        if a.get(key) != b.get(key):
            out.append({"session": "", "name": name, "was": str(a.get(key) or none).replace("_", " "), "now": str(b.get(key) or none).replace("_", " ")})
    if a.get("place") != b.get("place"):
        names = {x["id"]: x["name"] for x in [*(a.get("places") or []), *(b.get("places") or [])]}
        out.append({"session": "", "name": "Where", "was": names.get(a.get("place"), ""), "now": names.get(b.get("place"), "")})
    return out


def as_text(rows: list[dict[str, Any]]) -> str:
    """For the card: a few lines, grouped by session when there is more than one."""
    said: list[str] = []
    sessions = {r["session"] for r in rows if r["session"]}
    last = ""
    for r in rows[:MOST]:
        if len(sessions) > 1 and r["session"] and r["session"] != last:
            said.append(r["session"])
            last = r["session"]
        said.append(f"{r['name']}: {r['was']} → {r['now']}" if r["was"] else f"New: {r['name']}, {r['now']}")
    if len(rows) > MOST:
        said.append(f"and {len(rows) - MOST} more")
    return "\n".join(said)
