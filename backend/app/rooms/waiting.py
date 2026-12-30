"""Who is waiting for an answer from you: Rooms' part of "Waiting for you" on
the board (Mail's is ``today/day.py``). Plain rules, never AI, and what comes
out has a name and a time, never a word of what was said.

Somebody waits when the last real thing said in a chat of two is theirs, at
least an hour and at most a week ago, whether you've read it or not. In a
group: when they mentioned you or answered something of yours, and you haven't
written there since. Not in a chat that is quiet, muted or hidden. They leave
the list by themselves as soon as you answer, from here or from the other app
(a heart on it is an answer too), or when you say that no reply is needed;
then only something new from them brings them back.

This names people from chats, so it is only for the person's own page and
their own notification: never for a model, a chat tool or "Read me my day",
which is kept in a conversation."""
from __future__ import annotations

import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import and_, exists, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.auth.models import User

from . import core, receipts
from .models import Room, RoomMember, RoomMessage, RoomReaction, RoomSpace, RoomSpaceMember

AFTER, WITHIN = timedelta(hours=1), timedelta(days=7)

#: The one list of words that close a conversation: a message of nothing else
#: asks for no answer. Lower case, without marks; several may follow each other
#: ("ok thanks").
CLOSING = (
    "ok", "okay", "okey", "k", "kk", "okie", "okey dokey", "alright", "all right", "sure", "fine", "deal", "done", "noted", "understood",
    "yes", "yep", "yup", "yeah", "no", "nope", "will do", "got it", "sounds good", "sounds great", "good", "great", "perfect", "lovely", "awesome",
    "amazing", "cool", "nice", "wow", "excellent", "brilliant", "congrats", "congratulations", "well done",
    "thanks", "thank you", "thankyou", "thx", "ty", "tysm", "cheers", "ta", "thanks so much", "thank you so much", "thanks a lot", "many thanks", "much appreciated",
    "youre welcome", "you are welcome", "welcome", "no worries", "no problem", "np", "any time", "anytime", "my pleasure", "all good",
    "lol", "lmao", "rofl", "xd", "bye", "bye bye", "see you", "see ya", "see you soon", "see you then", "see you there", "see you tomorrow", "cya",
    "good night", "goodnight", "night", "night night", "sleep well", "take care", "love you", "love you too", "you too", "same", "x", "xx", "xxx",
)
_CLOSING = re.compile(r"(?:(?:" + "|".join(re.escape(w) for w in sorted(CLOSING, key=len, reverse=True)) + r"|a?(?:ha)+h?|(?:he)+h?|lo+l)(?: |$))+")


def closes(words: str) -> bool:
    """Whether a message only closes the conversation: "ok thanks", "haha", a
    thumbs up, or nothing but pictures of that kind."""
    text = (words or "").strip()
    if not text or len(text) > 80 or "?" in text:
        return False
    plain = " ".join(re.sub(r"[^\w\s]|_", " ", re.sub(r"['’]", "", text.casefold())).split())
    return not plain or _CLOSING.fullmatch(plain) is not None


def _asks_nothing(m: RoomMessage) -> bool:
    meta = m.meta or {}
    if meta.get("sticker") or (meta.get("gif") and not m.body.strip()):
        return True
    if any(meta.get(k) for k in ("voice", "poll", "place", "live", "event_id", "share")):
        return False
    return closes(m.body)


def _said():  # noqa: ANN202
    """A real message of a person: not a line about the group, a call, or
    something of yours that didn't arrive."""
    from app.bridges.models import BridgeOutbox

    return and_(
        RoomMessage.kind == "user",
        RoomMessage.deleted_at.is_(None),
        ~RoomMessage.meta.has_key("call"),  # noqa: W601
        ~exists().where(BridgeOutbox.message_id == RoomMessage.id, BridgeOutbox.kind == "message", BridgeOutbox.state == "failed"),
    )


async def _shown(db: AsyncSession, user_id: uuid.UUID, since: datetime) -> list[tuple[Room, RoomMember | None]]:
    """The chats with something of the last week that are set to Show."""
    states = {m.room_id: m for m in (await db.execute(select(RoomMember).where(RoomMember.user_id == user_id))).scalars()}
    levels = {m.space_id: m for m in (await db.execute(select(RoomSpaceMember).where(RoomSpaceMember.user_id == user_id))).scalars()}
    q = select(Room).where(Room.id.in_(await core.visible_room_ids(db, user_id, outside=True)), Room.last_message_at >= since)
    own = await core._own_mode(db, user_id) == "show"
    out = []
    for r in (await db.execute(q)).scalars():
        st = states.get(r.id)
        level = receipts.level(st, levels.get(r.space_id) if r.space_id else None)
        if level != "none" and not (st and st.hidden) and (own or r.kind == core.OUTSIDE):
            out.append((r, st))
    return out


async def _last(db: AsyncSession, room_ids: set[uuid.UUID]) -> dict[uuid.UUID, RoomMessage]:
    if not room_ids:
        return {}
    q = select(RoomMessage).where(RoomMessage.room_id.in_(room_ids), _said()).distinct(RoomMessage.room_id).order_by(RoomMessage.room_id, RoomMessage.seq.desc())
    return {m.room_id: m for m in (await db.execute(q)).scalars()}


async def _asked(db: AsyncSession, user_id: uuid.UUID, room_ids: set[uuid.UUID], since: datetime) -> dict[uuid.UUID, RoomMessage]:
    """In a group: the last thing said to you by name, or to something of
    yours, that you haven't written after."""
    if not room_ids:
        return {}
    mine, later = aliased(RoomMessage), aliased(RoomMessage)
    q = (
        select(RoomMessage)
        .where(
            RoomMessage.room_id.in_(room_ids), _said(), RoomMessage.created_at >= since,
            RoomMessage.author_id.is_distinct_from(user_id),
            or_(
                RoomMessage.mentions.op("?")(str(user_id)),
                exists().where(mine.id == RoomMessage.reply_to_id, mine.author_id == user_id),
            ),
            ~exists().where(later.room_id == RoomMessage.room_id, later.author_id == user_id, later.kind == "user", later.deleted_at.is_(None), later.seq > RoomMessage.seq),
        )
        .distinct(RoomMessage.room_id)
        .order_by(RoomMessage.room_id, RoomMessage.seq.desc())
    )
    return {m.room_id: m for m in (await db.execute(q)).scalars()}


async def people(db: AsyncSession, user: User, now: datetime | None = None) -> list[dict[str, Any]]:
    """Who waits for you in your chats, the longest first."""
    from app.bridges.kinds import KINDS
    from app.bridges.models import BridgeChat
    from app.bridges.out import people_map
    from app.bridges.people import joins

    now = now or datetime.now(timezone.utc)
    since = now - WITHIN
    shown = await _shown(db, user.id, since)
    if not shown:
        return []
    rooms = {r.id: r for r, _ in shown}
    states = {r.id: st for r, st in shown}
    chats = {c.room_id: c for c in (await db.execute(select(BridgeChat).where(BridgeChat.room_id.in_([i for i, r in rooms.items() if r.kind == core.OUTSIDE])))).scalars()}
    own = [i for i, r in rooms.items() if r.kind == "dm"]
    count = dict((await db.execute(select(RoomMember.room_id, func.count()).where(RoomMember.room_id.in_(own)).group_by(RoomMember.room_id))).all()) if own else {}
    two = {i for i, r in rooms.items() if (not chats[i].is_group if i in chats else count.get(i) == 2 if r.kind == "dm" else False)}

    # One person in several apps is one chat, and an answer in any of them,
    # also in one you've put away, is an answer.
    key_of = await joins(db, user.id) if chats else {}
    whole: dict[str, set[uuid.UUID]] = {}
    for i in two:
        whole.setdefault(key_of.get(str(i)) or str(i), set()).add(i)
    others = {uuid.UUID(i) for i, k in key_of.items() if k in whole}
    last = await _last(db, two | others)
    found: list[tuple[str, RoomMessage, set[uuid.UUID]]] = []
    for key, ids in whole.items():
        ids_all = ids | {i for i in others if key_of.get(str(i)) == key}
        m = max((last[i] for i in ids_all if i in last), key=lambda x: x.created_at, default=None)
        if m is not None and m.room_id in ids:
            found.append((key, m, ids_all))
    found += [(str(i), m, {i}) for i, m in (await _asked(db, user.id, set(rooms) - two, since)).items()]

    found = [
        x for x in found
        if x[1].author_id != user.id and (x[1].author_id or x[1].outside_id)
        and since <= x[1].created_at <= now - AFTER
        and x[1].seq > (st.no_reply_seq if (st := states.get(x[1].room_id)) else 0)
        and x[1].seq > (st.from_seq if st else 0)
        and not _asks_nothing(x[1])
    ]
    if not found:
        return []
    answered = set((await db.execute(select(RoomReaction.message_id).where(RoomReaction.user_id == user.id, RoomReaction.message_id.in_([m.id for _, m, _ in found])))).scalars())
    found = [x for x in found if x[1].id not in answered]

    from . import names

    here = await core.users_map(db, [m.author_id for _, m, _ in found], user)
    there = await people_map(db, [m.outside_id for _, m, _ in found])
    groups = await names.labels(db, user, [rooms[m.room_id] for _, m, _ in found if m.room_id not in two])
    out = []
    for key, m, ids in found:
        who = here.get(str(m.author_id)) if m.author_id else there.get(str(m.outside_id))
        if who is None:
            continue
        # The name you have for them comes first, when they're one of yours too.
        name = who.get("name") or who["username"]
        if m.outside_id and len(ids) > 1:
            mine = [r for i in ids if (r := rooms.get(i)) is not None and r.kind == "dm"]
            if mine:
                name = (await names.label(db, user, mine[0])).name
        app = chats[m.room_id].app if m.room_id in chats else "rooms"
        out.append({
            "key": f"room:{m.room_id}", "name": name, "avatar_url": who.get("avatar_url"), "color": who.get("color"),
            "app": app, "app_name": KINDS[app].name if app in KINDS else "Rooms",
            "where": groups[m.room_id].name if m.room_id in groups else None,
            "since": m.created_at, "url": f"/rooms/r/{m.room_id}?write=1",
        })
    out.sort(key=lambda x: x["since"])
    return out


async def no_reply(db: AsyncSession, user: User, room_id: uuid.UUID, *, needed: bool = False) -> None:
    """"No reply needed" (``needed``: they took that back). For all the chats
    that are one with this one. The caller commits."""
    from app.bridges.people import joins

    await core.load_room(db, room_id, user, outside=True)
    key_of = await joins(db, user.id)
    key = key_of.get(str(room_id))
    ids = [uuid.UUID(i) for i, k in key_of.items() if k == key] if key else [room_id]
    for i in ids:
        await core.my_state(db, i, user.id)
    await db.flush()
    seq = 0 if needed else select(Room.last_seq).where(Room.id == RoomMember.room_id).scalar_subquery()
    await db.execute(update(RoomMember).where(RoomMember.user_id == user.id, RoomMember.room_id.in_(ids)).values(no_reply_seq=seq).execution_options(synchronize_session=False))
