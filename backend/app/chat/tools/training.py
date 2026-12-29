"""The person's training from any chat, in one call: "I've got half an hour",
"my shoulder hurts", "I can't do Saturday", "went for a run, 5 k in 28".

What they did is written down straight away and can be undone. A change to
what's planned is always shown first: a card with a few short lines, before
and after, and one button. The rules live in the app (``items/kinds/workout``),
so what a change does is worked out here and never guessed by the model.

Category ``items``. Reads are free; changes go through ``guard_write``.
"""
from __future__ import annotations

import copy
from typing import Any

from app.chat.tools.base import HoldForApproval, Tool, ToolContext, ToolError, ToolResult, guard_write

LINES = 14


async def _file(ctx: ToolContext) -> tuple[Any, dict[str, Any]]:
    from app.items import service
    from app.items.kinds.workout.models import expand

    found = await service.primary_file(ctx.db, ctx.user, "workout")
    if found is None:
        raise ToolError("They don't have the Workout app yet. Offer to set it up (use_item, app workout).")
    row, doc = found
    await service.upgrade(ctx.db, doc)
    return row, expand(copy.deepcopy(doc.data))


class MyTrainingTool(Tool):
    name = "my_training"
    category = "items"
    max_per_turn = 4
    timeout_seconds = 20.0
    max_content_chars = 8_000
    brings = ("use_item",)
    words = (
        "workout*|train|training|trained|gym|lift|lifting|lifted|exercise*|entrena*|entraîn*|treino*",
        "ran|run|swam|swim|cycled|bike ride|yoga|pilates|spin class|went for a + km|k|minutes|class|today|yesterday|{day}",
        "half an hour|minutes|an hour|short of time + got|have|only|today",
        "shoulder|knee|elbow|wrist|back|hip|neck|ankle + hurt*|sore|pain*|ache*|aching",
        "bench|squat*|deadlift*|press|rows|curls + instead|swap|taken|sets|kg|lb|x",
        "can't|cannot|can not + do|make + {day}",
    )
    description = (
        "The user's training (Workout app). did: what they did ('ran 5 km in 28 minutes', '3x8 bench at 80', '45 minutes "
        "of yoga'), written down straight away. look: today, the plan and how it's going. offer: any change to what's "
        "planned, or to the workout that's going: less time, another place, something hurts, a day that can't, another "
        "exercise. Offer straight away instead of asking or describing it: the user sees before and after, and a button."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "do": {"type": "string", "enum": ["did", "look", "offer"]},
            "did": {
                "type": "array",
                "maxItems": 20,
                "items": {
                    "type": "object",
                    "properties": {
                        "what": {"type": "string", "description": "'bench', 'run', 'yoga'"},
                        "sets": {"type": "integer"},
                        "reps": {"type": "integer"},
                        "load": {"type": "number", "description": "in their unit"},
                        "minutes": {"type": "number"},
                        "km": {"type": "number"},
                    },
                    "required": ["what"],
                },
            },
            "how": {"type": "string", "enum": ["easy", "steady", "hard"], "description": "did: how a run or class felt, if they said."},
            "day": {"type": "string", "description": "did: 'yesterday'. offer: the day that can't, 'saturday'."},
            "to": {"type": "string", "description": "offer: the day to move to, if they named one. Else the best free one is found."},
            "minutes": {"type": "integer", "description": "offer: the time they have."},
            "place": {"type": "string", "description": "offer: where they are, 'home'."},
            "hurts": {"type": "string", "description": "offer: what hurts, 'left shoulder'."},
            "swap": {
                "type": "object",
                "properties": {"from": {"type": "string"}, "to": {"type": "string"}},
                "description": "offer: another exercise. Leave out `to` for the best one with the same muscles.",
            },
            "always": {"type": "boolean", "description": "swap: from now on, not only the next time."},
            "steps": {
                "type": "array",
                "items": {"type": "object"},
                "description": "offer: anything else (a new plan, more sets): the app's actions with their args, "
                "[{'action': 'plan_week', 'args': {...}}]: plan_week, create_program, schedule_sessions, edit_session, delete_sessions, set_profile.",
            },
            "say": {"type": "string", "description": "offer: one short sentence with the idea ('Upper body in half an hour?'). No list of the changes: they are shown."},
            "button": {"type": "string", "description": "offer: two to four words ('Make it 30 minutes')."},
        },
        "required": ["do"],
    }

    @staticmethod
    def _ctx(ctx: ToolContext, row: Any) -> Any:
        from app.items import service
        from app.items.registry import get_spec

        return service.make_context(ctx.db, ctx.user, row.id, get_spec("workout"))

    async def settle(self, ctx: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
        """Exact days and actions, tried on a copy: what the card shows is
        what a yes does."""
        do = args.get("do")
        if do != "offer":
            return dict(args)
        from pydantic import ValidationError

        from app.items.kinds.workout import changes
        from app.items.kinds.workout.actions import ChangeTraining, change_training
        from app.items.spec import ActionError

        row, before = await _file(ctx)
        sctx = self._ctx(ctx, row)
        steps = self._steps(ctx, args, before, sctx.today)
        after = copy.deepcopy(before)
        try:
            out = change_training(sctx, after, ChangeTraining.model_validate({"steps": steps}))
        except ValidationError as e:
            raise ToolError(f"That change doesn't fit: {' '.join(str(e).split())[:300]}") from e
        except ActionError as e:
            raise ToolError(str(e)) from e
        rows = changes.lines(before, after, sctx.today)
        if not rows:
            raise ToolError("That changes nothing: it's like that already.")
        for step, result in zip(steps, out.result, strict=True):
            if step["action"] == "move_session":  # the day that was found is the day that's meant
                step["args"] = {"session_id": result["session_id"], "to_date": result["to"]}
            elif step["action"] == "fit_session" and result.get("session_id"):
                step["args"]["session_id"] = result["session_id"]
        return {
            "do": "offer", "steps": steps, "lines": changes.as_text(rows),
            "say": " ".join(str(args.get("say") or "").split())[:200], "button": " ".join(str(args.get("button") or "").split())[:40],
        }

    def _steps(self, ctx: ToolContext, args: dict[str, Any], data: dict, today: Any) -> list[dict]:
        steps = [{"action": str(s.get("action") or ""), "args": dict(s.get("args") or {})} for s in args.get("steps") or [] if isinstance(s, dict)]
        if steps:
            return steps
        if args.get("hurts"):
            steps.append({"action": "ease_off", "args": {"where": str(args["hurts"])}})
        if args.get("minutes") or args.get("place"):
            steps.append({"action": "fit_session", "args": {k: args[k] for k in ("minutes", "place") if args.get(k)}})
        if isinstance(args.get("swap"), dict) and args["swap"].get("from"):
            steps.append({"action": "swap_exercise", "args": self._swap(args, data, today)})
        if args.get("day") or args.get("to"):
            move: dict[str, Any] = {}
            if args.get("day"):
                move["from_date"] = self._date(ctx, str(args["day"]), today).isoformat()
            if args.get("to"):
                move["to_date"] = self._date(ctx, str(args["to"]), today).isoformat()
            steps.append({"action": "move_session", "args": move})
        if not steps:
            raise ToolError("What should change? Give minutes, place, hurts, swap, day, or steps.")
        return steps

    @staticmethod
    def _swap(args: dict[str, Any], data: dict, today: Any) -> dict[str, Any]:
        from app.items.kinds.workout import fit
        from app.items.kinds.workout.actions import _ex
        from app.items.spec import ActionError

        try:
            old = _ex(data, str(args["swap"]["from"]))
            to = str(args["swap"].get("to") or "")
            if to:
                to = _ex(data, to)["id"]
        except ActionError as e:
            raise ToolError(str(e)) from e

        def has(items: list[dict]) -> bool:
            return any(x["exercise_id"] == old["id"] for x in items)

        live = data.get("active")
        nxt = next((s for s in data.get("planned", []) if s.get("status") == "planned" and s["date"] >= today.isoformat() and has(s["exercises"])), None)
        there = {x["exercise_id"] for x in ((live or {}).get("exercises") or (nxt or {}).get("exercises") or [])}
        if not to:
            other = next(iter(fit.swaps(data, old["id"], not_these=there, most=1)), None)
            if other is None:
                raise ToolError(f"Nothing else they can do there trains the same as {old['name']}. Leave it out, or ask what's there.")
            to = other["id"]
        out = {"from_exercise": old["id"], "to_exercise": to}
        if args.get("always"):
            return {**out, "scope": "future"}
        if live and has(live["exercises"]):
            return {**out, "scope": "active"}
        if nxt is None:
            raise ToolError(f"{old['name']} isn't in anything that's planned.")
        return {**out, "scope": "session", "session_id": nxt["id"]}

    @staticmethod
    def _date(ctx: ToolContext, raw: str, today: Any, *, past: bool = False) -> Any:
        from datetime import date, timedelta

        low = raw.strip().lower()
        if low in ("today", "tonight", "this morning"):
            return today
        if low in ("yesterday", "last night"):
            return today - timedelta(days=1)
        if low == "tomorrow":
            return today + timedelta(days=1)
        try:
            return date.fromisoformat(raw.strip()[:10])
        except ValueError:
            pass
        from app.chat.tools.calendar import _when_of

        got = _when_of(ctx, raw).day
        if got is None:
            raise ToolError(f"“{raw}” isn't a day I know.")
        return got - timedelta(days=7) if past and got > today and (got - today).days < 7 else got

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        do = args.get("do")
        if do == "look":
            return await self._look(ctx)
        if do == "did":
            return await self._did(ctx, args)
        args = await self.settle(ctx, args)
        if not (ctx.turn or {}).get("user_approved"):
            raise HoldForApproval("changing their training", "Ask them first: a change to the plan is shown before it's made.")
        guard_write(ctx, "changing their training")
        row, _ = await _file(ctx)
        return await self._act(ctx, row, "change_training", {"steps": args["steps"]})

    @staticmethod
    async def _act(ctx: ToolContext, row: Any, action: str, args: dict[str, Any]) -> ToolResult:
        from app.chat.tools.items import UseItemTool

        return await UseItemTool().run(ctx, {"file_id": str(row.id), "action": action, "args": args})

    async def _did(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        rows = [r for r in args.get("did") or [] if isinstance(r, dict) and r.get("what")]
        if not rows:
            raise ToolError("Say what they did, in `did`.")
        guard_write(ctx, "writing down their training")
        row, _ = await _file(ctx)
        exercises = []
        for r in rows:
            e: dict[str, Any] = {"exercise": str(r["what"])}
            for mine, theirs in (("sets", "set_count"), ("reps", "reps"), ("load", "load"), ("minutes", "minutes"), ("km", "km")):
                if r.get(mine):
                    e[theirs] = r[mine]
            exercises.append(e)
        body: dict[str, Any] = {"exercises": exercises}
        if args.get("day"):
            body["date"] = self._date(ctx, str(args["day"]), self._ctx(ctx, row).today, past=True).isoformat()
        if args.get("how") in ("easy", "steady", "hard"):
            body["how"] = args["how"]
        return await self._act(ctx, row, "log_workout", body)

    async def _look(self, ctx: ToolContext) -> ToolResult:
        from app.items.kinds.workout.brief import ai_context

        row, data = await _file(ctx)
        return ToolResult(
            content=ai_context(data, self._ctx(ctx, row)),
            meta={"url": f"/files/item/{row.id}", "summary": "Looked at your training", "only_read": True},
        )


def question(args: dict[str, Any]) -> str:
    """What the card asks: the idea, and under it what changes. ``args`` are settled."""
    if args.get("do") == "did":
        what = [str(r.get("what")) for r in args.get("did") or [] if isinstance(r, dict)]
        return f"Write down {', '.join(what[:6]) or 'this workout'}?"
    head = str(args.get("say") or "").strip() or "Change your training?"
    lines = str(args.get("lines") or "").split("\n")[:LINES]
    return "\n".join([head, *[x for x in lines if x]])
