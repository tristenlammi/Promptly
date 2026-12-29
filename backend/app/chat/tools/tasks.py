"""The person's tasks and reminders from any chat, in one call: "remind me to
ring the plumber tomorrow at 9", "the plumber's done", "push the tax thing to
Friday".

``use_item`` can do all of this too, but a model has to look the file up,
read its actions and quote a task's id first. Here a task is named by its
words and a day by "friday"; the app's own actions do the work
(``items/kinds/tasks``), so nothing about tasks is decided twice. Two tasks
that fit are listed, never picked between. Nothing is deleted from here.

Category ``items``. Reads are free; changes go through ``guard_write``.
"""
from __future__ import annotations

import re
from typing import Any

from app.chat.tools.base import Tool, ToolContext, ToolError, ToolResult, guard_write

_DAYS = {"mon": 0, "tue": 1, "wed": 2, "thu": 3, "fri": 4, "sat": 5, "sun": 6}
CLEAR = {"none", "never", "no date", "clear", "null"}


async def _file(ctx: ToolContext, *, lock: bool = False, make: bool = False) -> tuple[Any, Any]:
    from app.items import service

    found = await service.primary_file(ctx.db, ctx.user, "tasks")
    if found is None:
        if not make:
            raise ToolError("They have no tasks yet.")
        from app.notes.reminders import tasks_available

        if not await tasks_available(ctx.db):
            raise ToolError("Tasks is turned off on this server.")
        row, _new = await service.open_app(ctx.db, ctx.user, "tasks")
        fid = row.id
    else:
        fid = found[0].id
    row, doc, _access = await service.load(ctx.db, ctx.user, fid, need="edit", lock=lock)
    await service.upgrade(ctx.db, doc)
    return row, doc


def find(data: dict[str, Any], words: str, *, done: bool = False) -> dict[str, Any]:
    """The one task the words mean, among the open (or the done) ones."""
    from app.chat.tools.calendar import _tokens
    from app.items.kinds.tasks import logic as L

    said = " ".join(str(words).split())
    for t in data["tasks"]:
        if t["id"] == said:
            return t
    rows = [t for t in data["tasks"] if bool(t["done"]) == done]
    low = said.lower()
    skip = {"the", "a", "an", "my", "to", "task", "reminder", "thing", "one", "about", "for", "of"}
    want = _tokens(said) - skip or _tokens(said)
    for fits in (
        lambda t: t["title"].lower() == low,
        lambda t: bool(want) and want <= _tokens(t["title"]),
        lambda t: bool(want) and want <= _tokens(f"{t['title']} {t.get('notes', '')} {L.list_name(data, t['list_id'])}"),
    ):
        hits = [t for t in rows if fits(t)]
        if len(hits) == 1:
            return hits[0]
        if hits:
            listed = "\n".join(f"- {L.fmt_task(t, data)} (id {t['id']})" for t in hits[:8])
            raise ToolError(f"{len(hits)} tasks match “{said}”. Ask the user which one, then call again with its id:\n{listed}")
    near = [t for t in rows if want & _tokens(t["title"])][:5]
    if near:
        raise ToolError(f"No task called “{said}”. The nearest, if it's one of these ask first:\n" + "\n".join(f"- {L.fmt_task(t, data)}" for t in near))
    raise ToolError(f"No {'finished' if done else 'open'} task called “{said}”. See them with do=list, or offer to add it.")


class MyTasksTool(Tool):
    name = "my_tasks"
    category = "items"
    max_per_turn = 6
    timeout_seconds = 20.0
    max_content_chars = 8_000
    everyday = True
    words = (
        "task*|to-do*|todo*|to do list|remind*|reminder*|chore*|overdue|tarea*|recordatorio*|recuerdame|tache*|rappel*|aufgabe*|erinner*|promemoria",
        "don't let me forget|need to remember|remember to|i need to|i have to|i've got to|i must|got to",
        "done|finished|did|completed|tick*|push|postpone|snooze|mov* + the|my|that|it",
    )

    async def own_words(self, db: Any, user: Any) -> list[str]:
        """What's on their list ("paid the rego finally")."""
        from app.chat.tools.select import telling
        from app.items import service

        found = await service.primary_file(db, user, "tasks")
        return telling(t.get("title") for t in found[1].data.get("tasks", []) if not t.get("done")) if found else []

    description = (
        "The user's tasks and reminders. do=add for 'remind me to…'; change (a new day, time, list or title), done or "
        "reopen for ones they have, named by their words; list to see them. When they say they did one ('paid the "
        "rego'), do=done straight away. A time means a reminder then. It's saved "
        "at once, so only what they asked."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "do": {"type": "string", "enum": ["add", "list", "change", "done", "reopen"]},
            "tasks": {
                "type": "array",
                "items": {"type": "string"},
                "maxItems": 30,
                "description": "add: what to do, one each, in the language they used. Else: which ones ('plumber').",
            },
            "due": {"type": "string", "description": "'friday', 'tomorrow 9am'; 'none' clears it. list: up to this day."},
            "repeat": {"type": "string", "description": "'daily', 'weekly', 'mon,thu', 'monthly', 'yearly', 'every 2 weeks'; 'none' stops it."},
            "list": {"type": "string", "description": "A list's name."},
            "title": {"type": "string", "description": "change: its new name."},
            "notes": {"type": "string"},
            "overdue": {"type": "boolean", "description": "list or change: all the overdue ones."},
        },
        "required": ["do"],
    }

    # ---------------------------------------------------------- settling
    async def settle(self, ctx: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
        """Which tasks (ids) and when (a date), before anyone is asked."""
        out = dict(args)
        do = args.get("do")
        names = [str(t).strip() for t in args.get("tasks") or [] if str(t).strip()]
        if do == "add" and not names:
            raise ToolError("What should the task say?")
        if do in ("change", "done", "reopen"):
            if not names and not (do == "change" and args.get("overdue")):
                raise ToolError("Say which task, by its words.")
            if names:
                _row, doc = await _file(ctx)
                out["tasks"] = [find(doc.data, n, done=do == "reopen")["id"] for n in names]
        raw = str(args.get("due") or "").strip()
        if raw and raw.lower() not in CLEAR:
            from app.chat.tools.calendar import _when_of

            w = _when_of(ctx, raw)
            if w.day is None and do == "add":
                w.day = self._today(ctx, w.at)
            out["due"] = w.iso()
        if args.get("repeat") and str(args["repeat"]).strip().lower() not in CLEAR:
            self._repeat(args["repeat"])  # says so now if it can't be read
        return out

    @staticmethod
    def _today(ctx: ToolContext, at: Any) -> Any:
        """ "Remind me at 9": the next 9 o'clock."""
        from datetime import datetime, timedelta

        from app.calendars import core, recur

        now = datetime.now(recur.zone(core.user_tz(ctx.user)))
        return now.date() + timedelta(days=1 if at is not None and at <= now.time() else 0)

    @staticmethod
    def _repeat(raw: Any) -> dict[str, Any]:
        t = str(raw).strip().lower()
        n = 1
        if m := re.search(r"every (\d+|other|second) (day|week|month|year)", t):
            n = 2 if m[1] in ("other", "second") else int(m[1])
            t = m[2]
        base = {"day": "daily", "daily": "daily", "week": "weekly", "weekly": "weekly", "month": "monthly", "monthly": "monthly", "year": "yearly", "yearly": "yearly", "annually": "yearly"}
        if t == "fortnightly":
            return {"freq": "weekly", "interval": 2}
        if t in ("weekdays", "every weekday"):
            return {"freq": "weekly", "weekdays": [0, 1, 2, 3, 4]}
        word = t.removeprefix("every ").strip()
        if word in base:
            return {"freq": base[word], "interval": max(1, n)}
        days = [_DAYS[w[:3]] for w in re.split(r"[\s,/&]+|and", word) if w[:3] in _DAYS]
        if days:
            return {"freq": "weekly", "weekdays": sorted(set(days))}
        raise ToolError(f"“{raw}” isn't a repeat I know. Use daily, weekly, monthly, yearly, 'every 2 weeks' or days like 'mon,thu'.")

    # ---------------------------------------------------------- doing
    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        args = await self.settle(ctx, args)
        do = args["do"]
        if do == "list":
            return await self._list(ctx, args)
        guard_write(ctx, "changing their tasks")
        due_raw = str(args.get("due") or "").strip()
        clears = due_raw.lower() in CLEAR
        day, _, at = due_raw.partition("T") if due_raw and not clears else ("", "", "")
        if day and ":" in day:  # only a time
            day, at = "", day
        rep_raw = str(args.get("repeat") or "").strip()
        repeat = self._repeat(rep_raw) if rep_raw and rep_raw.lower() not in CLEAR else None
        extra: dict[str, Any] = {}
        if args.get("list"):
            extra["list"] = str(args["list"])
        if args.get("notes"):
            extra["notes"] = str(args["notes"])
        if do == "add":
            when = {**({"due": day} if day else {}), **({"time": at} if at else {}), **({"repeat": repeat} if repeat else {})}
            calls = [("add_tasks", {"tasks": [{"title": str(t).strip()[:500], **when, **extra} for t in args["tasks"]]})]
        elif do in ("done", "reopen"):
            calls = [("complete_tasks", {"tasks": args["tasks"], "done": do == "done"})]
        else:
            change = dict(extra)
            if args.get("title"):
                if len(args.get("tasks") or []) != 1:
                    raise ToolError("A new name is for one task.")
                change["title"] = str(args["title"])
            if clears:
                change["due"] = None
            elif day:
                change["due"] = day
            if at:
                change["time"] = at
            if repeat or rep_raw.lower() in CLEAR:
                change["repeat"] = repeat
            calls = []
            if args.get("overdue"):
                if not day:
                    raise ToolError("Which day should the overdue ones move to?")
                calls.append(("postpone_tasks", {"overdue": True, "to": day}))
            if not change and not calls:
                raise ToolError("What should change? Give due, list, title, notes or repeat.")
            if not args.get("overdue") or args.get("tasks"):
                calls += [("update_task", {"task": t, **change}) for t in args.get("tasks") or []]
        return await self._run(ctx, calls, make=do == "add")

    async def _run(self, ctx: ToolContext, calls: list[tuple[str, dict[str, Any]]], *, make: bool) -> ToolResult:
        import copy

        from app.items import service, undo
        from app.items.registry import get_spec
        from app.items.spec import ActionError

        row, doc = await _file(ctx, lock=True, make=make)
        spec = get_spec("tasks")
        data = copy.deepcopy(doc.data)
        sctx = service.make_context(ctx.db, ctx.user, row.id, spec)
        said: list[str] = []
        touched: list[str] = []
        try:
            for name, call in calls:
                out = await service.run_action(sctx, spec, data, name, call)
                said.append(out.summary)
                touched += [x["id"] for x in (out.result if isinstance(out.result, list) else [out.result]) if isinstance(x, dict) and x.get("id")]
            version = await service.save_data(
                ctx.db, ctx.user, row, doc, data, base_revision=None, source="ai", keep_version=True, version_label="Before a change from chat"
            )
            kept = await undo.remember(ctx.db, ctx.user, row, version, doc)
            await ctx.db.commit()
        except (ActionError, service.ItemError) as e:
            raise ToolError(str(e)) from e
        now = "\n".join(f"- {_said(t, data)}" + (" (done)" if t["done"] else "") for t in data["tasks"] if t["id"] in set(touched[:20])) if touched else ""
        summary = "; ".join(said) if len(said) < 4 else f"Updated {len(said)} tasks"
        return ToolResult(
            content=f"{summary}." + (f" Now:\n{now}" if now else ""),
            meta={"item": str(row.id), "kind": "tasks", "url": f"/files/item/{row.id}", "summary": summary, **({"undo": kept} if kept else {})},
        )

    async def _list(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from app.items import service
        from app.items.kinds.tasks import logic as L
        from app.items.registry import get_spec

        try:
            row, doc = await _file(ctx)
        except ToolError as e:
            return ToolResult(content=str(e))
        data = doc.data
        today = service.make_context(ctx.db, ctx.user, row.id, get_spec("tasks")).today
        rows = [t for t in data["tasks"] if not t["done"]]
        if args.get("list"):
            lst = L.find_list(data, str(args["list"]))
            if lst is None:
                raise ToolError(f"No list called “{args['list']}”. Lists: {', '.join(x['name'] for x in data['lists'])}.")
            rows = [t for t in rows if t["list_id"] == lst["id"]]
        due = str(args.get("due") or "")[:10]
        if args.get("overdue"):
            rows = [t for t in rows if t.get("due") and t["due"] < today.isoformat()]
        elif due and "-" in due:
            rows = [t for t in rows if t.get("due") and t["due"] <= due]
        words = [str(w).lower() for w in args.get("tasks") or [] if str(w).strip()]
        if words:
            rows = [t for t in rows if any(w in f"{t['title']} {t.get('notes', '')}".lower() for w in words)]
        rows.sort(key=L.sort_key)
        lines = [f"- {_said(t, data)}" + (" OVERDUE" if t.get("due") and t["due"] < today.isoformat() else "") for t in rows[:60]]
        more = f"\n…and {len(rows) - 60} more." if len(rows) > 60 else ""
        return ToolResult(
            content=f"Today is {today:%A %Y-%m-%d}. {len(rows)} open task{'' if len(rows) == 1 else 's'}:\n" + ("\n".join(lines) or "(none)") + more,
            meta={"url": f"/files/item/{row.id}", "summary": f"{len(rows)} task{'' if len(rows) == 1 else 's'}", "only_read": True},
        )


def _said(t: dict[str, Any], data: dict[str, Any]) -> str:
    """A task in words, its day with its weekday (so a wrong one shows)."""
    from datetime import date

    from app.items.kinds.tasks import logic as L

    line = L.fmt_task(t, data)
    if t.get("due"):
        line = line.replace(f"due {t['due']}", f"due {date.fromisoformat(t['due']):%a %d %b %Y}", 1)
    return line


async def titles(ctx: ToolContext, ids: list[str]) -> list[str]:
    """What settled tasks are called, for the question a held change asks."""
    try:
        _row, doc = await _file(ctx)
    except ToolError:
        return []
    by_id = {t["id"]: t["title"] for t in doc.data["tasks"]}
    return [by_id[i] for i in ids if i in by_id]


__all__ = ["MyTasksTool", "find", "titles"]
