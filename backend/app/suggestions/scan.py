"""Looks through new email for suggestions. Runs in the mail worker.

Off until the person turns Suggestions on, and it uses the model they picked. A
booking whose days are written out plainly needs no model at all; of the rest,
only email that names a day goes to it.
"""
from __future__ import annotations

import asyncio
import logging
import time
import uuid
from datetime import date, datetime, timedelta, timezone

from sqlalchemy import delete, func, select, text, update
from sqlalchemy.dialects.postgresql import insert

from app.auth.models import User
from app.database import SessionLocal
from app.mail import bookings
from app.mail.models import MailAccount, MailFolder, MailMessage

from . import reading
from .models import Suggestion

logger = logging.getLogger("promptly.suggestions")

WINDOW = timedelta(days=14)
PER_USER = 10
TRIES = 3
BACKOFF_S = 300

_resting: dict[uuid.UUID, float] = {}
_failed: dict[uuid.UUID, int] = {}


def choice(user: User) -> dict | None:
    """The person's model, when they turned Suggestions on."""
    got = (user.settings or {}).get("suggestions")
    return got if isinstance(got, dict) and got.get("provider_id") and got.get("model_id") else None


async def look_again(db, user: User) -> None:
    """Just turned on: the last two weeks of email are looked through (again)."""
    mine = select(MailAccount.id).where(MailAccount.user_id == user.id)
    await db.execute(
        update(MailMessage).where(MailMessage.account_id.in_(mine), MailMessage.looked_through.is_(True), MailMessage.sent_at > datetime.now(timezone.utc) - WINDOW)
        .values(looked_through=False).execution_options(synchronize_session=False)
    )


async def _keep(db, user: User, m: MailMessage, found: reading.Found) -> None:
    thread = f"mail:{m.account_id}:{m.thread_key}:"
    # The conversation has moved on: what was suggested before, and not taken, goes.
    await db.execute(delete(Suggestion).where(Suggestion.user_id == user.id, Suggestion.state == "new", Suggestion.key.startswith(thread, autoescape=True)))
    details = found.details() | {"url": f"/mail?open={m.account_id}/{m.thread_key}", "from": (m.from_name or m.from_addr)[:120]}
    await db.execute(
        insert(Suggestion).values(
            id=uuid.uuid4(), user_id=user.id, account_id=m.account_id, key=f"{thread}{found.kind}:{found.day.isoformat()}",
            kind=found.kind, title=found.title, day=found.day, details=details,
        ).on_conflict_do_nothing(constraint="uq_suggestions_user_key")
    )


def _plain(m: MailMessage, sent: date, today: date) -> reading.Found | None:
    got = bookings.read(m.subject, m.body_text, m.from_name or "", sent, today)
    if got is None:
        return None
    return reading.Found("event", got["title"][:120], date.fromisoformat(got["start"]), date.fromisoformat(got["end"]), place=got["location"])


async def for_user(db, user: User, chosen: dict) -> int:
    from app.files.editor_ai import complete, resolve_model
    from app.items.service import zone_for
    from app.models_config.provider import ChatMessage

    accounts = (await db.execute(select(MailAccount).where(MailAccount.user_id == user.id))).scalars().all()
    if not accounts:
        return 0
    rows = (await db.execute(
        select(MailMessage).join(MailFolder, MailFolder.id == MailMessage.folder_id).where(
            MailMessage.account_id.in_([a.id for a in accounts]), MailMessage.looked_through.is_(False), MailFolder.role == "inbox",
            MailMessage.sent_at > datetime.now(timezone.utc) - WINDOW,
            func.lower(MailMessage.from_addr).not_in([a.email.lower() for a in accounts]),
        ).order_by(MailMessage.sent_at.asc()).limit(PER_USER)
    )).scalars().all()
    zone = zone_for(user)
    today = datetime.now(zone).date()
    put_away = set(bookings._dismissed(user))
    model = None
    done = 0
    for m in rows:
        m.looked_through = True
        done += 1
        # An invitation has its own card, with its own answer.
        if m.invite or f"{m.account_id}/{m.thread_key}" in put_away:
            continue
        sent = m.sent_at.astimezone(zone)
        found = _plain(m, sent.date(), today)
        if found is None:
            if not reading.worth_a_look(m.subject, m.body_text, newsletter=bool(m.unsubscribe)):
                continue
            try:
                if model is None:
                    model = await resolve_model(db, user, uuid.UUID(chosen["provider_id"]), chosen["model_id"])
                said = await complete(
                    model[0], model[1], source="suggestions", system=reading.SYSTEM,
                    messages=[ChatMessage(role="user", content=reading.question(m.subject, m.body_text, m.from_name or m.from_addr, sent, today, str(zone)))],
                    max_tokens=300, temperature=0.0, timeout=45.0, user=user,
                )
            except Exception as e:  # noqa: BLE001 — again later, once the model is back
                logger.info("Suggestions can't use that model now: %s %s", type(e).__name__, getattr(e, "status_code", ""))
                _failed[m.id] = _failed.get(m.id, 0) + 1
                # One email a model won't take can't hold up the ones after it.
                if _failed[m.id] < TRIES:
                    m.looked_through = False
                    done -= 1
                else:
                    _failed.pop(m.id, None)
                _resting[user.id] = time.monotonic() + BACKOFF_S
                break
            found = reading.answer(said, subject=m.subject, body=m.body_text, sent=sent.date(), today=today)
        if found is not None:
            await _keep(db, user, m, found)
    await db.commit()
    return done


async def look(db) -> int:
    users = (await db.execute(select(User).where(text("jsonb_exists(users.settings::jsonb, 'suggestions')")))).scalars().all()
    done = 0
    for user in users:
        chosen = choice(user)
        if chosen and _resting.get(user.id, 0) <= time.monotonic():
            done += await for_user(db, user, chosen)
    # Taken or put away long ago, or its day is well over.
    await db.execute(delete(Suggestion).where(Suggestion.day < datetime.now(timezone.utc).date() - timedelta(days=60)))
    await db.commit()
    return done


async def run() -> None:
    while True:
        try:
            async with SessionLocal() as db:
                done = await look(db)
            await asyncio.sleep(1 if done else 30)
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001 — mail keeps working without it
            logger.warning("Suggestions stopped for a bit: %s", type(e).__name__)
            await asyncio.sleep(60)
