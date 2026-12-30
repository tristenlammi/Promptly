"""``book_appointment``: "book me a haircut at X next week after 3".

It only begins a booking (``app/booking``) and comes back at once. What happens
then is on the card that is drawn where this call is in the chat, and nothing is
booked before the person presses "Book it" there. Category ``booking``: for the
grown-ups at home, in a chat they write in themselves. Automations, helpers and
the background never get it.
"""
from __future__ import annotations

from typing import Any

from app.chat.models import Message
from app.chat.tools.base import Tool, ToolContext, ToolError, ToolResult, guard_write


class BookAppointmentTool(Tool):
    name = "book_appointment"
    category = "booking"
    area = "book appointments"
    description = (
        "Book an appointment on a business's own website for the user: a haircut, a dentist, a physio, a table, a car service. Promptly does it in a browser on "
        "their computer and shows them a card; nothing is booked until they press Book it there. Call it once, as soon as you know what, where and when. "
        "When they said \"my dentist\" or \"the usual place\", first look it up with find_person or calendar_events. If you don't know which place, ask them. "
        "Not for changing or cancelling a booking, and not for adding something to the calendar: Promptly does that by itself after booking."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "what": {"type": "string", "description": "What to book, in their words: 'a men's haircut'."},
            "place": {"type": "string", "description": "The name of the place, with its suburb or town if you know it."},
            "when": {"type": "string", "description": "When, exactly as they said it: 'next week after 3'. Don't work out dates."},
            "for_whom": {"type": "string", "description": "Only if it's for somebody else."},
            "notes": {"type": "string", "description": "Anything else they said that matters: who with, how long, what about."},
            "url": {"type": "string", "description": "The website, only if they gave it or you found it in their own things."},
        },
        "required": ["what", "when"],
    }
    words = (
        "book|booking|appointment*|reserve*|reservation*",
        "haircut*|hairdresser*|barber*|dentist*|physio*|massage*|doctor*|gp|vet|salon*|nail*|check-up|checkup + {verb}|need|get me|get + {day}|{time}|for me|appointment*",
    )
    brings = ("calendar_events",)
    hint = "To make an appointment somewhere, use book_appointment; a card follows it and the user presses the button."
    max_per_turn = 1
    timeout_seconds = 15.0

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from app.booking import hands, service

        # A page or an email this chat read can't begin one: the person says yes first.
        guard_write(ctx, "starting a booking")
        # Only a message the person sent begins one: a helper or an automation has none.
        asked = await ctx.db.get(Message, ctx.user_message_id)
        if asked is None or asked.role != "user" or asked.conversation_id != ctx.conversation_id:
            raise ToolError("Only the user's own chat can begin a booking.")
        try:
            row = await service.start(ctx.db, ctx.user, conversation_id=ctx.conversation_id, message_id=ctx.user_message_id, request=args)
        except service.No as e:
            raise ToolError(str(e)) from e
        ready = bool(hands.ready(ctx.user.id))
        said = (
            "Started. A card under your reply shows how it goes, and nothing is booked until they press Book it on it. "
            if ready
            else "A card under your reply says that their computer has to be on for this, and how. It begins by itself once it is. Nothing is booked. "
        )
        return ToolResult(
            content=said + "Write one short line, such as \"I'm on it.\" Don't describe the card, don't give times or prices, and never say that it's booked.",
            meta={"booking": str(row.id)},
        )


__all__ = ["BookAppointmentTool"]
