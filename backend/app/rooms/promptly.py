"""``@promptly`` — the only AI in Rooms.

A message that mentions it gets an answer posted in the room (kind
``promptly``, a reply to the ask), made with the *asking* person's model.

What it sees, and nothing else: **the one message that mentions it**, the
name of the person who wrote it, and, when that message is a *reply*, **the
one message it replies to** (who wrote it and its words; :func:`quoted`). The
quote shows in the room above the ask, which is how the asker chose to show
it. Replying to one of its own answers is the same thing, so a follow-up
works by replying. Never earlier messages, other people's messages,
attachments or pictures. There is no switch that widens this (owner rule,
2026-11-15: Rooms and Porch are never read or indexed by AI;
``tests/test_social_no_ai.py`` holds it).

When it can't answer, only the person who asked is told
(``meta.unanswered``, which nobody else's page is sent, and a live event to
them alone): the chat isn't bothered with somebody's settings.

No tools: it can't reach anyone's files, photos, memories or other rooms.
"""
from __future__ import annotations

from app.net.send_links import strip_send_keys

import logging
import uuid

from sqlalchemy import select

from app.database import SessionLocal

from . import core
from .models import Room, RoomMessage, RoomSpace

logger = logging.getLogger("promptly.rooms.promptly")

MAX_CHARS = 24_000


async def model_for(db, user):  # noqa: ANN001, ANN201
    """The asker's provider + model, the way their chats pick one: their
    default, else the admin's, else the model they last chatted with,
    else the first chat model they can use."""
    from app.app_settings.defaults import load_effective_defaults
    from app.chat.models import Conversation
    from app.files.editor_ai import resolve_model
    from app.models_config.router import list_available_models_for

    s = user.settings or {}
    pid, mid = s.get("default_provider_id"), s.get("default_model_id")
    if not (pid and mid):
        eff = await load_effective_defaults(db)
        pid, mid = eff.default_chat_provider_id, eff.default_chat_model_id
    available = [m for m in await list_available_models_for(user, db) if not m.supports_image_output]
    usable = {(str(m.provider_id), m.model_id) for m in available}
    if not (pid and mid) or (str(pid), str(mid)) not in usable:
        last = (
            await db.execute(
                select(Conversation.provider_id, Conversation.model_id)
                .where(Conversation.user_id == user.id, Conversation.model_id.is_not(None))
                .order_by(Conversation.updated_at.desc())
                .limit(1)
            )
        ).first()
        if last and (str(last[0]), str(last[1])) in usable:
            pid, mid = last
        elif available:
            pid, mid = available[0].provider_id, available[0].model_id
        else:
            raise LookupError("no model")
    return await resolve_model(db, user, uuid.UUID(str(pid)), str(mid))


QUOTE_CHARS = 8_000


async def quoted(db, ask: RoomMessage) -> tuple[str, str] | None:  # noqa: ANN001
    """``(who wrote it, its words)`` for the one message ``ask`` replies to,
    or None. This is the only other message @promptly is ever given: fetched
    by its id from the ask itself, never searched for, and words only (a
    voice message's are its transcript; files and pictures are never read)."""
    from app.auth.models import User

    if ask.reply_to_id is None:
        return None
    m = await db.get(RoomMessage, ask.reply_to_id)
    if m is None or m.room_id != ask.room_id or m.deleted_at is not None or m.kind == "system":
        return None
    if m.kind == "promptly":
        who = "you (Promptly), earlier"
    else:
        author = await db.get(User, m.author_id) if m.author_id else None
        who = author.username if author is not None else "someone"
    voice = (m.meta or {}).get("voice")
    if isinstance(voice, dict):
        words = " ".join(str(voice.get("transcript") or "").split())
        text = f"(a voice message) {words}" if words else "(a voice message; its words haven't been written out, so you can't tell what it says)"
    else:
        text = strip_send_keys(m.body or "").strip() or "(no words: a file or a picture, which you can't see)"
    return who, text[:QUOTE_CHARS]


async def build(db, room: Room, ask: RoomMessage, asker) -> tuple[str, list[dict]]:  # noqa: ANN001
    """The system prompt and messages @promptly is given: the asking message,
    and the one message it replies to if it is a reply (:func:`quoted`).
    Nothing else of the room is loaded here, on purpose."""
    space = await db.get(RoomSpace, room.space_id) if room.space_id else None
    if space is None:
        where = "a chat between two people"
    else:
        where = f"the group “{space.name}”" if space.name else "a group"
        if room.id != space.main_room_id:
            where += f", in its topic “{room.name}”"
    question = strip_send_keys(ask.body)[-MAX_CHARS:]
    quote = await quoted(db, ask)
    sees = (
        "You can only see the one message that mentions you, and the one message it was written in reply to (quoted below). "
        if quote
        else "You can only see the one message that mentions you. "
    )
    system = (
        f"You are Promptly, a helpful assistant people can @-mention in a group chat. You're in {where}. "
        f"{asker.username} just asked you something.\n"
        f"{sees}You can't see earlier messages, attachments "
        "or anything else in this conversation, and nobody can switch that on. If the question needs them, say so "
        "and ask for what you need to be put in the message (or for them to reply to the message they mean).\n"
        "You can't see anyone's files, photos, notes, memories or other rooms, and you can't take actions. "
        "Reply like a person in a chat: short and direct (a few sentences; bullet points or Markdown only when they help). "
        "Don't start with a greeting or restate the question."
    )
    content = f"{asker.username}: {question}"
    if quote:
        who, text = quote
        content = f"{asker.username} is replying to this message from {who}:\n<quoted>\n{text}\n</quoted>\n\n{content}"
    messages = [{"role": "user", "content": content}]
    return system, messages


async def answer(ask_id: uuid.UUID) -> uuid.UUID | None:
    """Run in the background after an @promptly message commits. Returns
    the reply's id."""
    from app.auth.models import User
    from app.files.editor_ai import complete

    async with SessionLocal() as db:
        ask = await db.get(RoomMessage, ask_id)
        if ask is None or ask.author_id is None:
            return None
        room = await db.get(Room, ask.room_id)
        asker = await db.get(User, ask.author_id)
        if room is None or asker is None:
            return None
        members = await core.readers(db, room, ask.seq)
        await core.publish(members, {"type": "promptly_thinking", "room_id": str(room.id), "on": True})
        try:
            why = None
            try:
                provider, model_id = await model_for(db, asker)
            except LookupError:
                why = "Promptly's AI isn't set up yet. Ask whoever looks after this Promptly."
            except Exception as e:  # noqa: BLE001 — resolve_model raises HTTPException
                logger.info("@promptly has no model in %s: %s", room.id, e)
                why = "Your AI model isn't available. Pick another in Settings."
            else:
                system, messages = await build(db, room, ask, asker)
                try:
                    text = await complete(provider, model_id, source="rooms", system=system, messages=messages, max_tokens=1200, temperature=0.4, timeout=90.0, user=asker)
                    if not (text or "").strip():
                        why = "It came back without an answer."
                except Exception as e:  # noqa: BLE001
                    logger.info("@promptly failed in %s: %s", room.id, e)
                    why = "It couldn't answer just now. Try again in a minute."
            await _unanswered(db, room, ask, why)
            if why is not None:
                return None
            reply = await post(db, room, text.strip()[: core.MAX_BODY], reply_to=ask, asked_by=asker.id)
            return reply.id
        finally:
            await core.publish(members, {"type": "promptly_thinking", "room_id": str(room.id), "on": False})


async def _unanswered(db, room: Room, ask: RoomMessage, why: str | None) -> None:  # noqa: ANN001
    """Kept on the asker's own message for as long as it isn't answered, and
    told to them alone (``core.messages_out`` sends it to nobody else)."""
    await db.refresh(ask)  # a link preview may have been added meanwhile
    before = (ask.meta or {}).get("unanswered")
    if before == why:
        return
    ask.meta = {**{k: v for k, v in (ask.meta or {}).items() if k != "unanswered"}, **({"unanswered": why} if why else {})}
    await db.commit()
    await core.publish([ask.author_id], {"type": "message_edit", "message": await core.message_out(db, ask, ask.author_id)})


async def post(db, room: Room, body: str, *, reply_to: RoomMessage, asked_by: uuid.UUID) -> RoomMessage:  # noqa: ANN001
    """Post Promptly's message (its own seq), publish it and push it."""
    from app.background import spawn

    from .push import fan_out
    from .service import next_seq

    locked = await db.get(Room, room.id, with_for_update=True)
    seq = next_seq(locked)
    msg = RoomMessage(
        room_id=room.id,
        seq=seq,
        author_id=None,
        kind="promptly",
        body=body,
        reply_to_id=reply_to.id,
        mentions=[],
        meta={"asked_by": str(asked_by)},
    )
    db.add(msg)
    await db.commit()
    await db.refresh(msg)
    out = await core.message_out(db, msg)
    await core.tell(db, room, {"type": "message", "message": out}, msg.seq)
    spawn(fan_out(msg.id), name=f"rooms-push-{msg.id}")
    return msg
