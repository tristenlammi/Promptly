"""The person's money from any chat, in one call: "how much have we got left",
"can we afford tyres at 480", "what did we spend on food", "lunch 14.50".

The number, and every other sum, is the app's own (``items/kinds/budget``):
the model only passes it on. It gets the answer to the question, not the
purchases behind it. Nothing here can move real money.

Category ``items``. Reads are free; adding goes through ``guard_write``.
"""
from __future__ import annotations

import uuid
from typing import Any

from app.chat.tools.base import Tool, ToolContext, ToolError, ToolResult, guard_write


async def _file(ctx: ToolContext) -> tuple[Any, dict[str, Any], Any]:
    from app.items import service
    from app.items.kinds.budget.glance import owner_today

    found = await service.primary_file(ctx.db, ctx.user, "budget")
    if found is None:
        raise ToolError("They don't have a budget yet. It's the Budget app: three questions, and then it knows what's free to spend.")
    row, doc = found
    return row, doc.data, await owner_today(ctx.db, row)


class MyMoneyTool(Tool):
    name = "my_money"
    category = "items"
    max_per_turn = 4
    timeout_seconds = 20.0
    max_content_chars = 4_000
    brings = ("read_item", "use_item")
    words = (
        "budget*|afford|spend|spent|spending|free to spend|payday|bill|bills|savings|saved|money left|how much money|broke",
        "coffee*|lunch|dinner|petrol|fuel|groceries|paid|bought|cost me|cost us|shop + {money}",
        "presupuesto*|gastar|gasto*|argent|dépens*|geld|ausgaben|ausgegeben",
    )
    description = (
        "The user's Budget: what's free to spend until payday, the same number as in the app. do=left for how much they have. "
        "do=afford with amount for 'can we afford…'. do=ask with their question for what they spent (on something, this month, "
        "last week), bills coming, payday or savings. do=add when they say what they spent ('lunch 14.50', 'petrol 82.10 shell "
        "yesterday'): straight away, every one in one call. Pass its words and amounts on exactly; never add up or estimate money "
        "yourself. No advice on investing. Anything else in Budget: read_item and use_item."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "do": {"type": "string", "enum": ["left", "afford", "ask", "add"]},
            "amount": {"type": "number", "description": "afford: the price in dollars."},
            "question": {"type": "string", "description": "ask: their question as they said it, e.g. 'what did we spend on food in November?'"},
            "lines": {"type": "array", "maxItems": 20, "items": {"type": "string"}, "description": "add: one purchase each, what and how much, and the day if not today."},
        },
        "required": ["do"],
    }

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from app.items.kinds.budget import ask, logic, money

        do = args.get("do")
        if do == "add":
            return await self._add(ctx, [str(x).strip() for x in args.get("lines") or [] if str(x).strip()])
        row, data, today = await _file(ctx)
        n = money.free_to_spend(data, today)
        if do == "afford":
            try:
                cents = logic.to_cents(args["amount"])
            except (KeyError, TypeError, ValueError) as e:
                raise ToolError("Afford what? Give the price in amount.") from e
            said = money.can_afford(data, today, cents)["say"]
        elif do == "ask":
            got = ask.answer(data, str(args.get("question") or ""), today)
            if got is None:
                return self._out(row, "That one needs a closer look: use read_item (app budget) and its actions spending_summary, find_transactions or cashflow. Don't work it out yourself.")
            said = " ".join(x for x in (got["answer"], got.get("more")) if x)
        else:
            said = n["say"] + (f" {n['help']['text']}" if n.get("help") else "")
        return self._out(row, said)

    @staticmethod
    def _out(row: Any, said: str) -> ToolResult:
        return ToolResult(content=said, meta={"url": f"/files/item/{row.id}", "summary": "Looked at your budget", "only_read": True})

    async def _add(self, ctx: ToolContext, lines: list[str]) -> ToolResult:
        from app.chat.tools.items import UseItemTool
        from app.items.kinds.budget import logic, money, say

        if not lines:
            raise ToolError("Add what? One line per purchase, like 'lunch 14.50'.")
        row, data, today = await _file(ctx)
        learned, known = logic.learned_categories(data), {c["id"] for c in data["categories"]}
        got = [say.read_line(x, today, learned, known) for x in lines]
        if None in got:
            raise ToolError(f"“{lines[got.index(None)]}” has no amount I can read. Ask how much it was.")
        guard_write(ctx, "adding to their budget")
        had = {t["id"] for t in data["transactions"]}
        items = [{"amount": g["amount_cents"] / 100, "payee": g["name"], "date": g["date"], "category_id": g["kind"]} for g in got if g]
        out = await UseItemTool().run(ctx, {"file_id": str(row.id), "action": "add_transactions", "args": {"items": items}})
        _row, now, _t = await _file(ctx)
        cur = (now.get("settings") or {}).get("currency") or "AUD"
        ids = [t["id"] for t in now["transactions"] if t["id"] not in had]
        said = [f"{g['name']}, {money.exact(abs(g['amount_cents']), cur)}" for g in got if g]
        summary = f"Added {said[0] if len(said) == 1 else f'{len(said)} purchases'}"
        n = money.free_to_spend(now, today)
        return ToolResult(
            content=f"{summary}. It's saved; they can undo it. {n['say'] if n['ok'] else ''}".strip(),
            meta={**(out.meta or {}), "summary": summary, "items": said, "take_back": {"budget": str(row.id), "ids": ids}},
        )


def question(args: dict[str, Any]) -> str:
    """What a held call asks."""
    lines = [str(x)[:80] for x in args.get("lines") or []]
    return f"Add to your budget: {', '.join(lines[:6])}{f' and {len(lines) - 6} more' if len(lines) > 6 else ''}?"


async def take_back(db: Any, user: Any, info: dict[str, Any]) -> None:
    """Talk's "undo": the purchases that were just said go again."""
    import copy

    from app.items import service
    from app.items.registry import get_spec

    row, doc, _access = await service.load(db, user, uuid.UUID(str(info["budget"])), need="edit", lock=True)
    spec = get_spec("budget")
    data = copy.deepcopy(doc.data)
    assert spec is not None
    await service.run_action(service.make_context(db, user, row.id, spec), spec, data, "delete_transactions", {"ids": [str(i) for i in info.get("ids") or []]})
    await service.save_data(db, user, row, doc, data, base_revision=None, keep_version=False)


__all__ = ["MyMoneyTool", "question", "take_back"]
