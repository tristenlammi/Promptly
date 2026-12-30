"""One turn on a person's own computer: who may, the prompt, the reply.

``stream`` is the only way in. It is called from one place,
``ModelRouter.stream_chat_events``, for a provider row of type ``computer``.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import re
import time
import uuid
from collections.abc import AsyncGenerator
from dataclasses import dataclass
from typing import Any

from . import MODEL_PREFIX, NAME, TYPE, disabled, link

logger = logging.getLogger("promptly.computer_models")

# One request: prompt and system prompt together. A frame is 512 KB, and this
# leaves room for the JSON around it.
MAX_PROMPT_CHARS = 380_000
# The longest one turn may run before it is stopped.
RUN_TIMEOUT_S = 900.0
# How long a second message of the same person waits for the first to finish.
QUEUE_WAIT_S = 600.0
# How long an answer waits on the computer for its tools: some of them wait for
# the person's yes.
HOLD_S = 1200.0
# After a tool call, how long to wait for another that belongs with it.
MORE_CALLS_S = 0.4
EFFORTS = frozenset({"low", "medium", "high"})

NOT_A_PERSONS_TURN = "The models on your computer only answer messages you send yourself. Promptly doesn't use them for anything it does in the background."
NOT_YOURS = "That model isn't available on this account."
SWITCHED_OFF = "Models on your computer are switched off on this server."
OFFLINE = "Your computer isn't connected right now, so its models can't answer. Open the Promptly app there, then send this again."


def _error(message: str, **kw: Any) -> Exception:
    from app.models_config.provider import ProviderError

    return ProviderError(message, **kw)


# ------------------------------------------------------------------ who may


def check(*, provider: Any, person_turn: uuid.UUID | None) -> uuid.UUID:
    """The person this turn is for, or a refusal. **Every rule about who may
    use someone's computer is here**, whatever the caller checked before: the
    row has an owner, the call names the person who sent the message (only a
    chat reply does; background callers name nobody), and they are the same
    person. Nobody else, admins included."""
    if disabled():
        raise _error(SWITCHED_OFF)
    owner = getattr(provider, "user_id", None)
    if getattr(provider, "type", None) != TYPE or owner is None:
        raise _error(NOT_YOURS)
    if person_turn is None:
        raise _error(NOT_A_PERSONS_TURN)
    if person_turn != owner:
        logger.warning("refused a turn on someone else's computer (provider %s)", getattr(provider, "id", None))
        raise _error(NOT_YOURS)
    return owner


def parts_of(model_id: str) -> tuple[str, str]:
    """``computer/claude/opus`` -> ``("claude", "opus")``."""
    agent, _, model = model_id.removeprefix(MODEL_PREFIX).partition("/")
    if not model_id.startswith(MODEL_PREFIX) or not agent or not model:
        raise _error(NOT_YOURS)
    return agent, model


# ------------------------------------------------------------------ the prompt


def _text_of(content: Any) -> str:
    """A message's text. Pictures are named, not sent: this path is text only."""
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        out: list[str] = []
        for part in content:
            text = getattr(part, "text", None)
            if isinstance(part, dict):
                if part.get("type") == "text":
                    text = part.get("text")
                elif part.get("type") in ("image_url", "image"):
                    out.append("[a picture was attached here; it can't be shown to this model]")
                    continue
            elif text is None and hasattr(part, "url"):
                out.append("[a picture was attached here; it can't be shown to this model]")
                continue
            if isinstance(text, str) and text:
                out.append(text)
        return "\n".join(out)
    return str(content)


def _rows(messages: Any) -> list[tuple[str, str]]:
    rows: list[tuple[str, str]] = []
    for m in messages or []:
        if isinstance(m, dict):
            role, text = str(m.get("role") or ""), _text_of(m.get("content"))
            if role == "tool":
                role = "tool result"
        else:
            role, text = str(getattr(m, "role", "") or ""), _text_of(getattr(m, "content", None))
        if text.strip():
            rows.append((role, text))
    return rows


def _turn(role: str, text: str) -> str:
    who = {"user": "The person", "assistant": "You", "system": "Note"}.get(role, role.capitalize())
    return f"<turn from=\"{who}\">\n{text}\n</turn>"


def build_prompt(messages: Any, system: str | None) -> tuple[str, str]:
    """``(prompt, system)`` for one run of the program.

    Every turn is its own run with nothing kept between them (see the
    design note: Promptly's message tree is the truth, so edits, regenerate
    and branches need no second copy of the chat to be kept in step). So the
    chat so far goes along as a transcript in front of the new message.
    Oldest turns are left out first when it would not fit, and the prompt
    says so.
    """
    rows = _rows(messages)
    sys_text = (system or "").strip()
    last_user = max((i for i, (role, _) in enumerate(rows) if role == "user"), default=None)
    if last_user is None:
        raise _error("There was no message to answer.")
    new = rows[last_user][1]
    before, after = rows[:last_user], rows[last_user + 1 :]
    room = MAX_PROMPT_CHARS - len(sys_text) - len(new) - 2_000
    if room < 0:
        raise _error(f"That message is too long for {NAME.lower()}. Shorten it, or attach less.")
    if not before and not after:
        return new, sys_text

    tail = [_turn(r, t) for r, t in after]
    room -= sum(len(t) + 2 for t in tail)
    kept: list[str] = []
    for role, text in reversed(before):
        piece = _turn(role, text)
        if len(piece) + 2 > room:
            break
        room -= len(piece) + 2
        kept.append(piece)
    kept.reverse()
    left_out = len(before) - len(kept)
    parts: list[str] = []
    if kept:
        parts.append("This is a conversation you are in the middle of. What was said so far, oldest first:")
        if left_out:
            parts.append(f"({left_out} earlier turns are left out here to fit.)")
        parts.append("\n\n".join(kept))
    elif left_out:
        parts.append(f"(The {left_out} earlier turns of this conversation are left out here to fit.)")
    parts.append("The person's new message, which you are answering now:")
    parts.append(new)
    if tail:
        parts.append("What has happened since that message:")
        parts.append("\n\n".join(tail))
        parts.append("Carry on from there.")
    return "\n\n".join(parts), sys_text


# ------------------------------------------------------------------ one at a time

_locks: dict[uuid.UUID, asyncio.Lock] = {}
_waiting: dict[uuid.UUID, int] = {}


def reset() -> None:
    """Tests."""
    _locks.clear()
    _waiting.clear()
    _held.clear()


def busy(user_id: uuid.UUID) -> bool:
    lock = _locks.get(user_id)
    return lock is not None and lock.locked()


def wanted(user_id: uuid.UUID) -> bool:
    """Another message of this person waits for its turn. A booking, which asks
    many times over, lets go between two steps then (app/booking/runner.py)."""
    return _waiting.get(user_id, 0) > 0


async def _take_turn(user_id: uuid.UUID) -> None:
    """One turn per person at a time, in the order they arrived. A second
    waits its turn (up to :data:`QUEUE_WAIT_S`); nothing ever runs beside
    another for the same person. In this process's memory: one uvicorn
    worker (see link.py)."""
    lock = _locks.setdefault(user_id, asyncio.Lock())
    _waiting[user_id] = _waiting.get(user_id, 0) + 1
    try:
        await asyncio.wait_for(lock.acquire(), timeout=QUEUE_WAIT_S)
    except asyncio.TimeoutError as e:
        raise _error(f"{NAME} is still answering your earlier message. Try again when it has finished.", status_code=429) from e
    finally:
        _waiting[user_id] -= 1


def _end_turn(user_id: uuid.UUID) -> None:
    lock = _locks[user_id]
    lock.release()
    if not lock.locked() and not _waiting.get(user_id):
        _locks.pop(user_id, None)
        _waiting.pop(user_id, None)


# ------------------------------------------------------------------ waiting for tools


@dataclass
class _Held:
    """An answer that stands still on the computer while Promptly runs the
    tools it called. It still has the person's turn."""

    ask: link.Ask
    calls: dict[str, str]  # our id for a call -> the computer's
    expiry: asyncio.TimerHandle | None = None


_held: dict[uuid.UUID, _Held] = {}
_ending: set[asyncio.Task] = set()


def _hold(user_id: uuid.UUID, held: _Held) -> None:
    def expire() -> None:
        if _held.get(user_id) is held:
            task = asyncio.ensure_future(_drop(user_id, held))
            _ending.add(task)
            task.add_done_callback(_ending.discard)

    held.expiry = asyncio.get_running_loop().call_later(HOLD_S, expire)
    _held[user_id] = held


def _pick_up(user_id: uuid.UUID, ids: set[str]) -> _Held | None:
    """The held answer these tool results are for."""
    held = _held.get(user_id)
    if held is None or not ids & held.calls.keys():
        return None
    del _held[user_id]
    if held.expiry is not None:
        held.expiry.cancel()
    return held


async def _drop(user_id: uuid.UUID, held: _Held) -> None:
    if _held.get(user_id) is held:
        del _held[user_id]
    if held.expiry is not None:
        held.expiry.cancel()
    try:
        await held.ask.stop()
    finally:
        _end_turn(user_id)


def _results(messages: Any) -> dict[str, str]:
    """The tool results at the end of a conversation, by the call they answer."""
    out: dict[str, str] = {}
    for m in reversed(messages or []):
        if not isinstance(m, dict) or m.get("role") != "tool":
            break
        out[str(m.get("tool_call_id"))] = _text_of(m.get("content"))
    return out


async def let_go(user_id: uuid.UUID, messages: Any) -> None:
    """The chat turn is over, however it ended: an answer that still waits for
    a tool of this conversation is stopped. Does nothing when none does."""
    ids = {
        str(c.get("id"))
        for m in messages or []
        if isinstance(m, dict)
        for c in m.get("tool_calls") or []
        if isinstance(c, dict)
    }
    held = _held.get(user_id)
    if held is not None and ids & held.calls.keys():
        await _drop(user_id, held)


# ------------------------------------------------------------------ the way in

_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")
_LIMIT = re.compile(r"usage limit|rate limit|limit reached|quota|too many requests", re.I)


def _count(v: Any) -> int:
    return v if isinstance(v, int) and not isinstance(v, bool) and 0 <= v < 1_000_000_000 else 0


def _tools_for_pc(tools: Any) -> list[dict[str, Any]]:
    out = []
    for t in tools or []:
        f = t.get("function") if isinstance(t, dict) else None
        if isinstance(f, dict) and isinstance(f.get("name"), str):
            out.append({"name": f["name"], "description": f.get("description") or "", "parameters": f.get("parameters") or {"type": "object", "properties": {}}})
    return out


async def stream(
    *,
    provider: Any,
    model_id: str,
    messages: Any,
    system: str | None,
    reasoning_effort: str | None,
    person_turn: uuid.UUID | None,
    tools: list[dict[str, Any]] | None = None,
) -> AsyncGenerator[Any, None]:
    """One stretch of a turn, as the stream events every other provider gives:
    up to the end of the answer, or to the tools it calls. After the latter the
    caller runs them and comes back with their results at the end of
    ``messages``, and the same run on the computer goes on. No database
    connection is held in here. If the caller stops listening (Stop), the
    computer is told to stop its program; :func:`let_go` does that for a turn
    that ends while tools run."""
    user_id = check(provider=provider, person_turn=person_turn)
    agent, model = parts_of(model_id)
    results = _results(messages)
    held = _pick_up(user_id, set(results))
    if held is None:
        # Before the wait: what can't be sent needs no turn.
        prompt, sys_text = build_prompt(messages, system)
        await _take_turn(user_id)
    keeps_turn = False
    ask: link.Ask | None = held.ask if held is not None else None
    try:
        if held is not None and not tools:
            # The last word is asked for without tools, and an answer under
            # way still has them. A new one reads what was found.
            await held.ask.stop()
            held = ask = None
            prompt, sys_text = build_prompt(messages, system)
        if held is not None:
            name = held.ask.line.name
            for ours, theirs in held.calls.items():
                await held.ask.result(theirs, results.get(ours) or "The tool gave no answer.")
        else:
            lines = link.of(user_id)
            if not lines:
                raise _error(OFFLINE, status_code=503)
            line = next((ln for ln in lines if ln.offers(agent, model)), None)
            if line is None:
                raise _error("Your computer is connected, but it isn't offering that model any more. Choose another one.", status_code=503)
            name = line.name
            ask = link.Ask(line)
            effort = reasoning_effort if reasoning_effort in EFFORTS else None
            given = _tools_for_pc(tools) if line.takes_tools(agent) else []
            await ask.start(agent=agent, model=model, effort=effort, system=sys_text, prompt=prompt, tools=given)
        assert ask is not None
        async with contextlib.aclosing(_listen(ask, name)) as events:
            calls: dict[str, str] = {}
            async for ev in events:
                if isinstance(ev, tuple):
                    calls[ev[0]] = ev[1]
                else:
                    yield ev
        if calls:
            _hold(user_id, _Held(ask, calls))
            keeps_turn = True
    except link.Offline as e:
        raise _error(f"{name} went offline before it finished answering.", status_code=503) from e
    except asyncio.TimeoutError as e:
        raise _error(f"{name} took too long and was stopped.") from e
    finally:
        if not keeps_turn:
            try:
                if ask is not None:
                    await ask.stop()
            finally:
                _end_turn(user_id)


async def _listen(ask: link.Ask, name: str) -> AsyncGenerator[Any, None]:
    """What comes from the computer, up to its end or its tool calls. For each
    call also a pair: our id for it and the computer's."""
    from app.models_config.provider import FinishEvent, ReasoningDelta, TextDelta, ToolCallDelta, UsageEvent

    deadline = time.monotonic() + RUN_TIMEOUT_S
    calls = 0
    while True:
        try:
            left = max(0.1, deadline - time.monotonic())
            kind, value = await ask.next(min(left, MORE_CALLS_S) if calls else left)
        except asyncio.TimeoutError:
            if not calls:
                raise
            yield FinishEvent("tool_calls")
            return
        if kind == "text":
            yield TextDelta(value)
        elif kind == "think":
            yield ReasoningDelta(value)
        elif kind == "call":
            theirs, args = str(value.get("call"))[:40], value.get("args")
            ours = f"call_pc_{ask.id[:12]}_{theirs}"
            yield ours, theirs
            yield ToolCallDelta(index=calls, id=ours, name=str(value.get("name"))[:128], arguments=json.dumps(args if isinstance(args, dict) else {}))
            calls += 1
        elif value.get("ok") is True:
            yield FinishEvent("stop")
            used_in, used_out = _count(value.get("in")), _count(value.get("out"))
            if used_in or used_out:
                yield UsageEvent(prompt_tokens=used_in, completion_tokens=used_out, total_tokens=used_in + used_out)
            return
        else:
            said = _CONTROL.sub(" ", str(value.get("error") or "")).strip()[:400]
            raise _error(f"{name} couldn't answer: {said or 'no reason given'}", status_code=429 if _LIMIT.search(said) else None)
