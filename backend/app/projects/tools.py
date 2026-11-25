"""What a Projects agent can do. The whole list is here and it is closed.

Nothing from chat is offered to a Projects agent: no mail, notes, files,
calendar, web, memory, rooms or home tools. An agent can read and change the
project folder and run commands there (all of that happens in the sandbox
on the owner's computer, through the runner), and it can write to two small
lists kept on the server: the decisions log and the open-work list.

Each tool is a chat ``Tool`` so its arguments are described and validated the
same way (``validate_tool_args``), but none of them runs through the chat
dispatcher: ``engine.py`` turns a call into ONE request to the runner (the
``op`` below) or one small database write.

Runner ops used here (protocol 2, see ``relay.py`` and OVERVIEW)::

    fs.read       {path, start_line?, max_lines?, max_chars}
    fs.read_many  {files:[{path, start_line?, max_lines?}], max_chars}
    fs.list_tree  {path?, depth?, max_entries}
    fs.search     {query, regex?, path?, glob?, case?, context?, max_matches}
    fs.write      {path, text, if_hash?}
    fs.edit       {path, old, new, all?, if_hash?}
    proc.run      {command, timeout_s, head_chars, tail_chars}

What comes back is text from files and from programs: data, never
instructions to this server. It is handed to the model as the tool's result
and to nothing else.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from app.chat.tools.base import Tool, ToolContext, ToolResult
from app.chat.tools.validation import ToolArgsInvalid, validate_tool_args

from . import scrub

# How much of one result the model is given. The runner cuts to these; the
# server cuts again in case a runner doesn't.
READ_CHARS = 60_000
OUT_HEAD_CHARS = 4_000
OUT_TAIL_CHARS = 12_000
MAX_RESULT_CHARS = 80_000
MAX_WRITE_CHARS = 400_000
DEFAULT_COMMAND_S = 120
MAX_COMMAND_S = 1800

_PATH = {"type": "string", "minLength": 1, "maxLength": 400, "description": "Path inside the project folder, with forward slashes, like src/app.py."}


class _ProjectTool(Tool):
    """A tool the engine runs itself (never the chat dispatcher)."""

    category = "projects"
    # The runner op this becomes; None for the two server-side lists.
    op: str | None = None
    # Changes files (or may): what the evidence rules call "a change".
    changes: bool = False
    timeout_s: float = 60.0

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:  # pragma: no cover
        raise RuntimeError("Projects tools are run by the Projects engine.")

    def op_args(self, args: dict[str, Any]) -> dict[str, Any]:
        return dict(args)


class ReadFile(_ProjectTool):
    name = "read_file"
    op = "fs.read"
    description = "Read a text file in the project folder. For a long file give start_line and max_lines to read part of it."
    parameters = {
        "type": "object",
        "properties": {
            "path": _PATH,
            "start_line": {"type": "integer", "minimum": 1, "description": "First line to read (1 is the first line)."},
            "max_lines": {"type": "integer", "minimum": 1, "maximum": 5000},
        },
        "required": ["path"],
        "additionalProperties": False,
    }

    def op_args(self, args: dict[str, Any]) -> dict[str, Any]:
        return {**args, "max_chars": READ_CHARS}


class ReadFiles(_ProjectTool):
    name = "read_files"
    op = "fs.read_many"
    description = "Read several files (or parts of files) in one go. Faster than one read_file per file."
    parameters = {
        "type": "object",
        "properties": {
            "files": {
                "type": "array",
                "minItems": 1,
                "maxItems": 20,
                "items": {
                    "type": "object",
                    "properties": {
                        "path": _PATH,
                        "start_line": {"type": "integer", "minimum": 1},
                        "max_lines": {"type": "integer", "minimum": 1, "maximum": 5000},
                    },
                    "required": ["path"],
                    "additionalProperties": False,
                },
            }
        },
        "required": ["files"],
        "additionalProperties": False,
    }

    def op_args(self, args: dict[str, Any]) -> dict[str, Any]:
        return {"files": args["files"], "max_chars": READ_CHARS}


class ListFiles(_ProjectTool):
    name = "list_files"
    op = "fs.list_tree"
    description = "List the files and folders in the project folder, or under one folder in it. Ignored files (like node_modules) are left out."
    parameters = {
        "type": "object",
        "properties": {
            "path": {"type": "string", "maxLength": 400, "description": "A folder inside the project. Leave out for the top."},
            "depth": {"type": "integer", "minimum": 1, "maximum": 8, "description": "How many levels down to list. Default 3."},
        },
        "additionalProperties": False,
    }

    def op_args(self, args: dict[str, Any]) -> dict[str, Any]:
        return {"path": args.get("path", ""), "depth": args.get("depth", 3), "max_entries": 2000}


class SearchFiles(_ProjectTool):
    name = "search_files"
    op = "fs.search"
    description = "Search the text of the project's files. Gives each matching line with its file and line number."
    parameters = {
        "type": "object",
        "properties": {
            "query": {"type": "string", "minLength": 1, "maxLength": 400},
            "regex": {"type": "boolean", "description": "Treat query as a regular expression. Default false."},
            "path": {"type": "string", "maxLength": 400, "description": "Only under this folder."},
            "glob": {"type": "string", "maxLength": 120, "description": "Only files matching this pattern, like *.py."},
            "case": {"type": "boolean", "description": "Match upper and lower case exactly. Default false."},
            "context": {"type": "integer", "minimum": 0, "maximum": 5, "description": "Lines to show around each match."},
        },
        "required": ["query"],
        "additionalProperties": False,
    }
    timeout_s = 90.0

    def op_args(self, args: dict[str, Any]) -> dict[str, Any]:
        return {**args, "max_matches": 200}


class WriteFile(_ProjectTool):
    name = "write_file"
    op = "fs.write"
    changes = True
    description = "Create a file, or replace everything in one, with the text given. To change part of a file use edit_file."
    parameters = {
        "type": "object",
        "properties": {"path": _PATH, "text": {"type": "string", "maxLength": MAX_WRITE_CHARS}},
        "required": ["path", "text"],
        "additionalProperties": False,
    }


class EditFile(_ProjectTool):
    name = "edit_file"
    op = "fs.edit"
    changes = True
    description = (
        "Change part of a file: replace the exact text in old with new. old must appear in the file exactly once "
        "(include a few lines around it), unless all is true. Read the file first."
    )
    parameters = {
        "type": "object",
        "properties": {
            "path": _PATH,
            "old": {"type": "string", "minLength": 1, "maxLength": MAX_WRITE_CHARS},
            "new": {"type": "string", "maxLength": MAX_WRITE_CHARS},
            "all": {"type": "boolean", "description": "Replace every place old appears. Default false."},
        },
        "required": ["path", "old", "new"],
        "additionalProperties": False,
    }


class RunCommand(_ProjectTool):
    name = "run_command"
    op = "proc.run"
    changes = True
    description = (
        "Run a shell command in the project's sandbox, from the project folder, and wait for it to end. "
        "Gives the exit code and the output (the start and the end of it when it is long). "
        "Not for programs that never end, like a dev server."
    )
    parameters = {
        "type": "object",
        "properties": {
            "command": {"type": "string", "minLength": 1, "maxLength": 4000},
            "timeout_s": {"type": "integer", "minimum": 1, "maximum": MAX_COMMAND_S, "description": f"Seconds before it is stopped. Default {DEFAULT_COMMAND_S}."},
        },
        "required": ["command"],
        "additionalProperties": False,
    }

    def op_args(self, args: dict[str, Any]) -> dict[str, Any]:
        return {
            "command": args["command"],
            "timeout_s": int(args.get("timeout_s") or DEFAULT_COMMAND_S),
            "head_chars": OUT_HEAD_CHARS,
            "tail_chars": OUT_TAIL_CHARS,
        }


class RecordDecision(_ProjectTool):
    name = "record_decision"
    description = (
        "Write one short line into the project's decisions log, for a choice that later work must keep to "
        "(\"use pnpm\", \"API errors are RFC 7807\"). The log is shown to you at every step from then on."
    )
    parameters = {
        "type": "object",
        "properties": {"text": {"type": "string", "minLength": 3, "maxLength": 400}},
        "required": ["text"],
        "additionalProperties": False,
    }


class SetOpenWork(_ProjectTool):
    name = "set_open_work"
    description = (
        "Keep the project's list of what is still to do. add: new things to do. done: the numbers of things now finished. "
        "The list is shown to you at every step, in this prompt and later ones."
    )
    parameters = {
        "type": "object",
        "properties": {
            "add": {"type": "array", "maxItems": 20, "items": {"type": "string", "minLength": 3, "maxLength": 300}},
            "done": {"type": "array", "maxItems": 50, "items": {"type": "integer", "minimum": 1}},
        },
        "additionalProperties": False,
    }


TOOLS: dict[str, _ProjectTool] = {
    t.name: t
    for t in (ReadFile(), ReadFiles(), ListFiles(), SearchFiles(), WriteFile(), EditFile(), RunCommand(), RecordDecision(), SetOpenWork())
}


def schemas() -> list[dict[str, Any]]:
    return [t.to_openai_schema() for t in TOOLS.values()]


@dataclass
class Parsed:
    tool: _ProjectTool | None
    args: dict[str, Any]
    # Words for the model when the call can't be run as asked.
    error: str | None = None
    # ``bad_call``: malformed. ``hidden_value``: well-formed, but it would write a hidden-secret mark into a file.
    code: str = "bad_call"


def parse(name: str, raw_arguments: str) -> Parsed:
    """A model's tool call, checked. Never raises."""
    tool = TOOLS.get(name)
    if tool is None:
        return Parsed(None, {}, f"There is no tool called {name[:60]!r}. The tools are: {', '.join(TOOLS)}.")
    try:
        args = json.loads(raw_arguments or "{}")
    except (ValueError, TypeError):
        return Parsed(tool, {}, "The arguments were not valid JSON. Call the tool again with a JSON object.")
    if not isinstance(args, dict):
        return Parsed(tool, {}, "The arguments must be a JSON object.")
    try:
        validate_tool_args(tool.parameters, args)
    except ToolArgsInvalid as e:
        return Parsed(tool, args, f"Those arguments are not right: {e}")
    extra = set(args) - set(tool.parameters.get("properties", {}))
    if extra:
        return Parsed(tool, args, f"Unknown argument: {sorted(extra)[0][:60]}.")
    if tool.name in ("write_file", "edit_file") and any(scrub.MARK in str(args.get(k) or "") for k in ("text", "old", "new")):
        return Parsed(
            tool,
            args,
            f"That text contains {scrub.MARK}, which stands for a value Promptly hid from you because it looks like a secret. "
            "It can't be written into a file (it would replace the real value) and it can't be matched (the file holds the real value). "
            "Change only lines that have no hidden value, and leave the others exactly alone.",
            code="hidden_value",
        )
    return Parsed(tool, args)


def clip(text: Any, limit: int) -> str:
    """Head and tail of ``text`` when it is longer than ``limit``."""
    s = text if isinstance(text, str) else ""
    if len(s) <= limit:
        return s
    head = limit // 4
    tail = limit - head
    return f"{s[:head]}\n[... {len(s) - limit} characters left out ...]\n{s[-tail:]}"


def _clip_deep(value: Any, limit: int) -> Any:
    if isinstance(value, str):
        return clip(value, limit)
    if isinstance(value, list):
        return [_clip_deep(v, limit) for v in value[:2000]]
    if isinstance(value, dict):
        return {str(k)[:80]: _clip_deep(v, limit) for k, v in list(value.items())[:200]}
    return value if isinstance(value, (int, float, bool)) or value is None else str(value)[:200]


def shape_result(data: Any) -> dict[str, Any]:
    """What a runner answered, cut to size. Whatever it sent, the result is
    plain JSON of bounded size; nothing in it is acted on by the server."""
    out = _clip_deep(data if isinstance(data, dict) else {"value": data}, READ_CHARS)
    raw = json.dumps(out, ensure_ascii=False)
    if len(raw) > MAX_RESULT_CHARS:
        out = {"cut": True, "text": clip(raw, MAX_RESULT_CHARS)}
    return out


def for_model(result: dict[str, Any]) -> str:
    """A step's stored result as the tool message the model reads."""
    return json.dumps(result, ensure_ascii=False, separators=(",", ":"))


__all__ = ["TOOLS", "Parsed", "clip", "for_model", "parse", "schemas", "shape_result"]
