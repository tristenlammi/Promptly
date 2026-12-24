"""``save_recipe``: put a recipe in the person's Recipes from any chat, making
the app's file if they have none yet. The same rules and answers as
``POST /api/items/k/mealplan/save`` (``items/kinds/mealplan/save.py``)."""
from __future__ import annotations

from typing import Any

from pydantic import ValidationError

from app.chat.tools.base import Tool, ToolContext, ToolError, ToolResult, guard_write


class SaveRecipeTool(Tool):
    name = "save_recipe"
    category = "items"
    max_per_turn = 6
    timeout_seconds = 40.0
    description = (
        "Save a recipe to the user's Recipes app, when they ask to keep, save or add one. Give exactly one of: "
        "url (the page it's on), text (what they pasted, unchanged), or recipe (one you wrote or read, in fields). "
        "Keep the recipe's own amounts, units and temperatures: the app shows them in the user's measures. If the "
        "page or text has several recipes it answers with a numbered list: ask which one, then call again with pick. "
        "If it's already saved it says so; pass anyway only if they want a second copy."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "url": {"type": "string"},
            "text": {"type": "string"},
            "recipe": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "servings": {"type": "number"},
                    "ingredient_lines": {
                        "type": "array", "items": {"type": "string"},
                        "description": "One per line as a cook writes them; 'For the sauce:' starts a section.",
                    },
                    "steps": {"type": "array", "items": {"type": "string"}, "description": "One or two actions each, in order."},
                    "prep_min": {"type": "integer"},
                    "cook_min": {"type": "integer"},
                    "tags": {"type": "array", "items": {"type": "string"}},
                    "cuisine": {"type": "string"},
                    "source_url": {"type": "string", "description": "Where it came from, if it's from a page."},
                    "notes": {"type": "string"},
                },
                "required": ["title", "ingredient_lines", "steps"],
            },
            "pick": {"type": "integer", "description": "Which of several, by its number."},
            "anyway": {"type": "boolean", "description": "Save it even though it's already there."},
        },
    }

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from app.items import service
        from app.items.kinds.mealplan.save import BadSource, SaveIn, save_recipe
        from app.items.kinds.mealplan.web import ImportFailed
        from app.items.spec import ActionError

        guard_write(ctx, "saving a recipe")
        given = {k: args[k] for k in ("url", "text", "recipe", "pick", "anyway") if args.get(k) not in (None, "")}
        try:
            p = SaveIn.model_validate(given)
        except ValidationError as e:
            first = e.errors()[0]
            raise ToolError(f"{'.'.join(str(x) for x in first.get('loc', ()))}: {first.get('msg', 'not valid')}") from e
        if p.url and ctx.turn is not None:
            ctx.turn["untrusted"] = True  # the answer carries the page's words
        try:
            out = await save_recipe(ctx.db, ctx.user, p)
        except service.ItemNotFound as e:
            raise ToolError("Recipes is turned off on this server.") from e
        except (BadSource, ImportFailed, ActionError, service.ItemError) as e:
            raise ToolError(str(e)) from e
        what = out["status"]
        if what == "saved":
            made = " (and set up their Recipes app)" if out["created_file"] else ""
            line = f"Saved “{out['title']}” to Recipes{made}: {out['href']}" + (f"\n{out['warning']}" if out["warning"] else "")
            return ToolResult(content=line, meta={"item": out["file_id"], "kind": "mealplan", "url": out["href"], "summary": f"Saved “{out['title']}”"})
        if what == "duplicate":
            d = out["duplicate"]
            why = "from the same page" if d["same"] == "page" else "with the same name"
            return ToolResult(content=f"Not saved: “{d['title']}”, {why}, is already in their Recipes: {d['href']}. Tell them; save again with anyway only if they want both.")
        if what == "choose":
            rows = "\n".join(f"{c['pick']}: {c['title']} ({c['ingredients']} ingredients)" for c in out["candidates"])
            return ToolResult(content=f"Not saved yet: there are several recipes here. Ask which, then call again with pick.\n{rows}")
        return ToolResult(content=f"Not saved. {out['message']} If you can read the recipe yourself, send it as recipe.")
