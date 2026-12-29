"""Telling one person something, however they can be reached.

"Tell Sam I'm running late": someone on this Promptly gets a direct message
in Rooms, sent as the user, the way ``post_to_room`` does it. Someone who
isn't gets an email the user checks and sends themselves. The answer says
which it was, and for someone who can't be reached either way, how else.

``who.py`` decides who is meant; two people who fit are never picked
between. This only writes: nothing here reads a room (owner rule).
"""
from __future__ import annotations

import uuid
from typing import Any

from app.chat.tools import who
from app.chat.tools.base import Tool, ToolContext, ToolError, ToolResult, guard_write


class TellPersonTool(Tool):
    name = "tell_person"
    category = "apps"
    area = "messages"
    max_per_turn = 5
    timeout_seconds = 20.0
    words = (
        "tell|let ~ know|message|messaged|text|dm|ping|notify|inform|pass on|say ~ to|remind|dile|avisa|dis a|previens|sag|schreib",
        "send|ask + him|her|them|mum|mom|dad|a message|message|everyone|if|whether|that",
        "thank|apologise|apologize|congratulate|wish",
    )
    brings = ("find_person",)
    description = (
        "Tell one person something for the user: a message in Rooms when they're on this Promptly (sent at once), else an "
        "email for the user to check and send. `who` is how the user calls them; you don't need to look them up first. "
        "Only what they asked to say, written as the user would. One call each for several people."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "who": {"type": "string"},
            "message": {"type": "string"},
        },
        "required": ["who", "message"],
    }

    async def settle(self, ctx: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
        """The one person meant: by username when they have an account."""
        person = await who.one(ctx, args.get("who"))
        return {**args, "who": f"@{person.user.username}" if person.user is not None else person.name}

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from fastapi import HTTPException

        body = str(args.get("message") or "").strip()[:8000]
        if not body:
            raise ToolError("What should the message say?")
        # Held for a yes, the question names the person; else it's sent at once.
        person = await who.one(ctx, args.get("who"), sending=not (ctx.turn or {}).get("untrusted"))
        if person.user is None:
            # Nothing is sent: the user checks it and presses Send in Mail.
            return await self._otherwise(ctx, person, body)
        guard_write(ctx, "sending a message")
        from app.rooms import router as rooms_router

        try:
            dm = await rooms_router.open_dm(rooms_router.DmIn(user_ids=[person.user.id]), db=ctx.db, user=ctx.user)
            room_id = uuid.UUID(dm["id"])
            msg = await rooms_router.send(room_id, rooms_router.MessageIn(body=body), db=ctx.db, user=ctx.user)
        except HTTPException as e:
            raise ToolError(str(e.detail)) from e
        called = who.called(person)
        return ToolResult(
            content=f"Sent to {called}{'' if called == person.user.username else f' (@{person.user.username})'} in Rooms.",
            meta={"url": f"/rooms/r/{room_id}", "room_id": str(room_id), "message_id": msg["id"], "summary": f"Told {called}"},
        )

    async def _otherwise(self, ctx: ToolContext, person: Any, body: str) -> ToolResult:
        from app.chat.tools.mail import compose_url, email_of, has_mail

        address = email_of(person)
        phones = [str(p.get("value")) for p in (person.contact or {}).get("phones", []) if p.get("value")]
        if address and await has_mail(ctx.db, ctx.user.id):
            first = body.splitlines()[0]
            url = compose_url(address, first if len(first) <= 60 else "", body)
            return ToolResult(
                content=(
                    f"NOT sent: {who.called(person)} isn't on this Promptly, so an email to them ({address}) is ready instead. "
                    f"Say so, and give the user this link to check and send it: {url}"
                ),
                meta={"url": url, "summary": f"Wrote an email to {who.called(person)}"},
            )
        ways = [f"their number is {phones[0]}"] if phones else []
        if address:
            ways.append(f"their email is {address}")
        raise ToolError(
            f"{who.called(person)} isn't on this Promptly, so nothing was sent. " + (f"Tell the user {' and '.join(ways)}." if ways else "There's no number or email for them in the user's contacts either.")
        )


__all__ = ["TellPersonTool"]
