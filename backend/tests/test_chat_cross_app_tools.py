"""Main chat across the apps: my_day, find_person, search_apps and
post_to_room — what they return, and that they never show one person
another's data (events, tasks, bills, contacts, rooms)."""
from __future__ import annotations

import uuid
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import text

from tests.test_calendar import H, client, mk_user, pushes  # noqa: F401

UTC = timezone.utc
LON = ZoneInfo("Europe/London")


@pytest.fixture(autouse=True)
def _quiet_rooms(monkeypatch):
    """Posting spawns push fan-out (and @promptly); not wanted here."""
    import app.rooms.router as r

    monkeypatch.setattr(r, "spawn", lambda coro, name=None: coro.close())


def _today() -> date:
    return datetime.now(LON).date()


def _ctx(db, u, turn: dict | None = None):
    from app.chat.tools.base import ToolContext

    return ToolContext(db=db, user=u, conversation_id=uuid.uuid4(), user_message_id=uuid.uuid4(), turn={} if turn is None else turn)


def _at(day: date, hh: int) -> str:
    return datetime.combine(day, time(hh, 0), tzinfo=LON).astimezone(UTC).isoformat().replace("+00:00", "Z")


async def _event(client, u, title: str, day: date, hh: int = 12) -> dict:  # noqa: F811
    r = await client.post("/api/calendar/events", headers=H(u), json={"title": title, "start": _at(day, hh), "end": _at(day, hh + 1)})
    assert r.status_code == 201, r.text
    return r.json()["event"]


async def _file(db, u, kind: str, data: dict):
    from app.items import service as items

    row, _ = await items.create_item(db, u, kind, installed_check=False, data=data)
    await db.commit()
    return row


@pytest.fixture
async def trio(db):
    return [await mk_user(db, n) for n in ("ann", "bob", "cat")]


# ------------------------------------------------------------------ my_day


async def test_my_day_across_apps_and_private(client, db, trio, pushes):  # noqa: F811
    from app.chat.tools.base import ToolError
    from app.chat.tools.crossapp import MyDayTool

    ann, bob, cat = trio
    today = _today()
    tomorrow = today + timedelta(days=1)
    await _event(client, ann, "Standup", today, 9)
    await _event(client, ann, "Dentist", tomorrow, 15)
    await _event(client, bob, "Bob's secret meeting", today, 10)
    await _file(db, ann, "tasks", {"tasks": [
        {"id": "t1", "title": "Pay rent", "due": today.isoformat()},
        {"id": "t2", "title": "Old chore", "due": (today - timedelta(days=4)).isoformat()},
        {"id": "t3", "title": "Way later", "due": (today + timedelta(days=40)).isoformat()},
    ]})
    await _file(db, bob, "tasks", {"tasks": [{"id": "b1", "title": "Bob's private task", "due": today.isoformat()}]})
    budget = await _file(db, ann, "budget", {"settings": {"currency": "AUD"}, "subscriptions": [
        {"user_status": "confirmed", "id": "s1", "name": "Netflix", "kind": "subscription", "cadence": "monthly", "amount_cents": 1999, "next_due": tomorrow.isoformat()},
        {"user_status": "confirmed", "id": "s2", "name": "Old gym", "cadence": "monthly", "amount_cents": 5000, "next_due": tomorrow.isoformat(), "user_status": "cancelled"},
    ]})
    await _file(db, ann, "workout", {"planned": [{"id": "w1", "date": tomorrow.isoformat(), "time": "07:00", "name": "Push day"}]})
    await _file(db, ann, "trip", {"trips": [{"id": "jp", "title": "Japan", "start": (today + timedelta(days=20)).isoformat(),
                                             "end": (today + timedelta(days=30)).isoformat()}]})

    out = (await MyDayTool().run(_ctx(db, ann), {"start": today.isoformat(), "end": tomorrow.isoformat()})).content
    for want in ("Standup", "Dentist", "Pay rent", "OVERDUE", "Old chore", "Netflix", "Push day", "Japan", f"Budget {budget.id}"):
        assert want in out, (want, out)
    assert "Old gym" not in out and "Way later" not in out
    assert "Bob's secret meeting" not in out and "Bob's private task" not in out
    # The days are in order, with the dentist on tomorrow.
    assert out.index("Standup") < out.index("Dentist")

    bob_out = (await MyDayTool().run(_ctx(db, bob), {})).content
    assert "Bob's secret meeting" in bob_out and "Bob's private task" in bob_out
    assert "Standup" not in bob_out and "Netflix" not in bob_out and "Japan" not in bob_out
    cat_out = (await MyDayTool().run(_ctx(db, cat), {})).content
    assert "nothing planned" in cat_out and "Standup" not in cat_out and "none yet" in cat_out

    with pytest.raises(ToolError):
        await MyDayTool().run(_ctx(db, ann), {"start": today.isoformat(), "end": (today + timedelta(days=60)).isoformat()})
    with pytest.raises(ToolError):
        await MyDayTool().run(_ctx(db, ann), {"start": "not-a-date"})


async def test_a_day_on_the_talk_screen(client, db, trio, pushes):  # noqa: F811
    from app.chat.tools.calendar import CalendarEventsTool
    from app.chat.tools.crossapp import MyDayTool

    ann, _bob, _cat = trio
    today = _today()
    await _event(client, ann, "Standup", today, 9)
    await _file(db, ann, "tasks", {"tasks": [
        {"id": "t1", "title": "Pay rent", "due": today.isoformat()},
        {"id": "t2", "title": "Ring the plumber", "due": today.isoformat(), "time": "08:30"},
    ]})
    ask = {"start": today.isoformat(), "end": today.isoformat()}

    async def rows(tool, talk, args=ask):
        ctx = _ctx(db, ann)
        ctx.turn = {"talk": talk} if talk else {}
        return (await tool.run(ctx, args)).meta.get("rows")

    phone = {"device": "android", "caps": []}
    assert await rows(MyDayTool(), phone) == [
        {"at": "08:30", "title": "Ring the plumber"}, {"at": "09:00", "title": "Standup"}, {"at": "", "title": "Pay rent"},
    ]
    assert await rows(CalendarEventsTool(), phone) == [{"at": "09:00", "title": "Standup", "day": ""}]
    two = await rows(MyDayTool(), phone, {**ask, "end": (today + timedelta(days=1)).isoformat()})
    assert {r["day"] for r in two} == {f"{today:%a}"}
    # Nothing to look at on a locked phone, or in an ordinary chat.
    for talk in ({**phone, "locked": True}, None):
        assert await rows(MyDayTool(), talk) is None and await rows(CalendarEventsTool(), talk) is None


# ------------------------------------------------------------------ find_person


async def test_find_person_reads_only_your_book(db, trio):
    from app.chat.tools.crossapp import FindPersonTool

    ann, bob, cat = trio
    cfile = await _file(db, ann, "contacts", {"contacts": [
        {"id": "w", "first": "Bea", "last": "Smith", "birthday": "--05-04",
         "emails": [{"label": "home", "value": bob.email}], "phones": [{"label": "mobile", "value": "+44 7700 900123"}]},
        {"id": "g", "first": "Grandma", "last": "Joan", "phones": [{"label": "home", "value": "01234 567890"}]},
    ]})
    pid = (await db.execute(
        text("INSERT INTO photo_people (user_id, kind, name, contact_file_id, contact_id) VALUES (:u, 'person', 'Bea', :f, 'w') RETURNING id"),
        {"u": ann.id, "f": cfile.id},
    )).scalar_one()
    await db.execute(text("INSERT INTO photo_relationships (viewer_user_id, person_id, label, kind) VALUES (:u, :p, 'Wife', 'spouse')"), {"u": ann.id, "p": pid})
    await _file(db, cat, "contacts", {"contacts": [{"id": "x", "first": "Bea", "last": "Cat'sFriend", "phones": [{"value": "999 999"}]}]})
    await db.commit()

    out = (await FindPersonTool().run(_ctx(db, ann), {"name": "my wife"})).content
    assert "Bea Smith" in out and "Wife" in out and f"@{bob.username}" in out and "+44 7700 900123" in out
    assert "Cat'sFriend" not in out and "999 999" not in out
    gran = (await FindPersonTool().run(_ctx(db, ann), {"name": "grandma"})).content
    assert "Grandma Joan" in gran and "not on this Promptly" in gran

    # Bob finds no one of Ann's book; looking up Ann's account shows only her username.
    bob_out = (await FindPersonTool().run(_ctx(db, bob), {"name": "grandma"})).content
    assert "No one" in bob_out and "01234" not in bob_out
    acct = (await FindPersonTool().run(_ctx(db, bob), {"name": ann.username})).content
    assert f"@{ann.username}" in acct and ann.email not in acct and "Bea" not in acct


# ------------------------------------------------------------------ search_apps


async def test_search_apps_is_per_person(client, db, trio, pushes):  # noqa: F811
    from app.chat.tools.base import ToolError
    from app.chat.tools.crossapp import SearchAppsTool

    ann, bob, cat = trio
    await _event(client, ann, "Lasagne night", _today() + timedelta(days=2), 18)
    await _file(db, ann, "tasks", {"tasks": [{"id": "t", "title": "Buy lasagne sheets"}]})
    await _file(db, ann, "mealplan", {"recipes": [{"id": "r1", "title": "Mum's lasagne"}]})
    await _file(db, ann, "trip", {"trips": [{"id": "it", "title": "Italy", "destinations": []}]})
    await _file(db, bob, "tasks", {"tasks": [{"id": "b", "title": "Bob lasagne secret"}]})

    out = (await SearchAppsTool().run(_ctx(db, ann), {"query": "lasagne"})).content
    assert "event: Lasagne night" in out and "task: Buy lasagne sheets" in out and "recipe: Mum's lasagne" in out
    assert "Bob lasagne secret" not in out
    assert "trip: Italy" in (await SearchAppsTool().run(_ctx(db, ann), {"query": "ital"})).content
    cat_out = (await SearchAppsTool().run(_ctx(db, cat), {"query": "lasagne"})).content
    assert cat_out.startswith("Nothing")
    with pytest.raises(ToolError):
        await SearchAppsTool().run(_ctx(db, ann), {"query": "x"})


# ------------------------------------------------------------------ rooms


async def _space(client, owner, *members, name="Family"):  # noqa: F811
    r = await client.post("/api/rooms/spaces", headers=H(owner), json={"name": name, "emoji": "🏡"})
    assert r.status_code == 201, r.text
    sid, rid = r.json()["id"], r.json()["room_id"]
    if members:
        r = await client.post(f"/api/rooms/spaces/{sid}/members", headers=H(owner), json={"user_ids": [str(m.id) for m in members]})
        assert r.status_code == 200, r.text
    return sid, rid


async def test_no_chat_tool_reads_a_room(client, db, trio):  # noqa: F811
    """Rooms are never read by the AI (owner rule): there is no tool that
    loads a room's messages, and what the chat is told about Rooms is names
    and unread counts only."""
    from app.chat.tools.crossapp import MyDayTool, has_rooms
    from app.chat.tools.registry import REGISTRY, get_tool

    ann, bob, cat = trio
    _sid, rid = await _space(client, ann, bob)
    r = await client.post(f"/api/rooms/rooms/{rid}/messages", headers=H(bob), json={"body": "the surprise party is Saturday"})
    assert r.status_code == 201, r.text
    assert await has_rooms(db, ann.id) and not await has_rooms(db, cat.id)
    assert get_tool("read_room") is None and get_tool("rooms_unread") is None
    assert [t.name for t in REGISTRY if t.category == "rooms"] == ["post_to_room"]
    day = (await MyDayTool().run(_ctx(db, ann), {})).content
    assert "Unread in Rooms: 1" in day and "surprise" not in day


def test_routing_prompt_and_untrusted_marking():
    from app.chat.router import reads_outside_content
    from app.chat.tools.prompt import build_tools_system_prompt
    from app.chat.tools.registry import tools_in

    names = {t.name for t in tools_in({"apps", "rooms"})}
    assert names == {
        "my_day", "find_person", "search_apps", "post_to_room", "tell_person",
        "maps_search", "maps_directions", "maps_chargers", "timeline_day", "timeline_visits",
        # Forms (WP-F1.7).
        "draft_form", "read_form_responses",
        # Everything about a trip, event or person (app/together).
        "everything_about",
    }
    p = build_tools_system_prompt({"apps", "calendar", "items", "rooms"})
    assert "`my_day`" in p and "in one step" in p and "post_to_room" in p and "tell_person" in p and "read_room" not in p
    # Only apps whose tools are offered are named.
    lean = build_tools_system_prompt({"apps", "calendar"})
    assert "use_item" not in lean and "search_photos" not in lean and "read_room" not in lean
    assert not reads_outside_content("my_day") and not reads_outside_content("post_to_room")
