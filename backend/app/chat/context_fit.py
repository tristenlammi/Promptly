"""Fitting a request into a small context window.

A model on somebody's own machine often has 4,000–32,000 tokens for
everything: tools, instructions, what was looked up, the conversation and
the answer. Sent more than that, an Ollama model silently loses the *start*
of the request, which is where the tools and instructions are, so it seemed
not to know the apps at all. For such a model:

* the tools get a share of the window (``select.py`` fills it, this message's
  first; :func:`tool_budget`);
* what was looked up for the message is shortened, the longest pieces first
  (:func:`trim_blocks`);
* the oldest messages are left out, then long tool results shortened, until
  the rest fits (:func:`fit_history`).

A model with a big window, or one whose window nobody knows, is left alone.
Token counts are estimates, on the careful side.
"""
from __future__ import annotations

import os
from typing import Any

from app.chat.context_usage import history_chars

# Windows up to this are fitted; bigger ones have room.
SMALL = 32_768
# What Ollama gives a request when nobody set a length (docker-compose sets 8192).
_OLLAMA = 8_192
_CHARS_PER_TOKEN = 3.5
LEFT_OUT = "Earlier messages of this chat were left out to fit this model's memory. If one is needed, say so."
CUT = "\n[shortened to fit]"


def window_for(provider: Any, model_id: str) -> int | None:
    """The model's context window, when it's known and small enough to matter."""
    window = None
    for row in getattr(provider, "models", None) or []:
        if isinstance(row, dict) and row.get("id") == model_id:
            window = row.get("context_window")
            break
    if not isinstance(window, int) or window <= 0:
        if getattr(provider, "type", None) != "ollama":
            return None
        try:
            window = int(os.environ.get("OLLAMA_CONTEXT_LENGTH", "") or 0) or _OLLAMA
        except ValueError:
            window = _OLLAMA
    return window if window <= SMALL else None


def tool_budget(window: int) -> int:
    """Tokens the tool descriptions may take: about a fifth of the window,
    and never more than a big model gets."""
    return min(3_000, max(900, int(window * 0.2)))


def tokens(chars: int) -> int:
    return int(chars / _CHARS_PER_TOKEN) + 1


def _cut(text: str, keep: int) -> str:
    """The start of ``text``, ending at a line or a word."""
    if len(text) <= keep:
        return text
    end = "\n</untrusted_content>"
    head = text[: max(0, keep - len(CUT) - len(end))]
    at = max(head.rfind("\n"), head.rfind(" "))
    if at > len(head) * 0.7:
        head = head[:at]
    # Something framed as outside content stays framed (R-019).
    framed = head.count("<untrusted_content") > head.count("</untrusted_content>")
    return head.rstrip() + CUT + (end if framed else "")


def trim_blocks(blocks: list[str], window: int) -> list[str]:
    """What was looked up for this message, in at most a quarter of the
    window: the longest pieces are cut first, short ones stay whole."""
    most = int(window * 0.25 * _CHARS_PER_TOKEN)
    if sum(map(len, blocks)) <= most:
        return blocks
    # The length every piece may have so that together they fit.
    level, rest, todo = 0, most, sorted(map(len, blocks))
    while todo:
        share = rest // len(todo)
        if todo[0] > share:
            level = share
            break
        rest -= todo.pop(0)
    return [_cut(b, max(200, level)) if len(b) > level else b for b in blocks] if level else blocks


def _role(m: Any) -> str:
    return (m.get("role") if isinstance(m, dict) else getattr(m, "role", "")) or ""


def fit_history(history: list[Any], *, window: int, fixed_chars: int, answer_tokens: int | None = None) -> tuple[list[Any], bool]:
    """The conversation that fits beside ``fixed_chars`` of instructions and
    tools, and whether messages were left out. The newest message of the
    user and everything after it always stay; the list itself isn't changed."""
    reserve = min(answer_tokens or window // 5, window // 3)
    room = int((window - reserve) * _CHARS_PER_TOKEN) - fixed_chars
    if history_chars(history) <= room:
        return history, False
    last_user = max((i for i, m in enumerate(history) if _role(m) == "user"), default=0)
    start = 0
    while start < last_user and history_chars(history[start:]) > room:
        start += 1
        # A conversation starts with the user, never halfway a tool call.
        while start < last_user and _role(history[start]) != "user":
            start += 1
    kept = list(history[start:])
    # Still too long: this turn's own tool results, the longest first.
    for _ in range(12):
        over = history_chars(kept) - room
        if over <= 0:
            break
        sizes = [(len(m["content"]), i) for i, m in enumerate(kept) if isinstance(m, dict) and _role(m) == "tool" and isinstance(m.get("content"), str)]
        size, i = max(sizes, default=(0, -1))
        if size <= 600:
            break
        kept[i] = {**kept[i], "content": _cut(kept[i]["content"], max(500, size - over, size // 3))}
    return kept, start > 0


__all__ = ["LEFT_OUT", "SMALL", "fit_history", "tokens", "tool_budget", "trim_blocks", "window_for"]
