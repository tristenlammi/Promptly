"""What a person has open while they ask: the Ask panel's one small reference.

The Ask panel (``frontend/src/components/ask``) sits beside every page and
sends, with a question, only ``{app, kind, id}``: never the page's text and
never a name. Here that reference is checked and turned into a few lines for
the model.

**Adding an app** takes one function in the app's own folder,
``app/<app>/looking.py``::

    from app.looking import Look, thing

    @thing("note")
    async def note(db, user, id: str) -> Look | None:
        ...load it the way the app's own page does (its rights check)...
        return Look("a checklist called …", tools=("read_note", "add_to_note"))

and its module in :data:`SOURCES`. ``None`` (or any error) means the person
can't open it: the model is told only that, without a name.

Three rules:

* **Rooms, the Porch and Passwords give nothing** (:data:`CLOSED`). A
  reference to one is dropped before it is saved, whatever the browser sent.
* **Somebody else's words don't come in this way.** A thing another person
  wrote (a shared note, an email, a file's text) is named by what it is and
  its id; the model opens it with that app's own chat tool, which marks the
  turn as having read outside content (``chat/tools/base.py``). So being
  beside a page never changes what a turn may do, and never brings an
  instruction from outside.
* **The rights are checked now**, each time: a thing that was unshared while
  its page stayed open says nothing more.
"""
from __future__ import annotations

import importlib
import logging
import re
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

logger = logging.getLogger("promptly.looking")

# Never read by AI (owner rules): not what's in them, nor which room, person
# or login is open. ``kinds`` too, so no other app's name gets one through.
CLOSED = frozenset({"rooms", "room", "dm", "message", "porch", "post", "story", "passwords", "password", "vault", "login"})

# How much of one thing the model is shown.
MAX_CHARS = 24_000


class LookingAt(BaseModel):
    """What the panel sends. Nothing else is accepted, so a page can't send
    its text, or a name, by accident."""

    model_config = ConfigDict(extra="forbid")

    app: str = Field(min_length=1, max_length=40, pattern=r"^[a-z][a-z0-9_-]*$")
    kind: str | None = Field(default=None, max_length=40, pattern=r"^[a-z][a-z0-9_-]*$")
    id: str | None = Field(default=None, max_length=300)


@dataclass(frozen=True)
class Look:
    """One open thing, for the model."""

    # Finishes "They have open: …". What it is, its id, and (only when it's
    # the person's own words) what's in it.
    says: str
    # Chat tools this thing calls for, so the first answer has them.
    tools: tuple[str, ...] = ()
    # The app keeps this from other chats and from memory (a journal).
    private: bool = False
    # An app file (``app/items``): the tools may do here what the app's page can.
    item: uuid.UUID | None = None
    # One of their mailboxes: ``mail_search`` looks there first.
    mailbox: uuid.UUID | None = None


Describe = Callable[[AsyncSession, User, str], Awaitable["Look | None"]]

# kind of thing -> the module whose ``@thing`` describes it.
SOURCES: dict[str, str] = {
    "item": "app.items.looking",
    "contact": "app.items.looking",
    "note": "app.notes.looking",
    "event": "app.calendars.looking",
    "mail": "app.mail.looking",
    "mailbox": "app.mail.looking",
    "file": "app.files.looking",
    "folder": "app.files.looking",
    "form": "app.forms.looking",
    "study": "app.study.looking",
    "album": "app.photos.looking",
}

_THINGS: dict[str, Describe] = {}


def thing(*kinds: str) -> Callable[[Describe], Describe]:
    def keep(fn: Describe) -> Describe:
        for k in kinds:
            if k in CLOSED:
                raise ValueError(f"{k} is never shown to the assistant")
            _THINGS[k] = fn
        return fn

    return keep


@dataclass(frozen=True)
class Page:
    """An app with nothing particular open."""

    says: str
    tools: tuple[str, ...] = ()


# The app's id in the dock -> what the person is looking at. An app that isn't
# here says nothing about its page.
PAGES: dict[str, Page] = {
    "today": Page("Today, their own overview of the day", ("my_day",)),
    "chat": Page("their list of chats"),
    "calendar": Page("their calendar", ("calendar_events", "calendar_add_event", "calendar_change_event")),
    "notes": Page("their notes", ("find_notes", "read_note", "create_note")),
    "mail": Page("their email", ("mail_search", "mail_read")),
    "files": Page("their files", ("list_my_files", "read_file", "propose_file_changes")),
    "photos": Page("their photos", ("search_photos",)),
    "maps": Page("Maps", ("maps_search", "maps_directions")),
    "places": Page("Places, everywhere they've been or saved", ("search_apps", "timeline_visits")),
    "home": Page("Home, the lights and devices in their house", ("home_devices", "home_control")),
    "forms": Page("their forms", ("draft_form", "read_form_responses")),
    "clock": Page("the Clock: timers, alarms and world times"),
    "workout": Page("their Workout app (`workout`)", ("my_training", "read_item", "use_item")),
    "study": Page("Study, where an AI teacher gives them lessons", ("my_study",)),
    "workspaces": Page("their workspaces"),
    "automations": Page("AI tasks: things Promptly does for them on a schedule"),
    "people": Page("the page about one person they know", ("find_person", "everything_about")),
    "apps": Page("the Apps page, where apps are added"),
    "settings": Page("Settings"),
    "trash": Page("the Trash"),
    "search": Page("search results", ("search_apps",)),
}


def _page(app: str) -> Page | None:
    page = PAGES.get(app)
    if page is not None:
        return page
    from app.items.registry import get_spec

    spec = get_spec(app)
    return Page(f"their {spec.name} app (`{spec.kind}`)", ("read_item", "use_item")) if spec is not None else None


def clean(ref: LookingAt | None) -> dict[str, str] | None:
    """The reference as it is saved with the question, or None when there is
    nothing the assistant may know."""
    if ref is None or ref.app in CLOSED or (ref.kind or "") in CLOSED or _page(ref.app) is None:
        return None
    out = {"app": ref.app}
    if ref.kind and ref.id and ref.kind in SOURCES:
        out |= {"kind": ref.kind, "id": ref.id}
    return out


async def look(db: AsyncSession, user: User, ref: Any) -> Look | None:
    """What to tell the model about a saved reference; None: nothing."""
    try:
        got = clean(LookingAt.model_validate(ref)) if isinstance(ref, dict) else None
    except ValueError:
        return None
    if got is None:
        return None
    page = _page(got["app"])
    if page is None:
        return None
    if "kind" not in got:
        return Look(page.says, tools=page.tools)
    seen = None
    try:
        importlib.import_module(SOURCES[got["kind"]])
        async with db.begin_nested():
            seen = await _THINGS[got["kind"]](db, user, got["id"])
    except Exception:  # noqa: BLE001 — not found, not theirs, or broken: all the same here
        logger.info("looking at: a %s couldn't be described", got["kind"], exc_info=True)
    if seen is None:
        return Look(f"{page.says}. What they had open there can't be opened any more (deleted, or no longer shared with them)", tools=page.tools)
    return Look(seen.says[:MAX_CHARS], tools=(*seen.tools, *(t for t in page.tools if t not in seen.tools)), private=seen.private, item=seen.item, mailbox=seen.mailbox)


def as_uuid(raw: str) -> uuid.UUID:
    return uuid.UUID(str(raw))


def one_line(text: Any, most: int = 200) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip()[:most]


__all__ = ["CLOSED", "Look", "LookingAt", "Page", "PAGES", "SOURCES", "as_uuid", "clean", "look", "one_line", "thing"]
