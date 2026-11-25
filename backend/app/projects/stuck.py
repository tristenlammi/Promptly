"""Noticing a run that is going nowhere, so it can stop and ask.

A run has no fixed number of steps: it goes on until the work is done, the
budget is reached or the owner presses Stop. What stops it early is this
file: plain rules, in code, over the steps already stored. No model is asked
whether the run is stuck.

A run is paused (with words for the owner and a Continue button) when, since
it last started or was last told something new by the owner:

* the same tool call has failed in the same way ``SAME_FAILURE_TIMES`` times
  in a row (the same command with the same output, the same edit that
  doesn't match), whatever else was done in between;
* a file has been put back into a state it was already in ``EDIT_RETURNS``
  times (a change made, undone, made again, undone again);
* the model has replied ``NO_PROGRESS_REPLIES`` times in a row without a
  tool call and without finishing (a reply cut off for length, or empty);
* the model is not using its tools: it wrote tool calls out as text
  ``TOOLS_AS_TEXT_REPLIES`` times in a row, or its last ``MALFORMED_CALLS``
  tool calls were all malformed. This one names the model and says to choose
  another.

``RUNAWAY_MODEL_CALLS`` is not one of these: it is a very high ceiling on
model calls in one go, there only so that a run nothing else stops can't go
on for ever. The page says so if it is ever met.

Everything here reads step records as data. Nothing in a file or a
command's output can change what these rules do except by being the same
failure again.
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from typing import Any

SAME_FAILURE_TIMES = 4
EDIT_RETURNS = 2
NO_PROGRESS_REPLIES = 3
TOOLS_AS_TEXT_REPLIES = 2
MALFORMED_CALLS = 5
RUNAWAY_MODEL_CALLS = 500
# How far back (in tool results) the rules look.
LOOK_BACK = 60

WHAT_NOW = "Nothing more is spent until you say so. Press Continue to let it keep trying, send it a message saying what to try instead, or stop here."

# Codes of the notes that tell the model its reply did nothing (see ``nudge``).
CUT_OFF, EMPTY, AS_TEXT = "reply_cut_off", "reply_empty", "tools_as_text"


@dataclass(frozen=True)
class Found:
    reason: str  # the turn's pause_reason: "stuck" | "tools"
    why: str  # which rule
    text: str  # for the owner


def this_go(steps: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The steps since the run last started or the owner last said something:
    carrying on, or a new message, is a fresh start for these rules."""
    at = 0
    for i, s in enumerate(steps):
        if s["kind"] == "steer_read" or (s["kind"] == "note" and str(s["payload"].get("code", "")).startswith("resumed_")):
            at = i + 1
    return steps[at:]


def _digest(*parts: Any) -> str:
    return hashlib.sha256(json.dumps(parts, sort_keys=True, default=str).encode()).hexdigest()[:16]


def _results(steps: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Each answered tool call: ``{name, key, failed, same, path, hash, code, shown}``."""
    args = {s["payload"].get("call_id"): s["payload"].get("args") or {} for s in steps if s["kind"] == "tool"}
    out = []
    for s in steps:
        if s["kind"] != "result":
            continue
        r = s["payload"]
        name = str(r.get("name") or "")
        a = args.get(r.get("call_id"), {})
        data = r.get("data") if isinstance(r.get("data"), dict) else {}
        if not r.get("ok"):
            failed, same = True, _digest(r.get("code"), str(r.get("error") or "")[:300])
        elif name == "run_command" and (data.get("timed_out") or data.get("exit") != 0):
            failed, same = True, _digest(data.get("exit"), data.get("timed_out"), data.get("head"), data.get("tail"))
        else:
            failed, same = False, ""
        shown = str(a.get("command") or a.get("path") or a.get("query") or name)
        out.append(
            {
                "name": name,
                "key": _digest(name, a),
                "failed": failed,
                "same": same,
                "path": str(a.get("path") or ""),
                "hash": data.get("hash") if r.get("ok") and name in ("write_file", "edit_file") else None,
                "code": r.get("code"),
                "shown": " ".join(shown.split())[:120],
            }
        )
    return out[-LOOK_BACK:]


def same_failure(results: list[dict[str, Any]]) -> tuple[dict[str, Any], int] | None:
    """The newest result, when it is the same call failing the same way for
    the ``SAME_FAILURE_TIMES``-th time running (other calls in between don't
    count; that call succeeding or failing differently starts the count again)."""
    if not results or not results[-1]["failed"] or results[-1]["code"] in ("bad_call", "cancelled"):
        return None
    last = results[-1]
    n = 0
    for r in reversed(results):
        if r["key"] != last["key"]:
            continue
        if not r["failed"] or r["same"] != last["same"]:
            break
        n += 1
    return (last, n) if n >= SAME_FAILURE_TIMES else None


def edit_loop(results: list[dict[str, Any]]) -> str | None:
    """The file whose newest change put it back, for the ``EDIT_RETURNS``-th
    time, into a state an earlier change had already left it in."""
    if not results or not results[-1]["hash"]:
        return None
    path = results[-1]["path"]
    seen: set[str] = set()
    returns = 0
    for r in results:
        if r["path"] != path or not r["hash"]:
            continue
        if r["hash"] in seen:
            returns += 1
        seen.add(r["hash"])
    return path if returns >= EDIT_RETURNS else None


def malformed(results: list[dict[str, Any]]) -> int:
    """How many of the newest tool calls, running, were malformed."""
    n = 0
    for r in reversed(results):
        if r["code"] != "bad_call":
            break
        n += 1
    return n


def nudges(steps: list[dict[str, Any]]) -> dict[str, int]:
    """Replies running, at the end, that did nothing: by kind of nudge."""
    count: dict[str, int] = {}
    for s in reversed(steps):
        kind, p = s["kind"], s["payload"]
        if kind == "note" and p.get("code") in (CUT_OFF, EMPTY, AS_TEXT):
            count[p["code"]] = count.get(p["code"], 0) + 1
        elif kind in ("result", "check_result") or (kind == "model" and p.get("calls")):
            break
    return count


_CALL_MARKUP = re.compile(r"<\s*/?\s*(tool_call|tool_use|function_call|function_calls|invoke\b|function=)|\[TOOL_CALLS?\]|<\|tool_call", re.I)


def looks_like_a_tool_call(text: str, tool_names: list[str]) -> bool:
    """Prose that is really a tool call written out: tool-call markup, a JSON
    object naming one of the tools, or ``tool_name(`` at the start of a line."""
    if not text:
        return False
    if _CALL_MARKUP.search(text):
        return True
    names = "|".join(re.escape(n) for n in tool_names)
    if not names:
        return False
    if re.search(rf'"(name|tool|function|tool_name)"\s*:\s*"({names})"', text):
        return True
    return re.search(rf"^\s*`{{0,3}}\s*({names})\s*\(", text, re.M) is not None


def nudge(reply: dict[str, Any], tool_names: list[str], *, did_anything: bool) -> dict[str, Any] | None:
    """A reply with no tool call that is not an ending: the note that says so
    (``text`` for the owner, ``tell`` for the model), or None for a real ending.
    ``did_anything``: the run has made at least one tool call so far."""
    if reply.get("calls"):
        return None
    text = (reply.get("text") or "").strip()
    if looks_like_a_tool_call(text, tool_names):
        return {
            "code": AS_TEXT,
            "text": "The AI wrote a tool call out as text instead of making it, which does nothing. It was asked to use its tools properly.",
            "tell": "You wrote a tool call out as text. That does nothing: nothing was read, changed or run. Make the call through the tool-calling interface. If you are finished, say so in plain words without any tool-call text.",
            "to_model": True,
        }
    if reply.get("finish") == "length":
        return {
            "code": CUT_OFF,
            "text": "The AI's reply was cut off for being too long. It was asked to carry on in smaller steps.",
            "tell": "Your reply was cut off because it was too long, so nothing was done with it. Carry on in smaller steps: make one tool call at a time (write a long file in parts), or finish with a short answer.",
            "to_model": True,
        }
    if not text:
        return {
            "code": EMPTY,
            "text": "The AI replied with nothing. It was asked to carry on or to say it is finished.",
            "tell": "Your reply was empty. If the work is finished, say in plain words what you did"
            + (". " if did_anything else " (nothing has been done yet). ")
            + "If it is not, carry on with the tools.",
            "to_model": True,
        }
    return None


def look(steps: list[dict[str, Any]], *, model: str) -> Found | None:
    """Is this run going nowhere? Asked before every model call."""
    go = this_go(steps)
    results = _results(go)
    said = nudges(go)
    if said.get(AS_TEXT, 0) >= TOOLS_AS_TEXT_REPLIES:
        return Found(
            "tools",
            "tools_as_text",
            f"{model} isn't using its tools: {said[AS_TEXT]} times in a row it wrote a tool call out as text instead of making it, so nothing happened. "
            "Some models can't do this reliably. Choose another model for this project (under the message box), then press Continue. Or stop here.",
        )
    bad = malformed(results)
    if bad >= MALFORMED_CALLS:
        return Found(
            "tools",
            "malformed_calls",
            f"{model} isn't using its tools: its last {bad} tool calls were all malformed (a tool that doesn't exist, or arguments that make no sense), so nothing happened. "
            "Some models can't do this reliably. Choose another model for this project (under the message box), then press Continue. Or stop here.",
        )
    quiet = said.get(CUT_OFF, 0) + said.get(EMPTY, 0)
    if quiet >= NO_PROGRESS_REPLIES:
        return Found("stuck", "no_progress", f"The AI has replied {quiet} times in a row without doing anything and without finishing (its replies were empty or cut off). {WHAT_NOW}")
    hit = same_failure(results)
    if hit is not None:
        r, n = hit
        what = "The same command" if r["name"] == "run_command" else "The same step"
        return Found("stuck", "same_failure", f"{what} has failed in the same way {n} times in a row ({r['shown']}). The AI seems to be going in circles. {WHAT_NOW}")
    path = edit_loop(results)
    if path is not None:
        return Found("stuck", "edit_loop", f"The same change to {path[:120]} keeps being made and then undone. The AI seems to be going in circles. {WHAT_NOW}")
    return None


RUNAWAY = (
    f"This has taken {RUNAWAY_MODEL_CALLS} steps in one go. That is the most Promptly lets a run take without asking: "
    "a guard against work that never ends, not a sign that anything is wrong. Press Continue to let it carry on, or stop here."
)

__all__ = [
    "EDIT_RETURNS",
    "Found",
    "MALFORMED_CALLS",
    "NO_PROGRESS_REPLIES",
    "RUNAWAY",
    "RUNAWAY_MODEL_CALLS",
    "SAME_FAILURE_TIMES",
    "TOOLS_AS_TEXT_REPLIES",
    "look",
    "looks_like_a_tool_call",
    "nudge",
    "this_go",
]
