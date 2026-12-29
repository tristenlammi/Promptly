"""Fitting a session to what is there: a taken machine, another place, half an
hour, a day that can't, a sore shoulder. Rules only, no AI.

``swaps``, ``fit`` and ``estimate`` are written twice: here, and in the web
app's ``fit.ts``, so it works at the gym with no signal. Change both; the same
cases (``tests/workout_fit_cases.json``) are run against
both.
"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Any

from . import science as sci

# Never fewer sets than this, nor fewer exercises.
FEWEST_SETS = 2
FEWEST_EXERCISES = 2


# --------------------------------------------------------------- another one


def last_done(data: dict) -> dict[str, str]:
    """The last day each exercise was really trained."""
    out: dict[str, str] = {}
    for w in data.get("workouts", []):
        for we in w.get("exercises", []):
            if any(sci.is_hard(s) for s in we.get("sets", [])):
                out[we["exercise_id"]] = max(out.get(we["exercise_id"], ""), w.get("date", ""))
    return out


def swaps(data: dict, exercise_id: str, *, not_these: set[str] | frozenset[str] = frozenset(), most: int = 5) -> list[dict]:
    """What trains the same muscles with what's there, best first: the same
    main muscle, the same movement, something else than what's taken, one
    they've done before."""
    exs = sci.all_exercises(data)
    ex = exs.get(exercise_id)
    if ex is None:
        return []
    st = data.get("settings", {})
    avoid = set(st.get("avoid_exercises") or [])
    done = last_done(data)
    main = ex["primary"][:1]
    scored = []
    for b in exs.values():
        if b["id"] == exercise_id or b["id"] in not_these or b["id"] in avoid or b.get("archived") or b.get("class"):
            continue
        if not sci.is_available(b, st):
            continue
        if sci.is_cardio(ex) or sci.is_cardio(b):
            if not (sci.is_cardio(ex) and sci.is_cardio(b)):
                continue
        elif not set(ex["primary"]) & set(b["primary"]):
            continue
        score = (
            (0 if b["primary"][:1] == main else 6)
            + (0 if b["pattern"] == ex["pattern"] else 3)
            + (0 if bool(b["compound"]) == bool(ex["compound"]) else 2)
            + (0 if not ex["secondary"] or set(ex["secondary"]) & set(b["secondary"]) else 2)
            + (0 if b["log"] == ex["log"] else 1)
            # The bench is taken: another lift on the bench doesn't help. For a
            # treadmill it's another machine, not a kayak.
            + (_same_kit(ex, b, st) if not sci.is_cardio(ex) else 0 if b["equipment"] == ex["equipment"] else 4)
            + (0 if b["id"] in done else 2)
        )
        scored.append((score, _back(done.get(b["id"], "")), b["name"], b))
    scored.sort(key=lambda t: t[:3])
    return [t[3] for t in scored[:most]]


def _same_kit(ex: dict, b: dict, st: dict) -> int:
    return 1 if sci.load_equipment(b, st) == sci.load_equipment(ex, st) else 0


def _back(day: str) -> int:
    """Later days first."""
    return -int(day.replace("-", "")) if day else 0


# ------------------------------------------------------- the place and the time


def estimate(data: dict, rxs: list[dict]) -> int:
    return sci.estimate_minutes(rxs, data)


def fit(data: dict, rxs: list[dict], minutes: int | None = None) -> tuple[list[dict], list[dict]]:
    """``(the exercises as they'll be, what changed)`` for the equipment that's
    there and, when it is given, the time. The plan itself isn't touched.

    First each exercise that can't be done here is swapped. Then, when it's
    still too long: small lifts go, the last one first; then single sets, never
    below two; then the last exercises. The first two always stay."""
    exs = sci.all_exercises(data)
    st = data.get("settings", {})
    out: list[dict] = []
    changes: list[dict] = []
    taken = {rx["exercise_id"] for rx in rxs}
    for rx in rxs:
        ex = exs.get(rx["exercise_id"])
        if ex is None or sci.is_available(ex, st):
            out.append(dict(rx))
            continue
        other = next(iter(swaps(data, ex["id"], not_these=taken, most=1)), None)
        if other is None:
            changes.append({"what": "out", "exercise_id": ex["id"], "sets": rx.get("sets", 3)})
            continue
        taken.add(other["id"])
        out.append(swapped(rx, other))
        changes.append({"what": "swap", "exercise_id": ex["id"], "to": other["id"], "sets": rx.get("sets", 3)})
    if not minutes:
        return out, changes

    def long() -> bool:
        return estimate(data, out) > minutes * 1.1

    def small(rx: dict) -> bool:
        ex = exs.get(rx["exercise_id"])
        return ex is not None and not ex["compound"] and not sci.is_cardio(ex)

    def leave_out(i: int) -> None:
        rx = out.pop(i)
        # What was swapped in only a moment ago simply isn't there.
        was = next((c for c in changes if c["what"] == "swap" and c["to"] == rx["exercise_id"]), None)
        if was:
            changes.remove(was)
        changes.append({"what": "out", "exercise_id": was["exercise_id"] if was else rx["exercise_id"], "sets": rx.get("sets", 3)})

    while long() and len(out) > FEWEST_EXERCISES:
        i = next((i for i in range(len(out) - 1, -1, -1) if small(out[i])), None)
        if i is None:
            break
        leave_out(i)
    before = {rx["id"]: rx.get("sets", 3) for rx in out}
    while long():
        more = [i for i, rx in enumerate(out) if rx.get("sets", 3) > FEWEST_SETS]
        if not more:
            break
        i = max(more, key=lambda i: (out[i].get("sets", 3), i))
        out[i]["sets"] = out[i].get("sets", 3) - 1
    while long() and len(out) > FEWEST_EXERCISES:
        leave_out(len(out) - 1)
    for rx in out:
        if rx.get("sets", 3) != before[rx["id"]]:
            changes.append({"what": "sets", "exercise_id": rx["exercise_id"], "from": before[rx["id"]], "sets": rx["sets"]})
    return out, changes


def swapped(rx: dict, ex: dict) -> dict:
    """The same work with another exercise: the old one's weight means nothing for it."""
    out = {**rx, "exercise_id": ex["id"], "load_kg": None, "load_pct": None}
    if ex["log"] in ("duration", "distance"):
        out["seconds"] = rx.get("seconds") or (sci.CARDIO_SECONDS if sci.is_cardio(ex) else 30)
    else:
        out["seconds"] = None
        out["meters"] = None
    return out


def times(settings: dict) -> list[int]:
    """The choice on Today: as long as planned, shorter, and half."""
    full = int(settings.get("session_minutes") or 60)
    if full >= 55:
        return [full, 40, 25]
    if full >= 35:
        return [full, 5 * int(full * 0.7 / 5 + 0.5), 5 * int(full * 0.45 / 5 + 0.5)]
    return [full]


def minutes_today(data: dict, day: str) -> int | None:
    """How long there is on that day, if less than usual was said."""
    t = data.get("today") or {}
    usual = int((data.get("settings") or {}).get("session_minutes") or 60)
    return t["minutes"] if t.get("date") == day and t.get("minutes", usual) < usual else None


# ------------------------------------------------------------------ another day


def free_day(data: dict, session: dict, today: date) -> str | None:
    """The best day near it with nothing planned: not beside a session for the
    same muscles, near, and rather one of the days they like."""
    exs = sci.all_exercises(data)
    st = data.get("settings", {})
    was = date.fromisoformat(session["date"])
    busy: dict[str, set[str]] = {}

    def muscles(rows: list[dict]) -> set[str]:
        return {m for r in rows for m in (exs.get(r["exercise_id"]) or {}).get("primary", [])}

    for s in data.get("planned", []):
        if s["id"] != session["id"] and s.get("status") in ("planned", "done"):
            busy.setdefault(s["date"], set()).update(muscles(s.get("exercises", [])))
    for w in data.get("workouts", []):
        busy.setdefault(w["date"], set()).update(muscles(w.get("exercises", [])))
    mine = muscles(session.get("exercises", []))
    best: tuple[float, bool, str] | None = None
    for off in (1, -1, 2, -2, 3, -3, 4, 5, 6):
        d = was + timedelta(days=off)
        if d < today or d.isoformat() in busy:
            continue
        beside = sum(len(mine & busy.get((d + timedelta(days=n)).isoformat(), set())) for n in (-1, 1))
        liked = 0 if d.weekday() in (st.get("training_days") or []) else 0.5
        rank = (beside * 2 + abs(off) + liked, off < 0, d.isoformat())
        if best is None or rank < best:
            best = rank
    return best[2] if best else None


# --------------------------------------------------------------------- it hurts

# What works a sore place directly, and what works it as well. By movement, and
# by exercise where the movement alone doesn't say.
_AREAS: dict[str, dict[str, Any]] = {
    "shoulder": {
        "words": ("shoulder", "rotator", "delt", "collarbone"),
        "direct": {"push_v", "raise"}, "also": {"push_h", "fly", "pull_v", "olympic"},
        "direct_ids": {"upright_row", "dip", "bench_dip", "kb_snatch", "turkish_get_up", "skull_crusher", "db_pullover"}, "also_ids": {"db_overhead_ext", "overhead_cable_ext"},
    },
    "knee": {
        "words": ("knee", "patella", "shin", "quad"),
        "direct": {"squat", "lunge", "knee_ext", "plyo"}, "also": {"knee_flex", "olympic"},
        "direct_ids": {"run", "treadmill", "jump_rope", "stair_climber"}, "also_ids": {"deadlift", "trap_bar_deadlift", "cycling", "stationary_bike", "sled_push"},
    },
    "back": {
        "words": ("back", "spine", "disc", "sciatic"),
        "direct": {"hinge", "olympic", "carry"}, "also": {"squat", "shrug"},
        "direct_ids": {"barbell_row", "pendlay_row", "t_bar_row", "good_morning", "russian_twist", "cable_woodchop"}, "also_ids": {"ohp", "push_press", "db_row", "ab_wheel", "lying_leg_raise", "rowing_machine"},
    },
    "elbow": {
        "words": ("elbow", "forearm", "wrist", "hand", "thumb"),
        "direct": {"curl", "extension"}, "also": {"pull_h", "pull_v", "push_h", "push_v"},
        "direct_ids": {"dead_hang", "farmer_carry", "suitcase_carry"}, "also_ids": {"deadlift", "climbing", "tennis"},
    },
    "hip": {
        "words": ("hip", "groin", "glute", "hamstring", "thigh"),
        "direct": {"hinge", "lunge", "hip", "plyo"}, "also": {"squat", "knee_flex"},
        "direct_ids": {"run", "treadmill", "copenhagen_plank", "cossack_squat", "kb_swing"}, "also_ids": {"leg_press", "stair_climber", "hiking"},
    },
    "ankle": {
        "words": ("ankle", "foot", "calf", "calves", "achilles", "heel", "toe"),
        "direct": {"calf", "plyo"}, "also": {"lunge", "squat", "olympic"},
        "direct_ids": {"run", "treadmill", "jump_rope", "stair_climber"}, "also_ids": {"walk", "incline_walk", "hiking"},
    },
    "neck": {
        "words": ("neck",),
        "direct": {"shrug", "olympic"}, "also": {"push_v", "pull_v"},
        "direct_ids": {"back_squat", "pause_squat", "good_morning", "upright_row", "barbell_shrug"}, "also_ids": {"crunch", "bicycle_crunch", "deadlift"},
    },
}


def area_of(words: str) -> str | None:
    """The sore place somebody names: "my left shoulder", "lower back"."""
    said = sci._norm(words)
    # "back of my knee" is the knee, "shoulder blade" the shoulder: back comes last.
    return next((a for a in ("shoulder", "knee", "elbow", "ankle", "hip", "neck", "back") if any(w in said.split() or w + "s" in said.split() or (len(w) > 5 and w in said) for w in _AREAS[a]["words"])), None)


def ease(data: dict, rxs: list[dict], area: str) -> tuple[list[dict], list[dict]]:
    """Take load off a sore place: what works it directly is left out, what
    works it as well gets half the sets."""
    exs = sci.all_exercises(data)
    a = _AREAS[area]
    out: list[dict] = []
    changes: list[dict] = []
    for rx in rxs:
        ex = exs.get(rx["exercise_id"]) or {}
        eid, pattern = rx["exercise_id"], ex.get("pattern")
        if eid in a["direct_ids"] or pattern in a["direct"] and eid not in a["also_ids"]:
            changes.append({"what": "out", "exercise_id": eid, "sets": rx.get("sets", 3)})
            continue
        fewer = max(1, rx.get("sets", 3) // 2)
        if (pattern in a["also"] or eid in a["also_ids"]) and fewer < rx.get("sets", 3):
            changes.append({"what": "sets", "exercise_id": eid, "from": rx.get("sets", 3), "sets": fewer})
            rx = {**rx, "sets": fewer}
        out.append(dict(rx))
    return out, changes
