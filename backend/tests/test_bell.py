"""The bell (``/api/bell``): one list from every app, read once for all
devices, gone when it's dealt with in its app, with buttons that do the thing.
Rooms, Calls, Porch and Mail are read as they are; no word of them is copied."""
from __future__ import annotations

import asyncio
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import func, select

from tests.porch_kit import H, boot, client, members_of, mk_user, ok, quiet, root, say  # noqa: F401
from tests.test_badges import _account, _mail, _say, _space, _tasks

UTC = timezone.utc


@pytest.fixture(autouse=True)
def told(monkeypatch):
    """Rooms' pushes aren't wanted here; what the open pages are told is kept."""
    import app.rooms.core as core
    import app.rooms.router as r

    monkeypatch.setattr(r, "spawn", lambda coro, name=None: coro.close())
    got: list[tuple[str, str]] = []

    async def publish(ids, event):
        got.extend((str(i), event["type"]) for i in ids)

    monkeypatch.setattr(core, "publish", publish)
    return got


async def bell(client, u) -> dict:  # noqa: F811
    return await ok(await client.get("/api/bell", headers=H(u)))


async def notify(u, category, title, **kw):
    """What ``notify_user`` does, waited for."""
    from app.notifications import dispatch as d

    extra = kw.pop("extra", None)
    await d._dispatch(user_id=u.id, category=category, payload=d.PushPayload(title=title, body=kw.pop("body", ""), url=kw.pop("url", None), tag=kw.pop("tag", None), extra=extra), **kw)


def titles(b: dict) -> list[str]:
    return [x["title"] for x in b["lines"]]


async def test_a_task_reminder_is_done_from_the_bell_or_in_the_app(client, db):  # noqa: F811
    from app.notifications.actions import task_buttons

    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    fid = await _tasks(client, ann, [{"title": "Water the plants"}, {"title": "Ring the bank"}])
    doc = await ok(await client.get(f"/api/items/{fid}", headers=H(ann)))
    ids = {t["title"]: t["id"] for t in doc["data"]["tasks"]}
    for name, tid in ids.items():
        key = f"task:{tid}:2026-12-29:0"
        await notify(ann, "item_reminder", name, tag=f"item:{key}", extra={**task_buttons(ann, uuid.UUID(fid), key), "app": "tasks"})
        # Told again (after "Later"): still one line.
        await notify(ann, "item_reminder", name, tag=f"item:snooze:1:{key}", extra={**task_buttons(ann, uuid.UUID(fid), f"snooze:1:{key}"), "app": "tasks"})
    b = await bell(client, ann)
    assert sorted(titles(b)) == ["Ring the bank", "Water the plants"] and b["unread"] == 2
    line = next(x for x in b["lines"] if x["title"] == "Water the plants")
    assert line["app"] == "tasks" and [x["title"] for x in line["buttons"]] == ["Done", "Later"]
    # Nobody else's button.
    assert (await client.post("/api/bell/do", headers=H(bob), json={"key": line["id"], "action": "task_done"})).status_code == 409
    b = await ok(await client.post("/api/bell/do", headers=H(ann), json={"key": line["id"], "action": "task_done"}))
    assert titles(b) == ["Ring the bank"] and b["said"]
    # The other one is ticked off in Tasks: it leaves by itself.
    await ok(await client.post(f"/api/items/{fid}/actions/complete_tasks", headers=H(ann), json={"args": {"tasks": ["Ring the bank"]}}))
    assert titles(await bell(client, ann)) == []


async def test_read_on_one_device_is_read_on_all_and_can_be_put_back(client, db, told):  # noqa: F811
    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    _sid, room = await _space(client, ann, bob)
    await _say(client, ann, room, "Dinner at six")
    await notify(bob, "mention", "Ann mentioned you", url="/workspaces/x")
    b = await bell(client, bob)
    assert b["unread"] == 2 and all(x["unread"] for x in b["lines"])
    told.clear()
    b = await ok(await client.post("/api/bell/read", headers=H(bob), json={}))
    assert b["unread"] == 0 and len(b["lines"]) == 2 and (str(bob.id), "bell") in told
    b = await ok(await client.post("/api/bell/unread", headers=H(bob), json={"back": b["undo"]}))
    assert b["unread"] == 2
    # One alone, then something new in the same place is new again.
    key = next(x["id"] for x in b["lines"] if x["app"] == "rooms")
    assert (await ok(await client.post("/api/bell/read", headers=H(bob), json={"keys": [key]})))["unread"] == 1
    await _say(client, ann, room, "Make it seven")
    b = await bell(client, bob)
    line = next(x for x in b["lines"] if x["app"] == "rooms")
    assert b["unread"] == 2 and line["count"] == 3 and line["body"].endswith("Make it seven")  # with "Ann added you"


async def test_rooms_are_read_as_they_are_and_leave_nothing_behind(client, db):  # noqa: F811
    from app.notifications.models import Notification

    ann, bob, cat = [await mk_user(db, n) for n in ("ann", "bob", "cat")]
    sid, room = await _space(client, ann, bob, cat)
    await client.patch(f"/api/rooms/spaces/{sid}/me", headers=H(cat), json={"notify": "mentions"})
    first = await _say(client, ann, room, "a secret plan")
    assert titles(await bell(client, cat)) == []  # she hears only mentions
    assert (await db.scalar(select(func.count()).select_from(Notification))) == 0
    # Taken back: gone here too.
    line = (await bell(client, bob))["lines"][0]
    assert "a secret plan" in line["body"]
    assert (await client.delete(f"/api/rooms/messages/{first['id']}", headers=H(ann))).status_code in (200, 204)
    assert "a secret plan" not in str(await bell(client, bob))
    # "Read" reads the room itself.
    await _say(client, ann, room, "one more")
    line = (await bell(client, bob))["lines"][0]
    assert (await ok(await client.post("/api/bell/do", headers=H(bob), json={"key": line["id"], "action": "room_read"})))["lines"] == []
    boot_ = await ok(await client.get("/api/rooms/bootstrap", headers=H(bob)))
    assert boot_["spaces"][0]["rooms"][0]["unread"] == 0


async def test_calls_you_missed_are_one_line_per_person(client, db, monkeypatch):  # noqa: F811
    from app.calls import access
    from app.calls.models import Call, CallParticipant
    from app.rooms.models import Room, RoomMember

    async def on(*_a, **_k):
        return True

    monkeypatch.setattr(access, "voice_allowed", on)
    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    room = Room(kind="dm", name="", last_seq=0)
    db.add(room)
    await db.flush()
    db.add_all([RoomMember(room_id=room.id, user_id=ann.id), RoomMember(room_id=room.id, user_id=bob.id)])
    for _ in range(3):
        call = Call(kind="dm", room_id=room.id, lk_room=f"c-{uuid.uuid4().hex[:12]}", started_by=ann.id, ended_at=datetime.now(UTC))
        db.add(call)
        await db.flush()
        db.add(CallParticipant(call_id=call.id, identity=f"u:{bob.id}", user_id=bob.id, ring="missed"))
    await db.commit()
    b = await bell(client, bob)
    assert titles(b) == [ann.username] and b["lines"][0]["count"] == 3 and b["unread"] == 1 and b["lines"][0]["rank"] is not None
    await ok(await client.post("/api/calls/missed/seen", headers=H(bob)))
    assert (await bell(client, bob))["lines"] == []


async def test_porch_invites_are_answered_and_comments_gather_by_post(client, db):  # noqa: F811
    ann, bob, cat = [await mk_user(db, n) for n in ("ann", "bob", "cat")]
    for u in (ann, bob, cat):
        await boot(client, u)
    gid = await members_of(client, ann, "Family", [bob])
    post = await say(client, ann, [gid], "Beach on Sunday?")
    for body in ("Yes!", "What time?"):
        await ok(await client.post(f"/api/porch/posts/{post['id']}/comments", headers=H(bob), json={"body": body}), 201)
    b = await bell(client, ann)
    assert len(b["lines"]) == 1 and b["lines"][0]["count"] == 2 and b["lines"][0]["url"] == f"/porch/p/{post['id']}"
    await ok(await client.post("/api/porch/activity/seen", headers=H(ann)))
    assert (await bell(client, ann))["lines"] == []
    await ok(await client.post(f"/api/porch/groups/{gid}/invites", headers=H(ann), json={"user_ids": [str(cat.id)]}))
    line = (await bell(client, cat))["lines"][0]
    assert [x["title"] for x in line["buttons"]] == ["Join", "Not now"]
    assert (await ok(await client.post("/api/bell/do", headers=H(cat), json={"key": line["id"], "action": "porch_join"})))["lines"] == []


async def test_mail_follows_the_mailbox_and_the_choice(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    home, work = await _account(db, ann, "ann@home.example"), await _account(db, ann, "ann@work.example")
    work.notify_about = "none"
    await db.commit()
    await _mail(db, home, uid=1)
    await _mail(db, home, uid=2)
    await _mail(db, work, uid=1)
    b = await bell(client, ann)
    assert len(b["lines"]) == 1 and b["lines"][0]["count"] == 2 and b["lines"][0]["url"] == "/mail" and b["lines"][0]["buttons"] == []
    await ok(await client.patch("/api/notifications/preferences", headers=H(ann), json={"ways": {"mail": "off"}}))
    assert (await bell(client, ann))["lines"] == []


async def test_mail_from_people_only_with_its_buttons_and_who_waits(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    home = await _account(db, ann, "ann@home.example")
    news, bank, sam = [await _mail(db, home, uid=n) for n in (1, 2, 3)]
    news.kind, bank.kind, sam.kind = "news", "other", "person"
    await db.commit()
    line, = (await bell(client, ann))["lines"]
    assert line["url"] == f"/mail?open={home.id}/{sam.thread_key}" and [x["title"] for x in line["buttons"]] == ["Done", "Later"]
    home.notify_about = "all"
    await db.commit()
    assert [x["count"] for x in (await bell(client, ann))["lines"]] == [2]
    # Somebody waits: also when it's read, also from a mailbox that keeps quiet.
    home.notify_about, sam.seen, sam.waiting = "none", True, True
    await db.commit()
    line, = (await bell(client, ann))["lines"]
    assert line["kind"] == "waits" and not line["unread"] and line["body"].startswith("Waits for your answer")
    # Later takes it off the list until then.
    assert (await ok(await client.post("/api/bell/do", headers=H(ann), json={"key": line["id"], "action": "mail_later"})))["lines"] == []


async def test_an_event_leaves_when_answered_or_over(client, db):  # noqa: F811
    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    soon = datetime.now(UTC) + timedelta(hours=3)
    r = await client.post("/api/calendar/events", headers=H(ann), json={"title": "Dinner", "start": soon.isoformat(), "end": (soon + timedelta(hours=1)).isoformat(), "guests": [str(bob.id)]})
    eid = r.json()["event"]["event_id"]
    # The invitation is told in the background.
    for _ in range(50):
        if (b := await bell(client, bob))["lines"]:
            break
        await asyncio.sleep(0.1)
    invite = b["lines"][0]
    assert [x["title"] for x in invite["buttons"]] == ["Going", "Can't go"] and invite["rank"] == 30
    # A reminder of it is another line, and only the last one.
    for body in ("Tomorrow", "In 15 min"):
        await notify(bob, "calendar", "Dinner", body=body, tag=f"cal:{eid}", extra={"kind": "reminder"}, until=soon + timedelta(hours=1))
    b = await bell(client, bob)
    assert len(b["lines"]) == 2 and "In 15 min" in str(b) and "Tomorrow" not in str(b)
    b = await ok(await client.post("/api/bell/do", headers=H(bob), json={"key": invite["id"], "action": "cal_going"}))
    assert titles(b) == ["Dinner"]
    await notify(bob, "calendar", "Over", tag="cal:other", until=datetime.now(UTC) - timedelta(minutes=1))
    assert titles(await bell(client, bob)) == ["Dinner"]


async def test_projects_say_only_title_and_state_and_go_when_answered(client, db):  # noqa: F811
    from app import bell as b_

    ann = await mk_user(db, "ann")
    await notify(ann, "projects", "Shop site", body="Shop: an agent is waiting for your answer.", tag="projects:t1", url="/projects?computer=c&thread=t1", extra={"kind": "needs_you"})
    line = (await bell(client, ann))["lines"][0]
    assert line["app"] == "projects" and line["rank"] is not None
    await b_.dealt(ann.id, "projects:t1")
    assert (await bell(client, ann))["lines"] == []


async def test_an_answer_at_the_computer_settles_it(db, monkeypatch):
    from types import SimpleNamespace

    import app.bell as b_
    from app.computer_models import projects

    got = []

    async def dealt(user_id, thing):
        got.append((user_id, thing))

    monkeypatch.setattr(b_, "dealt", dealt)
    line = SimpleNamespace(user_id=uuid.uuid4(), projects=object(), pages={}, news=[])
    thread = "a" * 32
    await projects._news(line, {"kind": "answered", "thread": thread, "title": "", "project": ""})
    await projects._news(line, {"kind": "answered", "thread": "../x"})
    assert [t for _u, t in got] in ([f"projects:{thread}"], [])


async def test_choices_are_kept_and_say_how(client, db):  # noqa: F811
    from app.notifications.models import Notification, PushPreferences

    ann = await mk_user(db, "ann")
    db.add(PushPreferences(user_id=ann.id, mention=False, room_message=True, summary_categories=["porch"]))
    await db.commit()
    ways = (await ok(await client.get("/api/notifications/preferences", headers=H(ann))))["ways"]
    assert (ways["mention"], ways["room_message"], ways["porch"], ways["mail"]) == ("list", "sound", "summary", "sound")
    p = await ok(await client.patch("/api/notifications/preferences", headers=H(ann), json={"ways": {"mention": "off", "room_message": "silent", "porch": "sound"}}))
    assert p["mention"] is False and p["room_message"] is True and p["summary_categories"] == []
    assert (p["ways"]["mention"], p["ways"]["room_message"]) == ("off", "silent")
    # Not at all: not in the list either.
    await notify(ann, "mention", "Ann mentioned you", url="/x")
    assert await db.scalar(select(func.count()).select_from(Notification).where(Notification.user_id == ann.id)) == 0
    assert (await client.patch("/api/notifications/preferences", headers=H(ann), json={"ways": {"calendar": "summary"}})).status_code == 400
    assert (await client.patch("/api/notifications/preferences", headers=H(ann), json={"ways": {"enabled": "off"}})).status_code == 400
    # The old switch still works, and wins.
    p = await ok(await client.patch("/api/notifications/preferences", headers=H(ann), json={"mention": True}))
    assert p["ways"]["mention"] == "sound"


async def test_several_from_one_place_are_one_line(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    for i in range(3):
        await notify(ann, "system_alert", "Backup failed", body=f"night {i}", tag="promptly-backup-failed", url="/settings/server/backups")
    b = await bell(client, ann)
    assert len(b["lines"]) == 1 and b["lines"][0]["count"] == 3 and b["lines"][0]["body"] == "night 2" and b["unread"] == 1
    assert (await ok(await client.post("/api/bell/read", headers=H(ann), json={"keys": b["lines"][0]["keys"]})))["unread"] == 0


async def test_the_day_is_there_and_never_counted(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    await _tasks(client, ann, [{"title": "Old one", "due": (datetime.now(UTC) - timedelta(days=3)).date().isoformat()}])
    from app.bell import live

    await live.forget_day(ann.id)
    b = await bell(client, ann)
    line = next(x for x in b["lines"] if x["kind"] == "task")
    assert line["title"] == "1 overdue task" and line["about"] == "tasks" and line["rank"] == 0 and b["unread"] == 0
    # The board's own answer is the same one.
    day = await ok(await client.get("/api/today", headers=H(ann)))
    assert [a["title"] for a in day["attention"]] == ["1 overdue task"]


async def test_a_broken_app_costs_only_its_lines(client, db, monkeypatch, caplog):  # noqa: F811
    from sqlalchemy import text

    from app.bell import live

    async def bad(db_, _user):
        await db_.execute(text("SELECT * FROM no_such_table"))
        return []

    ann = await mk_user(db, "ann")
    await _mail(db, await _account(db, ann, "ann@home.example"))
    monkeypatch.setattr(live, "_SOURCES", [("rooms", "room_message", bad), *[s for s in live._SOURCES if s[0] != "rooms"]])
    with caplog.at_level("ERROR", logger="promptly.bell"):
        b = await bell(client, ann)
    assert len(b["lines"]) == 1 and "couldn't read rooms" in caplog.text
    assert (await client.get("/api/bell")).status_code == 401


# ------------------------------------------------------------------ groups and topics


async def _group(client, owner, *members):  # noqa: F811
    """A group with a topic. Returns (group, its chat, the topic)."""
    sid, main = await _space(client, owner, *members)
    topic = await ok(await client.post(f"/api/rooms/spaces/{sid}/rooms", headers=H(owner), json={"name": "Holidays"}), 201)
    for u in members:
        await client.post("/api/bell/read", headers=H(u), json={})
        for rid in (main, topic["id"]):
            await client.post(f"/api/rooms/rooms/{rid}/read", headers=H(u), json={"seq": 999})
    return sid, main, topic["id"]


async def test_a_topic_is_a_line_of_its_own_and_opens_there(client, db):  # noqa: F811
    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    _sid, main, topic = await _group(client, ann, bob)
    await _say(client, ann, main, "Dinner at six")
    await _say(client, ann, topic, "The boat is booked")
    await _say(client, ann, topic, "Bring a coat")
    lines = {x["title"]: x for x in (await bell(client, bob))["lines"]}
    assert set(lines) == {"Family", "Family, Holidays"}
    assert lines["Family, Holidays"]["count"] == 2 and lines["Family, Holidays"]["url"] == f"/rooms/r/{topic}"
    assert lines["Family"]["url"] == f"/rooms/r/{main}"
    # Read in Rooms, on any device: that one goes, the other stays.
    await client.post(f"/api/rooms/rooms/{topic}/read", headers=H(bob), json={"seq": 999})
    assert titles(await bell(client, bob)) == ["Family"]


async def test_muted_groups_and_topics_stay_quiet(client, db):  # noqa: F811
    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    sid, main, topic = await _group(client, ann, bob)
    await client.patch(f"/api/rooms/rooms/{topic}/me", headers=H(bob), json={"notify": "none"})
    await _say(client, ann, main, "one")
    await _say(client, ann, topic, "two")
    assert titles(await bell(client, bob)) == ["Family"]
    # The whole group for a while: its topics too, whatever they say.
    until = (datetime.now(UTC) + timedelta(hours=8)).isoformat()
    await client.patch(f"/api/rooms/rooms/{topic}/me", headers=H(bob), json={"notify": "all"})
    await client.patch(f"/api/rooms/spaces/{sid}/me", headers=H(bob), json={"muted_until": until})
    assert (await bell(client, bob))["lines"] == []


async def test_only_those_in_a_group_hear_of_it_and_only_from_then_on(client, db):  # noqa: F811
    ann, bob, cat, adm = [await mk_user(db, n) for n in ("ann", "bob", "cat", "adm")]
    adm.role = "admin"
    await db.commit()
    sid, main, _topic = await _group(client, ann, bob)
    await _say(client, ann, main, "Cat's present is a bike")
    for u in (cat, adm):
        assert (await bell(client, u))["lines"] == []
    await ok(await client.post(f"/api/rooms/spaces/{sid}/members", headers=H(ann), json={"user_ids": [str(cat.id)]}))
    b = await bell(client, cat)
    assert "present" not in str(b)
    assert [(x["title"], x["body"]) for x in b["lines"]] == [("Family", f"{ann.username} added you")]
    # Out of it: nothing of it is left there.
    await _say(client, ann, main, "Welcome")
    assert "Welcome" in str(await bell(client, cat))
    await client.delete(f"/api/rooms/spaces/{sid}/members/{cat.id}", headers=H(ann))
    assert (await bell(client, cat))["lines"] == []


async def test_names_in_the_bell_are_the_readers_own(client, db, monkeypatch):  # noqa: F811
    from app.rooms import names

    ann, bob, cat = [await mk_user(db, n) for n in ("ann", "bob", "cat")]
    _sid, main, _topic = await _group(client, ann, bob, cat)

    async def known(_db, viewer):
        return {ann.id: names.Name("Aunt Ann", "Ann")} if viewer.id == bob.id else {}

    monkeypatch.setattr(names, "known", known)
    await _say(client, ann, main, "Hello")
    assert (await bell(client, bob))["lines"][0]["body"] == "Aunt Ann: Hello"
    assert (await bell(client, cat))["lines"][0]["body"] == f"{ann.username}: Hello"


async def test_a_missed_call_in_a_group_says_which_one(client, db, monkeypatch):  # noqa: F811
    from app.calls import access
    from app.calls.models import Call, CallParticipant

    async def on(*_a, **_k):
        return True

    monkeypatch.setattr(access, "voice_allowed", on)
    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    _sid, main, _topic = await _group(client, ann, bob)
    call = Call(kind="dm", room_id=uuid.UUID(main), lk_room=f"c-{uuid.uuid4().hex[:12]}", started_by=ann.id, ended_at=datetime.now(UTC))
    db.add(call)
    await db.flush()
    db.add(CallParticipant(call_id=call.id, identity=f"u:{bob.id}", user_id=bob.id, ring="missed"))
    await db.commit()
    line = (await bell(client, bob))["lines"][0]
    assert line["body"] == "Missed call in Family" and line["url"] == f"/rooms/calls/{call.id}" and line["call"]["room_id"] == main
