"""The person's habits from any chat, in one call: "did my vitamins and two
glasses of water", "I'm sick until Friday", "why does reading keep slipping?".

A habit is named by its words; the app's own actions do the work
(``items/kinds/habits``), so nothing about habits is decided here. What they
say they did is ticked straight away and can be taken back; Promptly's own
idea for a habit (``do=offer``) is a card with a button, never a lecture.

Category ``items``. Reads are free; changes go through ``guard_write``.
"""
from __future__ import annotations

import json
from typing import Any

from app.chat.tools.base import HoldForApproval, Tool, ToolContext, ToolError, ToolResult, guard_write

_SKIP = {"the", "a", "an", "my", "habit", "some", "of", "to", "and", "today"}
# What a change may set: the rest (areas, whys) has its place in the app.
CHANGES = ("name", "target", "day_targets", "schedule", "time_of_day", "reminders", "follows", "in_tasks")


async def _file(ctx: ToolContext) -> tuple[Any, dict[str, Any]]:
    from app.items import service

    found = await service.primary_file(ctx.db, ctx.user, "habits")
    if found is None or not found[1].data.get("habits"):
        raise ToolError("They have no habits yet. Offer to add this one (use_item, app habits, create_habit).")
    row, doc = found
    await service.upgrade(ctx.db, doc)
    return row, doc.data


def match(data: dict[str, Any], words: str) -> dict[str, Any]:
    """The one habit the words mean ("vitamins" is "Take vitamins")."""
    from app.chat.tools.calendar import _tokens
    from app.items.kinds.habits import engine as E

    said = " ".join(str(words).split())
    rows = E.active(data)
    low = said.lower()
    want = _tokens(said) - _SKIP or _tokens(said)

    def stems(text: str) -> set[str]:
        return {w[:4] for w in _tokens(text) if len(w) > 3}

    for fits in (
        lambda h: h["id"] == said or h["name"].lower() == low,
        lambda h: bool(want) and want <= _tokens(h["name"]),
        lambda h: bool(want) and want <= _tokens(f"{h['name']} {h.get('unit', '')}"),
        lambda h: bool(_tokens(h["name"]) - _SKIP) and _tokens(h["name"]) - _SKIP <= want,
        # "went running" for "Run", "meditated" for "Meditate"
        lambda h: bool(stems(said) & stems(h["name"])),
        lambda h: any(len(w) == 3 and w not in _SKIP and any(x.startswith(w) for x in want) for w in _tokens(h["name"])),
    ):
        hits = [h for h in rows if fits(h)]
        if len(hits) == 1:
            return hits[0]
        if hits:
            raise ToolError(f"“{said}” could be {' or '.join(h['name'] for h in hits[:6])}. Ask which one.")
    raise ToolError(f"No habit called “{said}”. They have: {', '.join(h['name'] for h in rows[:40])}. Offer to add it if it's new.")


def _say_day(day: Any, today: Any) -> str:
    n = (today - day).days
    return "" if n == 0 else " yesterday" if n == 1 else f" on {day:%A}" if 0 < n < 7 else f" on {day:%d %B}".replace(" 0", " ")


class MyHabitsTool(Tool):
    name = "my_habits"
    category = "items"
    max_per_turn = 4
    timeout_seconds = 20.0
    max_content_chars = 8_000
    brings = ("use_item",)
    words = (
        "habit*|habito*|habitude*|gewohnheit*",
        "sick|ill|rest day|resting|a break + until|today|week|{day}",
        "keep* slipping|keep* missing|keep* forgetting|not sticking",
    )
    description = (
        "The user's habits. do=done when they say they did one ('did my vitamins and two glasses of water'): straight "
        "away, all of them in one call; do=undo unticks. rest: pause until a day (sick, away). how: how it's going, "
        "what's left, and why one slips. change: another goal, days or time they asked for. offer: your own small idea "
        "for one that slips, shown as a button they can press."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "do": {"type": "string", "enum": ["done", "undo", "rest", "back", "how", "change", "offer"]},
            "habits": {
                "type": "array",
                "maxItems": 30,
                "items": {
                    "type": "object",
                    "properties": {
                        "habit": {"type": "string", "description": "Its words: 'vitamins', 'water'."},
                        "amount": {"type": "number", "description": "done: how many more (2 glasses) or how many minutes. Leave out if they didn't say."},
                        "total": {"type": "number", "description": "done: the whole day's count, when they say what it is now."},
                    },
                    "required": ["habit"],
                },
                "description": "Which ones. Empty for rest, back or how: all of them.",
            },
            "day": {"type": "string", "description": "'yesterday', 'monday'. Leave out for today."},
            "until": {"type": "string", "description": "rest: the last day of it, 'thursday' (back on Friday = until thursday)."},
            "why": {"type": "string", "description": "rest: a word ('sick')."},
            "change": {
                "type": "object",
                "description": "change, offer: exactly what `how` gave, or: target, day_targets {'5': 10, '6': 10} (Sat, Sun), "
                "time_of_day (morning, afternoon, evening), reminders ['08:00'], schedule {kind: daily | weekdays | per_week, days, times}, name.",
            },
            "say": {"type": "string", "description": "offer: the idea as a short question."},
            "button": {"type": "string", "description": "offer: two to five words ('Make it 10 at weekends')."},
        },
        "required": ["do"],
    }

    async def own_words(self, db: Any, user: Any) -> list[str]:
        """What their habits are called ("went for my run")."""
        from app.chat.tools.select import telling
        from app.items import service
        from app.items.kinds.habits import engine as E

        found = await service.primary_file(db, user, "habits")
        return telling([x for h in E.active(found[1].data) for x in (h["name"], h.get("unit"))]) if found else []

    async def settle(self, ctx: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
        """Which habits (ids) and which days, before anyone is asked."""
        from app.items.kinds.habits.actions import today_for

        out = dict(args)
        do = args.get("do")
        row, data = await _file(ctx)
        rows = [dict(x) if isinstance(x, dict) else {"habit": str(x)} for x in args.get("habits") or []]
        for r in rows:
            h = match(data, r.get("habit") or "")
            r["habit"], r["called"] = h["id"], h["name"]
        if do in ("done", "undo", "change", "offer") and not rows:
            raise ToolError("Say which habit, by its words.")
        if do in ("change", "offer") and len(rows) != 1:
            raise ToolError("One habit at a time.")
        out["habits"] = rows
        today = today_for(self._ctx(ctx, row), data)
        for key in ("day", "until"):
            raw = str(args.get(key) or "").strip()
            if raw:
                out[key] = self._date(ctx, raw, today, past=key == "day" and do in ("done", "undo")).isoformat()
            else:
                out.pop(key, None)
        if do in ("change", "offer"):
            change = {k: v for k, v in (args.get("change") or {}).items() if k in CHANGES}
            if not change:
                raise ToolError("What should change? Give target, day_targets, schedule, time_of_day, reminders or name.")
            out["change"] = change
            self._try(ctx, row, data, rows[0]["habit"], change)
        return out

    @staticmethod
    def _ctx(ctx: ToolContext, row: Any) -> Any:
        from app.items import service
        from app.items.registry import get_spec

        return service.make_context(ctx.db, ctx.user, row.id, get_spec("habits"))

    @staticmethod
    def _date(ctx: ToolContext, raw: str, today: Any, *, past: bool) -> Any:
        """ "Monday" they did it is the last one; "until Friday" the next."""
        from datetime import date, timedelta

        low = raw.lower()
        if low in ("today", "tonight"):
            return today
        if low in ("yesterday", "last night"):
            return today - timedelta(days=1)
        try:
            return date.fromisoformat(raw[:10])
        except ValueError:
            pass
        from app.chat.tools.calendar import _when_of

        got = _when_of(ctx, raw).day
        if got is None:
            raise ToolError(f"“{raw}” isn't a day I know.")
        return got - timedelta(days=7) if past and got > today and (got - today).days < 7 else got

    def _try(self, ctx: ToolContext, row: Any, data: dict, habit: str, change: dict) -> None:
        """Says now if the change can't be made, before it's offered."""
        import copy

        from pydantic import ValidationError

        from app.items.kinds.habits.actions import EditHabit, edit_habit
        from app.items.spec import ActionError

        try:
            edit_habit(self._ctx(ctx, row), copy.deepcopy(data), EditHabit.model_validate({"habit": habit, **change}))
        except (ValidationError, ActionError) as e:
            raise ToolError(f"That change doesn't fit: {' '.join(str(e).split())[:300]}") from e

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        do = args.get("do")
        if do == "how" and not args.get("habits"):
            return await self._how(ctx, None)
        args = await self.settle(ctx, args)
        rows = args["habits"]
        if do == "how":
            return await self._how(ctx, rows[0]["habit"])
        if do == "offer" and not (ctx.turn or {}).get("user_approved"):
            raise HoldForApproval("changing a habit", "Ask them first: this is only an idea.")
        guard_write(ctx, "changing their habits")
        row, data = await _file(ctx)
        day = {"day": args["day"]} if args.get("day") else {}
        if do == "done":
            return await self._done(ctx, row, data, rows, day)
        if do == "undo":
            return await self._act(ctx, row, "unlog_habit", {"habits": [r["habit"] for r in rows], **day})
        if do == "rest":
            more = {"until": args["until"]} if args.get("until") else {}
            return await self._act(ctx, row, "skip_habit", {"habits": [r["habit"] for r in rows], "reason": str(args.get("why") or "")[:200], **day, **more})
        if do == "back":
            return await self._act(ctx, row, "end_rest", {"habits": [r["habit"] for r in rows]})
        return await self._act(ctx, row, "edit_habit", {"habit": rows[0]["habit"], **args["change"]})

    @staticmethod
    async def _act(ctx: ToolContext, row: Any, action: str, args: dict[str, Any]) -> ToolResult:
        from app.chat.tools.items import UseItemTool

        return await UseItemTool().run(ctx, {"file_id": str(row.id), "action": action, "args": args})

    async def _done(self, ctx: ToolContext, row: Any, data: dict, rows: list[dict], day: dict) -> ToolResult:
        from app.items.kinds.habits import engine as E
        from app.items.kinds.habits.actions import fmt_value, today_for

        by_id = {h["id"]: h for h in data["habits"]}
        today = today_for(self._ctx(ctx, row), data)
        on = E.parse_day(day["day"]) if day else today
        before = {r["habit"]: next((x for x in by_id[r["habit"]]["logs"] if x["day"] == on.isoformat()), None) for r in rows}
        entries = []
        for r in rows:
            entry: dict[str, Any] = {"habit": r["habit"], **day}
            if by_id[r["habit"]].get("type") in ("count", "duration"):
                if r.get("total") is not None:
                    entry["value"] = r["total"]
                elif r.get("amount") is not None:
                    entry.update(value=r["amount"], add=True)
            entries.append(entry)
        out = await self._act(ctx, row, "log_habits", {"entries": entries})
        # The row was saved by the call above; read it again for what it says now.
        _row, now = await _file(ctx)
        said = []
        for r in dict.fromkeys(x["habit"] for x in rows):
            h = next(x for x in now["habits"] if x["id"] == r)
            rules, log = E.config_on(h, on), E.logs_by_day(h).get(on)
            v = float((log or {}).get("value") or 0)
            said.append(h["name"] if h.get("type", "yes_no") in ("yes_no", "avoid") else f"{h['name']} {fmt_value(rules, v, on)}")
        summary = f"Ticked {_and(said)}{_say_day(on, today)}"
        return ToolResult(
            content=f"{summary}. It's saved; they can undo it.\n" + _around(now, today),
            meta={
                **(out.meta or {}), "summary": summary,
                # What Talk's "undo" puts back.
                "take_back": {"habits": str(row.id), "days": [{"habit": k, "day": on.isoformat(), "log": v} for k, v in before.items()]},
                "items": said,
            },
        )

    async def _how(self, ctx: ToolContext, habit: str | None) -> ToolResult:
        from app.items.kinds.habits import engine as E
        from app.items.kinds.habits.actions import today_for
        from app.items.kinds.habits.brief import ai_context
        from app.items.kinds.habits.ideas import idea_for, one_idea

        row, data = await _file(ctx)
        sctx = self._ctx(ctx, row)
        today = today_for(sctx, data)
        lines = [ai_context(data, sctx)]
        if habit:
            h = next(x for x in data["habits"] if x["id"] == habit)
            idea = idea_for(h, today)
            days = ", ".join(f"{r['weekday']} {r['done']} of {r['total']}" for r in E.weekday_breakdown(h, today) if r["total"])
            lines = [f"{h['name']}: {E.say_hits(h, today)}.", f"By weekday: {days or 'too new to say'}."]
        else:
            idea = one_idea(data, today)
        if idea:
            lines.append(
                "One small change that would help. Say what you see in one sentence, and call my_habits do=offer with exactly this: "
                + json.dumps({"habits": [{"habit": idea["habit"]}], "say": idea["say"], "button": idea["button"], "change": {k: v for k, v in idea["change"].items() if k != "habit"}}, ensure_ascii=False)
            )
        return ToolResult(content="\n".join(lines), meta={"url": f"/files/item/{row.id}", "summary": "Looked at your habits", "only_read": True})


def _and(words: list[str]) -> str:
    return words[0] if len(words) == 1 else f"{', '.join(words[:-1])} and {words[-1]}"


def _around(data: dict, today: Any) -> str:
    from app.items.kinds.habits.actions import still_to_do

    left = still_to_do(data, today, int((data.get("settings") or {}).get("week_start") or 0))
    return f"Still to do today: {', '.join(x['name'] for x in left[:12])}." if left else "Everything for today is done."


def question(args: dict[str, Any]) -> str:
    """What a held call asks. ``args`` are settled."""
    rows = [str(r.get("called") or r.get("habit")) for r in args.get("habits") or []]
    which = _and(rows) if rows else "all your habits"
    do = args.get("do")
    if do == "offer":
        return str(args.get("say") or "").strip()[:240] or f"Change {which}?"
    if do == "change":
        return f"Change {which}: {_changes(args.get('change') or {})}?"
    if do == "rest":
        return f"Rest {which}{' until ' + args['until'] if args.get('until') else ''}?"
    if do == "back":
        return f"Put {which} back on?"
    return f"{'Untick' if do == 'undo' else 'Tick'} {which}?"


def _changes(change: dict[str, Any]) -> str:
    parts = []
    if change.get("name"):
        parts.append(f"call it {str(change['name'])[:80]}")
    if change.get("target"):
        parts.append(f"{change['target']:g} a day" if isinstance(change["target"], (int, float)) else "another goal")
    if change.get("day_targets") is not None:
        parts.append("another goal on some days")
    if change.get("schedule"):
        parts.append("other days")
    if change.get("time_of_day"):
        parts.append(f"in the {change['time_of_day']}")
    if change.get("reminders") is not None:
        parts.append(f"reminder at {', '.join(change['reminders'])}" if change["reminders"] else "no reminder")
    return ", ".join(parts) or "what you said"


async def take_back(db: Any, user: Any, info: dict[str, Any]) -> bool:
    """Put the days back as they were before a tick (not committed)."""
    import copy
    import uuid

    from app.items import service
    from app.items.registry import get_spec

    row, doc, _access = await service.load(db, user, uuid.UUID(str(info["habits"])), need="edit", lock=True)
    data, spec = copy.deepcopy(doc.data), get_spec("habits")
    ctx = service.make_context(db, user, row.id, spec)
    for d in info.get("days") or []:
        await service.run_action(ctx, spec, data, "put_back", {"habit": d["habit"], "day": d["day"], "log": d.get("log")})
    await service.save_data(db, user, row, doc, data, base_revision=None)
    return bool(info.get("days"))


__all__ = ["MyHabitsTool", "match", "question", "take_back"]
