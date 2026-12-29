"""A repeating task and a habit are the same thing until it's missed: a task
waits, a habit starts fresh. These turn one into the other and back.

Nothing is lost on the way. The habit keeps the task as it was
(``Habit.task``: its list, notes, steps), so going back gives the same task.
The days already ticked come along both ways, and the habit itself is only put
away, so turning the task into a habit again brings its whole story back.
"""
from __future__ import annotations

import copy
from datetime import date, datetime, timedelta

from app.items.spec import ActionError

from . import engine as E

NO_HABIT = "A habit can be every day, on certain days, every few days, or some times a week or month. This one repeats in another way, so it stays a task."
NO_TASK = "A task needs its days: every day, on certain days, every few days or once a month. Choose those first, and it can become a task."


def schedule_of(task: dict, today: date) -> tuple[dict, str | None]:
    """(schedule, anchor day) for a task's repeat."""
    rep = task.get("repeat")
    if not rep:
        raise ActionError("Only a repeating task can become a habit.")
    due = E.parse_day(task["due"]) if task.get("due") else today
    n = int(rep.get("interval") or 1)
    days = sorted(rep.get("weekdays") or [due.weekday()])
    freq = rep.get("freq")
    if freq == "daily":
        return ({"kind": "daily"}, None) if n == 1 else ({"kind": "every_n_days", "every": n}, due.isoformat())
    if freq == "weekly" and n == 1:
        return ({"kind": "weekdays", "days": days} if len(days) < 7 else {"kind": "daily"}), None
    if freq == "weekly" and len(days) == 1 and n * 7 <= 365:
        return {"kind": "every_n_days", "every": n * 7}, due.isoformat()
    if freq == "monthly" and n == 1:
        return {"kind": "per_month", "times": 1}, None
    raise ActionError(NO_HABIT)


def _clock_before(clock: str, minutes: int) -> str | None:
    h, m = (int(x) for x in clock.split(":"))
    at = h * 60 + m - minutes
    return f"{at // 60:02d}:{at % 60:02d}" if at >= 0 else None


def _part_of_day(clock: str | None) -> str:
    if not clock:
        return "anytime"
    return "morning" if clock < "12:00" else "afternoon" if clock < "18:00" else "evening"


def _ticks(task_id: str, log: list[dict], h: dict, boundary: int) -> dict[str, str]:
    """{day: when} the task was done. One done late counts for the day it was
    for, when the day it happened isn't one of the habit's."""
    out: dict[str, str] = {}
    for done in log:
        if done.get("task_id") != task_id:
            continue
        on = E.logical_day_of(done["at"], boundary)
        if on is None:
            continue
        due = E.parse_day(done["due"]) if done.get("due") else None
        if due and due < on and not E.is_flexible(h) and not E.is_due(h, on, date.min) and (on - due).days < 7:
            on = due
        out.setdefault(on.isoformat(), done["at"])
    return out


def to_habit(task: dict, tasks: dict, habits: dict, now: datetime, new_id: str) -> dict:
    """The habit this task becomes, put into ``habits`` (in place). The caller
    takes the task out of its list."""
    s = habits.get("settings") or {}
    boundary = int(s.get("day_ends_at") or 0)
    today = E.logical_today(now, boundary)
    schedule, anchor = schedule_of(task, today)
    clock = task.get("time")
    base = clock or (tasks.get("settings") or {}).get("default_time") or "09:00"
    reminders = sorted({c for m in task.get("alerts") or [] if (c := _clock_before(base, m))})
    h = next((x for x in habits.get("habits") or [] if (x.get("task") or {}).get("id") == task["id"] and x.get("archived")), None)
    if h is None:
        h = {"id": new_id, "logs": [], "created_at": now.isoformat()}
        habits.setdefault("habits", []).append(h)
    was = E.config_snapshot(h) if h.get("schedule") else None
    h.update(
        name=task["title"][:80], schedule={"kind": "daily", "days": [], "times": 3, "every": 2, **schedule}, archived=False,
        reminders=reminders[:6], time_of_day=_part_of_day(clock), notes=(task.get("notes") or "")[:2000], task=copy.deepcopy(task),
        end_date=(task.get("repeat") or {}).get("until"),
    )
    if anchor:
        h["anchor_date"] = anchor
    if was:
        E.note_config_change(h, was, today)
    have = {x["day"] for x in h["logs"]}
    ticks = _ticks(task["id"], tasks.get("log") or [], h, boundary)
    h["logs"] = sorted(
        h["logs"] + [{"day": d, "value": 1, "at": at} for d, at in ticks.items() if d not in have and d <= today.isoformat()], key=lambda x: x["day"]
    )
    # It starts with its first tick: days before anyone ticked it aren't misses.
    h["start_date"] = min([x["day"] for x in h["logs"]] + ([h["start_date"]] if h.get("start_date") else []) + [today.isoformat()])
    return h


def _repeat_of(h: dict, today: date) -> dict:
    s = h["schedule"]
    kind = s.get("kind", "daily")
    if kind == "daily":
        return {"freq": "daily", "interval": 1}
    if kind == "weekdays":
        return {"freq": "weekly", "interval": 1, "weekdays": s["days"]}
    if kind == "every_n_days":
        return {"freq": "daily", "interval": s["every"]}
    if kind == "per_month" and int(s.get("times") or 1) == 1:
        return {"freq": "monthly", "interval": 1}
    raise ActionError(NO_TASK)


def to_task(h: dict, tasks: dict, now: datetime, boundary: int, new_id: str) -> dict:
    """The task this habit becomes, put into ``tasks`` (in place). The habit is
    put away, with its days."""
    if h.get("type") == "avoid":
        raise ActionError("Something you're giving up can't be a task.")
    today = E.logical_today(now, boundary)
    old = h.get("task") or {}
    task = copy.deepcopy(old) or {"id": new_id, "list_id": "inbox", "created_at": now.isoformat()}
    if any(t["id"] == task["id"] for t in tasks["tasks"]):
        task["id"] = new_id
    same = False
    try:
        same = bool(old) and E._rules_key({**E.config_snapshot(h), "schedule": {"kind": "daily", "days": [], "times": 3, "every": 2, **schedule_of(old, today)[0]}}) == E._rules_key(E.config_snapshot(h))
    except ActionError:
        pass
    if not same:
        task["repeat"] = _repeat_of(h, today)
    title = h["name"]
    if h.get("type") in ("count", "duration") and not old:
        title += f", {E.fmt(h['target'])} {'minutes' if h['type'] == 'duration' else (h.get('unit') or 'times')}"
    if not old or old["title"][:80] != h["name"]:
        task["title"] = title
    if h.get("reminders") and not task.get("time"):
        task["time"], task["alerts"] = h["reminders"][0], [0]
    logs = E.logs_by_day(h)
    done_today = E.is_met(h, logs.get(today), today, today)
    first = today + timedelta(days=1) if done_today else today
    if E.is_flexible(h):  # once a month: the same day as before, else today
        day = E.parse_day(task["due"]).day if task.get("due") else first.day
        end = E.month_end(first)
        due = min(date(first.year, first.month, min(day, end.day)), end)
        due = due if due >= first and not any(d.month == first.month and d.year == first.year for d in logs) else E.month_end(end + timedelta(days=1)).replace(day=min(day, 28))
    else:
        due = next(d for d in E.days(first, first + timedelta(days=370)) if E.is_due(h, d, date.min))
    task.update(due=due.isoformat(), done=False, done_at=None)
    if not any(x["id"] == task.get("list_id") for x in tasks.get("lists") or []):
        task["list_id"] = "inbox"
    tasks["tasks"].append(task)
    have = {str(E.logical_day_of(x["at"], boundary)) for x in tasks["log"] if x["task_id"] == task["id"]} | {x.get("due") for x in tasks["log"] if x["task_id"] == task["id"]}
    for d, log in sorted(logs.items()):
        if d.isoformat() in have or log.get("skipped") or not E.is_met(E.config_on(h, d), log, d, today):
            continue
        at = log.get("at") or datetime.combine(d, datetime.min.time().replace(hour=12), tzinfo=now.tzinfo).isoformat()
        if E.logical_day_of(at, boundary) != d:  # ticked later than the day it was for
            at = datetime.combine(d, datetime.min.time().replace(hour=12), tzinfo=now.tzinfo).isoformat()
        tasks["log"].append({"id": f"h{task['id'][:40]}{d:%Y%m%d}", "task_id": task["id"], "title": task["title"], "list_id": task["list_id"], "at": at, "due": d.isoformat()})
    tasks["log"].sort(key=lambda x: x["at"])
    del tasks["log"][: max(0, len(tasks["log"]) - 5000)]
    h["archived"], h["task"] = True, copy.deepcopy(task)
    return task
