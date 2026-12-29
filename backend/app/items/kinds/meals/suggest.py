"""What to pencil into today: the usual lunch at lunch, tonight's dinner from
Recipes, a shake after training. Never counted until it's tapped.

Rules, no model, and quiet unless it's sure: something is "usual" when it was
had on at least three of the last days, on at least half of the days that meal
was logged, and lately. A thing waved away three times isn't brought up again
until it has been eaten since.
"""
from __future__ import annotations

from collections import Counter
from datetime import date, datetime, timedelta
from typing import Any

from . import actions as A
from . import recipes, science
from .models import DAY_ENDS_AT

LOOK_BACK = 28  # days
AT_LEAST = 3
SHARE = 0.5
STALE = 12  # days since it was last had
TIRED = 3  # waved away this often in the last two weeks
# When a meal is over for the day, for a meal nobody has a usual time for.
USUALLY = {"breakfast": 8 * 60, "lunch": 12 * 60 + 30, "snacks": 15 * 60 + 30, "dinner": 18 * 60 + 30}
STAYS = 150  # minutes after its usual time that it's still offered
_SHAKES = {"shake", "smoothie", "protein"}


def _minutes(hm: str | None) -> int | None:
    """Minutes into the diary's day: 01:00 comes after 23:00."""
    if not hm or len(hm) < 5:
        return None
    m = int(hm[:2]) * 60 + int(hm[3:5])
    return m + 1440 if m < DAY_ENDS_AT * 60 else m


def _clock(m: int) -> str:
    return f"{m // 60 % 24:02d}:{m % 60:02d}"


def lines(entries: list[dict]) -> list[list[dict]]:
    """A day's entries as its lines: what was logged as one stays one."""
    out: dict[str, list[dict]] = {}
    for e in entries:
        out.setdefault(e.get("group") or e["id"], []).append(e)
    return list(out.values())


def _what(es: list[dict]) -> str:
    """The same food twice is the same thing, whatever its size was."""
    if es[0].get("meal_id"):
        return f"m:{es[0]['meal_id']}"
    return "f:" + "|".join(sorted({(e.get("food_ref") or A.match.plain(e["name"])) for e in es}))


def _meals_eaten(data: dict, today: date) -> list[tuple[date, str, str, list[dict]]]:
    """(day, meal of the day, what, entries): everything had at one meal, as one thing."""
    out = []
    for i in range(1, LOOK_BACK + 1):
        d = today - timedelta(days=i)
        per: dict[str, list[dict]] = {}
        for e in (data["days"].get(d.isoformat()) or {}).get("entries", []):
            per.setdefault(e["slot"], []).append(e)
        for slot, es in per.items():
            groups = lines(es)
            # A saved meal with a coffee beside it is still that meal.
            named = [g for g in groups if g[0].get("meal_id")]
            pick = named[0] if len(named) == 1 else es
            out.append((d, slot, _what(pick), pick))
    return out


def _usual(rows: list[tuple[date, str, str, list[dict]]], today: date) -> list[dict] | None:
    """The entries to have again, or None when there's no clear habit."""
    if len({d for d, *_ in rows}) < AT_LEAST:
        return None
    counts = Counter(what for _, _, what, _ in rows)
    what, n = counts.most_common(1)[0]
    last = max(d for d, _, w, _ in rows if w == what)
    if n < AT_LEAST or n / len(rows) < SHARE or (today - last).days > STALE:
        return None
    return next(es for d, _, w, es in rows if w == what and d == last)


def habit(data: dict, slot: str, today: date) -> list[dict] | None:
    """What they usually have at this meal: on days like this one (weekday or
    weekend) when that says something, else on any day."""
    rows = [r for r in _meals_eaten(data, today) if r[1] == slot]
    alike = [r for r in rows if (r[0].weekday() > 4) == (today.weekday() > 4)]
    got = _usual(alike, today)
    if got is None and len({r[2] for r in alike}) <= 2:
        got = _usual(rows, today)
    return got


def _usual_time(data: dict, slot: str, today: date) -> int:
    ms = sorted(m for d, s, _, es in _meals_eaten(data, today) if s == slot and (m := _minutes(es[0].get("time"))) is not None)
    return ms[len(ms) // 2] if len(ms) >= AT_LEAST else USUALLY.get(slot, 12 * 60)


def _tired(data: dict, key: str, today: date, what: str) -> bool:
    """Waved away so often that asking again is nagging. Eating it again starts afresh."""
    n = 0
    for i in range(0, 14):
        day = data["days"].get((today - timedelta(days=i)).isoformat()) or {}
        if any(_what(g) == what for g in lines(day.get("entries", []))):
            break
        n += key in (day.get("waved") or [])
        if i == 0 and key in (day.get("waved") or []):
            return True
    return n >= TIRED


def _items(es: list[dict]) -> list[dict]:
    return [{k: e[k] for k in A.KEEP if e.get(k) is not None} for e in es]


def _offer(key: str, name: str, slot: str, why: str, items: list[dict], at: int, source: str, **more: Any) -> dict:
    n = science.total([{"n": i["n"]} for i in items])
    return {
        "key": key, "name": name, "slot": slot, "why": why, "source": source, "time": _clock(at), "at": at,
        "n": {k: n[k] for k in ("kcal", "protein", "carbs", "fat", "fibre")}, "guess": any(i.get("estimate") for i in items),
        "items": items, **more,
    }


def for_meals(data: dict, now: datetime, today: date, *, later: bool = True) -> list[dict]:
    """From habits. ``later``: also what comes later today, not only now."""
    day = data["days"].get(today.isoformat()) or {}
    had = {e["slot"] for e in day.get("entries", [])}
    clock = _minutes(f"{now:%H:%M}") or 0
    out = []
    for s in A._slots(data):
        if s["id"] in had:
            continue
        at = _usual_time(data, s["id"], today)
        if clock > at + STAYS or (not later and clock < at - 120):
            continue
        es = habit(data, s["id"], today)
        if es is None:
            continue
        mid = es[0].get("meal_id")
        meal = next((m for m in data["meals"] if m["id"] == mid), None) if mid else None
        if mid and meal is None:
            continue  # they deleted it
        what = _what(es)
        key = f"habit:{s['id']}:{what}"[:120]
        if _tired(data, key, today, what):
            continue
        out.append(_offer(
            key, meal["name"] if meal else A.logged_name(es), s["id"], f"Your usual {'snack' if s['id'] == 'snacks' else s['name'].lower()}", meal["items"] if meal else _items(es), at, "habit",
            **({"meal": meal["id"]} if meal else {}),
        ))
    return out


def for_recipes(data: dict, plan: dict | None, file_id: Any, today: date) -> list[dict]:
    """Planned for today in Recipes, once somebody knows what's in a serving."""
    if not plan:
        return []
    known = {r["id"]: r for r in plan.get("recipes", []) if r.get("id")}
    day = data["days"].get(today.isoformat()) or {}
    entries = {e["id"]: e for e in plan.get("plan", []) if e.get("id")}
    out = []
    for e in plan.get("plan", []):
        if e.get("date") != today.isoformat():
            continue
        rid = e.get("recipe_id") or (entries.get(e.get("leftovers_of") or "") or {}).get("recipe_id")
        r = known.get(rid or "")
        n = recipes.per_serving(r.get("nutrition")) if r else None
        if r is None or n is None:
            continue
        slot = {"snack": "snacks"}.get(e.get("slot") or "dinner", e.get("slot") or "dinner")
        if all(s["id"] != slot for s in A._slots(data)):
            continue
        ref = recipes.ref_of(file_id, r["id"])
        key = f"recipe:{e['id']}"[:120]
        if key in (day.get("waved") or []) or any(x.get("food_ref") == ref for x in day.get("entries", [])):
            continue
        food = recipes.as_food(file_id, r, file_title="", own=True, can_edit=True)
        at = _usual_time(data, slot, today)
        why = f"{'Leftovers, planned' if e.get('leftovers_of') else 'Planned'} for {'tonight' if slot == 'dinner' else 'today'} in Recipes"
        out.append(_offer(key, food["name"], slot, why, [recipes.portion(food, 1)], at, "recipe", food=ref))
    return out


def _after_training(data: dict, done: dict, today: date) -> list[tuple[str, list[dict]]]:
    """What they have on days they train and hardly on others, most often first."""
    trained = {today - timedelta(days=i) for i in range(1, LOOK_BACK + 1) if (today - timedelta(days=i)).isoformat() in done}
    logged = {today - timedelta(days=i) for i in range(1, LOOK_BACK + 1) if (data["days"].get((today - timedelta(days=i)).isoformat()) or {}).get("entries")}
    after: Counter = Counter()
    other: Counter = Counter()
    last: dict[str, tuple[date, list[dict]]] = {}
    for d in logged:
        for g in lines(data["days"][d.isoformat()]["entries"]):
            what = _what(g)
            (after if d in trained else other)[what] += 1
            if d in trained and (what not in last or d > last[what][0]):
                last[what] = (d, g)
    days_trained, days_other = len(trained & logged), len(logged - trained)
    out = []
    for what, n in after.most_common():
        shake = bool(_SHAKES & set(A.match.words(last[what][1][0].get("meal_name") or last[what][1][0]["name"])))
        need = 2 if shake else AT_LEAST
        rare = days_other == 0 or other[what] / days_other <= 0.34
        if n >= need and n / max(1, days_trained) >= SHARE and rare and (today - last[what][0]).days <= STALE + 2:
            out.append((what, last[what][1]))
    return out


def for_workout(data: dict, workout: dict | None, now: datetime, today: date) -> dict | None:
    """What they have after training, when they do: had on most training days,
    and not just on any day; or a saved shake, when they've trained and
    have had it after training before."""
    if not workout:
        return None
    done = {w["date"]: w for w in workout.get("workouts", []) if w.get("date")}
    planned = [p for p in workout.get("planned", []) if p.get("date") == today.isoformat() and p.get("status") == "planned"]
    finished = done.get(today.isoformat())
    if not finished and not planned:
        return None
    found = _after_training(data, done, today)
    if not found:
        return None
    best, es = found[0]
    day = data["days"].get(today.isoformat()) or {}
    key = f"workout:{best}"[:120]
    if any(_what(g) == best for g in lines(day.get("entries", []))) or _tired(data, key, today, best):
        return None
    mid = es[0].get("meal_id")
    meal = next((m for m in data["meals"] if m["id"] == mid), None) if mid else None
    if mid and meal is None:
        return None
    if finished:
        at = _ended(finished, now) or _minutes(f"{now:%H:%M}") or 0
        began = _ended({"started_at": finished.get("started_at")}, now)
        why = f"After your workout at {_clock(began)}" if began is not None else "After your workout"
        if (_minutes(f"{now:%H:%M}") or 0) > at + 240:
            return None
    else:
        at = (_minutes(planned[0].get("time")) or 17 * 60) + 60
        why = f"After your workout at {planned[0]['time']}" if planned[0].get("time") else "After your workout"
        if (_minutes(f"{now:%H:%M}") or 0) > at + STAYS:
            return None
    slot = es[0]["slot"] if any(s["id"] == es[0]["slot"] for s in A._slots(data)) else A._slots(data)[-1]["id"]
    return _offer(key, meal["name"] if meal else A.logged_name(es), slot, why, meal["items"] if meal else _items(es), at, "workout", **({"meal": meal["id"]} if meal else {}))


def _ended(w: dict, now: datetime) -> int | None:
    for key in ("ended_at", "started_at"):
        try:
            at = datetime.fromisoformat(str(w.get(key) or "").replace("Z", "+00:00"))
        except ValueError:
            continue
        at = at.astimezone(now.tzinfo) if at.tzinfo else at.replace(tzinfo=now.tzinfo)
        return _minutes(f"{at:%H:%M}")
    return None


def build(data: dict, now: datetime, today: date, plan: tuple | None = None, workout: tuple | None = None) -> list[dict]:
    """Today's pencilled-in things in the order of the day, at most one per meal.
    ``plan`` / ``workout``: ``(file id, title, data)`` of those apps, if any."""
    if not (data.get("settings") or {}).get("suggestions", True):
        return []
    clock = _minutes(f"{now:%H:%M}") or 0
    planned = [r for r in for_recipes(data, plan[2] if plan else None, plan[0] if plan else None, today) if clock <= r["at"] + 210]
    shake = for_workout(data, workout[2] if workout else None, now, today)
    taken = {r["slot"] for r in planned}
    # What belongs to training isn't offered as a usual snack on a day without.
    trained = {w["date"]: w for w in (workout[2] if workout else {}).get("workouts", []) if w.get("date")}
    same = {what for what, _ in _after_training(data, trained, today)} | ({_key_of(shake)} if shake else set())
    usual = [h for h in for_meals(data, now, today) if h["slot"] not in taken and _key_of(h) not in same]
    out = sorted([*planned, *([shake] if shake else []), *usual], key=lambda s: s["at"])
    return out[:5]


def _key_of(s: dict) -> str:
    return s["key"].split(":", 2 if s["source"] == "habit" else 1)[-1]


def now_one(offers: list[dict], now: datetime) -> dict | None:
    """The one for right now (the widget, the first tap on Today)."""
    clock = _minutes(f"{now:%H:%M}") or 0
    near = [s for s in offers if s["at"] - 150 <= clock]
    return min(near, key=lambda s: abs(s["at"] - clock), default=None)


async def of(ctx: Any, data: dict) -> list[dict]:
    """Today's suggestions for an action or the page (``data`` hydrated)."""

    async def other(kind: str) -> tuple | None:
        if ctx.read_item is None:
            return None
        try:
            return await ctx.read_item(kind)
        except Exception:  # noqa: BLE001 — the other app being odd costs only its suggestion
            return None

    return build(data, ctx.now, ctx.today, await other("mealplan"), await other("workout"))
