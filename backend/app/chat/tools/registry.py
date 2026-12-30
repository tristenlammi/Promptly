"""Tool registry — one source of truth for "which tools exist".

Concrete tool modules register themselves at import time by appending to
the module-level ``REGISTRY`` list. The chat router asks for the OpenAI
JSON for the live set, then dispatches by name when the model picks
one. Keeping the registry a plain list (rather than a dict keyed by
name) lets the chat router preserve a deterministic order across
``tools[]`` payloads, which some providers cache on.

A chat isn't sent all of them: each tool says in its own file which messages
need it, and ``select.py`` picks. A new tool is one file and one line here.
"""
from __future__ import annotations

from typing import Any

from app.chat.tools.base import Tool
from app.chat.tools.maps import MapsChargersTool, MapsDirectionsTool, MapsSearchTool, TimelineDayTool, TimelineVisitsTool
from app.chat.tools.calendar import CalendarAddEventTool, CalendarChangeEventTool, CalendarEventsTool, CalendarFreeTimesTool
from app.chat.tools.booking import BookAppointmentTool
from app.chat.tools.crossapp import FindPersonTool, MyDayTool, PostToRoomTool, SearchAppsTool
from app.chat.tools.deep_research import DeepResearchTool
from app.chat.tools.echo import EchoTool
from app.chat.tools.fetch_url import FetchUrlTool
from app.chat.tools.forms import DraftFormTool, ReadFormResponsesTool
from app.chat.tools.mail import MailDraftReplyTool, MailReadTool, MailReplyTool, MailSearchTool
from app.chat.tools.files import ListMyFilesTool, ProposeFileChangesTool, ReadFileTool
from app.chat.tools.generate_image import GenerateImageTool
from app.chat.tools.generate_pdf import GeneratePdfTool
from app.chat.tools.items import ChangeItemTool, ListMyItemsTool, ReadItemTool, UseItemTool
from app.chat.tools.recipes import SaveRecipeTool
from app.chat.tools.memory import ForgetTool, RecallTool, RememberTool
from app.chat.tools.past_chats import SearchPastChatsTool
from app.chat.tools.photos import InspectPhotosTool, ProposePhotoActionTool, RefinePhotoResultsTool, SearchPhotosTool
from app.chat.tools.query_board import QueryBoardCardsTool
from app.chat.tools.read_workspace_item import ReadWorkspaceItemTool
from app.chat.tools.run_agents import RunAgentsTool
from app.chat.tools.search_my_files import SearchMyFilesTool
from app.chat.tools.web_search import WebSearchTool
from app.chat.tools.notes import (  # Notes
    AddToNoteTool,
    ChangeNoteTool,
    CreateNoteTool,
    FindNotesTool,
    ReadNoteTool,
    RemindAboutNoteTool,
    ShareNoteTool,
    TickNoteItemsTool,
)
from app.chat.tools.workspace_write import (
    ProposeBoardCardsTool,
    ProposeBoardUpdatesTool,
    ProposeWorkspaceNoteTool,
)

# NOTE: ``AttachDemoFileTool`` used to sit between ``EchoTool`` and
# ``GeneratePdfTool``. It was the Phase A1 smoke-test for the
# attachment plumbing and has been retired from the registry because
# models were invoking it for real user requests (e.g. "build me a
# website") — the tool hard-forces a ``.txt`` extension, so HTML ended
# up as an un-previewable text blob. Code output belongs inline as a
# markdown fence (caught by the Code Artifact side panel) and
# documents belong in ``generate_pdf``; there is no longer any user
# need for a generic "attach an arbitrary text file" tool. The class
# is kept in ``attach_demo.py`` purely as reference + in case a future
# test wants to re-register it locally.
REGISTRY: list[Tool] = [
    EchoTool(),
    GeneratePdfTool(),
    GenerateImageTool(),
    WebSearchTool(),
    FetchUrlTool(),
    # Answers from the user's own files (category "drive", WP-5.2) —
    # advertised when they turned AI search of their Drive on.
    SearchMyFilesTool(),
    # Find, open and organise files (category "files", WP-5.3) — with the
    # Tools toggle, in any chat; changes go through a proposal card.
    ListMyFilesTool(),
    ReadFileTool(),
    ProposeFileChangesTool(),
    # Parallel research sub-agents (category "agents") — advertised only
    # when Tools AND web search are both on, since each sub-agent's tool
    # set is search-only.
    RunAgentsTool(),
    # Full multi-angle web investigation (category "agents") — the model
    # can launch the Deep Research pipeline itself and synthesise inline
    # from the returned cited evidence.
    DeepResearchTool(),
    # Workspace write-back proposals (Batch 4.1) — category
    # "workspace_write": only advertised to current members who can write.
    ProposeWorkspaceNoteTool(),
    ProposeBoardCardsTool(),
    # Edit existing cards (status/priority/due) — the update half of the
    # board write-back, e.g. "mark the in-progress cards done".
    ProposeBoardUpdatesTool(),
    # Read-back: open a workspace item's full content on demand (Track 1 P3).
    # Category "workspace": current members only (any role).
    ReadWorkspaceItemTool(),
    # Structured board queries — count/filter cards for real (Track 1 P4).
    QueryBoardCardsTool(),
    # Memory writes (category "memory") — the model's own hands on the
    # cross-chat memory store. Advertised when the user has memory on AND
    # tools enabled; see the category resolution in ``chat/router.py``.
    RememberTool(),
    ForgetTool(),
    RecallTool(),
    SearchPastChatsTool(),
    # Ask your photos (category "photos", PH-4) — with the Tools toggle, for
    # anyone with a photo library.
    SearchPhotosTool(),
    RefinePhotoResultsTool(),
    InspectPhotosTool(),
    # Albums, sharing, relationships from a chat — proposals only.
    ProposePhotoActionTool(),
    # Item Store files (category "items"): workout log, budget, habits… —
    # read them and run their actions from any chat.
    ListMyItemsTool(),
    ReadItemTool(),
    UseItemTool(),
    # Only in the app that's open beside the Ask panel (app/looking).
    ChangeItemTool(),
    SaveRecipeTool(),
    # Mail (category "mail"): search and read, and a draft for the person to send.
    # mail_reply is the phone's: it waits for a spoken yes, and Chat never gets it.
    MailSearchTool(),
    MailReadTool(),
    MailDraftReplyTool(),
    MailReplyTool(),
    # The calendar (category "calendar"): read events the user can see, add
    # and change them — with the Tools toggle, for everyone.
    CalendarEventsTool(),
    CalendarAddEventTool(),
    CalendarChangeEventTool(),
    CalendarFreeTimesTool(),
    # Booking an appointment on a place's own website (category "booking").
    BookAppointmentTool(),
    # Across the apps (category "apps", with the Tools toggle for everyone):
    # the day/week overview, people, and a search over the everyday apps.
    MyDayTool(),
    MapsSearchTool(),
    MapsDirectionsTool(),
    MapsChargersTool(),
    TimelineDayTool(),
    TimelineVisitsTool(),
    FindPersonTool(),
    SearchAppsTool(),
    # Rooms (category "rooms"): for people in a space or conversation.
    PostToRoomTool(),
    # Forms (category "apps"): a draft form to check and send, and a form's
    # answers (other people's words — outside content).
    DraftFormTool(),
    ReadFormResponsesTool(),
    # Notes (category "notes", app/notes): find, read, make, add to, tick —
    # with the Tools toggle, for everyone. Writes go through guard_write.
    FindNotesTool(),
    ReadNoteTool(),
    CreateNoteTool(),
    AddToNoteTool(),
    TickNoteItemsTool(),
    ChangeNoteTool(),
    RemindAboutNoteTool(),
    ShareNoteTool(),
]

# Talk (WP-T3): the phone's own actions (timer, alarm, call, text, open an
# app, directions), category "device". Offered only on a spoken turn whose
# phone said it can do them (``hello.caps``); see ``app/talk/tools.py``
# and ``device.py``.
from app.chat.tools.device import DEVICE_TOOLS  # noqa: E402

REGISTRY.extend(DEVICE_TOOLS)
# Talk phase 2: the trip's tools (category "trip"), only on a spoken turn with a trip running.
from app.chat.tools.trip import DRIVE_TOOLS  # noqa: E402

REGISTRY.extend(DRIVE_TOOLS)
# Talk phase 2: "send that to my phone" (category "talk").
from app.chat.tools.talk_phone import TALK_PHONE_TOOLS  # noqa: E402

REGISTRY.extend(TALK_PHONE_TOOLS)
# Promptly Home (category "home"): the person's own home, for anyone in one.
from app.chat.tools.home import HOME_TOOLS  # noqa: E402

REGISTRY.extend(HOME_TOOLS)
# Who has joined and what's left to set up (category "family"): admins, and people still getting set up.
from app.chat.tools.family import FAMILY_TOOLS  # noqa: E402

REGISTRY.extend(FAMILY_TOOLS)

# Everything about a trip, event or person in one go (category "apps").
from app.chat.tools.together import EverythingAboutTool  # noqa: E402

REGISTRY.append(EverythingAboutTool())

# Whole jobs in one call: tasks by their words, telling someone, a new email.
from app.chat.tools.habits import MyHabitsTool  # noqa: E402
from app.chat.tools.study import MyStudyTool  # noqa: E402
from app.chat.tools.money import MyMoneyTool  # noqa: E402
from app.chat.tools.mail import MailWriteTool  # noqa: E402
from app.chat.tools.people import TellPersonTool  # noqa: E402
from app.chat.tools.tasks import MyTasksTool  # noqa: E402
from app.chat.tools.training import MyTrainingTool  # noqa: E402

REGISTRY.extend([MyTasksTool(), MyHabitsTool(), MyStudyTool(), MyMoneyTool(), MyTrainingTool(), TellPersonTool(), MailWriteTool()])
# What else there is, when a message was sent without the tool it needed
# (category "more", app/chat/tools/select.py). Only the chat router offers it.
from app.chat.tools.more import MoreTools  # noqa: E402

REGISTRY.append(MoreTools())

# Quick name -> instance lookup so dispatch isn't an O(n) scan over the
# registry on every model-emitted call. Built once at import time and
# kept private so callers go through ``get_tool`` and we have one place
# to add NotFound logging or feature-flag gating later.
_BY_NAME: dict[str, Tool] = {t.name: t for t in REGISTRY}


def get_tool(name: str) -> Tool | None:
    """Return the registered tool with ``name`` or None."""
    return _BY_NAME.get(name)


def list_openai_tools(
    categories: set[str] | None = None,
) -> list[dict[str, Any]]:
    """OpenAI-format ``tools[]`` payload for the requested categories.

    ``categories=None`` returns every registered tool (legacy callers
    + admin / debug paths). The chat router passes a concrete set —
    e.g. ``{"artefact", "search"}`` when both the Tools toggle and
    web-search are on, ``{"search"}`` when search is auto/always but
    artefact tools are off, etc. Categories the model didn't opt into
    are simply not advertised, so it can't call them.
    """
    if categories is None:
        return [t.to_openai_schema() for t in REGISTRY]
    return [
        t.to_openai_schema()
        for t in REGISTRY
        if (getattr(t, "category", "artefact") in categories)
    ]


def tools_in(categories: set[str]) -> list[Tool]:
    """Return registered Tool *instances* for the given categories.

    Used by the tool-aware system prompt builder so it doesn't have to
    re-inspect the OpenAI schema dicts to figure out which prompt
    hints belong on screen this turn.
    """
    return [
        t
        for t in REGISTRY
        if (getattr(t, "category", "artefact") in categories)
    ]


# Tools whose activity is never surfaced in the UI (see ``Tool.silent``).
SILENT_TOOL_NAMES: frozenset[str] = frozenset(
    t.name for t in REGISTRY if getattr(t, "silent", False)
)


__all__ = [
    "REGISTRY",
    "SILENT_TOOL_NAMES",
    "get_tool",
    "list_openai_tools",
    "tools_in",
]
