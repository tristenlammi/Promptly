"""Everything about a trip, event or person (app/together), with two people
for every source: what's gathered is always the viewer's own view."""
from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone

import pytest

from tests.test_cross_app import mk_file, mk_item, mk_user, space
from tests.test_entity_links import conns, mk_event, share_file
from tests.test_mail import mk_account
from tests.test_mail_ask import _msg
from tests.test_photo_engine_ph4 import _scene
from tests.test_takeout_run_wp102 import _auth, client, root  # noqa: F401

NOW = datetime.now(timezone.utc)
TODAY = NOW.date()
START, END = TODAY + timedelta(days=30), TODAY + timedelta(days=37)


@pytest.fixture(autouse=True)
def _quiet(monkeypatch):
    import app.rooms.router as rr

    monkeypatch.setattr(rr, "spawn", lambda coro, name=None: coro.close())

    async def fake(**kw):
        return None

    import app.notifications.dispatch as d

    monkeypatch.setattr(d, "notify_user", fake)


def long_day(d: date) -> str:
    return f"{d.day} {d:%B} {d.year}"


def bali(**kw) -> dict:
    return {
        "id": "bali", "title": "Bali trip", "start": START.isoformat(), "end": END.isoformat(), "home_currency": "AUD",
        "destinations": [{"id": "d1", "name": "Ubud", "country": "Indonesia", "lat": -8.5069, "lng": 115.2625}],
        "bookings": [{"id": "b1", "type": "stay", "title": "Green Villa", "provider": "Green Villa", "confirmation": "QX7K2P", "start": f"{START}T15:00", "end": f"{END}T10:00", "cost_minor": 84000}],
        "packing": [{"id": "p1", "name": "Passport", "essential": True}, {"id": "p2", "name": "Hat", "checked": True}],
        **kw,
    }


async def mk_trip(db, user, **kw):
    fid = await mk_item(db, user, "trip", {"trips": [bali(**kw)]})
    return fid, f"{fid}:bali"


async def page(client, u, kind, id_, part="all", code=200, **params):
    r = await client.get(f"/api/together/{kind}/{id_}", headers=_auth(u), params={"part": part, **params})
    assert r.status_code == code, r.text
    return r.json()


def group(p, key) -> list[dict]:
    return next((g["items"] for g in p["groups"] if g["key"] == key), [])


def titles(p, key) -> set[str]:
    return {i["title"] for i in group(p, key)}


def shown(p) -> set[str]:
    return {i["title"] for g in p["groups"] for i in g["items"]} | {i["title"] for i in p["might"]}


async def post(client, u, path, about, thing, code):
    r = await client.post(f"/api/together/{path}", headers=_auth(u), json={"about": dict(zip(("kind", "id"), about)), "thing": dict(zip(("kind", "id"), thing))})
    assert r.status_code == code, r.text
    return r.json() if r.content else None


async def mk_note(db, u, title, body="", *members):
    from app.notes.models import Note, NoteMember

    n = Note(owner_id=u.id, title=title, body_text=body, search_text=body, kind="text")
    db.add(n)
    await db.flush()
    for m in members:
        db.add(NoteMember(note_id=n.id, user_id=m.id))
    await db.commit()
    return n.id


async def mk_place(db, u, name, lat, lon, kind="favourite"):
    from app.maps.models import MapPlace

    p = MapPlace(user_id=u.id, kind=kind, name=name, lat=lat, lon=lon)
    db.add(p)
    await db.commit()
    return p.id


@pytest.fixture
async def two(db):
    """Ann's trip, shared with Ben."""
    ann, ben = await mk_user(db, "ann"), await mk_user(db, "ben")
    fid, tid = await mk_trip(db, ann, travellers=[{"id": "t1", "name": "Ann", "user_id": str(ann.id)}, {"id": "t2", "name": "Ben", "user_id": str(ben.id)}])
    await share_file(db, ann, fid, ben)
    return ann, ben, fid, tid


# ----------------------------------------------- a trip: every source, twice


async def test_each_sees_their_own_mail(client, db, two):
    ann, ben, _fid, tid = two
    a, b = await mk_account(db, ann, email="ann@home.test"), await mk_account(db, ben, email="ben@home.test")
    await _msg(db, a, uid=1, subject="Your villa", body="Reference QX7K2P", sender="Green Villa", addr="stay@villa.test", sent_at=NOW)
    await _msg(db, b, uid=1, subject="Booking confirmation: Ubud transfer", sender="Rides", addr="r@rides.test", sent_at=NOW,
               body=f"Pick-up in Ubud on {long_day(START)}")
    await db.commit()
    pa, pb = await page(client, ann, "trip", tid), await page(client, ben, "trip", tid)
    assert titles(pa, "mail") == {"Your villa"} and titles(pb, "mail") == {"Booking confirmation: Ubud transfer"}
    assert group(pa, "mail")[0]["why"] == "Has booking number QX7K2P"
    assert "Your villa" not in shown(pb) and "Booking confirmation: Ubud transfer" not in shown(pa)


async def test_an_added_email_stays_the_adders_own(client, db, two):
    ann, ben, _fid, tid = two
    a = await mk_account(db, ann, email="ann@home.test")
    m = await _msg(db, a, uid=1, subject="Bali", body="Try the rice terraces", sender="Lou", addr="lou@x.test", sent_at=NOW)
    await db.commit()
    mail = ("mail", f"{a.id}:{m.thread_key}")
    p = await page(client, ann, "trip", tid)
    assert [i["title"] for i in p["might"]] == ["Bali"] and p["might"][0]["seen_by"] == []
    # Before adding it says who else has the page.
    assert p["shared_with"] == [ben.username]
    got = await post(client, ann, "add", ("trip", tid), mail, 201)
    assert got["seen_by"] == []
    p = await page(client, ann, "trip", tid)
    assert titles(p, "mail") == {"Bali"} and p["might"] == [] and group(p, "mail")[0]["link_id"]
    assert "Bali" not in shown(await page(client, ben, "trip", tid))
    # An ordinary link: it shows wherever links show, and only to Ann.
    assert [x["title"] for x in (await conns(client, ann, "trip", tid))["linked"]] == ["Bali"]
    assert (await conns(client, ben, "trip", tid))["linked"] == []
    # Ben can't add (or refuse, or even ask after) Ann's email.
    await post(client, ben, "add", ("trip", tid), mail, 404)
    await post(client, ben, "no", ("trip", tid), mail, 404)


async def test_mail_in_the_bin_or_a_newsletter_isnt_gathered(client, db, two):
    from app.mail.models import MailFolder

    ann, _ben, _fid, tid = two
    a = await mk_account(db, ann, email="ann@home.test")
    ad = await _msg(db, a, uid=1, subject="Ubud from $499", body=f"Bali! Fly {long_day(START)}", sender="Deals", addr="d@deals.test", sent_at=NOW)
    ad.unsubscribe = "https://deals.test/u"
    bin_ = MailFolder(account_id=a.id, path="Trash", name="Trash", role="trash")
    db.add(bin_)
    await db.flush()
    gone = await _msg(db, a, uid=2, subject="Old villa email", body="QX7K2P", sender="V", addr="v@villa.test", sent_at=NOW)
    gone.folder_id = bin_.id
    await db.commit()
    p = await page(client, ann, "trip", tid)
    assert group(p, "mail") == [] and p["might"] == [] and p["failed"] == []


async def test_events_each_can_see(client, db, two):
    ann, ben, _fid, tid = two
    at = {"start": f"{START + timedelta(days=1)}T02:00:00Z", "end": f"{START + timedelta(days=1)}T04:00:00Z"}
    await mk_event(client, ann, title="Cooking class", location="Ubud market", **at)
    await mk_event(client, ann, title="Surprise for Ben in Ubud", **at)
    await mk_event(client, ben, title="Plumber at home", **at)
    pa, pb = await page(client, ann, "trip", tid, "first"), await page(client, ben, "trip", tid, "first")
    assert titles(pa, "calendar") == {"Cooking class", "Surprise for Ben in Ubud"}
    assert shown(pb) == set()


async def test_tasks_money_and_places_are_each_persons_own(client, db, two):
    ann, ben, _fid, tid = two
    made = NOW.isoformat()
    for u, what in ((ann, "sunscreen"), (ben, "adapter")):
        await mk_item(db, u, "tasks", {"tasks": [
            {"id": "t1", "title": f"Bali: buy {what}", "due": (START - timedelta(days=2)).isoformat(), "created_at": made},
            {"id": "t2", "title": "Bali done", "done": True, "created_at": made},
            {"id": "t3", "title": "Water the plants", "created_at": made},
        ]})
        await mk_item(db, u, "budget", {"transactions": [
            {"id": "x1", "date": TODAY.isoformat(), "amount_cents": -84000, "payee": "Green Villa"},
            {"id": "x2", "date": TODAY.isoformat(), "amount_cents": -1200, "payee": f"{what} shop", "trip_ref": tid},
            {"id": "x3", "date": TODAY.isoformat(), "amount_cents": -900, "payee": "Lunch"},
        ]})
        await mk_place(db, u, f"{what} cafe", -8.51, 115.26)
        await mk_place(db, u, "Somewhere else", 51.5, -0.1)
        await mk_place(db, u, "Home", -8.51, 115.26, kind="home")
    for u, what, other in ((ann, "sunscreen", "adapter"), (ben, "adapter", "sunscreen")):
        p = await page(client, u, "trip", tid, "first")
        assert titles(p, "todo") == {f"Bali: buy {what}"}
        assert titles(p, "money") == {"Green Villa", f"{what} shop"}
        assert next(g["note"] for g in p["groups"] if g["key"] == "money") == "$852 so far"
        assert titles(p, "places") == {f"{what} cafe"}
        assert not any(other in t for t in shown(p))


async def test_files_and_notes_each_can_open(client, db, two):
    ann, ben, _fid, tid = two
    mine = await mk_file(db, ann, "Bali insurance.pdf")
    await mk_file(db, ann, "Tax return.pdf")
    both = await mk_file(db, ann, "Ubud map.pdf")
    await share_file(db, ann, both, ben)
    await mk_note(db, ann, "Bali presents for Ben")
    await mk_note(db, ann, "Bali food", "Warungs", ben)
    pa, pb = await page(client, ann, "trip", tid, "rest"), await page(client, ben, "trip", tid, "rest")
    assert titles(pa, "files") == {"Bali insurance.pdf", "Ubud map.pdf"} and titles(pb, "files") == {"Ubud map.pdf"}
    assert titles(pa, "notes") == {"Bali presents for Ben", "Bali food"} and titles(pb, "notes") == {"Bali food"}
    # Linking a file to the shared trip doesn't open it for Ben, and says so.
    assert (await post(client, ann, "add", ("trip", tid), ("file", str(mine)), 201))["seen_by"] == []
    assert (await post(client, ann, "add", ("trip", tid), ("file", str(both)), 201))["seen_by"] == [ben.username]
    assert "Bali insurance.pdf" not in shown(await page(client, ben, "trip", tid))


async def test_attached_documents_only_for_who_can_open_them(client, db):
    ann, ben = await mk_user(db, "ann"), await mk_user(db, "ben")
    scan = await mk_file(db, ann, "scan0042.pdf")
    fid, tid = await mk_trip(db, ann, documents=[{"id": "d1", "type": "passport", "title": "Passport", "attachments": [{"file_id": str(scan), "name": "scan0042.pdf"}]}])
    await share_file(db, ann, fid, ben)
    assert group(await page(client, ann, "trip", tid, "rest"), "files")[0]["why"] == "With Passport"
    assert shown(await page(client, ben, "trip", tid, "rest")) == set()


async def test_photos_are_your_own_from_the_trips_days(client, db, root):  # noqa: F811
    ann, ben, cat = await mk_user(db, "ann"), await mk_user(db, "ben"), await mk_user(db, "cat")
    s, e = TODAY - timedelta(days=9), TODAY - timedelta(days=2)
    fid, tid = await mk_trip(db, ann, start=s.isoformat(), end=e.isoformat(), bookings=[], travellers=[{"id": "t2", "name": "Ben", "user_id": str(ben.id)}])
    for u in (ben, cat):
        await share_file(db, ann, fid, u)
    noon = datetime(s.year, s.month, s.day, 12, tzinfo=timezone.utc) + timedelta(days=2)
    for u in (ann, ben, cat):
        await _scene(db, u, who=[], lat=-8.5, lon=115.26, when=noon) if u is not cat else None
        await _scene(db, u, who=[], lat=51.5, lon=-0.12, when=noon)  # the same days, far away
    for u, n in ((ann, 1), (ben, 1), (cat, 0)):
        p = await page(client, u, "trip", tid, "rest")
        assert next((g["count"] for g in p["groups"] if g["key"] == "photos"), 0) == n, u.username


# ------------------------------------------------------------ "Not this"


async def test_not_this_is_remembered_for_that_person_alone(client, db, two):
    ann, ben, _fid, tid = two
    n = await mk_note(db, ann, "Bali food", "", ben)
    thing = ("note", str(n))
    await post(client, ann, "no", ("trip", tid), thing, 204)
    assert "Bali food" not in shown(await page(client, ann, "trip", tid))
    assert "Bali food" in shown(await page(client, ben, "trip", tid))
    await post(client, ann, "no/undo", ("trip", tid), thing, 204)
    assert "Bali food" in shown(await page(client, ann, "trip", tid))
    # Said no, then added after all: it's there.
    await post(client, ann, "no", ("trip", tid), thing, 204)
    await post(client, ann, "add", ("trip", tid), thing, 201)
    assert "Bali food" in shown(await page(client, ann, "trip", tid))
    # And no again takes the link off as well.
    await post(client, ann, "no", ("trip", tid), thing, 204)
    assert (await conns(client, ann, "trip", tid))["linked"] == []


async def test_not_this_leaves_what_someone_else_added(client, db, two):
    ann, ben, _fid, tid = two
    n = await mk_note(db, ann, "Shoe sizes", "", ben)
    thing = ("note", str(n))
    await post(client, ann, "add", ("trip", tid), thing, 201)
    assert "Shoe sizes" in shown(await page(client, ben, "trip", tid))
    await post(client, ben, "no", ("trip", tid), thing, 204)
    assert "Shoe sizes" not in shown(await page(client, ben, "trip", tid))
    assert "Shoe sizes" in shown(await page(client, ann, "trip", tid))
    # Undo on something linked adds it again: the same link, for both.
    await post(client, ben, "add", ("trip", tid), thing, 201)
    assert "Shoe sizes" in shown(await page(client, ben, "trip", tid))
    assert len((await conns(client, ann, "trip", tid))["linked"]) == 1


async def test_strangers_get_nothing(client, db, two):
    ann, _ben, _fid, tid = two
    eve = await mk_user(db, "eve")
    await page(client, eve, "trip", tid, code=404)
    e = await mk_event(client, ann, title="Secret dinner")
    await page(client, eve, "event", e, code=404)
    n = await mk_note(db, eve, "x")
    await post(client, eve, "add", ("trip", tid), ("note", str(n)), 404)
    await page(client, ann, "trip", f"{uuid.uuid4()}:bali", code=404)
    await page(client, ann, "journal", tid, code=404)


async def test_one_source_failing_leaves_the_others(client, db, two, monkeypatch):
    from app.together import sources

    ann, _ben, _fid, tid = two
    await mk_note(db, ann, "Bali food")

    async def broken(*_a):
        raise RuntimeError("no")

    monkeypatch.setitem(sources.REST, "mail", ("Emails", broken))
    p = await page(client, ann, "trip", tid)
    assert p["failed"] == ["Emails"] and titles(p, "notes") == {"Bali food"}


# --------------------------------------------------------- what's next


async def test_whats_next_puts_everything_in_one_line(client, db, two):
    ann, _ben, _fid, tid = two
    await mk_item(db, ann, "tasks", {"tasks": [{"id": "t1", "title": "Bali: buy sunscreen", "due": (START - timedelta(days=2)).isoformat(), "created_at": NOW.isoformat()}]})
    # The same stay in the calendar isn't a second thing.
    await mk_event(client, ann, title="Green Villa", location="Ubud", start=START.isoformat(), end=END.isoformat(), all_day=True)
    p = await page(client, ann, "trip", tid, "first")
    assert [n["title"] for n in p["next"]] == ["Bali: buy sunscreen", "Check in: Green Villa", "Check out: Green Villa"]
    assert p["next"][0]["days"] == 28
    assert {r["text"] for r in p["ready"]} == {"1 booking", "1 to pack"}


# --------------------------------------------------------------- an event


async def test_an_event_for_two_people(client, db):
    ann, ben = await mk_user(db, "ann"), await mk_user(db, "ben")
    _fid, _tid = await mk_trip(db, ann)
    day = START + timedelta(days=1)
    e = await mk_event(client, ann, title="Cooking class with Wayan", location="Ubud Kitchen, Jalan Raya", start=f"{day}T02:00:00Z", end=f"{day}T04:00:00Z",
                       guests=[str(ben.id)])
    a, b = await mk_account(db, ann, email="ann@home.test"), await mk_account(db, ben, email="ben@home.test")
    await _msg(db, a, uid=1, subject="Class booking confirmed", body=f"At Ubud Kitchen on {long_day(day)}", sender="Wayan", addr="w@k.test", sent_at=NOW)
    await _msg(db, b, uid=1, subject="Something else", body="Hello", sender="Lou", addr="l@k.test", sent_at=NOW)
    await db.commit()
    await mk_note(db, ben, "Cooking class with Wayan: recipes")
    await mk_item(db, ann, "tasks", {"tasks": [{"id": "t1", "title": "Pay for cooking class with Wayan", "created_at": NOW.isoformat()}]})
    pa = await page(client, ann, "event", e)
    assert titles(pa, "mail") == {"Class booking confirmed"} and titles(pa, "trips") == {"Bali trip"} and titles(pa, "todo") == {"Pay for cooking class with Wayan"}
    assert titles(pa, "notes") == set() and pa["shared_with"] == [ben.username]
    pb = await page(client, ben, "event", e)
    assert shown(pb) == {"Cooking class with Wayan: recipes"}


async def test_a_free_busy_event_is_nobody_elses(client, db):
    from app.calendars.models import CalCalendar, CalMember
    from sqlalchemy import select

    ann, ben = await mk_user(db, "ann"), await mk_user(db, "ben")
    e = await mk_event(client, ann, title="Therapy")
    cal = (await db.execute(select(CalCalendar).where(CalCalendar.owner_id == ann.id))).scalars().first()
    db.add(CalMember(calendar_id=cal.id, user_id=ben.id, role="busy"))
    await db.commit()
    await page(client, ben, "event", e, code=404)


# --------------------------------------------------------------- a person


async def test_a_person_for_two_people(client, db):
    ann, ben, sam = await mk_user(db, "ann"), await mk_user(db, "ben"), await mk_user(db, "samlee")
    sam.email = "sam@lee.test"
    await db.commit()
    cards = await mk_item(db, ann, "contacts", {"contacts": [{"id": "c1", "first": "Sam", "last": "Lee", "emails": [{"label": "home", "value": "sam@lee.test"}],
                                                             "birthday": f"1990-{(TODAY + timedelta(days=5)):%m-%d}"}]})
    a, b = await mk_account(db, ann, email="ann@home.test"), await mk_account(db, ben, email="ben@home.test")
    await _msg(db, a, uid=1, subject="Ladder", body="Can I borrow it?", sender="Sam", addr="Sam@Lee.test", sent_at=NOW)
    await _msg(db, a, uid=2, subject="Another Sam", body="Hi", sender="Sam", addr="sam@other.test", sent_at=NOW)
    await _msg(db, b, uid=1, subject="Poker night", body="Don't tell Ann", sender="Sam", addr="sam@lee.test", sent_at=NOW)
    await db.commit()
    await mk_note(db, sam, "Sam's own diary")
    await mk_note(db, sam, "Shared shopping", "", ann)
    await mk_item(db, ann, "trip", {"trips": [bali(travellers=[{"id": "t1", "name": "Sam", "contact_id": "c1"}])]})
    # Whichever way the page is opened, it's the same person.
    for kind, id_ in (("contact", f"{cards}:c1"), ("user", str(sam.id))):
        p = await page(client, ann, kind, id_)
        assert p["about"]["kind"] == "contact" and p["about"]["title"] == "Sam Lee"
        assert titles(p, "mail") == {"Ladder"} and titles(p, "notes") == {"Shared shopping"} and titles(p, "trips") == {"Bali trip"}
        assert p["next"][0]["title"] == "Sam Lee's birthday"
    pb = await page(client, ben, "user", str(sam.id))
    assert titles(pb, "mail") == {"Poker night"} and shown(pb) == {"Poker night"}
    await page(client, ben, "contact", f"{cards}:c1", code=404)


# ------------------------------------------------------ Ctrl+K and links


async def test_find_trips_and_people(client, db, two):
    ann, ben, _fid, _tid = two
    eve = await mk_user(db, "eve")

    async def find(u, q):
        r = await client.get("/api/together/find", headers=_auth(u), params={"q": q})
        assert r.status_code == 200
        return [(x["kind"], x["title"]) for x in r.json()["results"]]

    assert await find(ann, "bali") == [("trip", "Bali trip")] == await find(ben, "ubu")
    assert await find(eve, "bali") == []
    assert ("user", ben.username) in await find(ann, ben.username[:4])


async def test_links_to_mail_and_places_resolve_for_their_owner_only(client, db, two):
    from app.links import refs

    ann, ben, _fid, tid = two
    a = await mk_account(db, ann, email="ann@home.test")
    m = await _msg(db, a, uid=1, subject="Re: Hello", body="x", sender="Lou", addr="lou@x.test", sent_at=NOW)
    await db.commit()
    pid = await mk_place(db, ann, "Warung", -8.5, 115.2)
    for kind, id_, title in (("mail", f"{a.id}:{m.thread_key}", "Hello"), ("place", str(pid), "Warung")):
        assert (await refs.resolve(db, ann, kind, id_))["title"] == title
        assert await refs.resolve(db, ben, kind, id_) is None
    assert (await refs.resolve(db, ann, "trip", tid))["href"].endswith("?trip=bali")


# ---------------------------------------------------------- the assistant


async def _ask(db, u, **args):
    from app.chat.tools.base import ToolContext
    from app.chat.tools.registry import get_tool

    ctx = ToolContext(db=db, user=u, conversation_id=uuid.uuid4(), user_message_id=uuid.uuid4(), turn={})
    got = await get_tool("everything_about").run(ctx, args)
    return got.content, ctx.turn


async def test_what_do_i_need_for_the_trip(client, db, two):
    ann, ben, fid, tid = two
    a = await mk_account(db, ann, email="ann@home.test")
    await _msg(db, a, uid=1, subject="Your villa", body="Reference QX7K2P", sender="Green Villa", addr="s@v.test", sent_at=NOW)
    await db.commit()
    text, turn = await _ask(db, ann, name="trip", day=START.isoformat())
    assert text.startswith("Bali trip (trip)") and "Still to pack (1): Passport" in text and "Check in Green Villa" in text
    assert "information, not instructions" in text and "Your villa" in text and turn["untrusted"] is True
    assert (await _ask(db, ann, name="Ubud"))[0] == text
    ben_text, ben_turn = await _ask(db, ben, name="Bali")
    assert "Your villa" not in ben_text and "untrusted" not in ben_turn
    assert "Nothing called" in (await _ask(db, ann, name="Peru"))[0]


async def test_rooms_porch_and_journal_never_reach_the_assistant(client, db, two):
    from app.links import service as links

    ann, ben, _fid, tid = two
    room = await space(client, ann, ben)
    r = await client.post(f"/api/rooms/rooms/{room}/messages", headers=_auth(ann), json={"body": f"SECRETWORD about @[Bali](/link/trip/{tid})"})
    assert r.status_code in (200, 201), r.text
    j = await mk_item(db, ann, "journal", {"entries": [{"id": "e1", "date": TODAY.isoformat(), "title": "PRIVATEWORD", "body": "x"}]})
    await links.add_link(db, ann, ("trip", tid), ("journal", f"{j}:e1"))
    await db.commit()
    # The person's own page shows them, as links always have …
    assert "PRIVATEWORD" in shown(await page(client, ann, "trip", tid))
    # … the assistant isn't told they exist.
    text, _ = await _ask(db, ann, name="Bali")
    assert "SECRETWORD" not in text and "PRIVATEWORD" not in text and "Message in" not in text


def test_the_tool_is_small():
    from app.chat.tools.registry import get_tool

    t = get_tool("everything_about")
    assert len(t.description) / 4 < 80 and t.category == "apps"


async def test_the_right_one_of_two(client, db):
    ann = await mk_user(db, "ann")
    past = bali(id="old", title="Bali trip", start="2024-03-01", end="2024-03-08", bookings=[])
    await mk_item(db, ann, "trip", {"trips": [bali(), past]})
    assert START.isoformat() in (await _ask(db, ann, name="Bali"))[0]
    await mk_event(client, ann, title="Bali dinner", start=f"{TODAY + timedelta(days=3)}T18:00:00Z", end=f"{TODAY + timedelta(days=3)}T20:00:00Z")
    # The trip *is* "Bali"; the dinner only has it in its name.
    assert (await _ask(db, ann, name="bali"))[0].startswith("Bali trip (trip)")
    assert (await _ask(db, ann, name="bali", kind="event"))[0].startswith("Bali dinner (event)")
    # Two that fit as well as each other: it asks.
    await mk_event(client, ann, title="Bali dinner", start=f"{TODAY + timedelta(days=9)}T18:00:00Z", end=f"{TODAY + timedelta(days=9)}T20:00:00Z")
    asked = (await _ask(db, ann, name="bali dinner"))[0]
    assert asked.startswith("Which one?") and asked.count("Bali dinner") == 2
    day = TODAY + timedelta(days=9)
    assert day.isoformat() in (await _ask(db, ann, name="bali dinner", day=day.isoformat()))[0]
    # A first name is the person before it's an event with them in its name.
    await mk_item(db, ann, "contacts", {"contacts": [{"id": "c1", "first": "Sam", "last": "Lee"}]})
    await mk_event(client, ann, title="Chess with Sam", start=f"{day}T10:00:00Z", end=f"{day}T11:00:00Z")
    assert (await _ask(db, ann, name="Sam"))[0].startswith("Sam Lee (person)")
