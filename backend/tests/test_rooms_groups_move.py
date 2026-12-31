"""Every kind of space and conversation, through the update that makes them
groups with topics (migration 0640). For each combination: the same words, in
the same place, to exactly the same people; and doing it twice changes nothing."""
from __future__ import annotations

import importlib.util
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from sqlalchemy import func, select, text

from app.rooms.models import (
    Room,
    RoomAttachment,
    RoomEmoji,
    RoomMember,
    RoomMessage,
    RoomPollVote,
    RoomReaction,
    RoomSpace,
    RoomSpaceMember,
)

T0 = datetime(2026, 11, 1, 9, 0, tzinfo=timezone.utc)


def _module():
    spec = importlib.util.spec_from_file_location(
        "m0640", next((Path(__file__).resolve().parent.parent / "alembic" / "versions").glob("*0640_rooms_groups.py"))
    )
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


async def run_move(db) -> None:
    mod = _module()
    conn = await db.connection()
    await conn.run_sync(mod.regroup)
    await db.commit()
    db.expire_all()


async def mk(db, name: str, **kw):
    from app.auth.models import User

    u = User(email=f"{name}-{uuid.uuid4().hex[:6]}@example.com", username=f"{name}{uuid.uuid4().hex[:4]}", password_hash="x", role=kw.pop("role", "user"), **kw)
    db.add(u)
    await db.commit()
    return u.id


async def space(db, name, owner, *others, roles=None, at=0, **kw):
    s = RoomSpace(name=name, created_by=owner, created_at=T0 + timedelta(minutes=at), **kw)
    db.add(s)
    await db.flush()
    for i, uid in enumerate((owner, *others)):
        if uid is not None:
            db.add(RoomSpaceMember(space_id=s.id, user_id=uid, role=(roles or {}).get(uid, "owner" if uid == owner else "member"), joined_at=T0 + timedelta(minutes=at + i)))
    await db.commit()
    return s.id


async def room(db, space_id, name="general", *, kind="text", position=0, said=(), members=(), at=0, creator=None, **kw):
    """``said``: (author, words) each."""
    r = Room(space_id=space_id, kind=kind, name=name, position=position, created_by=creator, last_seq=len(said), created_at=T0 + timedelta(minutes=at), **kw)
    r.last_message_at = T0 + timedelta(hours=1) if said else None
    db.add(r)
    await db.flush()
    for i, (who, words) in enumerate(said, 1):
        db.add(RoomMessage(room_id=r.id, seq=i, author_id=who, body=words, created_at=T0 + timedelta(minutes=i)))
    for i, m in enumerate(members):
        m = m if isinstance(m, dict) else {"user_id": m}
        db.add(RoomMember(room_id=r.id, **{"joined_at": T0 + timedelta(minutes=i), **m}))
    if kind == "voice":
        from app.calls.models import RoomVoice

        db.add(RoomVoice(room_id=r.id))
    await db.commit()
    return r.id


async def sees(db, user_id) -> dict[str, list[str]]:
    """What this person can read: room id → the words in it. As it was before
    (a space's rooms to its members, a conversation to its people) and as it
    is now are the same question to the database."""
    rows = await db.execute(
        text(
            """
            SELECT r.id, m.body FROM rooms r JOIN room_messages m ON m.room_id = r.id
            WHERE (r.space_id IS NOT NULL AND EXISTS (SELECT 1 FROM room_space_members s WHERE s.space_id = r.space_id AND s.user_id = :u))
               OR (r.space_id IS NULL AND EXISTS (SELECT 1 FROM room_members x WHERE x.room_id = r.id AND x.user_id = :u))
            ORDER BY r.id, m.seq
            """
        ),
        {"u": user_id},
    )
    out: dict[str, list[str]] = {}
    for rid, body in rows.all():
        out.setdefault(str(rid), []).append(body)
    return out


async def sees_now(db, user_id) -> dict[str, list[str]]:
    """The same, through the app's own rules (rooms you can open, messages
    from your first day on)."""
    from app.auth.models import User
    from app.rooms import core, router

    out = {}
    user = await db.get(User, user_id)
    for rid in await core.visible_room_ids(db, user_id):
        got = await router.list_messages(rid, None, None, None, 200, db, user)
        if got["messages"]:
            out[str(rid)] = [m["body"] for m in got["messages"]]
    return out


async def unread(db, user_id) -> dict[str, tuple[int, str]]:
    from app.rooms import receipts

    states = {m.room_id: m for m in (await db.execute(select(RoomMember).where(RoomMember.user_id == user_id))).scalars()}
    spaces = {m.space_id: m for m in (await db.execute(select(RoomSpaceMember).where(RoomSpaceMember.user_id == user_id))).scalars()}
    out = {}
    for r in (await db.execute(select(Room).where(Room.last_seq > 0))).scalars():
        st = states.get(r.id)
        if r.space_id is None and st is None:
            continue
        if r.space_id is not None and r.space_id not in spaces:
            continue
        out[str(r.id)] = (r.last_seq - (st.last_read_seq if st else 0), receipts.level(st, spaces.get(r.space_id)))
    return out


async def counts(db) -> dict[str, int]:
    tables = (RoomMessage, RoomReaction, RoomAttachment, RoomEmoji, RoomPollVote)
    return {t.__tablename__: await db.scalar(select(func.count()).select_from(t)) for t in tables}


async def snapshot(db) -> list:
    """Everything the move may touch, for "twice changes nothing"."""
    out = []
    for t in ("room_spaces", "room_space_members", "rooms", "room_members"):
        out.append(sorted(str(r) for r in (await db.execute(text(f"SELECT to_jsonb(x)::text FROM {t} x"))).scalars()))
    return out


@pytest.fixture
async def folk(db):
    return [await mk(db, n) for n in ("ann", "bob", "cat", "dan", "eve")]


async def test_the_whole_house_moves_and_nobody_sees_more_or_less(db, folk):
    """All of it at once, the way a real server holds it."""
    from app.calls.models import Call
    from app.people.blocks import UserBlock

    ann, bob, cat, dan, eve = folk
    now = datetime.now(timezone.utc)
    fam = await space(db, "Family", ann, bob, cat, roles={bob: "admin"})
    general = await room(db, fam, said=[(ann, "dinner at 6"), (bob, "ok"), (cat, "can I bring a friend")], members=[{"user_id": bob, "last_read_seq": 3}, {"user_id": cat, "last_read_seq": 1, "notify": "mentions"}])
    trip = await room(db, fam, "trip-planning", position=1, said=[(ann, "Bali?")], members=[{"user_id": cat, "last_read_seq": 0, "notify": "none"}], topic="June")
    empty = await room(db, fam, "school", position=2)
    lounge = await room(db, fam, "Lounge", kind="voice", position=3)
    den = await room(db, fam, "The Den", kind="voice", position=4, said=[(bob, "link for the film")])
    lads = await space(db, "The Lads", dan, bob, at=5)
    lads_room = await room(db, lads, said=[(dan, "footy")])
    dm = await room(db, None, "", kind="dm", said=[(ann, "secret present")], members=[{"user_id": ann, "last_read_seq": 1}, {"user_id": bob, "notify": "none"}])
    blocked = await room(db, None, "", kind="dm", said=[(dan, "hello?")], members=[dan, eve])
    db.add(UserBlock(blocker_id=eve, blocked_id=dan))
    group = await room(
        db, None, "Weekend", kind="group", creator=cat, said=[(cat, "beach"), (eve, "yes")],
        members=[{"user_id": cat, "last_read_seq": 2}, {"user_id": eve, "last_read_seq": 2, "muted_until": now + timedelta(hours=3)}, {"user_id": dan, "last_read_seq": 1, "hidden": True, "notify": "mentions"}],
    )
    nameless = await room(db, None, "", kind="group", creator=None, said=[(ann, "hi both")], members=[bob, ann, dan])
    first = (await db.execute(select(RoomMessage).where(RoomMessage.room_id == general, RoomMessage.seq == 1))).scalar_one()
    first.pinned_at = now
    db.add(RoomReaction(message_id=first.id, user_id=bob, emoji="❤️"))
    db.add(RoomAttachment(room_id=general, message_id=first.id, uploader_id=ann, filename="beach.jpg", mime="image/jpeg", size=5))
    db.add(RoomEmoji(space_id=fam, name="party", created_by=ann))
    db.add(RoomPollVote(message_id=first.id, user_id=cat, option="a"))
    db.add(Call(kind="voice", room_id=lounge, lk_room="x", ended_at=now))
    db.add(Call(kind="dm", room_id=group, lk_room="y", ended_at=now, started_by=cat))
    await db.commit()

    before = {u: await sees(db, u) for u in folk}
    marks = {u: await unread(db, u) for u in folk}
    had = await counts(db)
    rooms_before = set((await db.execute(select(Room.id))).scalars())

    await run_move(db)

    assert {u: await sees(db, u) for u in folk} == before
    assert {u: await sees_now(db, u) for u in folk} == before
    assert {u: await unread(db, u) for u in folk} == marks
    assert await counts(db) == had
    # Every room is still there, under its own address; nothing new was needed.
    assert set((await db.execute(select(Room.id))).scalars()) == rooms_before
    assert await db.scalar(select(func.count()).select_from(Call)) == 2

    f = await db.get(RoomSpace, fam)
    assert f.main_room_id == general and f.name == "Family"
    names = {r.id: (r.kind, r.name, r.archived_at is not None) for r in (await db.execute(select(Room).where(Room.space_id == fam))).scalars()}
    assert names[general] == ("text", "general", False)
    assert names[trip] == ("text", "Trip planning", False)
    assert names[empty] == ("text", "School", False)
    assert names[den] == ("text", "The Den", False)  # somebody wrote in it: a topic
    assert names[lounge] == ("voice", "Lounge", True)  # nobody did: put away
    assert (await db.get(RoomMessage, first.id)).pinned_at is not None
    # A group conversation is a group now, with its people, its settings and who made it in charge.
    g = await db.get(RoomSpace, group)
    assert g.name == "Weekend" and g.main_room_id == group
    who = {m.user_id: (m.role, m.notify, m.muted_until is not None) for m in (await db.execute(select(RoomSpaceMember).where(RoomSpaceMember.space_id == group))).scalars()}
    assert who == {cat: ("owner", "all", False), eve: ("member", "all", True), dan: ("member", "mentions", False)}
    assert (await db.get(RoomMember, (group, dan))).hidden is True
    # Nobody made this one (or they're gone): the one in it longest.
    n = await db.get(RoomSpace, nameless)
    assert n.name == "" and (await db.get(RoomSpaceMember, (nameless, bob))).role == "owner"
    # Two people: exactly as it was.
    for rid in (dm, blocked):
        r = await db.get(Room, rid)
        assert (r.kind, r.space_id, r.name) == ("dm", None, "")
    # The space with the most said in it is at the top for the people in one.
    pins = {(m.user_id, m.room_id) for m in (await db.execute(select(RoomMember).where(RoomMember.pinned_at.is_not(None)))).scalars()}
    assert pins == {(ann, general), (bob, general), (cat, general), (dan, lads_room)}

    # Once more: nothing changes.
    after = await snapshot(db)
    await run_move(db)
    assert await snapshot(db) == after


async def test_a_space_with_only_voice_rooms_or_none_gets_a_chat(db, folk):
    ann, bob, *_ = folk
    bare = await space(db, "Bare", ann, bob)
    talk = await space(db, "Talk", ann, bob)
    v = await room(db, talk, "Lounge", kind="voice")
    wrote = await space(db, "Wrote", ann, bob)
    w = await room(db, wrote, "Lounge", kind="voice", said=[(ann, "hi")])
    await run_move(db)
    for sid in (bare, talk):
        s = await db.get(RoomSpace, sid)
        main = await db.get(Room, s.main_room_id)
        assert main.space_id == sid and main.kind == "text" and main.last_seq == 0 and main.archived_at is None
    assert (await db.get(Room, v)).archived_at is not None
    assert (await db.get(RoomSpace, wrote)).main_room_id == w
    assert await sees_now(db, bob) == {str(w): ["hi"]}


async def test_which_room_becomes_the_main_chat(db, folk):
    ann, *_ = folk
    a = await space(db, "A", ann)
    await room(db, a, "kitchen", position=0)
    named = await room(db, a, "general", position=5)
    b = await space(db, "B", ann)
    await room(db, b, "second", position=2, at=1)
    lowest = await room(db, b, "first", position=1, at=2)
    c = await space(db, "C", ann)
    await room(db, c, "Lounge", kind="voice", position=0, said=[(ann, "x")])
    typed = await room(db, c, "chat", position=3)
    await run_move(db)
    assert (await db.get(RoomSpace, a)).main_room_id == named
    assert (await db.get(RoomSpace, b)).main_room_id == lowest
    assert (await db.get(RoomSpace, c)).main_room_id == typed


async def test_voice_rooms_come_back_beside_the_chats(db, folk):
    """0663: those put away by the move, and only those."""
    spec = importlib.util.spec_from_file_location("m0663", next((Path(__file__).resolve().parent.parent / "alembic" / "versions").glob("*0663_voice_rooms_back.py")))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    ann, bob, *_ = folk
    now = datetime.now(timezone.utc)
    fam = await space(db, "Family", ann, bob)
    general = await room(db, fam, said=[(ann, "a")])
    lounge = await room(db, fam, "movie-night", kind="voice", position=1)
    den = await room(db, fam, "The Den", kind="voice", position=2, said=[(bob, "link")])
    await run_move(db)
    binned = await room(db, fam, "Gone", kind="voice", archived_at=now, removed_at=now)  # somebody removed it
    old = await room(db, fam, "Old topic", archived_at=now)
    before = {u: await sees_now(db, u) for u in (ann, bob)}
    for _ in range(2):
        await db.execute(text(mod.BACK))
        await db.commit()
        db.expire_all()
        r = await db.get(Room, lounge)
        assert (r.kind, r.name, r.archived_at, r.last_seq) == ("voice", "Movie night", None, 0)
        assert (await db.get(Room, den)).kind == "text"
        assert None not in [(await db.get(Room, x)).archived_at for x in (binned, old)]
        assert (await db.get(RoomSpace, fam)).main_room_id == general
        assert {u: await sees_now(db, u) for u in (ann, bob)} == before


async def test_somebody_who_can_sign_in_manages_every_group(db, folk):
    """The owner deleted their account, or an admin switched it off."""
    ann, bob, cat, dan, _eve = folk
    off = await mk(db, "off", disabled=True)
    gone = await space(db, "Gone", None, bob, cat)
    helped = await space(db, "Helped", None, bob, cat, roles={cat: "admin"})
    asleep = await space(db, "Asleep", off, dan)
    only_off = await space(db, "Only off", off)
    fine = await space(db, "Fine", ann, bob)
    await run_move(db)

    async def owners(sid):
        return set((await db.execute(select(RoomSpaceMember.user_id).where(RoomSpaceMember.space_id == sid, RoomSpaceMember.role == "owner"))).scalars())

    assert await owners(gone) == {bob}  # in it longest
    assert await owners(helped) == {cat}  # already helped run it
    assert dan in await owners(asleep)
    assert await owners(only_off) == {off}
    assert await owners(fine) == {ann}


async def test_a_guest_stays_where_they_were(db, folk):
    ann, bob, *_ = folk
    guest = await mk(db, "guest", lives_here=False)
    fam = await space(db, "Family", ann, bob)
    await room(db, fam, said=[(ann, "only us")])
    g = await room(db, None, "Party", kind="group", creator=ann, said=[(ann, "cake?")], members=[ann, bob, guest])
    await run_move(db)
    assert await sees_now(db, guest) == {str(g): ["cake?"]}


async def test_old_addresses_open_the_right_chat(db, folk):
    from app.auth.models import User
    from app.rooms import router

    ann, bob, cat, *_ = folk
    fam = await space(db, "Family", ann, bob)
    general = await room(db, fam, said=[(ann, "a")])
    lounge = await room(db, fam, "Lounge", kind="voice", position=1)
    g = await room(db, None, "Weekend", kind="group", creator=ann, said=[(ann, "b")], members=[ann, bob])
    await run_move(db)
    me, other = await db.get(User, bob), await db.get(User, cat)
    for old, now_at in ((general, general), (lounge, general), (g, g)):
        assert (await router.where_is(old, db, me))["room_id"] == str(now_at)
        with pytest.raises(Exception) as e:
            await router.where_is(old, db, other)
        assert e.value.status_code == 404


async def test_two_hundred_thousand_messages_take_no_longer(db, folk):
    ann, bob, cat, *_ = folk
    await db.execute(
        text(
            """
            INSERT INTO room_spaces (id, name, created_by) SELECT gen_random_uuid(), 'S' || i, :a FROM generate_series(1, 40) i
            """
        ),
        {"a": ann},
    )
    await db.execute(text("INSERT INTO room_space_members (space_id, user_id, role) SELECT s.id, u.id, 'member' FROM room_spaces s, users u"))
    await db.execute(text("INSERT INTO rooms (id, space_id, kind, name, position, last_seq) SELECT gen_random_uuid(), s.id, 'text', 'room-' || i, i, 1000 FROM room_spaces s, generate_series(1, 5) i"))
    await db.execute(text("INSERT INTO room_messages (id, room_id, seq, author_id, body) SELECT gen_random_uuid(), r.id, i, :b, 'word ' || i FROM rooms r, generate_series(1, 1000) i"), {"b": bob})
    await db.commit()
    assert await db.scalar(select(func.count()).select_from(RoomMessage)) == 200_000
    t = time.monotonic()
    await run_move(db)
    took = time.monotonic() - t
    assert took < 5, took
    assert await db.scalar(select(func.count()).select_from(RoomMessage)) == 200_000
    assert await db.scalar(select(func.count()).select_from(RoomSpace).where(RoomSpace.main_room_id.is_(None))) == 0
    assert cat


async def test_the_bell_says_the_same_before_and_after(db, folk):
    """What waits in the bell: the same chats, the same addresses, and what was
    muted or only for mentions stays that way. A line read before stays read
    (it's kept under the chat's id, which doesn't change)."""
    from app.auth.models import User
    from app.bell import service
    from app.notifications.models import BellMark

    ann, ben = folk[0], folk[1]
    s = await space(db, "Family", ann, ben)
    general = await room(db, s, said=[(ann, "one"), (ann, "two")], creator=ann)
    trip = await room(db, s, "trip-planning", position=1, said=[(ann, "boat")], creator=ann)
    muted = await room(db, s, "noise", position=2, said=[(ann, "noise")], members=[{"user_id": ben, "notify": "none"}], creator=ann)
    picky = await room(db, s, "picky", position=3, said=[(ann, "not for you")], members=[{"user_id": ben, "notify": "mentions"}], creator=ann)
    quiet = await space(db, "Quiet", ann, ben, at=30)
    still = await room(db, quiet, said=[(ann, "shh")], creator=ann)
    await db.execute(text("UPDATE room_space_members SET notify = 'none' WHERE space_id = :s AND user_id = :u"), {"s": quiet, "u": ben})
    old = await room(db, None, "", kind="group", said=[(ann, "lunch?")], members=[ann, ben], at=40, creator=ann)
    db.add(BellMark(user_id=ben, key=f"room:{trip}", upto=datetime.now(timezone.utc)))
    await db.commit()
    await run_move(db)
    await run_move(db)
    me = await db.get(User, ben)
    lines = {x["url"]: x for x in (await service.collect(db, me))["lines"] if x["app"] == "rooms"}
    assert set(lines) == {f"/rooms/r/{general}", f"/rooms/r/{trip}", f"/rooms/r/{old}"}
    assert lines[f"/rooms/r/{general}"]["count"] == 2 and lines[f"/rooms/r/{general}"]["unread"]
    assert lines[f"/rooms/r/{trip}"]["title"] == "Family, Trip planning" and not lines[f"/rooms/r/{trip}"]["unread"]
    assert not {f"/rooms/r/{r}" for r in (muted, picky, still)} & set(lines)
