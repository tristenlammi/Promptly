"""The person's own apps, for the chat beside the page in Promptly for Windows.

That chat's model runs on the person's computer and its turns read web pages,
so nothing here trusts what it asks for (R-019):

* **A short list** (:data:`TOOLS`): Calendar, Notes and the item apps (Macros,
  Tasks, Budget…). Mail, Rooms, the timeline, memory and Files are not on it,
  and of the item apps not those in :data:`PRIVATE`.
* **Every change waits for a yes.** Each call is a turn that read outside
  content, so :func:`guard_write` holds it, and the answer is what to ask. The
  app shows that as a card; only its button sends ``allowed``, which the model
  has no way to set. What the card says is made here, from the real arguments;
  for an app's file, from a trial run on a copy that is thrown away.
* **An address in the arguments waits too**, also for a look: some actions
  open one, and an address can carry away what was read.

The tools are the ones Promptly's own chats use (``chat/tools``).

**The projects** (``place="projects"``): the Promptly plugin of the same app
hands these tools to an agent that works in a folder, and asks the person
itself. It reads repositories, so the rules above hold for it too. It gets the
tools one by one instead of in words, and three more: making a note, and
listing and reading Files, less what belongs to a private app."""
from __future__ import annotations

import asyncio
import copy
import json
import logging
import re
import uuid
from collections.abc import Collection
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.chat.tools.base import HoldForApproval, Tool, ToolContext, ToolError, ToolResult, TurnState

logger = logging.getLogger("promptly.clips.apps")

TOOLS = (
    "read_item", "use_item",
    "calendar_events", "calendar_free_times", "calendar_add_event", "calendar_change_event",
    "find_notes", "read_note", "add_to_note", "tick_note_items",
)
# For the agents of a project, in the order the person sees them, with what each is called there.
PROJECT_TOOLS = {
    "list_apps": "See which apps you have",
    "read_item": "Read one of your apps",
    "use_item": "Change something in an app",
    "calendar_events": "See your calendar",
    "calendar_free_times": "Find free time",
    "calendar_add_event": "Add to your calendar",
    "calendar_change_event": "Change an event",
    "find_notes": "Find notes",
    "read_note": "Read a note",
    "create_note": "Make a note",
    "add_to_note": "Add to a note",
    "tick_note_items": "Tick items in a note",
    "list_my_files": "List your files",
    "read_file": "Read a file",
}
LOOKS = frozenset({"list_apps", "read_item", "calendar_events", "calendar_free_times", "find_notes", "read_note", "list_my_files", "read_file"})
LIST_APPS = "List the person's Promptly app files (tasks, meals, budget, habits, workout, trips, recipes and others): title, app, kind and file_id."
# Not for a chat that reads web pages: health documents, a journal, other people's details.
PRIVATE = frozenset({"health", "journal", "contacts"})
PRIVATE_SAYS = "That app is private and isn't shared with this chat. The person can ask in a chat on the Promptly side."

MOST = 24_000
_URL = re.compile(r"https?:|www\.", re.I)
# An action says what it did; the card asks before it is done.
_DO = {
    "Logged": "Log", "Added": "Add", "Updated": "Update", "Deleted": "Delete", "Removed": "Remove", "Moved": "Move",
    "Planned": "Plan", "Saved": "Save", "Copied": "Copy", "Created": "Create", "Scheduled": "Schedule", "Made": "Make",
    "Archived": "Archive", "Restored": "Restore", "Set": "Set", "Renamed": "Rename", "Marked": "Mark", "Ticked": "Tick",
    "Completed": "Complete", "Postponed": "Postpone", "Changed": "Change",
}


def _tool(name: str, names: Collection[str] = TOOLS) -> Tool:
    from app.chat.tools.registry import get_tool

    tool = get_tool(name) if name in names else None
    if tool is None:
        raise ToolError(f"There is no such tool. There are: {', '.join(names)}.")
    return tool


def for_projects() -> list[dict[str, Any]]:
    """The tools for a project's agents, each with its arguments."""
    out = []
    for name, title in PROJECT_TOOLS.items():
        tool = None if name == "list_apps" else _tool(name, PROJECT_TOOLS)
        out.append({
            "name": name, "title": title, "looks": name in LOOKS,
            # It has no list_my_items: that one would name the private apps too.
            "description": tool.description.replace("list_my_items", "list_apps") if tool else LIST_APPS,
            "parameters": tool.parameters if tool else {"type": "object", "properties": {}},
        })
    return out


async def _app_files(db: AsyncSession, user: User) -> str:
    from app.items import service
    from app.items.registry import get_spec

    files = []
    for f, d in (await service.list_items(db, user, None, recent=True))[:60]:
        spec = get_spec(d.kind)
        if spec is not None and d.kind not in PRIVATE:
            files.append(f"- {service.title_of(f)}: {spec.name} (kind {d.kind}), file_id {f.id}")
    return "The person's app files:\n" + ("\n".join(files) or "(none yet: they add apps on the Promptly side, under Apps)")


async def about(db: AsyncSession, user: User) -> str:
    """What there is: the tools with their arguments, and the person's app files."""
    tools = [
        f"- {t.name}: {t.description}\n  args: {json.dumps(t.parameters, separators=(',', ':'), ensure_ascii=False)}"
        for t in map(_tool, TOOLS)
    ]
    return (
        await _app_files(db, user)
        + "\n\nTo use one: read_item with its file_id (what is in it, and its actions with their parameters), then use_item."
        + "\n\nTools:\n" + "\n".join(tools)
    )


def _has_url(value: Any) -> bool:
    if isinstance(value, dict):
        return any(_has_url(v) for v in value.values())
    if isinstance(value, list):
        return any(_has_url(v) for v in value)
    return isinstance(value, str) and bool(_URL.search(value))


def _details(value: Any, said: str, key: str = "") -> list[str]:
    """The words in an action's arguments that the title doesn't have: a time, a note, the
    names behind "3 tasks". Nothing is changed that the card is silent about."""
    if isinstance(value, dict):
        return [w for k, v in value.items() for w in _details(v, said, str(k))]
    if isinstance(value, list):
        return [w for v in value for w in _details(v, said, key)]
    if not isinstance(value, str) or key == "id" or key.endswith(("_id", "_ids")):
        return []
    words = " ".join(value.split())
    return [words[:120]] if words and words.lower() not in said.lower() else []


async def _named_file(ctx: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    """The arguments with the file pinned by its id, if it is one this chat may see."""
    from app.chat.tools.items import _find

    row, doc, _access = await _find(ctx, args)
    if doc.kind in PRIVATE:
        raise ToolError(PRIVATE_SAYS)
    return {**args, "file_id": str(row.id)}


def _private_files() -> str:
    """SQL: a file ``f`` that Files may not show an agent. An app's own file (it is read as an
    app, where the private ones are refused), and what is kept in a private app's folder."""
    from app.items.registry import get_spec

    specs = [s for s in map(get_spec, sorted(PRIVATE)) if s is not None]
    names = ", ".join("'" + n.replace("'", "''") + "'" for s in specs for n in (s.name, *s.was))
    return f"""(f.source_kind = 'item' OR f.folder_id IN (
        WITH RECURSIVE private(id) AS (
            SELECT c.id FROM file_folders AS c JOIN file_folders AS a ON a.id = c.parent_id
            WHERE a.system_kind = 'apps' AND c.name IN ({names or "''"})
            UNION
            SELECT c.id FROM file_folders AS c JOIN private ON c.parent_id = private.id
        ) SELECT id FROM private))"""


async def _files(ctx: ToolContext, name: str, args: dict[str, Any]) -> ToolResult:
    """``list_my_files`` and ``read_file`` as the chats have them, without the private ones and
    without what Files itself doesn't list (transcripts, what people sent in with a form)."""
    from app.chat.tools.files import ListMyFilesTool, ReadFileTool
    from app.files.finder import listing_where

    if name == "list_my_files":
        tool = ListMyFilesTool()
        tool.without = _private_files()
        return await tool.run(ctx, args)
    try:
        fid = uuid.UUID(str(args.get("file_id") or ""))
    except ValueError as e:
        raise ToolError("`file_id` must be a file id, from list_my_files.") from e
    may = await ctx.db.scalar(
        text(f"SELECT 1 FROM files AS f WHERE f.id = :fid AND {listing_where('f')} AND NOT coalesce({_private_files()}, false)"),
        {"fid": str(fid), "ff_reader": str(ctx.user.id)},
    )
    if not may:
        raise ToolError("There is no such file that is shared with you here. An app's file is read with read_item.")
    return await ReadFileTool().run(ctx, args)


async def _question(ctx: ToolContext, name: str, args: dict[str, Any]) -> dict[str, str]:
    from app.chat.holds import ask

    asked, problem = await ask(ctx.db, ctx.user, name, args)
    if problem:
        raise ToolError(problem)
    if name != "use_item":
        return {"title": asked, "text": ""}

    from app.chat.tools.items import _find
    from app.items import service
    from app.items.registry import get_spec
    from app.items.spec import ActionError

    row, doc, _access = await _find(ctx, args)
    spec = get_spec(doc.kind)
    where = f"In {service.title_of(row)}."
    if spec is None or _has_url(args.get("args")):
        return {"title": asked, "text": where}
    try:
        out = await service.run_action(
            service.make_context(ctx.db, ctx.user, row.id, spec), spec, copy.deepcopy(doc.data), str(args.get("action")), args.get("args") or {}
        )
    except (ActionError, service.ItemError) as e:
        # Better the model puts it right than that the person agrees to what can't be done.
        raise ToolError(str(e)) from e
    first, _, rest = out.summary.strip().rstrip(".").partition(" ")
    title = f"{_DO[first]} {rest}?" if first in _DO and rest else asked
    more = ", ".join(dict.fromkeys(_details(args.get("args"), title)))
    more = more if len(more) <= 300 else more[:299] + "…"
    return {"title": title, "text": f"{where}\n{more}" if more else where}


async def run(db: AsyncSession, user: User, name: str, args: dict[str, Any], *, allowed: bool, projects: bool = False) -> dict[str, Any]:
    """``{"text", "href"}``, or ``{"ask": {"title", "text"}}`` when the person
    has to say yes first. :class:`ToolError` is for the model to read."""
    from app.chat.tools.validation import ToolArgsInvalid, validate_tool_args

    if projects and name in ("", "list_apps"):
        out = {"text": await _app_files(db, user), "href": None}
        return out if name else {**out, "tools": for_projects()}
    if not name:
        return {"text": await about(db, user), "href": None}
    tool = _tool(name, PROJECT_TOOLS if projects else TOOLS)
    try:
        validate_tool_args(tool.parameters, args)
    except ToolArgsInvalid as e:
        raise ToolError(f"Invalid arguments: {e}") from e
    turn = TurnState(untrusted=True, user_approved=allowed)
    # People are found among the accounts here, never in their contacts (PRIVATE).
    turn["accounts_only"] = True
    ctx = ToolContext(db=db, user=user, conversation_id=uuid.uuid4(), user_message_id=uuid.uuid4(), turn=turn)
    try:
        async with asyncio.timeout(tool.timeout_seconds or 20.0):
            if name in ("read_item", "use_item"):
                args = await _named_file(ctx, args)
            try:
                if name == "use_item" and not allowed and _has_url(args.get("args")):
                    raise HoldForApproval("opening an address")
                files = name in ("list_my_files", "read_file")
                result = await (_files(ctx, name, args) if files else tool.run(ctx, args))
            except HoldForApproval:
                # Exact things first ("the dentist" → that event), so the card says what runs.
                args = await tool.settle(ctx, args)
                asked = await _question(ctx, name, args)
                await db.rollback()
                return {"ask": asked}
            await db.commit()
    except TimeoutError as e:
        await db.rollback()
        raise ToolError("It took too long.") from e
    href = (result.meta or {}).get("url")
    return {"text": result.content[:MOST], "href": href if isinstance(href, str) and href.startswith("/") else None}
