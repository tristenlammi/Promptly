"""What a person does in Rooms, handed to the bridge.

Everything waits its turn in ``bridge_outbox``, written in the same commit as
the message itself, so nothing is lost when either side restarts. The rule that
shapes the rest: **nothing is ever sent twice by itself.** While we surely
didn't reach the bridge it is tried again, for ten minutes. Once a bridge may
have had it, only its own word counts ("sent", "couldn't"); without one, the
message says so and the person decides.

What the page shows is the message's ``meta.out``: ``{"state": sending / sent /
failed / unsure, "why", "note"}``."""
from __future__ import annotations

import asyncio
import logging
import re
import time
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from fastapi import HTTPException, status
from sqlalchemy import delete, exists, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import SessionLocal
from app.files.storage import absolute_path
from app.rooms import core
from app.rooms import voice as voices
from app.rooms.models import Room, RoomAttachment, RoomMessage, RoomReaction

from . import ids, modes, provision
from .kinds import KINDS
from .models import BridgeAccount, BridgeChat, BridgeEvent, BridgeMember, BridgeOutbox, BridgePerson
from .out import able
from .setup import DOMAIN, installed, token

logger = logging.getLogger("promptly.bridges.outbound")

#: How long we try to reach a bridge (or wait for it to come back) at all.
TRY_FOR = timedelta(minutes=10)
#: No word about something handed over for this long: nobody knows.
NO_WORD = timedelta(seconds=90)
#: A big file takes a while to go up: this many bytes a second, at worst.
SLOWEST = 150_000
#: What we wrote ourselves and what comes back as ours are the same message
#: when they're this close together.
CLOSE = timedelta(minutes=10)
WAITS = (1, 2, 5, 10, 20, 30)


class NoWay(Exception):
    """The bridge wasn't reached: it can't have had it."""


class NoAnswer(Exception):
    """It may have had it, or not."""


# ------------------------------------------------------------------ what can go


def refuse(why: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=why)


async def ready(db: AsyncSession, chat: BridgeChat) -> None:
    """Can anything be sent at all just now? Waiting for the other side is
    fine (it goes when it's back); signed out isn't."""
    acc = await modes.account(db, chat.user_id, chat.app)
    if acc is None or acc.state not in ("on", "waiting"):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Sign in to {KINDS[chat.app].name} again to write here.")


def _shape(can: dict[str, Any], a: RoomAttachment, voice: bool) -> tuple[str, dict[str, Any]] | None:
    """As what a file goes across: (its Matrix type, what's allowed of it)."""
    mime = a.mime.split(";")[0].strip().lower()

    def takes(k: dict[str, Any] | None) -> bool:
        return k is not None and (mime in k["types"] or "*/*" in k["types"] or f"{mime.split('/')[0]}/*" in k["types"])

    if voice:
        return ("m.audio", can["voice"]) if can["voice"] else ("m.audio", can["audio"]) if can["audio"] else None
    if mime.startswith("image/") and mime != "image/svg+xml" and can["photo"]:
        # One it doesn't know (HEIC) goes as a JPEG.
        return "m.image", can["photo"]
    if mime.startswith("video/") and takes(can["video"]):
        return "m.video", can["video"]
    if mime.startswith("audio/") and takes(can["audio"]):
        return "m.audio", can["audio"]
    return ("m.file", can["file"]) if takes(can["file"]) else None


def check(chat: BridgeChat, body: str, atts: list[RoomAttachment], *, voice: bool = False, other: str | None = None, reply: bool = False) -> None:
    """Before anything is saved: does the other app take this? A plain
    sentence if not, so nothing vanishes on the way."""
    name, can = KINDS[chat.app].name, able(chat.can or {})
    if other:
        raise refuse(f"{other} can't be sent to {name}.")
    if len(body) > can["text_max"]:
        raise refuse(f"That's too long for {name}: at most {can['text_max']} characters.")
    if reply and not can["reply"]:
        raise refuse(f"Replies to one message don't work in this {name} chat.")
    for a in atts:
        shape = _shape(can, a, voice)
        if shape is None:
            raise refuse(f"{name} doesn't take this kind of file: {a.filename}")
        most = shape[1]["max"]
        if most and a.size > most:
            raise refuse(f"{name} takes files up to {most // 1_000_000} MB. {a.filename} is bigger.")


# ------------------------------------------------------------------ putting in line


def _text(body: str) -> dict[str, Any]:
    # ``m.mentions`` empty: nobody is called by accident.
    return {"msgtype": "m.text", "body": body, "m.mentions": {}}


def _file(can: dict[str, Any], a: RoomAttachment, voice: dict[str, Any] | None) -> dict[str, Any]:
    shape = _shape(can, a, voice is not None)
    assert shape is not None
    kind, allowed = shape
    mime, letter, name = a.mime, "a", a.filename
    if voice is not None:
        # The copy every player knows; made just before it goes.
        mime, letter, name = "audio/mp4", "v", "Voice message.m4a"
    elif kind == "m.image" and mime not in allowed["types"] and "*/*" not in allowed["types"]:
        mime, letter, name = "image/jpeg", "j", f"{name.rsplit('.', 1)[0]}.jpg"
    info: dict[str, Any] = {"mimetype": mime, "size": a.size}
    if a.width and a.height:
        info |= {"w": a.width, "h": a.height}
    out: dict[str, Any] = {"msgtype": kind, "body": name, "filename": name, "url": f"mxc://{DOMAIN}/{letter}{a.id.hex}", "info": info, "m.mentions": {}}
    if voice is not None:
        ms = int(voice.get("duration_ms") or 0)
        info["duration"] = ms
        out["org.matrix.msc3245.voice"] = {}
        out["org.matrix.msc1767.audio"] = {"duration": ms, "waveform": [int(float(p) * 1024) for p in voice.get("peaks") or []]}
    return out


async def target(db: AsyncSession, message_id: uuid.UUID, *, text: bool = False) -> str | None:
    """The bridge's id for a message of ours: the first part of it, or the
    part with the words. One that surely never arrived isn't there."""
    q = select(BridgeEvent.event_id, BridgeOutbox).outerjoin(BridgeOutbox, BridgeOutbox.event_id == BridgeEvent.event_id).where(BridgeEvent.message_id == message_id, BridgeEvent.kind == "message").order_by(BridgeEvent.created_at, BridgeOutbox.id)
    rows = [(e, o) for e, o in (await db.execute(q)).all() if o is None or o.state not in ("failed", "replaced")]
    if text:
        for e, o in rows:
            c = (o.event.get("content") or {}) if o is not None else {}
            if o is not None and (c.get("msgtype") == "m.text" or c.get("filename") != c.get("body")):
                return e
    return rows[0][0] if rows else None


async def _put(db: AsyncSession, chat: BridgeChat, kind: str, type_: str, content: dict[str, Any], *, message_id: uuid.UUID | None, attachment_id: uuid.UUID | None = None, emoji: str = "", **more: Any) -> BridgeOutbox:
    row = BridgeOutbox(app=chat.app, room_id=chat.room_id, message_id=message_id, kind=kind, event_id=ids.new_event(), event={"type": type_, "content": content, **more})
    db.add(row)
    if kind in ("message", "react"):
        db.add(BridgeEvent(event_id=row.event_id, room_id=chat.room_id, kind="message" if kind == "message" else "reaction", message_id=message_id, attachment_id=attachment_id, emoji=emoji))
    await db.flush()
    return row


async def message(db: AsyncSession, chat: BridgeChat, msg: RoomMessage, atts: list[RoomAttachment]) -> None:
    """A new message goes in line: its files one by one, with the words under
    the first where the other app shows them there, else after them."""
    can = able(chat.can or {})
    voice = voices.of(msg)
    reply = await target(db, msg.reply_to_id) if msg.reply_to_id else None
    parts: list[tuple[dict[str, Any], uuid.UUID | None]] = [(_file(can, a, voice), a.id) for a in atts]
    words = "" if voice else msg.body
    if words and parts and _shape(can, atts[0], False)[1]["words"]:  # type: ignore[index]
        parts[0][0]["body"] = words
    elif words:
        parts.append((_text(words), None))
    if reply and parts:
        parts[0][0]["m.relates_to"] = {"m.in_reply_to": {"event_id": reply}}
    for content, att in parts:
        await _put(db, chat, "message", "m.room.message", content, message_id=msg.id, attachment_id=att)
    msg.meta = {**(msg.meta or {}), "app": chat.app, "out": {"state": "sending"}}


async def edit(db: AsyncSession, chat: BridgeChat, msg: RoomMessage, new: str) -> None:
    """Checks, changes the words and puts it in line. The caller commits."""
    name, can = KINDS[chat.app].name, able(chat.can or {})
    if not can["edit"]:
        raise refuse(f"Messages in this {name} chat can't be changed.")
    if can["edit_for"] and datetime.now(UTC) - msg.created_at > timedelta(seconds=can["edit_for"]):
        raise refuse(f"{name} only lets you change a message for {_long(can['edit_for'])}.")
    if len(new) > can["text_max"]:
        raise refuse(f"That's too long for {name}.")
    await ready(db, chat)
    to = await target(db, msg.id, text=True)
    if to is None:
        raise refuse("That message hasn't been sent.")
    content = {**_text(f"* {new}"), "m.new_content": _text(new), "m.relates_to": {"rel_type": "m.replace", "event_id": to}}
    await _put(db, chat, "edit", "m.room.message", content, message_id=msg.id, before=msg.body, edited=msg.edited_at.isoformat() if msg.edited_at else None)
    msg.body, msg.edited_at = new, datetime.now(UTC)
    _note(msg, None)


def _long(seconds: int) -> str:
    if seconds < 7200:
        return f"{seconds // 60} minutes"
    return f"{seconds // 3600} hours" if seconds < 172_800 else f"{seconds // 86_400} days"


async def unsend(db: AsyncSession, chat: BridgeChat, msg: RoomMessage) -> None:
    """Take a message back over there too. It is gone here at once; if the
    other app refuses, it comes back and says so. One that never arrived only
    goes here."""
    name, can = KINDS[chat.app].name, able(chat.can or {})
    rows = list((await db.execute(select(BridgeOutbox).where(BridgeOutbox.message_id == msg.id, BridgeOutbox.kind.in_(("message", "edit")), BridgeOutbox.state == "queued").with_for_update())).scalars())
    for r in rows:
        r.state = "replaced"  # not handed over yet: it never will be
    await db.flush()
    q = select(BridgeEvent.event_id, BridgeOutbox.state).outerjoin(BridgeOutbox, BridgeOutbox.event_id == BridgeEvent.event_id).where(BridgeEvent.message_id == msg.id, BridgeEvent.kind == "message")
    there = [e for e, s in (await db.execute(q)).all() if s not in ("failed", "replaced")]
    if there:
        if not can["unsend"]:
            raise refuse(f"Messages in this {name} chat can't be taken back.")
        if can["unsend_for"] and datetime.now(UTC) - msg.created_at > timedelta(seconds=can["unsend_for"]):
            raise refuse(f"{name} only lets you take back a message for {_long(can['unsend_for'])}.")
        await ready(db, chat)
    for e in there:
        await _put(db, chat, "unsend", "m.room.redaction", {"redacts": e}, message_id=msg.id, redacts=e)
    msg.deleted_at = datetime.now(UTC)


async def react(db: AsyncSession, chat: BridgeChat, msg: RoomMessage, emoji: str) -> None:
    name, can = KINDS[chat.app].name, able(chat.can or {})
    if not can["react"]:
        raise refuse(f"Reactions don't work in this {name} chat.")
    await ready(db, chat)
    to = await target(db, msg.id)
    if to is None:
        raise refuse("That message hasn't been sent.")
    if can["react_count"] == 1:
        # One each over there: a new one takes the place of the old.
        for r in (await db.execute(select(RoomReaction).where(RoomReaction.message_id == msg.id, RoomReaction.user_id == chat.user_id, RoomReaction.emoji != emoji))).scalars():
            await db.delete(r)
    await _put(db, chat, "react", "m.reaction", {"m.relates_to": {"rel_type": "m.annotation", "event_id": to, "key": emoji}}, message_id=msg.id, emoji=emoji)


async def unreact(db: AsyncSession, chat: BridgeChat, msg: RoomMessage, emoji: str) -> None:
    await ready(db, chat)
    mine = (await db.execute(select(BridgeEvent, BridgeOutbox).outerjoin(BridgeOutbox, BridgeOutbox.event_id == BridgeEvent.event_id).where(BridgeEvent.message_id == msg.id, BridgeEvent.kind == "reaction", BridgeEvent.person_id.is_(None), BridgeEvent.emoji == emoji).order_by(BridgeEvent.created_at.desc()).limit(1))).first()
    if mine is None:
        return
    ev, row = mine
    if row is not None and row.state == "queued":
        row.state = "replaced"
        return
    await _put(db, chat, "unreact", "m.room.redaction", {"redacts": ev.event_id}, message_id=msg.id, redacts=ev.event_id, emoji=emoji)


async def again(db: AsyncSession, chat: BridgeChat, msg: RoomMessage) -> None:
    """"Try again", or "Send again" on one that may have arrived: only ever
    because the person pressed it. What did arrive isn't sent twice."""
    await ready(db, chat)
    rows = list((await db.execute(select(BridgeOutbox).where(BridgeOutbox.message_id == msg.id, BridgeOutbox.kind == "message", BridgeOutbox.state.in_(("failed", "unsure"))).order_by(BridgeOutbox.id).with_for_update())).scalars())
    if not rows:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="That message is on its way already.")
    for r in rows:
        r.state = "replaced"
        old = await db.get(BridgeEvent, r.event_id)
        await _put(db, chat, "message", r.event["type"], r.event["content"], message_id=msg.id, attachment_id=old.attachment_id if old else None)
    msg.meta = {**(msg.meta or {}), "out": {"state": "sending"}}


# ------------------------------------------------------------------ how it went


def _note(msg: RoomMessage, note: str | None) -> None:
    out = {k: v for k, v in ((msg.meta or {}).get("out") or {"state": "sent"}).items() if k != "note"}
    msg.meta = {**(msg.meta or {}), "out": {**out, "note": note} if note else out}


async def _settle(db: AsyncSession, row: BridgeOutbox, state: str, why: str = "") -> uuid.UUID | None:
    """One thing's end, and what the message looks like after it. Returns the
    message to tell the page about. Commits."""
    row.state, row.why = state, why[:300]
    chat = await db.get(BridgeChat, row.room_id)
    msg = await db.get(RoomMessage, row.message_id, with_for_update=True, populate_existing=True) if row.message_id else None
    await db.flush()
    if msg is None or chat is None:
        await db.commit()
        return None
    name = KINDS[row.app].name
    bad = state in ("failed", "unsure")
    if row.kind == "message":
        states = set((await db.execute(select(BridgeOutbox.state).where(BridgeOutbox.message_id == msg.id, BridgeOutbox.kind == "message", BridgeOutbox.state != "replaced"))).scalars())
        now = "failed" if "failed" in states else "unsure" if "unsure" in states else "sending" if states & {"queued", "handed"} else "sent"
        out: dict[str, Any] = {"state": now}
        if now in ("failed", "unsure"):
            out["why"] = why or ((msg.meta or {}).get("out") or {}).get("why") or ""
        msg.meta = {**(msg.meta or {}), "out": out}
    elif row.kind == "edit" and bad:
        if state == "failed" and msg.body == (row.event["content"].get("m.new_content") or {}).get("body"):
            msg.body = row.event.get("before") or msg.body
            msg.edited_at = datetime.fromisoformat(row.event["edited"]) if row.event.get("edited") else None
        _note(msg, f"Your change didn't go through on {name}." if state == "failed" else f"Your change may not have reached {name}.")
    elif row.kind == "unsend" and bad and msg.deleted_at is not None:
        msg.deleted_at = None
        _note(msg, f"This couldn't be taken back on {name}." if state == "failed" else f"This may still be there on {name}.")
    elif row.kind == "react" and bad:
        r = await db.get(RoomReaction, (msg.id, chat.user_id, str(row.event["content"]["m.relates_to"]["key"])))
        if r is not None:
            await db.delete(r)
    elif row.kind == "unreact" and bad:
        if await db.get(RoomReaction, (msg.id, chat.user_id, str(row.event.get("emoji")))) is None:
            db.add(RoomReaction(message_id=msg.id, user_id=chat.user_id, emoji=str(row.event.get("emoji"))))
    await db.commit()
    return msg.id if row.kind == "message" or bad else None


async def _show(db: AsyncSession, message_id: uuid.UUID | None) -> None:
    msg = await db.get(RoomMessage, message_id, populate_existing=True) if message_id else None
    chat = await db.get(BridgeChat, msg.room_id) if msg is not None else None
    if msg is None or chat is None or not await core._outside_on(db):
        return
    if msg.deleted_at is None:
        await core.publish([chat.user_id], {"type": "message_edit", "message": await core.message_out(db, msg, chat.user_id)})


_SURELY_NOT = ("com.beeper.unsupported_event", "m.no_permission", "m.bridge_unavailable")


async def heard(db: AsyncSession, app: str, content: dict[str, Any]) -> None:
    """The bridge's own word about something we handed over."""
    event_id = str((content.get("m.relates_to") or {}).get("event_id") or "")
    row = (await db.execute(select(BridgeOutbox).where(BridgeOutbox.event_id == event_id, BridgeOutbox.app == app).with_for_update())).scalar_one_or_none()
    if row is None or row.state not in ("queued", "handed", "unsure"):
        return
    said = str(content.get("status") or "")
    if said == "PENDING":
        row.handed_at = datetime.now(UTC)  # it is busy with it: more time
        await db.commit()
        return
    if said == "SUCCESS":
        await _show(db, await _settle(db, row, "done"))
        return
    sure = said == "FAIL_PERMANENT" or content.get("reason") in _SURELY_NOT
    # A code like "m.event_not_handled"; anything else might be somebody's words.
    code = str(content.get("reason") or "")
    logger.info("%s: %s didn't go across (sure %s, %s)", app, row.kind, sure, code if re.fullmatch(r"[a-z_.]{1,60}", code) else "no code")
    await _show(db, await _settle(db, row, "failed" if sure else "unsure", _plain(app, content)))


def _plain(app: str, content: dict[str, Any]) -> str:
    """Our words for why. The bridge's own are for insiders."""
    name = KINDS[app].name
    match content.get("reason"):
        case "com.beeper.unsupported_event":
            return f"{name} doesn't take this here."
        case "m.no_permission":
            return f"{name} doesn't let you write here."
        case "m.bridge_unavailable" | "m.foreign_network_error":
            return f"{name} couldn't be reached."
        case "m.event_too_old":
            return f"{name} took too long to answer."
    return ""


async def came_back(db: AsyncSession, chat: BridgeChat, body: str, mime: str | None, when: datetime) -> RoomMessage | None:
    """Something of theirs arrives from the other app. If it is what we handed
    over and never heard about, that one arrived: it isn't a second message.
    (Doesn't commit.)"""
    q = select(BridgeOutbox).where(BridgeOutbox.room_id == chat.room_id, BridgeOutbox.kind == "message", BridgeOutbox.state.in_(("handed", "unsure")), BridgeOutbox.handed_at.is_not(None)).order_by(BridgeOutbox.id).with_for_update()
    for row in (await db.execute(q)).scalars():
        c = row.event["content"]
        filed = "url" in c
        words = "" if filed and c.get("body") == c.get("filename") else str(c.get("body") or "")
        if filed != (mime is not None) or (not filed and words.strip() != body) or (filed and str(c["info"]["mimetype"]).split("/")[0] != (mime or "").split("/")[0]):
            continue
        if abs(when - row.handed_at) > CLOSE:
            continue
        row.state = "done"
        msg = await db.get(RoomMessage, row.message_id) if row.message_id else None
        if msg is None:
            continue
        await db.flush()
        left = set((await db.execute(select(BridgeOutbox.state).where(BridgeOutbox.message_id == msg.id, BridgeOutbox.kind == "message", BridgeOutbox.state != "replaced"))).scalars())
        if left == {"done"}:
            msg.meta = {**(msg.meta or {}), "out": {"state": "sent"}}
        return msg
    return None


# ------------------------------------------------------------------ handing over


async def _call(app: str, txn: str, body: dict[str, Any]) -> None:
    kind = KINDS[app]
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(30, connect=5), trust_env=False) as http:
            r = await http.put(f"{kind.url}/_matrix/app/v1/transactions/{txn}", json=body, headers={"Authorization": f"Bearer {token(kind, 'hs')}"})
    except (httpx.ConnectError, httpx.ConnectTimeout) as e:
        raise NoWay from e
    except httpx.HTTPError as e:
        raise NoAnswer from e
    if r.status_code in (502, 503):
        raise NoWay
    if r.status_code >= 500:
        raise NoAnswer
    if r.status_code != 200:
        # Refused as a whole: a wrong token, or it couldn't read it.
        logger.error("%s: the bridge answered %s to a hand-over", app, r.status_code)
        raise NoWay


def _event(row: BridgeOutbox, user_id: uuid.UUID) -> dict[str, Any]:
    e = row.event
    out = {
        "type": e["type"],
        "event_id": row.event_id,
        "room_id": ids.room_handle(row.room_id),
        "sender": ids.user_handle(user_id),
        "origin_server_ts": int(time.time() * 1000),
        "content": e["content"],
        "unsigned": {},
    }
    if e.get("redacts"):
        out["redacts"] = e["redacts"]
    return out


async def _dress(db: AsyncSession, row: BridgeOutbox) -> None:
    """A voice message's copy in a kind everybody can play."""
    url = str(row.event["content"].get("url") or "")
    if not url.startswith(f"mxc://{DOMAIN}/v"):
        return
    att = await db.get(RoomAttachment, uuid.UUID(hex=url[-32:]))
    if att is None:
        return
    copy = absolute_path(voices.play_path(att))
    if not copy.is_file():
        await voices.make_playback_copy(absolute_path(voices._att_path(att)), copy)
    content = dict(row.event["content"])
    if copy.is_file():
        content["info"] = {**content["info"], "size": copy.stat().st_size}
    else:
        content |= {"url": url.replace("/v", "/a"), "info": {**content["info"], "mimetype": att.mime}, "filename": att.filename, "body": att.filename}
    row.event = {**row.event, "content": content}


async def step(app: str) -> str:
    """The next thing in line for one bridge. ``idle``: nothing to do.
    ``wait``: it can't be reached just now. ``went``: ask again at once."""
    async with SessionLocal() as db:
        # In order within a chat; a chat whose account waits doesn't hold up
        # the others.
        q = (
            select(BridgeOutbox, BridgeChat.user_id, BridgeAccount.state)
            .join(BridgeChat, BridgeChat.room_id == BridgeOutbox.room_id)
            .outerjoin(BridgeAccount, (BridgeAccount.user_id == BridgeChat.user_id) & (BridgeAccount.app == BridgeOutbox.app))
            .where(BridgeOutbox.app == app, BridgeOutbox.state == "queued")
            .order_by(BridgeOutbox.id)
            .limit(50)
        )
        waiting = False
        for row, user_id, account in (await db.execute(q)).all():
            if account not in ("on", "waiting"):
                await _show(db, await _settle(db, row, "failed", f"You're signed out of {KINDS[app].name}."))
                return "went"
            late = datetime.now(UTC) - row.created_at > TRY_FOR
            if account == "waiting" and not late:
                waiting = True
                continue
            if late:
                await _show(db, await _settle(db, row, "failed", f"{KINDS[app].name} couldn't be reached."))
                return "went"
            if row.kind == "message":
                await _dress(db, row)
            # Written down before it goes: if we stop half way, it counts as
            # "may have arrived", never as "not sent yet".
            took = await db.execute(update(BridgeOutbox).where(BridgeOutbox.id == row.id, BridgeOutbox.state == "queued").values(state="handed", handed_at=datetime.now(UTC), event=row.event))
            await db.commit()
            if not took.rowcount:
                return "went"
            await db.refresh(row)
            try:
                await _call(app, f"o{row.id}", {"events": [_event(row, user_id)]})
            except NoWay:
                await db.execute(update(BridgeOutbox).where(BridgeOutbox.id == row.id, BridgeOutbox.state == "handed").values(state="queued", handed_at=None))
                await db.commit()
                return "wait"
            except NoAnswer:
                pass  # ``unheard`` asks the person in a while
            return "went"
        return "wait" if waiting else "idle"


async def unheard(app: str) -> int:
    """Handed over a while ago and never a word: say so."""
    n = 0
    async with SessionLocal() as db:
        now = datetime.now(UTC)
        rows = (await db.execute(select(BridgeOutbox).where(BridgeOutbox.app == app, BridgeOutbox.state == "handed", BridgeOutbox.handed_at < now - NO_WORD).order_by(BridgeOutbox.id).limit(50).with_for_update(skip_locked=True))).scalars().all()
        due = []
        for row in rows:
            size = int(((row.event.get("content") or {}).get("info") or {}).get("size") or 0)
            if now - row.handed_at > NO_WORD + timedelta(seconds=size / SLOWEST):
                due.append(row.id)
        await db.rollback()
        for rid in due:
            row = await db.get(BridgeOutbox, rid, with_for_update=True, populate_existing=True)
            if row is not None and row.state == "handed":
                await _show(db, await _settle(db, row, "unsure"))
                n += 1
    return n


_wake: dict[str, asyncio.Event] = {}


def kick() -> None:
    for e in _wake.values():
        e.set()


async def _line(app: str) -> None:
    """One bridge's line, for as long as the server runs."""
    wake = _wake.setdefault(app, asyncio.Event())
    missed = 0
    while True:
        wake.clear()
        try:
            did = await step(app)
            if did != "went":
                await unheard(app)
                await provision.finish_leaving(KINDS[app])
        except Exception:  # noqa: BLE001 - the line never stops
            logger.exception("%s: handing over failed", app)
            did = "wait"
        if did == "went":
            missed = 0
            continue
        pause = 15.0
        if did == "wait":
            pause = WAITS[min(missed, len(WAITS) - 1)]
            missed += 1
        try:
            await asyncio.wait_for(wake.wait(), pause)
        except TimeoutError:
            pass


async def sweep(db: AsyncSession) -> int:
    """What isn't needed any more (every other minute, from the worker): lines
    long crossed, people nobody has a chat with, a room whose other half went
    with a deleted account."""
    from app.rooms.service import remove_room_files

    from .media import drop_face

    old = datetime.now(UTC) - timedelta(days=14)
    n = (await db.execute(delete(BridgeOutbox).where(BridgeOutbox.state.in_(("done", "replaced")), BridgeOutbox.created_at < old))).rowcount or 0
    # An hour, so that strangers whose request stays over there don't linger.
    hour = datetime.now(UTC) - timedelta(hours=1)
    q = select(BridgePerson).where(BridgePerson.created_at < hour, ~exists().where(BridgeMember.person_id == BridgePerson.id), ~exists().where(RoomMessage.outside_id == BridgePerson.id)).limit(200)
    faces = []
    for p in (await db.execute(q)).scalars().all():
        faces.append(p.avatar)
        await db.delete(p)
    # Chats that are gone over there: 30 days here, then they go too. One that
    # isn't theirs (yet) keeps its place, so it can come back as a chat.
    out = exists().where(BridgeChat.room_id == Room.id, BridgeChat.kept_out != "")
    gone = select(Room.id).where(Room.kind == core.OUTSIDE, ((Room.archived_at < datetime.now(UTC) - timedelta(days=30)) & ~out) | ~exists().where(BridgeChat.room_id == Room.id)).limit(200)
    rooms = list((await db.execute(gone)).scalars())
    if rooms:
        faces += list((await db.execute(select(BridgeChat.avatar).where(BridgeChat.room_id.in_(rooms)))).scalars())
        await db.execute(delete(Room).where(Room.id.in_(rooms)))
    n += len(faces) + len(rooms)
    if n:
        await db.commit()
    for f in faces:
        drop_face(f)
    for r in rooms:
        remove_room_files(r)
    return n


def start() -> list[asyncio.Task[None]]:
    """With the server (one process: ``main``'s lifespan)."""
    return [asyncio.create_task(_line(app), name=f"bridge-line-{app}") for app in KINDS] if installed() else []


# ------------------------------------------------------------------ read, writing


async def _tell(app: str, ephemeral: dict[str, Any]) -> None:
    """Best effort, once: a read mark that didn't arrive isn't worth a try
    later, when it would say something that is no longer so."""
    try:
        await _call(app, f"e{uuid.uuid4().hex}", {"events": [], "ephemeral": [ephemeral]})
    except (NoWay, NoAnswer):
        logger.debug("%s: a read mark or typing didn't arrive", app)


async def _may_tell(db: AsyncSession, chat: BridgeChat) -> bool:
    acc = await modes.account(db, chat.user_id, chat.app)
    return acc is not None and acc.read_marks and acc.state == "on"


async def opened(db: AsyncSession, room: Room, seq: int) -> None:
    """The person has the chat open and has read up to ``seq``. The only thing
    that ever sends a read mark; and not if they don't want it."""
    chat = await db.get(BridgeChat, room.id)
    if chat is None or not await _may_tell(db, chat):
        return
    q = (
        select(BridgeEvent.event_id, RoomMessage.seq)
        .join(RoomMessage, RoomMessage.id == BridgeEvent.message_id)
        .where(BridgeEvent.room_id == room.id, BridgeEvent.kind == "message", RoomMessage.seq <= seq, RoomMessage.outside_id.is_not(None))
        .order_by(RoomMessage.seq.desc(), BridgeEvent.created_at.desc())
        .limit(1)
    )
    last = (await db.execute(q)).first()
    if last is None or last.seq <= int((chat.state.get("_told_read") or {}).get("seq") or 0):
        return
    chat.state = {**chat.state, "_told_read": {"seq": last.seq}}
    await db.commit()
    who = ids.user_handle(chat.user_id)
    await _tell(chat.app, {"type": "m.receipt", "room_id": ids.room_handle(room.id), "content": {last.event_id: {"m.read": {who: {"ts": int(time.time() * 1000)}}}}})


#: Until when each open "writing…" holds; it is taken back after that.
_writing: dict[uuid.UUID, float] = {}
WRITING_S = 6.0


async def writing(db: AsyncSession, room: Room) -> None:
    from app.background import spawn

    chat = await db.get(BridgeChat, room.id)
    if chat is None or not able(chat.can or {})["typing"] or not await _may_tell(db, chat):
        return
    fresh = room.id not in _writing
    _writing[room.id] = time.monotonic() + WRITING_S
    if fresh:
        spawn(_write(chat.app, room.id, ids.user_handle(chat.user_id)), name=f"bridge-writing-{room.id}")


async def _write(app: str, room_id: uuid.UUID, who: str) -> None:
    def event(users: list[str]) -> dict[str, Any]:
        return {"type": "m.typing", "room_id": ids.room_handle(room_id), "content": {"user_ids": users}}

    try:
        await _tell(app, event([who]))
        while (left := _writing.get(room_id, 0) - time.monotonic()) > 0:
            await asyncio.sleep(left)
    finally:
        _writing.pop(room_id, None)
        await _tell(app, event([]))
