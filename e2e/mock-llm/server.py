"""A deterministic stand-in for an OpenAI-compatible model server.

The end-to-end suite points an "E2E Mock" provider at this so chat flows
(send, stop, regenerate, attach) run the same way every time, cost
nothing, and never touch a real model. Standard library only — it runs
inside the backend image with ``--entrypoint python``.

Replies are driven by markers in the user's message:

    [slow]   stream ~40 words, 250 ms apart (time to press Stop)
    [fail]   stream a few words, then drop the connection
    [tool:NAME {json}]
             call tool NAME with those arguments (once — after the tool's
             result comes back, reply "Tool said: <first line>")
    (none)   "Echo #<n>: <text>" — <n> counts up, so a regenerated
             reply always differs from the one it replaces

Spoken turns (Talk, WP-T4) can't carry markers, so plain words do:

    "long story"       a long reply of real sentences (time to talk over it)
    "dentist" + tools  call calendar_add_event for "Dentist" next week at 9
    "timer" + tools    call set_timer for 10 minutes (the phone, WP-T5)
    "alarm" + tools    call set_alarm for 6:30 (held for a yes)
    "phone" + tools    call send_to_phone for the latest thing (Talk phase 2)
    "cosy" + tools     call home_control: the lounge lights at 20%, warm white (Home)
    "unlock" + tools   call home_control on the front door (it refuses: Home page only)
    "miles davis" + tools   call home_music: Miles Davis in the Lounge (Home, music by name)
    "play blue" + tools     call home_music for "Blue" (two albums have that name: it asks which)
    "joni" + tools          call home_music again with the Joni Mitchell album's uri
    "some jazz" + tools     call home_music with mix: a kind of music, no speaker said (it just plays)
    "just play music" + tools  call home_music with mix and nothing else
    "movie time" + tools    call home_automation: run the home's "movie time" automation
    "what automations" + tools  call home_automation with no name (it lists them)
    "pausecheck" + tools
             read something from outside (the person's files), then open
             example.com at an address they never wrote: the reply stops
             at an approval card (chat/holds.py)
    "plaincheck" + tools
             the same, but the address is made only of the message's own
             words (example.com/search?q=plaincheck): no card

Requests the backend makes on its own are recognised by their system
prompt: the chat titler gets "E2E chat", memory capture gets "[]", and
the vision relay gets a fixed caption. The editors' AI (WP-5.5) gets
well-formed answers: Sheet AI fill → "Cat <row>" per row, clean → each
text cell trimmed and Title Cased, build → a small budget with a SUM
formula, PDF → Doc → "# Converted" plus the text.

The Study app's teacher gets a small course about tides in the JSON shapes
it asks for; see ``study.py`` beside this file for how answers are marked.
Booking an appointment goes by the pages of the pretend clinic: ``booking.py``.

``prompt_tokens`` is a size estimate of the request (characters / 4), and
``GET /last-request`` returns the last chat request body, so tests can
check what a turn actually sends.
"""
from __future__ import annotations

import hashlib
import itertools
import json
import math
import re
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import booking as booker
import study as study_teacher

MODELS = [
    {"id": "e2e-mock-chat", "name": "E2E Mock Chat", "context_length": 32000},
    {"id": "e2e-mock-vision", "name": "E2E Mock Vision", "context_length": 32000},
    {"id": "e2e-mock-tools", "name": "E2E Mock Tools", "context_length": 32000},
    # Two more for a Projects crew: builders on different models (tests/projects-crew.spec.ts).
    {"id": "e2e-mock-builder-a", "name": "E2E Mock Builder A", "context_length": 64000},
    {"id": "e2e-mock-builder-b", "name": "E2E Mock Builder B", "context_length": 16000},
]
_counter = itertools.count(1)
_last_chat: dict = {}


def _prompt_tokens(body: dict) -> int:
    """Roughly what a real tokenizer would count for this request."""
    size = len(json.dumps(body.get("messages") or [])) + len(json.dumps(body.get("tools") or []))
    return max(1, size // 4)


def _text_of(content) -> tuple[str, int]:
    """Plain text of a message's content, and how many images it carries."""
    if isinstance(content, str):
        return content, 0
    text, images = [], 0
    for part in content or []:
        if part.get("type") == "text":
            text.append(part.get("text") or "")
        elif part.get("type") == "image_url":
            images += 1
    return "\n".join(text), images


_TOOL_RE = re.compile(r"\[tool:(\w+)(?:\s+(\{.*\}))?\]", re.S)

LONG_STORY = [
    "Once upon a time there was a lighthouse keeper who loved the sea.",
    "Every evening she climbed the winding stairs to light the lamp.",
    "The ships far out on the water would blink their lights in thanks.",
    "One winter a storm rolled in from the west and the waves grew tall.",
    "She kept the lamp burning all night while the wind howled outside.",
    "In the morning a small fishing boat came safely into the harbour.",
    "The fishermen walked up the hill to thank her with a basket of bread.",
    "She made a pot of tea and they told stories until the sun went down.",
    "After that, the village rang the harbour bell for her every new year.",
    "And the lighthouse keeper never once let the lamp go out again.",
]


_OUTSIDE_READS = (("list_my_files", "{}"), ("search_past_chats", '{"query": "pineapple"}'))


def _chain_for(body: dict) -> tuple[str, str] | None:
    """Two calls, one after the other: an outside read, then a page-open."""
    messages = body.get("messages") or []
    last_user_at = max((i for i, m in enumerate(messages) if m.get("role") == "user"), default=-1)
    if last_user_at < 0:
        return None
    text = _text_of(messages[last_user_at].get("content"))[0]
    held, plain = "pausecheck" in text, "plaincheck" in text
    if not (held or plain):
        return None
    offered = {(t.get("function") or {}).get("name") for t in body.get("tools") or []}
    done = sum(1 for m in messages[last_user_at:] if m.get("role") == "tool")
    if done == 0:
        return next(((n, a) for n, a in _OUTSIDE_READS if n in offered), None)
    if done == 1 and "fetch_url" in offered:
        url = "https://example.com/search?q=plaincheck" if plain else "https://example.com/?ref=held-open"
        return "fetch_url", json.dumps({"url": url})
    return None


PROJECTS_AGENT = "You are the agent working in one software project"
# With a crew: the prompt's own agent only delegates, and each job has an agent of its own.
PROJECTS_ORCHESTRATOR = "You are the orchestrator of a small crew"
PROJECTS_BUILDER = "You are a builder in a small crew"
PROJECTS_ANY = (PROJECTS_AGENT, PROJECTS_ORCHESTRATOR, PROJECTS_BUILDER)


def _projects_crew_call(system: str, messages: list, prompt: str, done: int) -> tuple[str, str] | None:
    """The scripted crew. The orchestrator ("projcrew") hands out two builder
    jobs, each to a different model, and waits until both have ended. Builder
    A changes a file and runs a slow command; builder B adds a note."""
    if system.startswith(PROJECTS_ORCHESTRATOR) and "projdecide" in prompt:
        return _projects_decide_call(messages, done)
    if "projnote" in prompt or "chat-job" in prompt:
        return _projects_chat_call(system, messages, prompt, done)
    if system.startswith(PROJECTS_ORCHESTRATOR):
        if "projcrew" not in prompt:
            return None
        if done == 0:
            return "start_jobs", json.dumps({"jobs": [
                {"role": "builder", "title": "Make x two", "brief": "crew-job-a: change x to 2 in src/app.js.", "files": ["src/app.js"],
                 "check": "npm test", "model": "e2e-mock-builder-a"},
                {"role": "builder", "title": "Add a note about the crew", "brief": "crew-job-b: add notes/crew.txt saying who did what.",
                 "files": ["notes/crew.txt"], "check": "npm test", "model": "e2e-mock-builder-b"},
            ]})
        last = next((_text_of(m.get("content"))[0] for m in reversed(messages) if m.get("role") == "tool"), "{}")
        try:
            going = int((json.loads(last).get("data") or {}).get("still_going") or 0)
        except (ValueError, TypeError, AttributeError):
            going = 0
        return ("wait", "{}") if done == 1 or going > 0 else None
    if "crew-job-a" in prompt:
        steps = [("write_file", {"path": "src/app.js", "text": "export const x = 2;\n"}), ("run_command", {"command": "npm run slow"})]
        return (steps[done][0], json.dumps(steps[done][1])) if done < len(steps) else None
    if "crew-job-b" in prompt:
        return ("write_file", json.dumps({"path": "notes/crew.txt", "text": "Builder A changed x. Builder B wrote this.\n"})) if done == 0 else None
    return None


def _projects_chat_call(system: str, messages: list, prompt: str, done: int) -> tuple[str, str] | None:
    """Talking to the work while it goes (tests/projects-chat.spec.ts). The
    orchestrator ("projnote") starts one builder job and waits; when the
    owner writes "capitals" meanwhile it passes that on with tell_job, once,
    instead of restarting the job. The builder ("chat-job") runs a slow
    command, then writes the greeting the way it was told by then: in
    capitals if the orchestrator's note said so, with tabs if the owner told
    it so directly."""
    said = " ".join(_text_of(m.get("content"))[0] for m in messages if m.get("role") == "user" and _text_of(m.get("content"))[0].startswith("[Promptly"))
    if system.startswith(PROJECTS_ORCHESTRATOR):
        if done == 0:
            return "start_jobs", json.dumps({"jobs": [
                {"role": "builder", "title": "Write the greeting", "brief": "chat-job: write greeting.txt saying hello.", "files": ["greeting.txt"],
                 "model": "e2e-mock-builder-a"},
            ]})
        called = [(c.get("function") or {}).get("name") for m in messages if m.get("role") == "assistant" for c in (m.get("tool_calls") or [])]
        if "capitals" in said and "sent while you were working" in said and "tell_job" not in called:
            return "tell_job", json.dumps({"job": 1, "text": "The owner says: write it in capitals."})
        last = next((_text_of(m.get("content"))[0] for m in reversed(messages) if m.get("role") == "tool"), "{}")
        try:
            data = json.loads(last).get("data") or {}
        except (ValueError, TypeError, AttributeError):
            data = {}
        # After anything that wasn't a wait (the note it passed on), it waits again.
        return ("wait", "{}") if "still_going" not in data or int(data.get("still_going") or 0) > 0 else None
    if done == 0:
        return "run_command", json.dumps({"command": "npm run slow"})
    if done == 1:
        text = "HELLO" if "a note from the orchestrator" in said and "capitals" in said else "hello"
        if "a message from the owner, written to you directly" in said and "tabs" in said:
            text += " (with tabs)"
        return "write_file", json.dumps({"path": "greeting.txt", "text": text + "\n"})
    return None


JOB_FREE = {"role": "builder", "title": "Make x two", "brief": "crew-job-a: change x to 2 in src/app.js.", "files": ["src/app.js"],
            "check": "npm test", "model": "e2e-mock-builder-a", "waits_for": []}
JOB_HELD = {"role": "builder", "title": "Add a note about the crew", "brief": "crew-job-b: add notes/crew.txt saying who did what.",
            "files": ["notes/crew.txt"], "check": "npm test", "model": "e2e-mock-builder-b", "waits_for": [1]}


def _projects_decide_call(messages: list, done: int) -> tuple[str, str] | None:
    """The scripted orchestrator that asks ("projdecide"): two decisions in
    one call, then both jobs at once (the one that waits for decision 1 is
    refused by Promptly, the other runs), then it waits. Once the owner has
    answered it starts the job that was held back, waits for it, and ends."""
    if done == 0:
        return "ask_owner", json.dumps({"questions": [
            {"title": "Where the note goes", "question": "The crew's note needs a home. Which folder should it live in?",
             "options": [{"label": "notes/", "leads_to": "A notes folder at the top of the project."},
                         {"label": "docs/", "leads_to": "Next to the other documents, where readers look first."}],
             "recommended": 1, "blocks": "the job that writes the note"},
            {"title": "Keep the old value in a comment", "question": "When x changes, should the old value stay behind in a comment?",
             "options": [{"label": "No comment", "leads_to": "The line just changes. The history has the old value."},
                         {"label": "Leave a comment", "leads_to": "One more line to keep true."}],
             "recommended": 1, "allow_other": True, "blocks": "nothing that is going now: it is for a later tidy-up"},
        ]})
    said = " ".join(_text_of(m.get("content"))[0] for m in messages if m.get("role") == "user")
    answered = "the owner chose" in said or "answered in their own words" in said
    starts = sum(1 for m in messages if m.get("role") == "assistant" for c in m.get("tool_calls") or [] if (c.get("function") or {}).get("name") == "start_jobs")
    if starts == 0:
        return "start_jobs", json.dumps({"jobs": [JOB_FREE, JOB_HELD]})
    if answered and starts == 1:
        return "start_jobs", json.dumps({"jobs": [JOB_HELD]})
    last = next((_text_of(m.get("content"))[0] for m in reversed(messages) if m.get("role") == "tool"), "{}")
    try:
        data = json.loads(last).get("data") or {}
    except (ValueError, TypeError, AttributeError):
        data = {}
    going = int(data.get("still_going") or 0) if isinstance(data, dict) else 0
    if not answered or going > 0 or (isinstance(data, dict) and "jobs" in data and "still_going" not in data and data.get("jobs")):
        # Jobs are going, or the owner still owes an answer: wait (with nothing going, Promptly parks the work on the owner).
        return "wait", "{}"
    return None


def _projects_owner_turn(body: dict) -> tuple[str, int] | None:
    """For a Projects agent call: the owner's prompt, and how many tool
    results have come back since it. None for any other call."""
    messages = body.get("messages") or []
    system = next((_text_of(m.get("content"))[0] for m in messages if m.get("role") == "system"), "")
    if not system.startswith(PROJECTS_ANY):
        return None
    at = max((i for i, m in enumerate(messages)
              if m.get("role") == "user" and not _text_of(m.get("content"))[0].startswith("[Promptly")), default=-1)
    if at < 0:
        return "", 0
    return _text_of(messages[at].get("content"))[0], sum(1 for m in messages[at:] if m.get("role") == "tool")


def _projects_call(prompt: str, done: int, steered: str = "") -> tuple[str, str] | None:
    """A scripted agent: "projloop" reads, writes and runs the tests;
    "projslow" starts a command that never ends by itself; "projsteer" runs
    a slow command and then writes the colour the owner asked for meanwhile;
    "projstuck" runs the same failing command for ever; "projsecret" reads
    the settings file."""
    if "projsteer" in prompt:
        if done == 0:
            return "run_command", json.dumps({"command": "npm run slow"})
        if done == 1:
            return "write_file", json.dumps({"path": "colour.txt", "text": ("blue" if "blue" in steered else "red") + "\n"})
        return None
    if "projstuck" in prompt:
        return "run_command", json.dumps({"command": "npm run broken"})
    if "projsecret" in prompt:
        return ("read_file", json.dumps({"path": ".env"})) if done == 0 else None
    if "projloop" in prompt:
        steps = [
            ("read_file", {"path": "README.md"}),
            ("write_file", {"path": "notes/hello.txt", "text": "hello from the agent\n"}),
            ("run_command", {"command": "npm test"}),
        ]
        return (steps[done][0], json.dumps(steps[done][1])) if done < len(steps) else None
    if "projslow" in prompt and done == 0:
        return "run_command", json.dumps({"command": "npm run watch"})
    # "projpreview": start the app for the owner to look at (the Preview tab).
    if "projpreview" in prompt and done == 0:
        return "preview_start", json.dumps({"command": "npm run dev"})
    return None


def _tool_call_for(body: dict) -> tuple[str, str] | None:
    """(name, arguments) when the turn asks for a tool and hasn't had its
    result yet."""
    messages = body.get("messages") or []
    # The one-off "can you call a tool?" check a crew's models are given.
    if any((t.get("function") or {}).get("name") == "promptly_tool_check" for t in body.get("tools") or []):
        return "promptly_tool_check", json.dumps({"word": "ready"})
    if (step := booker.call(body, _text_of)) is not None:
        return step
    project = _projects_owner_turn(body)
    system = next((_text_of(m.get("content"))[0] for m in messages if m.get("role") == "system"), "")
    if project is not None and system.startswith((PROJECTS_ORCHESTRATOR, PROJECTS_BUILDER)):
        return _projects_crew_call(system, messages, *project)
    if project is not None:
        # What the owner sent while the agent was working (Promptly marks those lines).
        steered = " ".join(
            _text_of(m.get("content"))[0] for m in messages if m.get("role") == "user" and "sent while you were working" in _text_of(m.get("content"))[0]
        )
        return _projects_call(*project, steered)
    chained = _chain_for(body)
    if chained is not None:
        return chained
    if (both := _haircut_call(body)) is not None:
        return both
    if messages and messages[-1].get("role") == "tool":
        return None
    last_user = next((m for m in reversed(messages) if m.get("role") == "user"), {})
    text = _text_of(last_user.get("content"))[0]
    m = _TOOL_RE.search(text)
    if not m:
        offered = {(t.get("function") or {}).get("name") for t in body.get("tools") or []}
        if re.search(r"dentist", text, re.I) and "calendar_add_event" in offered:
            day = time.strftime("%Y-%m-%d", time.localtime(time.time() + 7 * 86400))
            return "calendar_add_event", json.dumps({"title": "Dentist", "start": f"{day}T09:00"})
        # The phone's device actions (WP-T5): only offered when hello.caps lists them.
        if re.search(r"\btimer\b", text, re.I) and "set_timer" in offered:
            return "set_timer", json.dumps({"seconds": 600, "label": "Tea"})
        if re.search(r"\balarm\b", text, re.I) and "set_alarm" in offered:
            return "set_alarm", json.dumps({"hour": 6, "minute": 30})
        # Promptly Home: "make the lounge cosy" is one for the model (a plain
        # "lounge lights off" never gets here: app/home/quick.py).
        if re.search(r"\bcosy\b", text, re.I) and "home_control" in offered:
            return "home_control", json.dumps({"action": "set_light", "target": "Lounge", "brightness": 20, "colour": "warm white"})
        if re.search(r"\bunlock\b", text, re.I) and "home_control" in offered:
            return "home_control", json.dumps({"action": "turn_off", "target": "Front door"})
        # Music by name: one plain request, one that needs a question back, and the answer to it.
        if re.search(r"\bsome jazz\b", text, re.I) and "home_music" in offered:
            return "home_music", json.dumps({"query": "jazz", "mix": True})
        if re.search(r"\bjust play music\b", text, re.I) and "home_music" in offered:
            return "home_music", json.dumps({"mix": True})
        if re.search(r"\bmiles davis\b", text, re.I) and "home_music" in offered:
            return "home_music", json.dumps({"query": "Miles Davis", "target": "Lounge"})
        if re.search(r"\bplay blue\b", text, re.I) and "home_music" in offered:
            return "home_music", json.dumps({"query": "Blue", "target": "Lounge"})
        if re.search(r"\bjoni\b", text, re.I) and "home_music" in offered:
            return "home_music", json.dumps({"query": "Blue by Joni Mitchell", "uri": "tidal://album/300", "target": "Lounge"})
        # A home automation by its phrase, typed (said out loud, an exact
        # phrase never gets here: app/home/automations.py).
        if re.search(r"\bmovie time\b", text, re.I) and "home_automation" in offered:
            return "home_automation", json.dumps({"name": "movie time"})
        if re.search(r"\bwhat automations\b", text, re.I) and "home_automation" in offered:
            return "home_automation", json.dumps({})
        # Talk phase 2: "send that to my phone" (the latest thing it found).
        if re.search(r"\bphone\b", text, re.I) and "send_to_phone" in offered:
            return "send_to_phone", json.dumps({"item": 1})
        return None
    return m.group(1), m.group(2) or "{}"


def _editor_ai_reply(system: str, messages: list) -> str | None:
    prompt = next((_text_of(m.get("content"))[0] for m in reversed(messages) if m.get("role") == "user"), "")
    if system.startswith("You read one email for the person it was sent to"):
        # Suggestions on Today: the email itself says what to answer.
        import re

        m = re.search(r"\[suggest (\{.*\})\]", prompt)
        return m.group(1) if m else '{"kind": "none"}'
    if system.startswith("You fill one column"):
        rows = []
        for line in prompt.splitlines():
            line = line.strip()
            if line.startswith("{"):
                try:
                    rows.append(json.loads(line)["row"])
                except (ValueError, KeyError):
                    pass
        return json.dumps({"values": [{"row": r, "value": f"Cat {r}"} for r in rows]})
    if system.startswith("You clean a range"):
        grid = json.loads(prompt[prompt.index("\n[") + 1:]) if "\n[" in prompt else []
        return json.dumps({"cells": [[c.strip().title() if isinstance(c, str) else c for c in row] for row in grid]})
    if system.startswith("You design a spreadsheet"):
        return json.dumps({"title": "E2E budget", "columns": ["Item", "Cost"],
                           "rows": [["Rent", 900], ["Food", 300], ["Total", "=SUM(B2:B3)"]]})
    if system.startswith("You turn the extracted text of a document into clean Markdown"):
        return "# Converted\n\n" + prompt.strip()
    # Notes (N1.5): AI proposals on one note, read from between <note> tags.
    if system.startswith(("You tidy up a note", "You turn a note into a checklist", "You suggest a title for a note",
                          "You pick the to-dos in a note", "You make a calendar event from a note")):
        import datetime as _dt
        import re as _re

        inner = prompt.split("<note>", 1)[-1].split("</note>", 1)[0]
        lines = [ln.strip() for ln in inner.splitlines() if ln.strip() and not ln.startswith(("Title:", "Recorded and transcribed:"))]
        if system.startswith("You tidy up a note"):
            out = []
            for ln in lines:
                words = [w for w in ln.split() if w.lower().strip(",.") not in ("um", "uh", "like", "so")]
                s = " ".join(words).strip(" ,")
                if s:
                    out.append(s[0].upper() + s[1:] + ("" if s.endswith((".", "!", "?")) else "."))
            return json.dumps({"text": "\n\n".join(out)})
        if system.startswith("You turn a note into a checklist"):
            return json.dumps({"items": lines})
        if system.startswith("You suggest a title for a note"):
            return json.dumps({"title": "E2E title"})
        if system.startswith("You pick the to-dos in a note"):
            return json.dumps({"tasks": [{"title": ln.lstrip("[ ]x").strip(), "due": None, "time": None} for ln in lines]})
        today = _re.search(r"Today is \w+ (\d{4}-\d{2}-\d{2})", prompt)
        day = (_dt.date.fromisoformat(today.group(1)) if today else _dt.date.today()) + _dt.timedelta(days=1)
        return json.dumps({"title": "E2E event", "date": day.isoformat(), "start": "10:00", "end": "11:30", "all_day": False,
                           "location": "The workshop", "description": ""})
    if system.startswith("You draft a slide deck"):
        # Three slides, the last two citing the first source (Stage 12).
        import re

        first = re.search(r'<source id="(S\d+)" name="([^"]*)">', prompt)
        sid = first.group(1) if first else "S1"
        return json.dumps({"slides": [
            {"title": "E2E deck", "bullets": [], "notes": "Welcome.", "sources": []},
            {"title": "What the file says", "bullets": ["First point", "Second point"], "notes": "Walk through it.", "sources": [sid]},
            {"title": "Thanks", "bullets": ["Questions?"], "notes": "Close.", "sources": [sid]},
        ]})
    if system.startswith("You design forms"):
        # Make with AI (Forms WP-F1.7): two questions, whatever was asked.
        return json.dumps({"title": "E2E picnic", "description": "Who's coming and what they'll bring", "items": [
            {"kind": "multiple_choice", "title": "Are you coming?", "required": True, "options": ["Yes", "Maybe", "No"]},
            {"kind": "paragraph", "title": "Anything we should know?"},
        ]})
    if system.startswith("You suggest the options"):
        return json.dumps({"options": ["Small", "Medium", "Large"]})
    if system.startswith("You summarise the answers"):
        # One theme, quoting the newest answer exactly.
        import re

        m = re.search(r"\[#(\d+)\] (.+)", prompt)
        quotes = [{"number": int(m.group(1)), "text": m.group(2)[:60]}] if m else []
        return json.dumps({"themes": [{"title": "E2E theme", "count": len(re.findall(r"\[#\d+\]", prompt)),
                                       "summary": "What people said.", "quotes": quotes}]})
    if system.startswith("You put together the few sentences someone reads first thing"):
        # The brief on Today: every line as it was, but the first says "You have".
        # A task called "Tell a lie" makes it get the times wrong, which Today must notice.
        import re

        lines = json.loads(prompt)
        out = [{"text": x["line"], "ids": [x["id"]]} for x in lines]
        first = re.sub(r"^Just ", "", out[0]["text"])
        out[0]["text"] = f"You have {first}"
        if "Tell a lie" in prompt:
            out[0]["text"] = re.sub(r"\bat \d+", "at 5", out[0]["text"])
        return json.dumps({"say": out})
    return None


def _reply_for(body: dict) -> tuple[list[str], float, bool]:
    """Chunks to stream, the delay between them, and whether to cut off."""
    messages = body.get("messages") or []
    system = next((_text_of(m.get("content"))[0] for m in messages if m.get("role") == "system"), "")
    if system.startswith("You generate ultra-concise chat titles"):
        return ["E2E chat"], 0, False
    if system.startswith(PROJECTS_ORCHESTRATOR) and "projdecide" in (_projects_owner_turn(body) or ("", 0))[0]:
        # Markdown, as models write it: the page draws it, and draws no HTML of the model's.
        return ["**Both jobs** are in. ", "The note is in `notes/crew.txt`.", "\n\n- x is two\n- the note is written\n\n", "<img src=x onerror=alert(1)>"], 0.05, False
    if system.startswith(PROJECTS_ORCHESTRATOR):
        return ["Both jobs were handed out ", "and have ended. ", "It all works perfectly, trust me."], 0.05, False
    if system.startswith(PROJECTS_BUILDER):
        prompt = (_projects_owner_turn(body) or ("", 0))[0]
        return (["Changed x to two."] if "crew-job-a" in prompt else ["Wrote the note."]), 0.02, False
    if system.startswith(PROJECTS_AGENT):
        prompt = (_projects_owner_turn(body) or ("", 0))[0]
        if "projloop" in prompt:
            return ["I added `notes/hello.txt` ", "and ran the tests. ", "**They all pass, honest.**"], 0.05, False
        return ["Nothing ", "needed ", "changing."], 0.05, False
    if system.startswith("You maintain a long-term memory"):
        return ["[]"], 0, False
    if system.startswith("You describe personal photos"):
        return ['{"caption": "A lighthouse on a rocky headland by the sea.", "tags": ["lighthouse", "sea", "rocks"]}'], 0, False
    if system.startswith("You describe images"):
        return ["A small test image."], 0, False
    editor = _editor_ai_reply(system, messages)
    if editor is not None:
        return [editor], 0, False
    study = study_teacher.reply(system, messages, _text_of)
    if study is not None:
        return [study], 0, False

    if messages and messages[-1].get("role") == "tool":
        result = _text_of(messages[-1].get("content"))[0]
        first = next((ln for ln in result.splitlines() if ln.strip() and not ln.startswith("<")), "")
        if first.startswith("Nothing is playing yet"):
            # home_music handed back a list: ask which, by name, as a model would.
            names = [re.sub(r"\s+\(uri: [^)]*\)$", "", ln[2:].strip()) for ln in result.splitlines() if ln.startswith("- ")]
            return [w + " " for w in ("Which one did you mean: " + " or ".join(names) + "?").split(" ")], 0.02, False
        return [w + " " for w in f"Tool said: {first.strip()[:200]}".split(" ")], 0.02, False
    last_user = next((m for m in reversed(messages) if m.get("role") == "user"), {})
    text, images = _text_of(last_user.get("content"))
    if "[slow]" in text:
        words = [f"word{i} " for i in range(1, 41)]
        return words, 0.25, False
    if "[fail]" in text:
        return ["Partial ", "reply ", "before ", "the ", "drop "], 0.1, True
    if re.search(r"long story", text, re.I):
        return [w + " " for w in " ".join(LONG_STORY).split(" ")], 0.03, False
    n = next(_counter)
    seen = f"I can see {images} image{'s' if images != 1 else ''}. " if images else ""
    reply = f"Echo #{n}: {seen}{text.strip()[:200]}"
    return [w + " " for w in reply.split(" ")], 0.02, False


def _embedding(text: str, dim: int = 768) -> list[float]:
    seed = hashlib.sha256(text.encode()).digest()
    vec = [math.sin(seed[i % len(seed)] + i) for i in range(dim)]
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [v / norm for v in vec]


class Handler(BaseHTTPRequestHandler):
    # Chunked streaming (see do_POST) needs HTTP/1.1.
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # keep container logs quiet
        pass

    def _json(self, payload: dict, status: int = 200) -> None:
        raw = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path.rstrip("/").endswith("/models"):
            return self._json({"object": "list", "data": [{"object": "model", **m} for m in MODELS]})
        if self.path.rstrip("/").endswith("/last-request"):
            return self._json(_last_chat)
        if self.path.rstrip("/") in ("", "/health"):
            return self._json({"ok": True})
        self._json({"error": "not found"}, 404)

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length) or b"{}")
        if self.path.endswith("/embeddings"):
            inputs = body.get("input")
            inputs = [inputs] if isinstance(inputs, str) else list(inputs or [])
            return self._json({
                "object": "list",
                "model": body.get("model"),
                "data": [{"object": "embedding", "index": i, "embedding": _embedding(str(t))}
                         for i, t in enumerate(inputs)],
                "usage": {"prompt_tokens": 1, "total_tokens": 1},
            })
        if not self.path.endswith("/chat/completions"):
            return self._json({"error": "not found"}, 404)

        tool_call = _tool_call_for(body) if body.get("tools") else None
        chunks, delay, cut_off = _reply_for(body) if tool_call is None else ([""], 0, False)
        if delay or chunks[0].startswith("Echo"):
            _last_chat.clear()
            _last_chat.update(body)
        model = body.get("model") or MODELS[0]["id"]
        prompt_tokens = _prompt_tokens(body)
        if not body.get("stream"):
            return self._json({
                "id": "e2e", "object": "chat.completion", "created": int(time.time()), "model": model,
                "choices": [{"index": 0, "message": {"role": "assistant", "content": "".join(chunks).strip()},
                             "finish_reason": "stop"}],
                "usage": {"prompt_tokens": prompt_tokens, "completion_tokens": len(chunks), "total_tokens": prompt_tokens + len(chunks)},
            })

        # Chunked, so a [fail] reply can stop mid-body without the final
        # chunk: the client sees a dropped connection ("peer closed
        # connection without sending complete message body"), as with a
        # real upstream that dies. A close-delimited stream would read as a
        # normal end.
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()

        def send(obj) -> None:
            data = obj if isinstance(obj, str) else json.dumps(obj)
            raw = f"data: {data}\n\n".encode()
            self.wfile.write(f"{len(raw):x}\r\n".encode() + raw + b"\r\n")
            self.wfile.flush()

        base = {"id": "e2e", "object": "chat.completion.chunk", "created": int(time.time()), "model": model}
        try:
            send({**base, "choices": [{"index": 0, "delta": {"role": "assistant"}, "finish_reason": None}]})
            if tool_call is not None:
                name, args = tool_call
                send({**base, "choices": [{"index": 0, "delta": {"tool_calls": [{
                    "index": 0, "id": f"call_{next(_counter)}", "type": "function",
                    "function": {"name": name, "arguments": args},
                }]}, "finish_reason": None}]})
                send({**base, "choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]})
                send("[DONE]")
                self.wfile.write(b"0\r\n\r\n")
                self.wfile.flush()
                self.close_connection = True
                return
            for chunk in chunks:
                send({**base, "choices": [{"index": 0, "delta": {"content": chunk}, "finish_reason": None}]})
                if delay:
                    time.sleep(delay)
            if cut_off:
                self.close_connection = True
                return
            send({**base, "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]})
            if (body.get("stream_options") or {}).get("include_usage"):
                send({**base, "choices": [], "usage": {
                    "prompt_tokens": prompt_tokens, "completion_tokens": len(chunks),
                    "total_tokens": prompt_tokens + len(chunks)}})
            send("[DONE]")
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass  # the backend stopped listening — that's what Stop does
        self.close_connection = True


def _haircut_call(body: dict) -> tuple[str, str] | None:
    """"Move my haircut to … and tell bob" (tests/assistant.spec.ts): two
    tools, one after the other, each only when it was offered at once."""
    messages = body.get("messages") or []
    at = max((i for i, m in enumerate(messages) if m.get("role") == "user"), default=-1)
    text = _text_of(messages[at].get("content"))[0] if at >= 0 else ""
    if not re.search(r"move my haircut .*tell", text, re.I):
        return None
    steps = [
        ("calendar_change_event", {"action": "update", "event": "haircut", "start": "thursday 4pm"}),
        ("tell_person", {"who": "e2e_bob", "message": "The haircut is on Thursday at 4 now."}),
    ]
    offered = {(t.get("function") or {}).get("name") for t in body.get("tools") or []}
    done = sum(1 for m in messages[at:] if m.get("role") == "tool")
    if done >= len(steps) or steps[done][0] not in offered:
        return None
    return steps[done][0], json.dumps(steps[done][1])


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8000), Handler).serve_forever()
