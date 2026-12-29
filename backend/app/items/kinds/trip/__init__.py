"""Trip Planner (kind ``trip``): one file holds all of a person's trips —
each with bookings at correct local times across time zones, a day-by-day
itinerary with ideas, packing lists, shared expenses with settle-up, budget
and a documents checklist; reminders for check-in, departures, check-out and
documents across every trip. Ended trips can be archived to another file."""
from __future__ import annotations

import re

from app.items.spec import ItemContext, ItemSpec

from .actions import ACTIONS
from .brief import AI_BRIEF, AI_SUGGESTIONS
from .models import TripData
from .reminders import trip_reminders
from .text import to_text
from .trips import archive


def template(ctx: ItemContext) -> dict:
    """A new file: no trips yet (the app opens on "New trip"), the person's
    usual currency as the default for new trips."""
    settings = getattr(ctx.user, "settings", None) or {}
    cur = str(settings.get("currency") or "").strip().upper()
    home = cur if re.fullmatch(r"[A-Z]{3}", cur) else "AUD"
    return TripData.model_validate({"trips": [], "settings": {"home_currency": home}}).model_dump(mode="json")


def _migrate(data: dict, _from: int) -> dict:
    # v1 files held one trip at the top level; the model's before-validator
    # wraps them into ``trips[0]`` (so validating is the whole migration).
    return data


SPEC = ItemSpec(
    kind="trip",
    name="Trips",
    was=("Trip Planner",),
    tagline="Every trip in one place: bookings, days, packing and money.",
    description="Keep flights, stays and tickets together, plan each day, pack from a list, and split what it cost. Share a trip with whoever comes along. Once opened, it works offline. Not yet: live flight status and a map.",
    category="Travel",
    icon="plane",
    color="#2C9CC8",
    suffix=".trip",
    model=TripData,
    template=template,
    to_text=to_text,
    actions=ACTIONS,
    ai_brief=AI_BRIEF,
    ai_suggestions=AI_SUGGESTIONS,
    ai_web=True,
    version=2,
    migrate=_migrate,
    reminders=trip_reminders,
    remind_collaborators=True,
    archive=archive,
    replaces="Instead of TripIt, Wanderlog or Google Travel",
    highlights=[
        "Opens on today, with what's next",
        "The right local time, wherever you are",
        "Ideas you can drag onto a day",
        "A packing list for everyone, for the weather there",
        "Who paid, and who owes whom, in any currency",
        "Says so when a passport runs out or two bookings clash",
        "Ask to read a booking and put it in",
    ],
)
