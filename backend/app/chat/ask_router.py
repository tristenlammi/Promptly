"""The Ask panel's own few addresses; everything else is the chat's."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.chat import ask_panel
from app.chat.models import Conversation, Message
from app.chat.schemas import ConversationSummary
from app.database import get_db

router = APIRouter()


class AskNow(BaseModel):
    """The conversation that's going on, if there is one."""

    id: uuid.UUID | None = None


class EarlierAsk(BaseModel):
    id: uuid.UUID
    title: str | None = None
    updated_at: datetime


async def _mine(db: AsyncSession, user: User, conversation_id: uuid.UUID) -> Conversation:
    conv = await db.get(Conversation, conversation_id)
    if conv is None or conv.user_id != user.id or conv.ask_state is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return conv


@router.get("/ask", response_model=AskNow)
async def ask_now(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> AskNow:
    conv = await ask_panel.current(db, user)
    return AskNow(id=conv.id if conv else None)


@router.post("/ask", response_model=AskNow)
async def ask_begin(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> AskNow:
    return AskNow(id=(await ask_panel.current_or_new(db, user)).id)


@router.post("/ask/fresh", status_code=204)
async def ask_fresh(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    await ask_panel.start_fresh(db, user)
    await db.commit()


@router.get("/ask/earlier", response_model=list[EarlierAsk])
async def ask_earlier(db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> list[EarlierAsk]:
    rows = await db.execute(
        select(Conversation)
        .where(
            Conversation.user_id == user.id,
            Conversation.ask_state == ask_panel.PAST,
            exists().where(Message.conversation_id == Conversation.id),
        )
        .order_by(Conversation.updated_at.desc())
        .limit(50)
    )
    return [EarlierAsk(id=c.id, title=c.title, updated_at=c.updated_at) for c in rows.scalars()]


@router.post("/ask/{conversation_id}/carry-on", response_model=AskNow)
async def ask_carry_on(conversation_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> AskNow:
    conv = await _mine(db, user, conversation_id)
    await ask_panel.carry_on(db, user, conv)
    await db.commit()
    return AskNow(id=conv.id)


@router.post("/ask/{conversation_id}/to-chats", response_model=ConversationSummary)
async def ask_to_chats(
    conversation_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)
) -> ConversationSummary:
    """Open in Chats: from here on it's a chat like any other."""
    conv = await _mine(db, user, conversation_id)
    conv.ask_state = None
    conv.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(conv)
    return ConversationSummary.model_validate(conv)
