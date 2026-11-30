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
import re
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
        "Not for programs that never end, like a dev server: a command that does not end holds you until its time runs out, "
        "so give timeout_s the few seconds a quick command should need. "
        "To try a server, do it all in ONE command: start it in the background with its output sent to a file, wait a second, "
        "test it, then stop it with a plain `kill $pid` (a background program ignores `kill -INT`) and do not `wait` for it. "
        "A test run that leaves a server or a timer open never ends either: close them in the tests."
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


def hang_hint(data: dict[str, Any], timeout_s: Any) -> str | None:
    """What to tell a model whose command was stopped because its time ran out, or None.
    Seen in tests again and again: a server started in the background and then waited for, or
    a test run that leaves a server open, sits for the whole two minutes, and the model then
    tries the same thing once more."""
    if not data.get("timed_out"):
        return None
    secs = int(timeout_s or DEFAULT_COMMAND_S)
    return (
        f"It had not ended after {secs} seconds and was stopped, with everything it started. Nearly always that is a program that never ends on its own: "
        "a server, a test run that leaves a server or a timer open, or a `wait` for a background program that ignored `kill -INT` (use a plain `kill`). "
        "Do not run the same command again as it is. Give timeout_s the few seconds it should need, and to try a server start it in the background "
        "with its output in a file, test it, and stop it with `kill $pid`, all in one command."
    )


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


class ReadAttachment(_ProjectTool):
    name = "read_attachment"
    description = (
        "Read again a file the owner attached to a message in this project, by its attachment id (given with the message, like 'attachment id 3f2a...'). "
        "Use it when a later request refers to an earlier attachment whose content is no longer in front of you. Gives a document's text; a picture can't be read this way."
    )
    parameters = {
        "type": "object",
        "properties": {"id": {"type": "string", "minLength": 8, "maxLength": 64, "description": "The attachment id."}},
        "required": ["id"],
        "additionalProperties": False,
    }


class PreviewServices(_ProjectTool):
    name = "preview_services"
    description = (
        "In a Docker project: list the compose services running in the project's sandbox, with each one's state, health and the ports it publishes. "
        "Use it after docker compose up -d to see what is up and which port the owner can preview (a published TCP port on 1024 or above). It starts nothing."
    )
    parameters = {
        "type": "object",
        "properties": {"dir": {"type": "string", "maxLength": 200, "pattern": "^[A-Za-z0-9._/-]*$", "description": "The folder inside the project that holds the compose file. Leave out for the project folder."}},
        "additionalProperties": False,
    }


_DOCKER_WORD = re.compile(r"(?:^|[\s;&|(`'\x22])(?:sudo\s+)?(docker|docker-compose)(?=\s|$)")
_DOCKER_MISSING = re.compile(r"docker(?:-compose)?: (?:command )?not found|docker(?:-compose)?['\"]?: No such file", re.I)


def docker_hint(command: str, data: dict[str, Any], *, can_ask: bool) -> str | None:
    """Words for the model when a command needed ``docker`` in a sandbox that
    has none because the project is not a Docker project. None: not that.
    Nothing is switched by this: only the owner can, and they are asked."""
    if not _DOCKER_WORD.search(command or ""):
        return None
    said = f"{data.get('head') or ''}\n{data.get('tail') or ''}"
    if data.get("exit") != 127 and not _DOCKER_MISSING.search(said):
        return None
    ask = (
        "If the work needs Docker, ask the owner with ask_owner whether to switch this project to a Docker project (they do it in the project's settings, \"This project uses Docker\"); do not try to install Docker or work around it."
        if can_ask
        else "If your job needs Docker, stop and say so in your closing words: the orchestrator must ask the owner to switch this project to a Docker project. Do not try to install Docker or work around it."
    )
    return "[Promptly] docker is not available here because this project is not a Docker project: its sandbox has no Docker. Only the owner can change that. " + ask


# ------------------------------------------------------------------ asking the owner
#
# Only the prompt's own agent has this (the orchestrator, or the lone agent of
# a project with no crew). A subagent reports to the orchestrator instead.
# What it opens is a row Promptly keeps (``asks.py``): the work it blocks is
# held back by code until the owner answers, whatever the agent then says.

MAX_ASK_QUESTIONS = 4


class ProposeCrew(_ProjectTool):
    name = "propose_crew"
    description = (
        "Propose a team (a crew) for this project to its owner, when the work would go better with one than with the setup the project has. "
        "Call it with no members first: it answers with the table of models the owner may use (id, price, context size, what each can be, and what the owner uses it for where they have said). "
        "Then call it with members: a tree with one orchestrator on top, each member with a short name of its own (\"UI builder\"), a role (builder, scout, reviewer, adviser), "
        "a model id from that table and nothing else, a few words on what to use it for, and instructions for it. Each member is one agent that does one job at a time: "
        "for work that should go on side by side, propose several members (the same model may be used for any number of them). "
        "A builder may have members reporting to it (parent = that builder's key). "
        "Nothing is saved and nothing runs from a proposal: the owner is shown the team and chooses to use it, change it, or keep the project as it is, "
        "and no work starts until they answer. Their answer is given to you as a message. Propose once, early, and only when it is worth the owner's time."
    )
    parameters = {
        "type": "object",
        "properties": {
            "why": {"type": "string", "description": "One or two plain sentences for the owner: why this team suits the work."},
            "members": {
                "type": "array",
                "maxItems": 16,
                "description": "The team. Leave out (or give an empty list) to be given the table of models the owner may use.",
                "items": {
                    "type": "object",
                    "properties": {
                        "key": {"type": "string", "description": "A short key of your own for this member, used by parent."},
                        "name": {"type": "string", "maxLength": 40, "description": "The member's name, as the owner will see it and as jobs are addressed to it: short and its own, for example \"UI builder\". Left out, it is given one (\"Builder 2\")."},
                        "parent": {"type": "string", "description": "The key of the builder this member reports to. Leave out: it reports to the orchestrator."},
                        "role": {"type": "string", "enum": ["orchestrator", "builder", "scout", "reviewer", "adviser"]},
                        "model": {"type": "string", "description": "A model id exactly as the table gives it. No other model can be used."},
                        "good_at": {"type": "string", "description": "One line on what to use this member for, for sending it the right jobs."},
                        "instructions": {"type": "string", "description": "What you want from this member, in plain words. Words only: they change no tool, budget or rule."},
                    },
                    "required": ["role", "model"],
                    "additionalProperties": False,
                },
            },
        },
        "additionalProperties": False,
    }


class AskOwner(_ProjectTool):
    name = "ask_owner"
    description = (
        "Ask the owner to decide something that is theirs to decide (what the product should do, a trade-off with a real cost, something that can't be undone, "
        "a preference you can't find in the project). Up to 4 questions in one call: ask everything you need at once, early. Each has a short title, the question "
        "in plain words, 2 to 4 options (a label and one line on what it leads to), the option you recommend, and what waits for the answer. "
        "Returns at once: the owner is shown the questions and answers when they can, and you are given each answer as a message. "
        "Not for things you can find out by reading the project, and not for permission for ordinary steps."
    )
    parameters = {
        "type": "object",
        "properties": {
            "questions": {
                "type": "array",
                "minItems": 1,
                "maxItems": MAX_ASK_QUESTIONS,
                "items": {
                    "type": "object",
                    "properties": {
                        "title": {"type": "string", "minLength": 3, "maxLength": 80, "description": "A few words, like 'Which database'."},
                        "question": {"type": "string", "minLength": 5, "maxLength": 600, "description": "The question in plain words, with what the owner needs to know to choose."},
                        "options": {
                            "type": "array",
                            "minItems": 2,
                            "maxItems": 4,
                            "items": {
                                "type": "object",
                                "properties": {
                                    "label": {"type": "string", "minLength": 1, "maxLength": 80},
                                    "leads_to": {"type": "string", "minLength": 1, "maxLength": 200, "description": "One line: what choosing this leads to."},
                                },
                                "required": ["label", "leads_to"],
                                "additionalProperties": False,
                            },
                        },
                        "recommended": {"type": "integer", "minimum": 1, "maximum": 4, "description": "The number of the option you recommend (1 is the first)."},
                        "allow_other": {"type": "boolean", "description": "Whether the owner may answer in their own words instead. Default true."},
                        "blocks": {
                            "type": "string",
                            "minLength": 3,
                            "maxLength": 300,
                            "description": "What must wait for this answer: the word everything, or a short description of the work that waits (the rest goes on).",
                        },
                    },
                    "required": ["title", "question", "options", "blocks"],
                    "additionalProperties": False,
                },
            },
            "meanwhile": {
                "type": "string",
                "maxLength": 300,
                "description": "What you will keep doing that depends on none of these answers. Leave it out when there is nothing: the work then waits for the owner.",
            },
        },
        "required": ["questions"],
        "additionalProperties": False,
    }


class PreviewStart(_ProjectTool):
    name = "preview_start"
    op = "preview.open"
    changes = True
    timeout_s = 200.0
    description = (
        "Show the project running to the owner, in the Preview tab of the project's page. Give ONE of: "
        "command (starts the app in the sandbox and leaves it running after this call returns: a dev server, or anything that keeps serving; add port if you know which it uses), "
        "port alone (something is already listening on it in the sandbox), "
        "or static_dir (plain pages that need no server; \"\" is the project folder). "
        "One preview at a time: starting another stops the one before. "
        "The app must listen on 127.0.0.1 or on all addresses inside the sandbox. "
        "It is shown under a path prefix, not at /. Pages that link with relative paths work as they are. A dev server that writes absolute paths has to be told the prefix: "
        "it is in the environment variable PROMPTLY_PREVIEW_BASE when the command runs, for example: npx vite --host 127.0.0.1 --port 5173 --base \"$PROMPTLY_PREVIEW_BASE\". "
        "When the command uses that variable the app is asked for whole paths, prefix included (what a dev server given a base expects); otherwise the prefix is taken off and the app is asked for paths from /. keep_base overrides that. "
        "The previewed page has no cookies and no localStorage. "
        "Gives back whether something is listening and the end of what the command printed."
    )
    parameters = {
        "type": "object",
        "properties": {
            "command": {"type": "string", "minLength": 1, "maxLength": 4000, "description": "The command that starts the app and keeps running."},
            "port": {"type": "integer", "minimum": 1024, "maximum": 65535, "description": "The port the app listens on inside the sandbox."},
            "static_dir": {"type": "string", "maxLength": 400, "description": "A folder of pages inside the project to show as it is. \"\" for the project folder."},
            "keep_base": {"type": "boolean", "description": "Whether the app expects the path prefix in the paths it is asked for. Leave out: true when the command uses PROMPTLY_PREVIEW_BASE."},
        },
        "additionalProperties": False,
    }


class PreviewStop(_ProjectTool):
    name = "preview_stop"
    op = "preview.close"
    description = "Stop the preview, and the app that preview_start started for it."
    parameters = {"type": "object", "properties": {}, "additionalProperties": False}

    def op_args(self, args: dict[str, Any]) -> dict[str, Any]:
        return {}


# ------------------------------------------------------------------ the crew's tools
#
# With a crew the prompt's own agent (the orchestrator) only looks and
# delegates. These are done on the server by ``crew.py``; none of them reaches
# the computer by itself, and none lets an agent choose a model, widen its own
# tools or touch the budget: a job names a ROLE, and code picks the model the
# owner gave that role.

_JOB_N = {"type": "integer", "minimum": 1, "description": "The job's number."}
_ATTACHMENTS = {
    "type": "array",
    "maxItems": 10,
    "items": {"type": "string", "minLength": 8, "maxLength": 64},
    "description": "Attachment ids of files the owner attached to this request (given with the owner's message), to hand to this job's agent: it is given the file itself.",
}


class StartJobs(_ProjectTool):
    name = "start_jobs"
    description = (
        "Hand work to the crew: one job or several at once. Each job goes to one member (name it in to). A member does one job at a time, "
        "so jobs given to different members run side by side and a job given to a busy member waits for it. Returns at once; call wait to hear how they go. "
        "Each job names a role (builder: changes files and runs commands in its own copy of the project; scout: reads and reports, changes nothing; "
        "adviser: reads the files you name and answers in words), a short title, a brief that stands on its own (the agent knows nothing else), "
        "the files or folders that are its to change (give jobs that run together different files), and for a builder the check command that shows its work is right. "
        "The agent is also shown the owner's request word for word, so a brief need not copy it out: say which part of it is this job's and what you decided. "
        "Where a brief or a check gives an exact text, give it exactly: a double quote stays a double quote (escaped in the JSON) and a line break stays a line break; never write one kind of quote for another."
    )
    parameters = {
        "type": "object",
        "properties": {
            "jobs": {
                "type": "array",
                "minItems": 1,
                "maxItems": 6,
                "items": {
                    "type": "object",
                    "properties": {
                        "role": {"type": "string", "enum": ["builder", "scout", "adviser"]},
                        "title": {"type": "string", "minLength": 3, "maxLength": 120},
                        "brief": {"type": "string", "minLength": 10, "maxLength": 12000},
                        "files": {"type": "array", "maxItems": 40, "items": {"type": "string", "minLength": 1, "maxLength": 400}},
                        "check": {"type": "string", "maxLength": 2000, "description": "A builder's check command. Leave out to use the project's own. Best is a command that runs a test file the builder writes (say so in the brief). A program given inline (node -e, python -c) must not hold the kind of quote that wraps it."},
                        "to": {
                            "type": "string",
                            "maxLength": 40,
                            "description": "The name of the member that should take this job, exactly as your team sheet gives it. It must have this role and be one of your own members. Choose the one whose use fits the job; for follow-up work, the one that did the first part (it has its notes). Leave out and Promptly gives the job to a free member of this role. A member that is busy takes the job when it is free.",
                        },
                        "model": {
                            "type": "string",
                            "maxLength": 255,
                            "description": "Instead of to: a model id from your team sheet. The job goes to a member of this role that is on that model. Prefer to.",
                        },
                        "why": {
                            "type": "string",
                            "maxLength": 120,
                            "description": "Optional: a few words on what this job needs, for example \"creative writing\" or \"tricky bug\". Shown to the owner beside the job.",
                        },
                        "attachments": _ATTACHMENTS,
                        "waits_for": {
                            "type": "array",
                            "maxItems": 6,
                            "items": {"type": "integer", "minimum": 1},
                            "description": "The numbers of the decisions asked of the owner (ask_owner) that this job must wait for. While any decision is open every job must say: an empty list when it depends on none. A job that waits for an open decision is not started.",
                        },
                    },
                    "required": ["role", "title", "brief"],
                    "additionalProperties": False,
                },
            }
        },
        "required": ["jobs"],
        "additionalProperties": False,
    }


class Wait(_ProjectTool):
    name = "wait"
    description = (
        "Wait until a job changes state (landed, sent back, failed, finished) or the owner sends a message, whichever is first. "
        "Returns what changed and the table of jobs. Call it after start_jobs instead of looking again and again."
    )
    parameters = {
        "type": "object",
        "properties": {"seconds": {"type": "integer", "minimum": 5, "maximum": 1800, "description": "The longest to wait. Default 600."}},
        "additionalProperties": False,
    }


class JobResult(_ProjectTool):
    name = "job_result"
    description = "One job's record: its state, its check and how it ended, the files it changed, and what its agent wrote at the end."
    parameters = {"type": "object", "properties": {"job": _JOB_N}, "required": ["job"], "additionalProperties": False}


class StopJob(_ProjectTool):
    name = "stop_job"
    description = "Stop a job now. What it changed in its own copy is thrown away; nothing of it reaches the project folder. To correct a job (its brief or its check), use rebrief_job instead."
    parameters = {"type": "object", "properties": {"job": _JOB_N}, "required": ["job"], "additionalProperties": False}


class RebriefJob(_ProjectTool):
    name = "rebrief_job"
    description = (
        "Correct a job that is still going, instead of stopping it and starting another. "
        "A job that has not started its work yet (waiting) is corrected in place: text becomes its whole brief. "
        "A working job's agent reads text as new instructions before its next step and keeps its work so far. "
        "check gives a builder's job a new check command, the one Promptly runs when it finishes."
    )
    parameters = {
        "type": "object",
        "properties": {
            "job": _JOB_N,
            "text": {"type": "string", "minLength": 3, "maxLength": 8000},
            "check": {"type": "string", "minLength": 1, "maxLength": 2000, "description": "A builder's new check command."},
        },
        "required": ["job"],
        "additionalProperties": False,
    }


class TellJob(_ProjectTool):
    name = "tell_job"
    description = (
        "Pass a note to a job that is still going, without restarting it: something the owner just said that concerns it, a fact it needs, a file the owner attached. "
        "Its agent reads the note before its next step, marked as coming from you, and keeps all its work. Refused for a job that has ended. "
        "To change what the job is, use rebrief_job; to tell it something, use this."
    )
    parameters = {
        "type": "object",
        "properties": {"job": _JOB_N, "text": {"type": "string", "minLength": 3, "maxLength": 8000}, "attachments": _ATTACHMENTS},
        "required": ["job", "text"],
        "additionalProperties": False,
    }


class GiveVerdict(_ProjectTool):
    name = "give_verdict"
    description = "A reviewer's verdict on the work it was asked to look at: ok true or false, and a few plain sentences saying why."
    parameters = {
        "type": "object",
        "properties": {"ok": {"type": "boolean"}, "notes": {"type": "string", "minLength": 3, "maxLength": 4000}},
        "required": ["ok", "notes"],
        "additionalProperties": False,
    }


TOOLS: dict[str, _ProjectTool] = {
    t.name: t
    for t in (
        ReadFile(), ReadFiles(), ListFiles(), SearchFiles(), WriteFile(), EditFile(), RunCommand(), RecordDecision(), SetOpenWork(),
        StartJobs(), Wait(), JobResult(), StopJob(), RebriefJob(), TellJob(), GiveVerdict(), AskOwner(), ProposeCrew(), ReadAttachment(), PreviewServices(),
        PreviewStart(), PreviewStop(),
    )
}  # fmt: skip

_LOOK = ("read_file", "read_files", "list_files", "search_files")
# Who may use what. The lists are closed: a run is given one of them by code
# when it starts and nothing a model says can change which.
# The preview is of the project folder's own sandbox: the lone agent has it, and a crew's
# orchestrator (for what has landed in the folder). A builder works in a copy, which has none.
_PREVIEW = ("preview_start", "preview_stop")
LONE = (*_LOOK, "write_file", "edit_file", "run_command", "record_decision", "set_open_work", "ask_owner", "propose_crew", "read_attachment", "preview_services", *_PREVIEW)
BY_ROLE: dict[str, tuple[str, ...]] = {
    "orchestrator": (*_LOOK, "record_decision", "start_jobs", "wait", "job_result", "stop_job", "rebrief_job", "tell_job", "ask_owner", "propose_crew", "read_attachment", "preview_services", *_PREVIEW),
    "builder": (*_LOOK, "write_file", "edit_file", "run_command", "read_attachment", "preview_services"),
    "scout": (*_LOOK, "read_attachment"),
    "reviewer": (*_LOOK, "give_verdict", "read_attachment"),
    "adviser": (),
}
# A head (a builder with members reporting to it): a builder's tools, and the crew's for its own reports.
HEAD: tuple[str, ...] = (*BY_ROLE["builder"], "start_jobs", "wait", "job_result", "stop_job", "rebrief_job", "tell_job", "ask_owner")


def schemas(names: tuple[str, ...] | None = None) -> list[dict[str, Any]]:
    return [TOOLS[n].to_openai_schema() for n in (LONE if names is None else names)]


@dataclass
class Parsed:
    tool: _ProjectTool | None
    args: dict[str, Any]
    # Words for the model when the call can't be run as asked.
    error: str | None = None
    # ``bad_call``: malformed. ``hidden_value``: well-formed, but it would write a hidden-secret mark into a file.
    code: str = "bad_call"


def parse(name: str, raw_arguments: str, names: tuple[str, ...] | None = None) -> Parsed:
    """A model's tool call, checked. Never raises. ``names``: the tools this
    run may use (None: the lone agent's). A tool outside them does not exist
    for it, whatever it is called."""
    mine = LONE if names is None else names
    tool = TOOLS.get(name) if name in mine else None
    if tool is None:
        return Parsed(None, {}, f"There is no tool called {name[:60]!r}. The tools are: {', '.join(mine) or 'none: answer in words'}.")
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


__all__ = ["BY_ROLE", "HEAD", "LONE", "TOOLS", "Parsed", "clip", "docker_hint", "for_model", "parse", "schemas", "shape_result"]
