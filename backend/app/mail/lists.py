"""What Mail's lists show: the sorted Inbox and its two folded lines, every other
place, and search.

A conversation shows once, by its newest email in the place you're looking at. The
newest ones are found folder by folder along an index, and everything a row says comes
from one more query, so a mailbox with 50,000 emails opens like a small one.
"""
from __future__ import annotations

import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from . import search, sorting
from .models import MailFolder, MailLabel, MailMessage, MailSnooze, MailThreadLabel

PAGE = 50
# Names of attachments shown on a row. The row says how many more there are.
LIST_FILES = 6
RELATED = 15
MAX_WAITING = 50
MAX_NEW = 60
NEW_DAYS = 14
Key = tuple[uuid.UUID, str]

SEARCHABLE = (
    "to_tsvector('simple', coalesce(subject,'') || ' ' || coalesce(from_name,'') || ' ' || "
    "coalesce(from_addr,'') || ' ' || left(coalesce(body_text,''), 200000))"
)
# Out of the Inbox: put to Later, or under a label. ``mail_messages`` unaliased.
NOT_PUT_ELSEWHERE = (
    "NOT EXISTS (SELECT 1 FROM mail_snoozes s WHERE s.account_id = mail_messages.account_id AND s.thread_key = mail_messages.thread_key AND s.until > now()) "
    "AND NOT EXISTS (SELECT 1 FROM mail_thread_labels l WHERE l.account_id = mail_messages.account_id AND l.thread_key = mail_messages.thread_key)"
)


def not_put_elsewhere(alias: str) -> str:
    return NOT_PUT_ELSEWHERE.replace("mail_messages.", f"{alias}.")


IN_LIST = "(kind IS NULL OR kind IN ('person', 'other'))"
_NEWEST_HERE = (
    "NOT EXISTS (SELECT 1 FROM mail_messages newer WHERE newer.account_id = mail_messages.account_id AND newer.thread_key = mail_messages.thread_key "
    "AND newer.folder_id = ANY(:folders) AND (newer.sent_at, newer.id) > (mail_messages.sent_at, mail_messages.id))"
)


async def newest(db: AsyncSession, params: dict[str, Any], where: str, limit: int, before: datetime | None = None) -> list[tuple[Key, datetime]]:
    """The conversations in ``params["folders"]``, newest first."""
    values = {**params, "most": limit}
    if before:
        where += " AND sent_at < :before"
        values["before"] = before
    rows = await db.execute(text(
        "SELECT account_id, thread_key, sent_at FROM unnest(CAST(:folders AS uuid[])) AS place(folder) CROSS JOIN LATERAL ("
        f"SELECT account_id, thread_key, sent_at FROM mail_messages WHERE folder_id = place.folder AND {where} AND {_NEWEST_HERE} ORDER BY sent_at DESC LIMIT :most"
        ") found ORDER BY sent_at DESC LIMIT :most"
    ), values)
    return [((r.account_id, r.thread_key), r.sent_at) for r in rows]


# ---- a row


def person(name: str, addr: str) -> dict[str, str]:
    return {"name": name, "addr": addr}


def named(messages: list[tuple[uuid.UUID, str, list[dict[str, Any]]]]) -> list[dict[str, Any]]:
    """The attachments of one conversation's emails, newest email first. The same email
    in two folders (Gmail's Inbox and All Mail) counts once. These are real attachments
    only: pictures inside an email were left out when it was read (``parse.parse``)."""
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for message, message_id, attachments in messages:
        if message_id:
            if message_id in seen:
                continue
            seen.add(message_id)
        for a in attachments or []:
            out.append({"message_id": str(message), "part": a.get("part", 0), "name": a.get("name") or "attachment", "mime": a.get("mime", ""), "size": a.get("size", 0)})
    return out


async def summaries(db: AsyncSession, accounts: list[uuid.UUID], keys: list[str]) -> dict[Key, str]:
    """Where each conversation stands: the newest summary in it, in any folder."""
    if not keys:
        return {}
    rows = await db.execute(text(
        "SELECT DISTINCT ON (account_id, thread_key) account_id, thread_key, summary FROM mail_messages "
        "WHERE account_id = ANY(:accounts) AND thread_key = ANY(:keys) AND summary <> '' ORDER BY account_id, thread_key, sent_at DESC"
    ), {"accounts": accounts, "keys": keys})
    return {(r[0], r[1]): r[2] for r in rows}


_AMOUNT_AFTER = re.compile(r"\b(?:total|amount|paid|due|charged|balance|refund(?:ed)?)\b[^\n\d$£€]{0,30}((?:(?:A|NZ|US|CA)?\$|£|€)\s?\d[\d.,]*\d)", re.IGNORECASE)
_WHERE_IT_IS = ((re.compile(r"\bout for delivery\b", re.I), "Out for delivery"), (re.compile(r"\b(was|been|is) delivered\b|\bdelivered\b", re.I), "Delivered"),
                (re.compile(r"\b(shipped|dispatched|on its way|on the way)\b", re.I), "On its way"), (re.compile(r"\bready (for|to) (pick ?up|collect)", re.I), "Ready to collect"))


def tag_for(subject: str, body: str) -> str:
    """The one thing you'd open a receipt for: how much, or where the parcel is."""
    for pattern, words in _WHERE_IT_IS:
        if pattern.search(subject):
            return words
    in_subject = sorting._MONEY.search(subject)  # noqa: SLF001
    if in_subject:
        return in_subject.group(0).strip()
    found = _AMOUNT_AFTER.search(body)
    return found.group(1).strip() if found else ""


async def rows(db: AsyncSession, accounts: list[uuid.UUID], folders: list[uuid.UUID], keys: list[Key], *, own: set[str], words: str = "") -> list[dict[str, Any]]:
    """These conversations as the list shows them, in this order."""
    if not keys:
        return []
    wanted = [k for _, k in keys]
    emails: dict[Key, list[Any]] = {}
    for r in await db.execute(text(
        "SELECT id, account_id, thread_key, message_id, folder_id, subject, snippet, from_name, from_addr, to_addrs, sent_at, seen, flagged, attachments, kind, waiting, owed, "
        "CASE WHEN kind = 'receipt' THEN left(body_text, 3000) ELSE '' END AS start "
        "FROM mail_messages WHERE account_id = ANY(:accounts) AND thread_key = ANY(:keys) AND folder_id = ANY(:folders) ORDER BY sent_at DESC, id DESC"
    ), {"accounts": accounts, "keys": wanted, "folders": folders}):
        emails.setdefault((r.account_id, r.thread_key), []).append(r)
    # Waiting and owed sit on the newest email, which can be in another folder.
    standing = {(r.account_id, r.thread_key): r for r in await db.execute(text(
        "SELECT account_id, thread_key, bool_or(waiting) AS waiting, bool_or(owed) AS owed FROM mail_messages "
        "WHERE account_id = ANY(:accounts) AND thread_key = ANY(:keys) AND (waiting OR owed) GROUP BY account_id, thread_key"
    ), {"accounts": accounts, "keys": wanted})}
    said = await summaries(db, accounts, wanted)
    labels: dict[Key, list[str]] = {}
    for t in (await db.execute(select(MailThreadLabel).where(MailThreadLabel.account_id.in_(accounts), MailThreadLabel.thread_key.in_(wanted)))).scalars():
        labels.setdefault((t.account_id, t.thread_key), []).append(str(t.label_id))
    later = {(s.account_id, s.thread_key): s for s in (await db.execute(select(MailSnooze).where(MailSnooze.account_id.in_(accounts), MailSnooze.thread_key.in_(wanted)))).scalars()}
    places = await _places(db, folders) if words else {}
    hits = await _excerpts(db, accounts, folders, wanted, words) if words else {}
    now = datetime.now(timezone.utc)
    out = []
    for key in keys:
        here = emails.get(key)
        if not here:
            continue
        top = here[0]
        files = named([(m.id, m.message_id, m.attachments) for m in here if m.attachments])
        stands = standing.get(key)
        snooze = later.get(key)
        mine = top.from_addr.lower() in own
        row = {
            "account_id": str(key[0]), "key": key[1], "subject": top.subject, "snippet": top.snippet,
            "from": person(top.from_name, top.from_addr), "at": top.sent_at.isoformat(), "count": len(here),
            "unread": sum(not m.seen for m in here), "starred": any(m.flagged for m in here), "attachments": bool(files),
            "files": files[:LIST_FILES], "files_total": len(files), "labels": labels.get(key, []), "summary": said.get(key, ""),
            "kind": top.kind, "waiting": bool(stands and stands.waiting), "owed": bool(stands and stands.owed),
            # Your own email shows who it went to.
            "to": [person(p.get("name") or "", p.get("addr") or "") for p in (top.to_addrs or [])[:4]] if mine else [],
            "later": snooze.until.isoformat() if snooze and snooze.until > now else None, "back": bool(snooze and snooze.woke_at),
            "tag": tag_for(top.subject, top.start) if top.kind == "receipt" else "",
        }
        # The older name for the same thing.
        row["needs_reply"] = row["waiting"]
        if words:
            row["place"] = places.get((hits.get(key) or here[0]).folder_id, "")
            row["excerpt"] = hits[key].excerpt if key in hits else ""
        out.append(row)
    return out


_PLACE_NAMES = {"inbox": "Inbox", "sent": "Sent", "drafts": "Drafts", "archive": "Archive", "all": "Archive", "spam": "Spam", "trash": "Trash"}


async def _places(db: AsyncSession, folders: list[uuid.UUID]) -> dict[uuid.UUID, str]:
    found = await db.execute(select(MailFolder.id, MailFolder.role, MailFolder.name, MailLabel.name.label("label")).outerjoin(MailLabel, MailLabel.id == MailFolder.label_id).where(MailFolder.id.in_(folders)))
    return {r.id: _PLACE_NAMES.get(r.role) or (r.label or r.name).split("/")[-1] for r in found}


class _Hit:
    __slots__ = ("folder_id", "excerpt")

    def __init__(self, folder_id: uuid.UUID, excerpt: str) -> None:
        self.folder_id, self.excerpt = folder_id, excerpt


async def _excerpts(db: AsyncSession, accounts: list[uuid.UUID], folders: list[uuid.UUID], keys: list[str], words: str) -> dict[Key, _Hit]:
    """The newest email of each that has the words, and the line they're in."""
    query, values = match(words)
    typed = [w for w in re.findall(r"\w+", words.lower()) if len(w) > 1]
    out: dict[Key, _Hit] = {}
    for r in await db.execute(text(
        f"SELECT DISTINCT ON (account_id, thread_key) account_id, thread_key, folder_id, left(body_text, 40000) AS body FROM mail_messages "
        f"WHERE account_id = ANY(:accounts) AND thread_key = ANY(:keys) AND folder_id = ANY(:folders) AND {SEARCHABLE} @@ {query} ORDER BY account_id, thread_key, sent_at DESC"
    ), {"accounts": accounts, "folders": folders, "keys": keys, **values}):
        out[(r.account_id, r.thread_key)] = _Hit(r.folder_id, around(r.body, typed))
    return out


def around(body: str, typed: list[str]) -> str:
    """A line of the email with the words in it, starting and ending at whole words."""
    if not typed:
        return ""
    found = re.search(r"\b(" + "|".join(re.escape(w) for w in sorted(typed, key=len, reverse=True)) + ")", body, re.IGNORECASE)
    if not found:
        return ""
    start = max(0, found.start() - 50)
    piece = body[start:found.end() + 110]
    if start:
        piece = "…" + piece.split(None, 1)[-1]
    return " ".join(piece.split())


# ---- searching


def match(words: str) -> tuple[str, dict[str, Any]]:
    """The words as a query: also the word still being typed, unless you used quotes."""
    from app.chat.router import partial_word_query

    partial = partial_word_query(words)
    if not partial:
        return "websearch_to_tsquery('simple', :q)", {"q": words}
    return "(websearch_to_tsquery('simple', :q) || to_tsquery('simple', :partial))", {"q": words, "partial": partial}


async def found(db: AsyncSession, params: dict[str, Any], where: str, limit: int, before: datetime | None = None) -> list[tuple[Key, datetime]]:
    """Conversations with an email that fits, by that email's day."""
    values = {**params, "most": limit}
    if before:
        values["before"] = before
    hits = await db.execute(text(
        f"SELECT account_id, thread_key, max(sent_at) AS last FROM mail_messages WHERE folder_id = ANY(:folders) AND {where} "
        f"GROUP BY account_id, thread_key {'HAVING max(sent_at) < :before' if before else ''} ORDER BY last DESC LIMIT :most"
    ), values)
    return [((r.account_id, r.thread_key), r.last) for r in hits]


async def related(db: AsyncSession, accounts: list[uuid.UUID], words: str, folders: list[uuid.UUID], shown: set[Key]) -> list[Key]:
    """Mail that's about this without using these words."""
    ids = await search.nearest(db, accounts, words)
    if not ids:
        return []
    order = {m: i for i, m in enumerate(ids)}
    hits = (await db.execute(select(MailMessage.id, MailMessage.account_id, MailMessage.thread_key).where(MailMessage.id.in_(ids), MailMessage.folder_id.in_(folders)))).all()
    keys = dict.fromkeys((h.account_id, h.thread_key) for h in sorted(hits, key=lambda h: order[h.id]))
    return [k for k in keys if k not in shown][:RELATED]


# ---- the sorted Inbox


def _key_filter(keys: list[Key], params: dict[str, Any], name: str) -> str:
    """Not one of these. The names are long random ones, so the mailbox needn't be checked."""
    params[name] = [k for _, k in keys]
    return f"thread_key <> ALL(:{name})"


async def waiting(db: AsyncSession, accounts: list[uuid.UUID], folders: list[uuid.UUID]) -> list[Key]:
    """People waiting for your answer, whose email is still in your Inbox."""
    hits = await db.execute(text(
        "SELECT account_id, thread_key FROM mail_messages WHERE account_id = ANY(:accounts) AND waiting AND sent_at > :since "
        f"AND {NOT_PUT_ELSEWHERE} AND EXISTS (SELECT 1 FROM mail_messages here WHERE here.account_id = mail_messages.account_id "
        "AND here.thread_key = mail_messages.thread_key AND here.folder_id = ANY(:folders)) ORDER BY sent_at DESC LIMIT :most"
    ), {"accounts": accounts, "folders": folders, "since": datetime.now(timezone.utc) - timedelta(days=sorting.WAITING_DAYS), "most": MAX_WAITING})
    return list(dict.fromkeys((r.account_id, r.thread_key) for r in hits))


async def fresh(db: AsyncSession, accounts: list[uuid.UUID], folders: list[uuid.UUID], without: list[Key]) -> list[Key]:
    """Unread, from the last two weeks; and first, what's back from Later."""
    back = [(r.account_id, r.thread_key) for r in await db.execute(text(
        "SELECT s.account_id, s.thread_key FROM mail_snoozes s WHERE s.account_id = ANY(:accounts) AND s.woke_at IS NOT NULL AND s.until <= now() "
        "AND EXISTS (SELECT 1 FROM mail_messages here WHERE here.account_id = s.account_id AND here.thread_key = s.thread_key AND here.folder_id = ANY(:folders)) "
        "ORDER BY s.woke_at DESC LIMIT 20"
    ), {"accounts": accounts, "folders": folders})]
    unread = await db.execute(text(
        f"SELECT account_id, thread_key, max(sent_at) AS last FROM mail_messages WHERE folder_id = ANY(:folders) AND NOT seen AND sent_at > :since AND {IN_LIST} AND {NOT_PUT_ELSEWHERE} "
        "GROUP BY account_id, thread_key ORDER BY last DESC LIMIT :most"
    ), {"folders": folders, "since": datetime.now(timezone.utc) - timedelta(days=NEW_DAYS), "most": MAX_NEW})
    taken = set(without)
    return [k for k in dict.fromkeys([*back, *((r.account_id, r.thread_key) for r in unread)]) if k not in taken]


async def folded(db: AsyncSession, accounts: list[uuid.UUID], folders: list[uuid.UUID]) -> list[dict[str, Any]]:
    """Newsletters, and receipts: how many, how many you haven't seen, and who from."""
    counts = {r.kind: r for r in await db.execute(text(
        "SELECT kind, count(*) AS total, count(*) FILTER (WHERE unread) AS unread, max(last) AS last FROM ("
        f"SELECT kind, bool_or(NOT seen) AS unread, max(sent_at) AS last FROM mail_messages WHERE folder_id = ANY(:folders) AND kind IN ('news', 'receipt') AND {NOT_PUT_ELSEWHERE} "
        "GROUP BY kind, account_id, thread_key) each_one GROUP BY kind"
    ), {"folders": folders})}
    out = []
    for kind in ("receipt", "news"):
        got = counts.get(kind)
        if got is None:
            continue
        names = await db.execute(text(
            "SELECT from_name, from_addr FROM unnest(CAST(:folders AS uuid[])) AS place(folder) CROSS JOIN LATERAL ("
            f"SELECT from_name, from_addr, sent_at FROM mail_messages WHERE folder_id = place.folder AND kind = :kind AND {NOT_PUT_ELSEWHERE} ORDER BY sent_at DESC LIMIT 20) m ORDER BY sent_at DESC"
        ), {"folders": folders, "kind": kind})
        out.append({"kind": kind, "total": got.total, "unread": got.unread, "at": got.last.isoformat(), "names": list(dict.fromkeys(r.from_name or r.from_addr for r in names))[:5]})
    return out


async def unread(db: AsyncSession, accounts: list[uuid.UUID]) -> int:
    """Unread in the Inbox. Not the newsletters and receipts: they're folded away, and
    don't ask for anything."""
    if not accounts:
        return 0
    return int(await db.scalar(text(
        "SELECT count(DISTINCT (account_id, thread_key)) FROM mail_messages WHERE folder_id IN (SELECT id FROM mail_folders WHERE account_id = ANY(:accounts) AND role = 'inbox') "
        f"AND NOT seen AND {IN_LIST} AND {NOT_PUT_ELSEWHERE}"
    ), {"accounts": accounts}) or 0)


async def inbox_folders(db: AsyncSession, accounts: list[uuid.UUID]) -> list[uuid.UUID]:
    return list((await db.execute(select(MailFolder.id).where(MailFolder.account_id.in_(accounts), MailFolder.role == "inbox"))).scalars())


async def inbox(db: AsyncSession, accounts: list[uuid.UUID], own: set[str], before: datetime | None = None) -> dict[str, Any]:
    """The whole first screen in one go. With ``before``: more of the rest of it."""
    folders = await inbox_folders(db, accounts)
    if not folders:
        return {"waiting": [], "new": [], "folded": [], "earlier": [], "next": None}
    first = await waiting(db, accounts, folders)
    second = await fresh(db, accounts, folders, first)
    params: dict[str, Any] = {"folders": folders}
    where = f"{IN_LIST} AND {NOT_PUT_ELSEWHERE} AND {_key_filter([*first, *second], params, 'above')}"
    rest = await newest(db, params, where, PAGE + 1, before)
    more = len(rest) > PAGE
    rest = rest[:PAGE]
    out: dict[str, Any] = {"earlier": await rows(db, accounts, folders, [k for k, _ in rest], own=own), "next": rest[-1][1].isoformat() if more else None}
    if before is None:
        above = {(r["account_id"], r["key"]): r for r in await rows(db, accounts, folders, [*first, *second], own=own)}
        out["waiting"] = [above[(str(a), k)] for a, k in first if (str(a), k) in above]
        out["new"] = [above[(str(a), k)] for a, k in second if (str(a), k) in above]
        out["folded"] = await folded(db, accounts, folders)
    return out


# ---- who owes you an answer


async def owed(db: AsyncSession, accounts: list[uuid.UUID]) -> list[tuple[Key, datetime]]:
    """You asked, and nobody has answered. Not yet on the day itself: that's not owing."""
    now = datetime.now(timezone.utc)
    hits = await db.execute(text(
        "SELECT account_id, thread_key, max(sent_at) AS last FROM mail_messages WHERE account_id = ANY(:accounts) AND owed AND sent_at BETWEEN :from_day AND :to_day "
        "GROUP BY account_id, thread_key ORDER BY last LIMIT 200"
    ), {"accounts": accounts, "from_day": now - timedelta(days=sorting.OWED_DAYS), "to_day": now - sorting.OWED_AFTER})
    return [((r.account_id, r.thread_key), r.last) for r in hits]
