"""``more_tools``: what else Promptly can do here.

A message is sent with the tools its words ask for (``select.py``). When that
guess missed, the model calls this with the areas it needs and has the tools
for its next step. The list is everything this person has, whatever has been
shown so far, so the schema never changes during a chat (which keeps a
provider's cache) and it needs no particular language.
"""
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from app.chat.tools.base import Tool, ToolContext, ToolError, ToolResult
from app.chat.tools.select import MORE

if TYPE_CHECKING:
    from app.chat.tools.select import Offer


class MoreTools(Tool):
    name = MORE
    category = "more"
    core = True
    silent = True  # plumbing: the tool it leads to has its own card
    max_per_turn = 4
    timeout_seconds = 5.0
    description = (
        "You have only the tools this chat seemed to need. This brings in others for your next step, by area. Use it "
        "before ever saying you can't do something in the user's apps."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {"areas": {"type": "array", "items": {"type": "string"}, "minItems": 1}},
        "required": ["areas"],
    }

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        offer: Offer | None = (ctx.turn or {}).get("offer")
        if offer is None:
            raise ToolError("There are no other tools here.")
        areas = offer.areas()
        asked = [str(a).strip().lower() for a in args.get("areas") or []]
        names = [n for a in asked for n in areas.get(a, [])]
        # A tool by its own name will do too.
        names += [a for a in asked if a in offer.available or a in offer.connectors]
        if not names:
            raise ToolError("No such area. There are: " + ", ".join(areas))
        fresh = offer.grow(names)
        have = [n for n in names if n in offer.names]
        return ToolResult(content="You can now call: " + ", ".join(dict.fromkeys([*fresh, *have])) + ".")


def schema_for(offer: Offer) -> dict[str, Any]:
    """The tool with this person's areas spelled out."""
    out = MoreTools().to_openai_schema()
    fn = out["function"]
    fn["parameters"] = {
        "type": "object",
        "properties": {"areas": {"type": "array", "minItems": 1, "items": {"type": "string", "enum": list(offer.areas())}}},
        "required": ["areas"],
    }
    return out


__all__ = ["MoreTools", "schema_for"]
