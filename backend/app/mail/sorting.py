"""Sorting the Inbox by rules, with no AI: what a conversation is, and who's waiting.

Four kinds. ``person``: somebody wrote it. ``news``: sent to many. ``receipt``:
orders, bills, deliveries. ``other``: a machine with something to say (a code, an
alert), which stays in the list like a person's email but never makes a sound.
Newsletters and receipts each fold into one line.

It only decides where something shows here. Nothing is moved in the mailbox for it,
and what you put right for a sender (``mail_senders``) always wins.

``settle`` decides who is waiting for whom, from the newest emails of a conversation:
somebody asked you something and nobody answered (``waiting``), or you asked and
nobody did (``owed``). Both sit on the conversation's newest email.
"""
from __future__ import annotations

import logging
import re
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable

from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.database import SessionLocal

from .models import MailAccount, MailFolder, MailMessage, MailSender

logger = logging.getLogger("promptly.mail.sorting")

KINDS = ("person", "news", "receipt", "other")
FOLDED = ("news", "receipt")
# Long enough ago, and nobody is really waiting any more.
WAITING_DAYS = 30
OWED_AFTER = timedelta(days=2)
OWED_DAYS = 60
BATCH = 500

ROBOT = re.compile(
    r"(^|[._+-])(no-?reply|do-?not-?reply|noreply\w*|notifications?|notify|alerts?|mailer(-daemon)?|bounces?|postmaster|auto(mated|matic)?|system|updates?|"
    r"news(letter)?s?|marketing|promo(tions?)?|offers?|orders?|receipts?|invoices?|billing|shipping|delivery|tracking|statements?)([._+@-]|$)",
    re.IGNORECASE,
)
# In the subject: it's about something you bought, owe or are being sent.
_RECEIPT = re.compile(
    r"\b(receipt|invoice|your .{0,20}\bbill\b|e-?bill|statement (is )?(ready|available)|account statement|"
    r"your (recent )?(order|purchase|payment|parcel|package|delivery|booking|reservation|ticket|tickets|e-?tickets?|refund|subscription payment)\b|"
    r"order (confirm\w*|received|shipped|update|#|no\.?|number)|(has|have|was|is|been) (shipped|dispatched|delivered)|out for delivery|on its way|"
    r"(arriv(es?|ing)|delivery) (today|tomorrow|on)|ready (for|to) (pick ?up|collect)|payment (received|confirm\w*|successful|due|reminder)|"
    r"thanks? (you )?for (your|the) (order|purchase|payment)|booking (confirm\w*|reference)|itinerary|boarding pass|refund|amount due|direct debit|"
    r"factuur|bestelling|rechnung|bestellung|facture|commande|factura|pedido|ricevuta|fattura|ordine)\b",
    re.IGNORECASE,
)
# The words of a shop trying to sell: it mentions orders without there being one.
_SELLING = re.compile(r"(\d+ ?% ?(off|korting|rabatt)|\bsale\b|\bdeals?\b|\bsave (up to|\$|£|€|\d)|\bnew (in|arrivals?|season)\b|\boffers?\b|\bdon'?t miss\b|\blast chance\b|\bfree shipping\b|\bnewsletter\b|\bdiscount\b)", re.IGNORECASE)
_MONEY = re.compile(r"(?:(?:A|NZ|US|CA)?\$|£|€|\b(?:AUD|USD|NZD|EUR|GBP)\s?)\s?\d[\d.,]*\d|\d[\d.,]*\d\s?(?:€|EUR\b)")
_RECEIPT_BODY = re.compile(r"\b(order (number|no\.?|#|total)|total (paid|due)|amount (paid|due)|invoice (number|no\.?|#)|tax invoice|tracking (number|no\.?)|receipt (number|no\.?))\b", re.IGNORECASE)

_QUOTE = re.compile(r"^(>|On .{6,200} wrote:\s*$|-{4,} ?(Original|Forwarded) |_{10,}$|From: .+@)", re.IGNORECASE)
_SIGNATURE = re.compile(r"^(-- ?|—|Sent from my .+|Get Outlook for .+)$", re.IGNORECASE)
_LINK = re.compile(r"\b(?:https?://|www\.)\S+", re.IGNORECASE)
_SMALL_TALK = re.compile(
    r"^\W*(hi|hey|hello|dear)?[\s\w,]{0,20}?(how are (you|things|you doing|you both|you all|the kids)|how'?s (it going|things|life|everyone)|how have you been|hope (you|all|this|everyone|the)|"
    r"(are )?you (all )?(ok|well|good)|what'?s up|remember me|guess what|who knew|right|isn'?t it|wasn'?t it|eh|ok|huh)\b[^?]{0,40}\?+\W*$",
    re.IGNORECASE,
)
_ASKS = re.compile(
    r"\b(let me know (if|when|whether|what|which|your|by|how)|(can|could|would|will) (you|u) (please |also |just |maybe |possibly )?\w+|please (reply|respond|confirm|let|send|call|bring|sign|advise|rsvp|fill|return|get back)|"
    r"(look(ing)? forward to|wait(ing)? (for|on)|await(ing)?) (hearing|your (reply|answer|response|confirmation|thoughts|feedback|ok))|get back to me|r\.?s\.?v\.?p|what do you think|your thoughts\b|are you (free|able|coming|around|available|in)\b|"
    r"laat (het )?(me|ons) (even )?weten|kun(t)? (je|u)|kannst du|können sie|bitte (um|geben|sagen|schick)|peux[- ]tu|pouvez[- ]vous|puedes|podr[ií]a(s)?|fammi sapere)\b",
    re.IGNORECASE,
)


def is_robot(addr: str) -> bool:
    return bool(ROBOT.search(addr.split("@")[0]))


def new_words(body: str) -> str:
    """What this email itself says: without what it quotes, or the signature below it."""
    lines = []
    for line in (body or "")[:20000].splitlines():
        bare = line.strip()
        if _QUOTE.match(bare) or _SIGNATURE.match(bare):
            break
        lines.append(line)
    return "\n".join(lines)


def asks(subject: str, body: str) -> bool:
    """Whether it asks its reader something. Small talk doesn't count."""
    words = _LINK.sub(" ", new_words(body))[:6000]
    if _ASKS.search(words):
        return True
    if re.search(r"\?\s*$", subject or "") and not re.match(r"^\s*(re|fwd?|aw|sv)\s*:", subject or "", re.IGNORECASE):
        return True
    for sentence in re.split(r"(?<=[.!?])\s+|\n+", words):
        if sentence.rstrip(" )\"'”’*").endswith("?") and len(sentence.strip()) > 3 and not _SMALL_TALK.match(sentence.strip()):
            return True
    return False


def classify(*, from_addr: str, subject: str, body: str, bulk: bool, automatic: bool, known: bool = False, put_right: str | None = None, answers_you: bool = False) -> str:
    """What one email is. The first that fits: what you said, somebody you know,
    something bought or owed, sent to many, a machine, and otherwise a person."""
    if put_right in KINDS:
        return put_right
    robot = is_robot(from_addr)
    if not from_addr:
        return "other"
    if (known or answers_you) and not robot and not automatic:
        return "person"
    start = (body or "")[:4000]
    if robot or bulk or automatic:
        selling = bool(_SELLING.search(subject or ""))
        if not selling and (_RECEIPT.search(subject or "") or (_RECEIPT_BODY.search(start) and _MONEY.search(start) and not _SELLING.search(start[:1500]))):
            return "receipt"
    elif _RECEIPT_BODY.search(start) and _MONEY.search(start) and re.search(r"\b(invoice|receipt|order)\b", subject or "", re.IGNORECASE):
        # Sent from a small shop's ordinary address.
        return "receipt"
    if bulk:
        return "news"
    if robot or automatic:
        return "other"
    return "person"


def together(before: str | None, new: str) -> str:
    """What a conversation is once this joins it. A person in it makes it a person's."""
    return "person" if "person" in (before, new) else new


# ---- who you know

_contacts: dict[uuid.UUID, tuple[float, set[str]]] = {}
CONTACTS_FOR_S = 300


async def contact_addrs(db: AsyncSession, user: User) -> set[str]:
    """The addresses in your Contacts. Kept for a few minutes: mail comes in batches."""
    from app.people.directory import _emails, directory

    held = _contacts.get(user.id)
    if held and held[0] > time.monotonic():
        return held[1]
    try:
        found = {a for p in await directory(db, user) if p.contact for a in _emails(p.contact)}
    except Exception as e:  # noqa: BLE001 — mail is still sorted without them
        logger.warning("Couldn't look in Contacts while sorting mail: %s", type(e).__name__)
        found = set()
    _contacts[user.id] = (time.monotonic() + CONTACTS_FOR_S, found)
    return found


async def senders(db: AsyncSession, user_id: uuid.UUID, addrs: Iterable[str]) -> dict[str, MailSender]:
    wanted = {a.lower() for a in addrs if a}
    if not wanted:
        return {}
    rows = (await db.execute(select(MailSender).where(MailSender.user_id == user_id, MailSender.addr.in_(wanted)))).scalars()
    return {r.addr: r for r in rows}


async def wrote_to(db: AsyncSession, user_id: uuid.UUID, addrs: Iterable[str]) -> None:
    """You've written to these: from now on their email is a person's."""
    rows = [{"user_id": user_id, "addr": a, "written": True} for a in {a.lower()[:320] for a in addrs if a and "@" in a}]
    if rows:
        await db.execute(insert(MailSender).values(rows).on_conflict_do_update(index_elements=["user_id", "addr"], set_={"written": True}))


async def own_addresses(db: AsyncSession, user_id: uuid.UUID) -> set[str]:
    """Every address that is you: your mailboxes and the aliases they answer from."""
    from .alias_models import MailAlias

    mine = {e.lower() for e in (await db.execute(select(MailAccount.email).where(MailAccount.user_id == user_id))).scalars()}
    mine |= {a.lower() for a in (await db.execute(select(MailAlias.address).where(MailAlias.user_id == user_id))).scalars()}
    return mine


# ---- as mail arrives, and for what was here before


def _to_you(m: MailMessage, own: set[str]) -> bool:
    """Written to you, and not only copied to you among others."""
    to = {(p.get("addr") or "").lower() for p in m.to_addrs or []}
    cc = {(p.get("addr") or "").lower() for p in m.cc_addrs or []}
    return bool(to & own) or not to or not (cc & own)


async def sort_messages(db: AsyncSession, user: User, account_id: uuid.UUID, messages: list[MailMessage], *, own: set[str] | None = None) -> None:
    """Gives these a kind, and their whole conversations with them. The caller settles
    who's waiting and commits."""
    if not messages:
        return
    own = own if own is not None else await own_addresses(db, user.id)
    keys = {m.thread_key for m in messages}
    here = (await db.execute(select(MailMessage.thread_key, MailMessage.kind, func.lower(MailMessage.from_addr).label("addr")).where(
        MailMessage.account_id == account_id, MailMessage.thread_key.in_(keys)
    ).distinct())).all()
    before = {}
    for r in here:
        if r.kind and before.get(r.thread_key) != "person":
            before[r.thread_key] = r.kind
    yours = {r.thread_key for r in here if r.addr in own}
    said = await senders(db, user.id, (m.from_addr for m in messages))
    contacts = await contact_addrs(db, user)
    recent = datetime.now(timezone.utc) - timedelta(days=OWED_DAYS)
    fixed: set[str] = set()
    for m in sorted(messages, key=lambda m: m.sent_at):
        addr = m.from_addr.lower()
        if addr in own:
            kind = "person"
        else:
            row = said.get(addr)
            put_right = row.kind if row else None
            kind = classify(
                from_addr=addr, subject=m.subject, body=m.body_text, bulk=m.bulk, automatic=m.automatic,
                known=bool(row and row.written) or addr in contacts, put_right=put_right, answers_you=m.thread_key in yours and not m.bulk,
            )
            if put_right:
                before[m.thread_key] = kind
                fixed.add(m.thread_key)
        if m.thread_key not in fixed:
            before[m.thread_key] = together(before.get(m.thread_key), kind)
        if m.needs_reply is None and m.sent_at > recent and before[m.thread_key] == "person" and not m.automatic:
            m.needs_reply = asks(m.subject, m.body_text) and (addr in own or _to_you(m, own))
    for m in messages:
        m.kind = before[m.thread_key]
    await db.flush()
    for kind in KINDS:
        of_kind = [k for k in keys if before[k] == kind]
        if of_kind:
            await db.execute(
                update(MailMessage).where(MailMessage.account_id == account_id, MailMessage.thread_key.in_(of_kind), MailMessage.kind.is_distinct_from(kind))
                .values(kind=kind).execution_options(synchronize_session=False)
            )


_BASE = re.compile(r"^(\s*(re|fwd?|fw|aw|sv|antw|wg)\s*(\[\d+\])?\s*:\s*)+", re.IGNORECASE)


def said(subject: str | None) -> str:
    """A subject where only a line of it fits: without the "Re:" in front."""
    return _BASE.sub("", subject or "").strip() or "(No subject)"


def base_subject(subject: str) -> str:
    return " ".join(_BASE.sub("", subject or "").lower().split())


async def settle(db: AsyncSession, account_id: uuid.UUID, keys: Iterable[str], own: set[str]) -> None:
    """Who waits for whom in these conversations, as they stand now."""
    keys = {k for k in keys if k}
    if not keys:
        return
    await db.flush()
    rows = (await db.execute(
        select(
            MailMessage.id, MailMessage.thread_key, MailMessage.message_id, func.lower(MailMessage.from_addr).label("addr"), MailMessage.kind,
            MailMessage.automatic, MailMessage.triaged, MailMessage.needs_reply, MailMessage.answered, MailMessage.waiting, MailMessage.owed, MailMessage.to_addrs, MailMessage.cc_addrs,
            # Not "is null": an email without one keeps JSON's null there, which isn't SQL's.
            (func.jsonb_typeof(MailMessage.invite) == "object").label("invited"),
        ).join(MailFolder, MailFolder.id == MailMessage.folder_id)
        .where(MailMessage.account_id == account_id, MailMessage.thread_key.in_(keys), MailFolder.role.not_in(("trash", "spam", "drafts")))
        .order_by(MailMessage.sent_at.desc(), MailMessage.id)
    )).all()
    threads: dict[str, list[Any]] = {}
    for r in rows:
        threads.setdefault(r.thread_key, []).append(r)
    waiting: set[uuid.UUID] = set()
    owed: set[uuid.UUID] = set()
    for emails in threads.values():
        # An out-of-office reply answers nothing, and asks nothing.
        real = [r for r in emails if not r.automatic]
        if not real or real[0].kind not in ("person", None):
            continue
        newest = real[0]
        if newest.addr in own:
            to = {(p.get("addr") or "").lower() for p in [*newest.to_addrs, *newest.cc_addrs]} - own
            if newest.needs_reply and any(not is_robot(a) for a in to):
                owed.add(newest.id)
            continue
        for r in real:
            # Everything the same person has sent since anyone else wrote.
            if r.addr != newest.addr or r.answered or r.invited:
                break
            if r is newest and r.triaged and r.needs_reply is False:
                break  # The AI read the whole conversation, up to here.
            if r.needs_reply:
                waiting.add(newest.id)
                break
    await db.execute(
        update(MailMessage).where(MailMessage.account_id == account_id, MailMessage.thread_key.in_(keys), (MailMessage.waiting | MailMessage.owed) & MailMessage.id.not_in(waiting | owed))
        .values(waiting=False, owed=False).execution_options(synchronize_session=False)
    )
    for ids, column in ((waiting, "waiting"), (owed, "owed")):
        if ids:
            await db.execute(update(MailMessage).where(MailMessage.id.in_(ids)).values(waiting=column == "waiting", owed=column == "owed").execution_options(synchronize_session=False))


async def answered_elsewhere(db: AsyncSession, account_id: uuid.UUID, arrived: list[MailMessage]) -> None:
    """An answer that lost its thread (some mail apps start a new one) still answers:
    the same subject, from somebody you're waiting for."""
    for m in arrived:
        base = base_subject(m.subject)
        if m.kind != "person" or m.automatic or not base:
            continue
        rows = (await db.execute(
            select(MailMessage).where(MailMessage.account_id == account_id, MailMessage.owed.is_(True), MailMessage.thread_key != m.thread_key, MailMessage.sent_at < m.sent_at)
        )).scalars().all()
        for r in rows:
            if base_subject(r.subject) == base and any((p.get("addr") or "").lower() == m.from_addr.lower() for p in [*r.to_addrs, *r.cc_addrs]):
                await db.execute(update(MailMessage).where(MailMessage.id == r.id).values(owed=False, needs_reply=False).execution_options(synchronize_session=False))


async def put_right(db: AsyncSession, user: User, addr: str, kind: str) -> int:
    """This sender's email is this, from now on and for what's already here. Returns
    how many conversations changed. Only here: nothing moves in the mailbox."""
    addr = addr.lower()[:320]
    await db.execute(insert(MailSender).values(user_id=user.id, addr=addr, kind=kind).on_conflict_do_update(index_elements=["user_id", "addr"], set_={"kind": kind}))
    accounts = list((await db.execute(select(MailAccount.id).where(MailAccount.user_id == user.id))).scalars())
    own = await own_addresses(db, user.id)
    changed = 0
    for account_id in accounts:
        keys = list((await db.execute(
            select(MailMessage.thread_key).where(MailMessage.account_id == account_id, func.lower(MailMessage.from_addr) == addr, MailMessage.kind.is_distinct_from(kind)).distinct()
        )).scalars())
        for start in range(0, len(keys), BATCH):
            some = keys[start:start + BATCH]
            await db.execute(update(MailMessage).where(MailMessage.account_id == account_id, MailMessage.thread_key.in_(some)).values(kind=kind).execution_options(synchronize_session=False))
            if kind == "person":
                recent = (await db.execute(
                    select(MailMessage).where(MailMessage.account_id == account_id, MailMessage.thread_key.in_(some), MailMessage.needs_reply.is_(None), MailMessage.sent_at > datetime.now(timezone.utc) - timedelta(days=OWED_DAYS))
                    .execution_options(populate_existing=True)
                )).scalars().all()
                for m in recent:
                    m.needs_reply = asks(m.subject, m.body_text) and (m.from_addr.lower() in own or _to_you(m, own))
            await settle(db, account_id, some, own)
        changed += len(keys)
    return changed


async def sort_some(db: AsyncSession) -> int:
    """A batch of mail that was here before sorting was, newest first."""
    account_id = await db.scalar(select(MailMessage.account_id).where(MailMessage.kind.is_(None)).limit(1))
    if account_id is None:
        return 0
    account = await db.get(MailAccount, account_id)
    user = await db.get(User, account.user_id)
    rows = (await db.execute(
        select(MailMessage).where(MailMessage.account_id == account_id, MailMessage.kind.is_(None)).order_by(MailMessage.sent_at.desc()).limit(BATCH)
    )).scalars().all()
    own = await own_addresses(db, user.id)
    for m in rows:
        # Copied before these were kept: the one sign there is.
        m.bulk = m.bulk or bool(m.unsubscribe)
    await sort_messages(db, user, account_id, list(rows), own=own)
    recent = datetime.now(timezone.utc) - timedelta(days=OWED_DAYS)
    await settle(db, account_id, {m.thread_key for m in rows if m.sent_at > recent}, own)
    await db.commit()
    return len(rows)


async def run_sorting() -> None:
    import asyncio

    while True:
        try:
            async with SessionLocal() as db:
                done = await sort_some(db)
            await asyncio.sleep(0.2 if done else 30)
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001 — mail keeps working unsorted
            logger.warning("Sorting older mail stopped for a bit: %s", type(e).__name__)
            await asyncio.sleep(60)




# ---- a start for an answer, without AI

_YES_OR_NO = re.compile(r"\b(can|could|would|will|are|do|did|is|shall|should|does|have) (you|we|i|it|that|this|the)\b[^.!?\n]{3,160}\?", re.IGNORECASE)


def starters(body: str) -> list[str]:
    """For a plain yes-or-no question in English. Anything else you'd word yourself."""
    found = list(_YES_OR_NO.finditer(_LINK.sub(" ", new_words(body))[:4000]))
    if len(found) != 1:
        return []
    asked = re.match(r"(can|could|would|will) you\b", found[0].group(0), re.IGNORECASE)
    return ["Yes, I will." if asked else "Yes, that works for me.", "Sorry, I can't this time.", "I'll get back to you."]
