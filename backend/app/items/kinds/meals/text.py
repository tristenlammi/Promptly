"""The file as text (search, Drive AI, chat) and its reminders."""
from __future__ import annotations

from datetime import date, datetime, time, timedelta

from app.items.kinds.meals import science
from app.items.kinds.meals.models import DAY_ENDS_AT, hydrate
from app.items.spec import ItemContext, Reminder, text_now

MAX_CHARS = 20_000


def _f(n: float | None) -> str:
    return "–" if n is None else f"{round(float(n)):,}"


def to_text(data: dict) -> str:
    today = (text_now() - timedelta(hours=DAY_ENDS_AT)).date().isoformat()
    data = _recent_full(data, keep=70)
    prof = data.get("profile") or {}
    t = data.get("targets") or {}
    s = data.get("settings") or {}
    all_slots = s.get("meal_slots") or []
    slots = {x["id"]: x["name"] for x in all_slots if not x.get("hidden")}
    slots.update({x["id"]: f"{x['name']} (removed meal)" for x in all_slots if x.get("hidden")})
    lines: list[str] = []
    goal = prof.get("goal") or "maintain"
    rate = f" at {prof.get('rate_pct')}% body weight/week" if goal != "maintain" and prof.get("rate_pct") else ""
    bits = [f"Goal: {goal}{rate}"]
    if prof.get("weight_kg"):
        bits.append(f"weight {prof['weight_kg']} kg")
    if prof.get("goal_weight_kg"):
        bits.append(f"goal weight {prof['goal_weight_kg']} kg")
    if prof.get("activity"):
        bits.append(f"activity {prof['activity'].replace('_', ' ')}")
    if prof.get("diet_style") and prof["diet_style"] != "balanced":
        bits.append(f"diet {prof['diet_style'].replace('_', ' ')}")
    if prof.get("diet_tags"):
        bits.append(", ".join(prof["diet_tags"]))
    if prof.get("allergies"):
        bits.append(f"allergies: {prof['allergies']}")
    lines.append("; ".join(bits) + ".")
    lines.append(
        f"Daily targets ({t.get('mode', 'auto')}): {_f(t.get('kcal'))} kcal, protein {_f(t.get('protein'))} g, carbs {_f(t.get('carbs'))} g, "
        f"fat {_f(t.get('fat'))} g, fibre {_f(t.get('fibre'))} g, water {_f(t.get('water_ml'))} ml."
    )
    for wd, over in (t.get("weekday") or {}).items():
        lines.append(f"  {wd.title()}: " + ", ".join(f"{k} {_f(v)}" for k, v in over.items() if v is not None))
    days = data.get("days") or {}
    tday = days.get(today) or {}
    ttot = science.total(tday.get("entries", []))
    ttgt = science.targets_for(t, today)
    lines.append(
        f"Today is {today}: eaten {_f(ttot['kcal'])} of {_f(ttgt['kcal'])} kcal, "
        f"{_f((ttgt['kcal'] or 0) - ttot['kcal'])} kcal and {_f((ttgt['protein'] or 0) - ttot['protein'])} g protein left"
        + (" (day marked complete)." if tday.get("complete") else ".")
    )
    logged = [d for d in sorted(days, reverse=True) if d <= today and (days[d].get("entries") or days[d].get("water_ml"))]
    planned = [d for d in sorted(days) if d > today and days[d].get("entries")]
    if planned:
        lines.append("Planned ahead: " + ", ".join(f"{d} ({_f(science.total(days[d]['entries'])['kcal'])} kcal)" for d in planned[:7]))
    if logged:
        lines.append("")
        lines.append("Diary (newest first):")
    for d in logged[:60]:
        day = days[d]
        tot = science.total(day.get("entries", []))
        tgt = science.targets_for(t, d)
        head = (
            f"{d}: {_f(tot['kcal'])} / {_f(tgt['kcal'])} kcal · P {_f(tot['protein'])} g · C {_f(tot['carbs'])} g · F {_f(tot['fat'])} g · fibre {_f(tot['fibre'])} g"
            + (f" · water {day['water_ml']} ml" if day.get("water_ml") else "")
            + (" · complete" if day.get("complete") else "")
        )
        lines.append(head)
        if len("\n".join(lines)) < MAX_CHARS * 0.75:
            groups = list(slots.items()) + [(sid, "Other") for sid in sorted({e["slot"] for e in day.get("entries", [])} - set(slots))]
            for sid, name in groups:
                es = [e for e in day.get("entries", []) if e["slot"] == sid]
                if es:
                    items = ", ".join(
                        f"{e['name']}{' [' + e['meal_name'] + ']' if e.get('meal_name') else ''} ({e['amount']:g} {e.get('serving_label') or e['unit']}, {'~' if e.get('estimate') else ''}{_f(e['n']['kcal'])} kcal)"
                        for e in es
                    )
                    lines.append(f"  {name}: {items}")
            if day.get("note"):
                lines.append(f"  Note: {day['note'][:200]}")
        if len("\n".join(lines)) > MAX_CHARS * 0.85:
            break
    w = data.get("weighins") or []
    if w:
        lines.append("")
        lines.append("Weigh-ins: " + ", ".join(f"{x['date']} {x['kg']} kg" for x in reversed(w[-12:])))
    meals = data.get("meals") or []
    if meals:
        lines.append("")
        lines.append("Saved meals: " + "; ".join(f"{m['name']} ({_f(sum(i['n']['kcal'] for i in m['items']))} kcal)" for m in meals[:60]))
    foods = data.get("foods") or []
    if foods:
        lines.append("")
        lines.append(
            "My foods: "
            + "; ".join(f"{f['name']}{' (' + f['brand'] + ')' if f.get('brand') else ''} {_f(f['per100']['kcal'])} kcal/100 g" for f in foods[:150])
        )
    return "\n".join(lines)[:MAX_CHARS]


def ai_context(data: dict, ctx: ItemContext) -> str:
    """For the assistant, on every turn: today's entries and what's been
    eaten lately, each with its entry id. "Another scotch finger" and "the
    same lunch as Tuesday" then need no lookup first: log_foods with
    repeat_entry_id. (The full data may be cut to a summary without ids.)"""
    data = _recent_full(data, keep=46)
    days = data.get("days") or {}
    today = ctx.today.isoformat()
    since = (ctx.today - timedelta(days=45)).isoformat()
    slots = {x["id"]: x["name"] for x in (data.get("settings") or {}).get("meal_slots") or []}
    tot = science.total((days.get(today) or {}).get("entries", []))
    tgt = science.targets_for(data.get("targets") or {}, today)
    lines = [
        f"Today ({today}) so far: {_f(tot['kcal'])} kcal and {_f(tot['protein'])} g protein eaten; "
        f"{_f((tgt['kcal'] or 0) - tot['kcal'])} kcal and {_f((tgt['protein'] or 0) - tot['protein'])} g protein left."
    ]

    def words(e: dict) -> str:
        label = (e.get("serving_label") or "").strip()
        if e["unit"] == "serving" and label:
            return label if e["amount"] == 1 else f"{e['amount']:g} × {label}"
        return f"{e['amount']:g} {label or e['unit']}".strip()

    def row(e: dict) -> str:
        return f"{e['name']} ({words(e)}, {'~' if e.get('estimate') else ''}{_f(e['n']['kcal'])} kcal, P {_f(e['n']['protein'])} g)"

    if ctx.now.date() != ctx.today:
        lines.append(f"It is {ctx.now:%H:%M}, after midnight: the diary's day ends at 3, so this is still {ctx.today:%A} {today}. Leave the date out.")
    meals = data.get("meals") or []
    if meals:
        lines.append("Saved meals (id: name, usual time, what's in it). When they name one, log it with log_saved_meal and that id, never food by food:")
        for m in meals[:60]:
            also = f", also called {', '.join(m['nicknames'])}" if m.get("nicknames") else ""
            when = f", {slots.get(m['slot'], m['slot'])}" if m.get("slot") else ""
            lines.append(f"- {m['id']}: {m['name']}{also}{when}, {_f(sum(i['n']['kcal'] for i in m['items']))} kcal: {', '.join(i['name'] for i in m['items'][:8])}")
    todays = (days.get(today) or {}).get("entries", [])
    if todays:
        lines.append("Today's entries (entry id: meal: food; [group id] = logged as one, change it with change_logged):")
        lines += [
            f"- {e['id']}: {slots.get(e['slot'], e['slot'])}: {row(e)}{(' [' + e['group'] + (' ' + e['meal_name'] if e.get('meal_name') else '') + ']') if e.get('group') else ''}"
            for e in todays[:60]
        ]
    seen: dict[tuple, list] = {}
    for d in sorted((d for d in days if since <= d <= today), reverse=True):
        for e in reversed(days[d].get("entries", [])):
            key = (e["name"].lower(), e["amount"], e["unit"], round(e["n"]["kcal"]))
            if key in seen:
                seen[key][2] += 1
            else:
                seen[key] = [e, d, 1]
    if seen:
        lines.append("Eaten in the last few weeks (entry id: food, last eaten, times). To log one again use log_foods with repeat_entry_id:")
        lines += [f"- {e['id']}: {row(e)}, {d}, {n}×" for e, d, n in list(seen.values())[:40]]
    return "\n".join(lines)


def _recent_full(data: dict, keep: int) -> dict:
    """The file with defaults filled in, but only its newest ``keep`` days
    (to_text and reminders never look further back — no need to rebuild
    years of entries on every save)."""
    days = data.get("days") or {}
    recent = {d: days[d] for d in sorted(days)[-keep:]}
    try:
        return hydrate({**data, "days": recent})
    except Exception:  # noqa: BLE001 — text for an odd file beats no text
        return {**data, "days": recent}


def _at(d: date, hh: int, mm: int, ctx: ItemContext) -> datetime:
    """That time on the diary's day: 01:00 comes after its evening."""
    return datetime.combine(d + timedelta(days=1 if hh < DAY_ENDS_AT else 0), time(hh, mm), tzinfo=ctx.tz)


def reminders(data: dict, ctx: ItemContext) -> list[Reminder]:
    lo, hi = ctx.today.isoformat(), (ctx.today + timedelta(days=8)).isoformat()
    days = data.get("days") or {}
    data = _recent_full({**data, "days": {d: v for d, v in days.items() if lo <= d <= hi}}, keep=10)
    s = data.get("settings") or {}
    if not s.get("reminders"):
        return []
    out: list[Reminder] = []
    days = data.get("days") or {}
    for i in range(8):
        d = ctx.today + timedelta(days=i)
        ds = d.isoformat()
        day = days.get(ds) or {}
        logged = {e["slot"] for e in day.get("entries", [])}
        for slot in s.get("meal_slots") or []:
            at = slot.get("remind_at")
            if not at or slot.get("hidden") or slot["id"] in logged:
                continue
            hh, mm = (int(x) for x in at.split(":"))
            due = _at(d, hh, mm, ctx)
            if due <= ctx.now:
                continue
            out.append(
                Reminder(
                    key=f"meal:{ds}:{slot['id']}",
                    due_at=due,
                    title=f"What did you have for {slot['name'].lower()}?",
                    body="Tap to write it down.",
                )
            )
        close = s.get("close_day_at")
        if close and not day.get("complete"):
            hh, mm = (int(x) for x in close.split(":"))
            due = _at(d, hh, mm, ctx)
            if due > ctx.now:
                out.append(
                    Reminder(
                        key=f"close:{ds}",
                        due_at=due,
                        title="Anything to add for today?",
                        body="A minute now, while you still remember it.",
                    )
                )
    return out
