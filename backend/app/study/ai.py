"""Study's calls to the model. Every one asks for JSON in a stated shape and
is checked by code before anything is kept; an answer that fails the check
is asked for again (with what was wrong), and after ``TRIES`` the call
fails cleanly with :class:`ModelFailed`. Nothing is ever parsed out of prose.
What is said to it is in ``prompts.py``.

Two models can be set (Settings, This Promptly, Models): one that writes lessons and one that
marks. With no second one, the first does both.

Tests replace :func:`raw_call` (the one place text comes back from a model).
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
from dataclasses import dataclass
from typing import Any, Callable

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.study.steps import StepInvalid

logger = logging.getLogger("promptly.study")

TRIES = 3


class ModelFailed(Exception):
    """The model couldn't be reached, or didn't give a usable answer."""


class NoModel(Exception):
    """No model is set up for Study."""


@dataclass
class Teacher:
    provider: Any
    model_id: str
    user: User | None


async def resolve(db: AsyncSession, user: User, job: str = "write") -> Teacher:
    """The model for a job: ``write`` (plans, lessons, talking) or ``mark``
    (marking, looking again). Marking has its own if an admin set one; else
    Settings, This Promptly, Models, else the default chat model, else the model this
    person last chatted with."""
    from app.app_settings.defaults import load_effective_defaults
    from app.models_config.models import ModelProvider

    d = await load_effective_defaults(db)
    pairs = [(d.study_provider_id, d.study_model_id), (d.default_chat_provider_id, d.default_chat_model_id)]
    if job == "mark":
        pairs.insert(0, (d.study_mark_provider_id, d.study_mark_model_id))
    for pid, mid in pairs:
        if pid and mid:
            # A custom default (the built-in Promptly model) teaches with
            # the model behind it.
            from app.custom_models.resolver import base_pair

            pair = await base_pair(db, pid, mid)
            if pair is not None:
                return Teacher(pair[0], pair[1], user)
    from app.chat.models import Conversation

    row = (
        await db.execute(
            select(Conversation.provider_id, Conversation.model_id)
            .where(Conversation.user_id == user.id, Conversation.provider_id.is_not(None), Conversation.model_id.is_not(None))
            .order_by(Conversation.updated_at.desc())
            .limit(1)
        )
    ).first()
    if row is not None:
        p = await db.get(ModelProvider, row.provider_id)
        if p is not None and p.enabled:
            return Teacher(p, row.model_id, user)
    raise NoModel()


def can_see(t: Teacher) -> bool:
    """Whether this model takes pictures (its provider's own list says so)."""
    from app.chat.router import _model_supports_vision

    return t.provider is not None and _model_supports_vision(t.provider, t.model_id)


#: Above this many tokens an answer counts as long: more time, and a fall back to this
#: size for a model that refuses to write more.
LONG_ANSWER = 8000
# What an empty answer is asked again with, at least (see ask_json).
EMPTY_RETRY_ROOM = 4000


async def raw_call(t: Teacher, call: str, *, system: str, messages: list[dict[str, Any]], max_tokens: int, temperature: float = 0.4) -> str:
    """One whole answer from the model, as text. ``call`` names what is being
    asked for (``pack``, ``step:mcq``, ``grade``…): the model never sees it. A
    message's content is text, or the parts of one with pictures in it."""
    from app.chat.personal_context import with_now
    from app.chat.titler import _strip_think_blocks
    from app.models_config.provider import ChatMessage, ProviderError, model_router

    if t.user is not None:
        # Study's spend counts towards this person's usage and budget, also
        # when the call comes from a background build (no request to say so).
        from app.billing.usage_context import bill_usage_to

        bill_usage_to(t.user.id)
    msgs = [ChatMessage(role=m["role"], content=m["content"]) for m in messages]
    system = with_now(system, t.user)

    # A long answer (a thorough course plan) needs longer than a step does.
    patience = 150 if max_tokens <= LONG_ANSWER else 420

    async def collect(reasoning: str | None, room: int) -> str:
        parts: list[str] = []
        async with asyncio.timeout(patience):
            async for token in model_router.stream_chat(
                source="study", bill_to=t.user.id,
                provider=t.provider, model_id=t.model_id, messages=msgs, system=system,
                temperature=temperature, max_tokens=room, reasoning_effort=reasoning,
            ):
                parts.append(token)
        return "".join(parts)

    async def answer(room: int) -> str:
        try:
            return await collect("off", room)
        except ProviderError as e:
            if "reasoning" not in str(e).lower():
                raise
            return await collect(None, room)

    try:
        try:
            raw = await answer(max_tokens)
        except ProviderError as e:
            # A model that can't write that much says so: ask again within what most can.
            if max_tokens <= LONG_ANSWER or not re.search(r"max_?tokens|maximum|output", str(e), re.I):
                raise
            raw = await answer(LONG_ANSWER)
    except TimeoutError as e:
        raise ModelFailed("The model took too long.") from e
    except ProviderError as e:
        logger.info("study model call failed (%s): %s", call, type(e).__name__)
        raise ModelFailed("The model couldn't be reached.") from e
    return _strip_think_blocks(raw).strip()


def parse_json(raw: str) -> Any:
    """The JSON object in a model's answer. The object runs from the first ``{`` to the
    last ``}``, whatever is wrapped round it. (Looking for a pair of code fences to
    unwrap is wrong: a lesson about commands has fences INSIDE its strings, and the
    first pair of those cut the answer short.) A line break typed inside a string, which
    strict JSON forbids and models write in code samples, is taken as written."""
    text = (raw or "").strip()
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end <= start:
        raise StepInvalid("no JSON object in the answer")
    body = text[start : end + 1]
    try:
        return json.loads(body, strict=False)
    except json.JSONDecodeError as e:
        err = StepInvalid("the JSON was cut off or malformed")
        # For the log and for the model's second try; never shown to the learner.
        err.where = f"{e.msg} at character {e.pos} of {len(body)}, near {body[max(0, e.pos - 60) : e.pos + 20]!r}"  # type: ignore[attr-defined]
        raise err from e


def parse_cut(raw: str) -> Any:
    """The JSON of an answer that stopped half-way, as far as it got: cut back
    to the last thing that was finished, and closed. For answers whose parts
    stand on their own (a lesson with four questions instead of six)."""
    text = raw or ""
    start = text.find("{")
    if start == -1:
        raise StepInvalid("no JSON object in the answer")
    stack: list[str] = []
    in_string = escaped = False
    ends: list[tuple[int, tuple[str, ...]]] = []  # where a finished object or list ends, and what was still open
    for i in range(start, len(text)):
        ch = text[i]
        if in_string:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_string = False
            continue
        if ch == '"':
            in_string = True
        elif ch in "{[":
            stack.append("}" if ch == "{" else "]")
        elif ch in "}]":
            if not stack or stack.pop() != ch:
                break
            ends.append((i + 1, tuple(stack)))
            if not stack:
                break
    for end, still_open in reversed(ends[-12:]):
        try:
            return json.loads(text[start:end] + "".join(reversed(still_open)), strict=False)
        except json.JSONDecodeError:
            continue
    raise StepInvalid("the JSON was cut off or malformed")


async def ask_json(
    t: Teacher, call: str, *, system: str, prompt: Any, check: Callable[[Any], Any], max_tokens: int = 2500, temperature: float = 0.4,
    tries: int = TRIES, cut_ok: bool = False,
) -> Any:
    """Ask for JSON and return ``check(parsed)``. ``check`` raises
    :class:`StepInvalid` for an answer that can't be used; the model is then
    told why and asked again, up to ``tries`` times. ``cut_ok``: an answer that
    ran out of room is used as far as it got, if ``check`` will have it."""
    messages: list[dict[str, Any]] = [{"role": "user", "content": prompt}]
    last = ""
    room = max_tokens
    for attempt in range(tries):
        raw = await raw_call(t, call, system=system, messages=messages, max_tokens=room, temperature=temperature)
        if not raw.strip():
            # Nothing at all: a model that thinks before it writes (and can't be told
            # not to) spent the whole allowance thinking. Telling it the answer was
            # unusable changes nothing; the same question with more room does.
            last = "the answer was empty"
            logger.info("study: empty %s answer (try %d, room %d)", call, attempt + 1, room)
            room = min(max(room * 4, EMPTY_RETRY_ROOM), LONG_ANSWER)
            messages = [{"role": "user", "content": prompt}]
            continue
        try:
            try:
                parsed = parse_json(raw)
            except StepInvalid:
                if not cut_ok:
                    raise
                parsed = parse_cut(raw)
            return check(parsed)
        except StepInvalid as e:
            last = str(e)
            where = getattr(e, "where", "")
            logger.info("study: unusable %s answer (try %d, %d chars): %s %s", call, attempt + 1, len(raw), last, where)
            # An answer that ran out of room would run out again: ask for less writing.
            shorter = " Your answer ran out of room: keep every string short and write the JSON on as few lines as you can." if "cut off" in last and len(raw) > max_tokens * 2.5 else ""
            messages = [
                {"role": "user", "content": prompt},
                {"role": "assistant", "content": raw[:6000] or "(nothing)"},
                {"role": "user", "content": f"That can't be used: {last}{f' ({where})' if where else ''}.{shorter} Reply again with the JSON object only, in exactly the shape asked for."},
            ]
    raise ModelFailed(f"The model didn't give a usable answer ({last}).")
