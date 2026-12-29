"""The one Ask panel: an ordinary chat that sits beside every page.

``Conversation.ask_state`` marks it: ``"now"`` is the one that goes along from
page to page (at most one a person), ``"past"`` an earlier one after "Start
fresh". Both stay out of the Chats list; NULL is any other chat, and what
"Open in Chats" makes of it. The loop, tools, cards and streaming are the
chat's own (``router.py``); only what is said here is added.

What the person has open comes as a small reference (``app.looking``) that is
kept with the question, checked and described each time a reply is written.
"""
from __future__ import annotations

import logging
import time
import uuid
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.chat.models import Conversation, Message
from app.looking import Look

logger = logging.getLogger("promptly.chat.ask_panel")

NOW = "now"
PAST = "past"

# It never ends by itself, so it is condensed by itself: at this many tokens,
# or three quarters of a smaller model's window.
CONDENSE_AT = 60_000

NOTE = (
    "You are the Ask panel: a narrow column beside the page the user has open in Promptly. Keep answers short, a few "
    "sentences or a short list; no headings, no tables unless asked. When they say \"this\", \"it\" or \"here\" they "
    "mean what they have open, which is described with their latest message. The conversation goes along as they move "
    "between apps, so earlier messages may be about other pages. If no page is described you can't see it: say so if "
    "they ask about it, and help with anything else. Rooms, the Porch and Passwords are never shown to you, because "
    "what people write to each other and people's passwords are private. When you changed something, say what in a few "
    "words: the user sees a card for it."
)

UNSEEN = "You can't see the page the user has open right now."


def turn_note(look: Look | None, earlier: list[dict[str, Any]]) -> str:
    """What goes with this one question."""
    text = f"The user has this open right now: {look.says}" if look is not None else UNSEEN
    if earlier:
        text += "\n\nEarlier in this conversation they had open: " + ", ".join(f"{r['kind']} {r['id']} ({r['app']})" for r in earlier) + "."
    return text


def earlier_refs(messages: list[Message], now: dict[str, Any] | None, most: int = 3) -> list[dict[str, Any]]:
    """The last few other things they had open, newest first: kind and id only."""
    from app.looking import LookingAt, clean

    out: list[dict[str, Any]] = []
    seen = {(now or {}).get("id")}
    for m in reversed(messages):
        ref = m.looking_at if m.role == "user" else None
        if not isinstance(ref, dict) or not ref.get("id") or ref["id"] in seen:
            continue
        try:
            ref = clean(LookingAt.model_validate(ref))
        except ValueError:
            continue
        if ref and ref.get("id"):
            seen.add(ref["id"])
            out.append(ref)
        if len(out) == most:
            break
    return out


# ------------------------------------------------------------ which chat


async def current(db: AsyncSession, user: User) -> Conversation | None:
    return (await db.execute(select(Conversation).where(Conversation.user_id == user.id, Conversation.ask_state == NOW))).scalar_one_or_none()


async def current_or_new(db: AsyncSession, user: User) -> Conversation:
    """The going conversation, made if there is none. Two windows asking at
    the same moment get the same one. Commits."""
    conv = await current(db, user)
    if conv is not None:
        return conv
    from app.app_settings.defaults import load_effective_defaults

    eff = await load_effective_defaults(db)
    mine = user.settings or {}
    model, provider = mine.get("default_model_id"), mine.get("default_provider_id")
    if not (model and provider):
        model, provider = (eff.default_chat_model_id, eff.default_chat_provider_id) if eff.default_chat_configured else (None, None)
    conv = Conversation(user_id=user.id, ask_state=NOW, web_search_mode="auto", model_id=model, provider_id=await _known(db, provider))
    db.add(conv)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        found = await current(db, user)
        if found is None:
            raise
        return found
    await db.refresh(conv)
    return conv


async def _known(db: AsyncSession, provider_id: Any) -> uuid.UUID | None:
    """A saved default may name a provider that has gone since."""
    from app.models_config.models import ModelProvider

    try:
        row = await db.get(ModelProvider, uuid.UUID(str(provider_id))) if provider_id else None
    except ValueError:
        row = None
    return row.id if row is not None else None


async def start_fresh(db: AsyncSession, user: User) -> None:
    """The next question starts a new one; this one is kept under Earlier."""
    await db.execute(
        update(Conversation)
        .where(Conversation.user_id == user.id, Conversation.ask_state == NOW)
        .values(ask_state=PAST, updated_at=Conversation.updated_at)
    )


async def carry_on(db: AsyncSession, user: User, conv: Conversation) -> None:
    """Go on with an earlier one."""
    if conv.ask_state != NOW:
        await start_fresh(db, user)
        await db.flush()
        conv.ask_state = NOW


# ------------------------------------------------------------ one at a time

# Being sent, before its answer is a running stream (one server process).
_sending: dict[uuid.UUID, float] = {}
_SENDING_S = 10.0


def claim(conversation_id: uuid.UUID) -> bool:
    """Two windows asking at the same moment: the second question would push
    the first one's answer out of the conversation. It waits (the panel asks
    again by itself). ``sent`` gives the place back."""
    from app.chat.stream_runner import find_active_for_conversation

    now = time.monotonic()
    if now - _sending.get(conversation_id, -_SENDING_S) < _SENDING_S or find_active_for_conversation(conversation_id=conversation_id) is not None:
        return False
    _sending[conversation_id] = now
    return True


def sent(conversation_id: uuid.UUID) -> None:
    _sending.pop(conversation_id, None)


# ------------------------------------------------------------ a long one


def _window(provider: Any, model_id: str) -> int | None:
    for row in getattr(provider, "models", None) or []:
        if isinstance(row, dict) and row.get("id") == model_id:
            size = row.get("context_window")
            return size if isinstance(size, int) and size > 0 else None
    return None


def too_long(usage: dict[str, Any] | None, provider: Any, model_id: str) -> bool:
    history = ((usage or {}).get("parts") or {}).get("history") or 0
    window = _window(provider, model_id)
    return history > min(CONDENSE_AT, int(window * 0.75) if window else CONDENSE_AT)


async def condense(conversation_id: uuid.UUID) -> bool:
    """Sum up the middle, as "Compact" does in a chat. In the background,
    after a reply; if it can't be done the next reply tries again."""
    from app.chat.compaction import CompactionError, compact_conversation
    from app.chat.router import _conversation_llm
    from app.database import SessionLocal

    try:
        async with SessionLocal() as db:
            conv = await db.get(Conversation, conversation_id)
            if conv is None or conv.ask_state is None:
                return False
            provider, model_id = await _conversation_llm(conv, db)
            await compact_conversation(conversation=conv, llm_provider=provider, llm_model_id=model_id, db=db)
            return True
    except CompactionError as e:
        logger.info("ask panel: not condensed: %s", e)
    except Exception:  # noqa: BLE001 — never worth more than a log line
        logger.exception("ask panel: condensing failed")
    return False
