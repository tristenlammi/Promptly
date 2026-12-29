"""Who has been invited and how far they are, from a chat: "has Sam joined
yet?", "what do I still have to set up?".

``family_setup`` only reads. An admin gets what Settings, This Promptly, People shows (names,
joined or not, which steps are done; never contents). Anyone still getting
set up gets their own steps. It doesn't make an invite: the link is a way
into the house, and a link in a chat would be read by a model and kept in
the conversation. It says where to make one instead.

Category ``family``: with the Tools toggle, for admins and for people who are
still getting set up, so nobody else's chats carry it.
"""
from __future__ import annotations

from typing import Any

from app.auth.models import User
from app.chat.tools.base import Tool, ToolContext, ToolResult

WORDS = {
    "app": "the app on their phone",
    "photos": "photo backup",
    "notifications": "notifications",
    "passwords": "their password vault",
    "calendar": "their calendar",
    "hi": "saying hi",
}


def offered(user: User) -> bool:
    return user.role == "admin" or bool((user.settings or {}).get("joining"))


def _steps(steps: list[dict[str, str]], state: bool) -> str:
    return ", ".join(WORDS[s["key"]] for s in steps if (s["state"] == "done") is state) or "nothing"


class FamilySetupTool(Tool):
    name = "family_setup"
    category = "family"
    max_per_turn = 2
    timeout_seconds = 10.0
    max_content_chars = 6_000
    area = "who has joined, setting up"
    words = (
        "joined|invited|invite link|invite someone|signed up|set up|setting up|setup|finish joining",
        "invite|add + mum|mom|dad|someone|him|her|them|family|promptly|guest|child|kids|account",
    )
    description = (
        "Who has been invited to this Promptly, who has joined, and which setup steps are left (the app, photo backup, "
        "notifications…). Use for 'has Sam joined yet?', 'how do I add my mum?', 'what do I still have to set up?'."
    )
    parameters: dict[str, Any] = {"type": "object", "properties": {}}

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from app.invites import setup
        from app.invites.admin_router import list_invites

        lines: list[str] = []
        count = 0
        own = await setup.load(ctx.db, ctx.user)
        if own is not None:
            mine = setup.steps_out(own)
            if any(s["state"] != "done" for s in mine):
                lines.append(f"The user's own setup. Left: {_steps(mine, False)}. They can go on with it at /welcome.")
            else:
                lines.append("The user's own setup is done.")
        if ctx.user.role == "admin":
            invites = await list_invites(ctx.db, ctx.user)
            count = len(invites)
            lines.append("People invited in the last month:" if invites else "Nobody has been invited in the last month.")
            for i in invites:
                who = f"- {i['name']} ({i['kind']}): "
                if i["state"] == "joined":
                    joined = f"joined {i['joined_at']:%Y-%m-%d}"
                    if i["user"]:
                        joined += f" as {i['user']['username']}"
                    lines.append(f"{who}{joined}. Done: {_steps(i['steps'], True)}. Left: {_steps(i['steps'], False)}.")
                elif i["state"] == "expired":
                    lines.append(f"{who}never joined, and the link is too old now.")
                else:
                    lines.append(f"{who}hasn't joined yet. The link works until {i['expires_at']:%Y-%m-%d}.")
            lines.append(
                "To invite someone, or for a new link: Settings, This Promptly, People → Invite (/settings/server/people). You can't make or "
                "show an invite link yourself."
            )
        return ToolResult(content="\n".join(lines) or "There's nothing left to set up.", meta={"result_count": count})


FAMILY_TOOLS: list[Tool] = [FamilySetupTool()]


__all__ = ["FAMILY_TOOLS", "FamilySetupTool", "offered"]
