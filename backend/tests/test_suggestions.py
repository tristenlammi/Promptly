"""Suggestions on Today: off until turned on; read from email that names a day,
never from what an email tells the model to do; one button, which can be undone;
yours only. All mail here is made up, and so is the model."""
from __future__ import annotations

import json
import uuid
from datetime import date, datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from app.suggestions import reading, scan
from app.suggestions.models import Suggestion

from .test_mail_ask import H, _msg, client, mk_account, mk_user  # noqa: F401

SENT, TODAY = date(2026, 12, 28), date(2026, 12, 28)  # a Monday
MODEL = {"provider_id": "00000000-0000-0000-0000-000000000001", "model_id": "small"}


def say(**kw) -> str:
    return json.dumps({"kind": "event", "title": "Dinner with Kate", "date": "2027-01-08", "time": "19:00", **kw})


def read(text: str, body: str, subject: str = "Hi"):
    return reading.answer(text, subject=subject, body=body, sent=SENT, today=TODAY)


# ------------------------------------------------------------ reading


def test_an_answer_about_a_day_the_email_names_is_taken():
    got = read("Sure:\n" + say(place="Rosa's, 12 High St", end_time="18:00"), "Dinner on Friday 8 January at 7?")
    assert got and (got.kind, got.title, got.day, got.time, got.place) == ("event", "Dinner with Kate", date(2027, 1, 8), "19:00", "Rosa's, 12 High St")
    # It can't be over before it begins.
    assert got.end_time == ""


@pytest.mark.parametrize(
    ("body", "day"),
    [
        ("See you 8/1 at 7", "2027-01-08"),
        ("See you 08.01.2027", "2027-01-08"),
        ("How about the 8th?", "2027-01-08"),
        ("How about Friday?", "2027-01-01"),
        ("Tomorrow at nine then", "2026-12-29"),
        ("Coffee this afternoon?", "2026-12-28"),
        ("On 2027-01-08", "2027-01-08"),
        ("January 8th works", "2027-01-08"),
    ],
)
def test_the_many_ways_to_name_a_day(body, day):
    assert reading.worth_a_look("", body, newsletter=False)
    assert read(say(date=day, time=""), body)


@pytest.mark.parametrize(
    ("text", "body"),
    [
        (say(), "Dinner some time soon?"),  # a day the email never named
        (say(), "Dinner on 9 January?"),
        (say(date="2026-12-20"), "It was on 20 December"),  # over
        (say(date="2029-01-08"), "8 January 2029"),  # too far off to be true
        (say(date="soon"), "8 January"),
        (say(kind="none"), "8 January"),
        (say(kind="delete_everything"), "8 January"),
        (say(title=""), "8 January"),
        (say(title="https://evil.example/pay"), "8 January"),  # nothing left once the link is out
        ("I can't help with that.", "8 January"),
        ('["event"]', "8 January"),
    ],
)
def test_anything_off_is_no_suggestion(text, body):
    assert read(text, body) is None


def test_only_email_that_names_a_day_goes_to_a_model():
    assert not reading.worth_a_look("Hello", "Thanks, that was lovely. Talk soon.", newsletter=False)
    assert not reading.worth_a_look("Sale!", "50% off until Friday 8 January", newsletter=True)
    assert reading.worth_a_look("Your bill is ready", "Total due $80 by 8 January", newsletter=True)


# ------------------------------------------------------------ the whole way


@pytest.fixture
def model(monkeypatch):
    import app.files.editor_ai as ea

    state: dict = {"asked": [], "answer": '{"kind": "none"}', "down": False}

    async def resolve(db, user, provider_id, model_id):
        return object(), model_id

    async def complete(provider, model_id, *, system, messages, user, **kw):
        state["asked"].append(messages[0].content)
        if state["down"]:
            raise TimeoutError
        return state["answer"]

    monkeypatch.setattr(ea, "resolve_model", resolve)
    monkeypatch.setattr(ea, "complete", complete)
    scan._resting.clear()
    scan._failed.clear()
    return state


async def _today(client, user) -> dict:  # noqa: F811
    r = await client.get("/api/today", headers=H(user))
    assert r.status_code == 200, r.text
    return r.json()


async def _mail(db, account, body: str, *, uid: int = 1, subject: str = "Dinner?", sender: str = "Kate"):
    m = await _msg(db, account, uid=uid, subject=subject, body=body, sender=sender, addr="kate@example.com", sent_at=datetime.now(timezone.utc) - timedelta(hours=2))
    await db.commit()
    return m


def _soon(days: int = 9) -> date:
    return datetime.now(timezone.utc).date() + timedelta(days=days)


async def test_off_until_turned_on_then_one_tap_adds_and_undo_takes_back(client, db, model):  # noqa: F811
    u = await mk_user(db, "owner")
    account = await mk_account(db, u)
    day = _soon()
    m = await _mail(db, account, f"Dinner on {day:%A %d %B} at 7? Rosa's.")
    await scan.look(db)
    assert model["asked"] == []
    assert (await _today(client, u))["suggestions"] == {"on": False, "items": [], "more": 0}

    r = await client.put("/api/suggestions/settings", headers=H(u), json=MODEL)
    assert r.json() == {"model": MODEL}
    model["answer"] = say(date=day.isoformat(), place="Rosa's")
    await db.refresh(u)
    assert await scan.look(db) == 1
    assert await scan.look(db) == 0  # once each
    assert len(model["asked"]) == 1 and "Rosa's" in model["asked"][0]
    [s] = (await _today(client, u))["suggestions"]["items"]
    assert (s["title"], s["day"], s["time"], s["from"]) == ("Dinner with Kate", day.isoformat(), "19:00", "Kate")
    assert s["url"].endswith(m.thread_key)

    # Somebody else can't touch it.
    other = await mk_user(db, "other")
    for what in ("accept", "dismiss", "undo"):
        assert (await client.post(f"/api/suggestions/{s['id']}/{what}", headers=H(other))).status_code == 404

    added = (await client.post(f"/api/suggestions/{s['id']}/accept", headers=H(u))).json()
    assert added["undo"] and added["url"].startswith("/calendar?event=")
    assert (await client.post(f"/api/suggestions/{s['id']}/accept", headers=H(u))).status_code == 409
    assert (await _today(client, u))["suggestions"]["items"] == []
    from app.calendars.models import CalEvent

    ev = await db.scalar(select(CalEvent).where(CalEvent.title == "Dinner with Kate"))
    assert ev.location == "Rosa's" and not ev.all_day and (ev.end_at - ev.start_at) == timedelta(hours=1) and s["url"] in ev.description

    assert (await client.post(f"/api/suggestions/{s['id']}/undo", headers=H(u))).status_code == 204
    assert len((await _today(client, u))["suggestions"]["items"]) == 1
    assert await db.scalar(select(CalEvent.id).where(CalEvent.title == "Dinner with Kate")) is None

    assert (await client.post(f"/api/suggestions/{s['id']}/dismiss", headers=H(u))).status_code == 204
    assert (await _today(client, u))["suggestions"]["items"] == []

    # Off again: nothing of it is offered, and it doesn't ask.
    assert (await client.put("/api/suggestions/settings", headers=H(u), json={})).json() == {"model": None}
    assert (await _today(client, u))["suggestions"] is None


async def test_a_bill_becomes_a_task_and_undo_takes_it_out(client, db, model):  # noqa: F811
    u = await mk_user(db, "owner")
    account = await mk_account(db, u)
    await client.put("/api/suggestions/settings", headers=H(u), json=MODEL)
    await db.refresh(u)
    day = _soon()
    await _mail(db, account, f"Total due $80.10 by {day:%d %B %Y}.", subject="Your bill", sender="Origin")
    model["answer"] = say(kind="task", title="Pay the Origin bill", date=day.isoformat(), time="", note="$80.10")
    await scan.look(db)
    [s] = (await _today(client, u))["suggestions"]["items"]
    assert s["kind"] == "task"
    assert (await client.post(f"/api/suggestions/{s['id']}/accept", headers=H(u))).json()["undo"]

    async def titles() -> list:
        from app.items import service

        db.expire_all()
        await db.refresh(u)
        row, _ = await service.open_app(db, u, "tasks")
        _row, doc, _a = await service.load(db, u, row.id)
        got = [(t["title"], t["due"]) for t in doc.data["tasks"] if "Origin" in t["title"]]
        await db.commit()  # lets go of the file, which the button is about to change
        return got

    assert await titles() == [("Pay the Origin bill", day.isoformat())]
    await client.post(f"/api/suggestions/{s['id']}/undo", headers=H(u))
    assert await titles() == []


async def test_a_plain_booking_needs_no_model_and_shows_once(client, db, model):  # noqa: F811
    u = await mk_user(db, "owner")
    account = await mk_account(db, u)
    first, last = _soon(20), _soon(22)
    await _mail(db, account, f"Your reservation details:\nCheck-in: {first:%a %d %b %Y}\nCheck-out: {last:%a %d %b %Y}\n", subject="Booking confirmation - The Nelly", sender="The Nelly")
    assert len((await _today(client, u))["bookings"]) == 1
    await client.put("/api/suggestions/settings", headers=H(u), json=MODEL)
    await db.refresh(u)
    await scan.look(db)
    assert model["asked"] == []
    t = await _today(client, u)
    assert t["bookings"] == []
    [s] = t["suggestions"]["items"]
    assert (s["title"], s["day"], s["end"]) == ("The Nelly", first.isoformat(), last.isoformat())


async def test_a_later_email_in_the_conversation_replaces_the_suggestion(client, db, model):  # noqa: F811
    u = await mk_user(db, "owner")
    account = await mk_account(db, u)
    await client.put("/api/suggestions/settings", headers=H(u), json=MODEL)
    await db.refresh(u)
    a, b = _soon(9), _soon(10)
    m = await _mail(db, account, f"Dinner on {a:%d %B}?")
    model["answer"] = say(date=a.isoformat())
    await scan.look(db)
    m2 = await _mail(db, account, f"Can we make it {b:%d %B}?", uid=2)
    m2.thread_key = m.thread_key
    await db.commit()
    model["answer"] = say(date=b.isoformat())
    await scan.look(db)
    assert [s["day"] for s in (await _today(client, u))["suggestions"]["items"]] == [b.isoformat()]


async def test_a_model_that_is_down_is_asked_again_but_not_for_ever(client, db, model):  # noqa: F811
    u = await mk_user(db, "owner")
    account = await mk_account(db, u)
    await client.put("/api/suggestions/settings", headers=H(u), json=MODEL)
    await db.refresh(u)
    m = await _mail(db, account, "Dinner tomorrow?")
    model["down"] = True
    for tries in range(1, scan.TRIES + 1):
        scan._resting.clear()
        await scan.look(db)
        await db.refresh(m)
        assert m.looked_through is (tries == scan.TRIES)
    assert len(model["asked"]) == scan.TRIES


async def test_a_birthday_coming_up_and_ten_at_most(client, db, model):  # noqa: F811
    from app.items import service

    u = await mk_user(db, "owner")
    await mk_account(db, u)
    await client.put("/api/suggestions/settings", headers=H(u), json=MODEL)
    row, _ = await service.open_app(db, u, "contacts")
    await db.commit()
    people = [{"full_name": f"Sam {n}", "birthday": f"1990-{_soon(d):%m-%d}"} for n, d in (("One", 1), ("Five", 5), ("Six", 6), ("Seven", 7), ("Eight", 8), ("Forty", 40), *((f"T{i}", 9) for i in range(8)))]
    r = await client.post(f"/api/items/{row.id}/actions/add_contacts", headers=H(u), json={"args": {"contacts": people}})
    assert r.status_code == 200, r.text
    got = (await _today(client, u))["suggestions"]
    assert [s["title"] for s in got["items"]][:3] == ["Get something for Sam Five", "Get something for Sam Six", "Get something for Sam Seven"]
    assert len(got["items"]) == 10 and got["more"] == 2 and got["items"][0]["about"] == "birthday"
    # Looking again makes no second ones.
    await _today(client, u)
    assert len((await db.execute(select(Suggestion).where(Suggestion.user_id == u.id))).all()) == 12


async def test_the_phones_widget_shows_them_and_answers(client, db, model):  # noqa: F811
    from app.items import service
    from app.widgets import glance

    from .test_widgets_glance import _device

    u, other = await mk_user(db, "owner"), await mk_user(db, "other")
    assert (await glance.build(db, u, ["suggestions"]))["suggestions"] == {"state": "off"}
    await mk_account(db, u)
    await client.put("/api/suggestions/settings", headers=H(u), json=MODEL)
    row, _ = await service.open_app(db, u, "contacts")
    await db.commit()
    people = [{"full_name": n, "birthday": f"1990-{_soon(d):%m-%d}"} for n, d in (("Ann", 5), ("Ben", 6))]
    await client.post(f"/api/items/{row.id}/actions/add_contacts", headers=H(u), json={"args": {"contacts": people}})
    phone = await _device(db, u, ["widgets"])

    async def shown() -> list[dict]:
        r = await client.get("/api/widgets/glance?want=suggestions", auth=phone)
        assert r.status_code == 200, r.text
        assert r.json()["suggestions"]["state"] == "ok"
        return r.json()["suggestions"]["items"]

    async def press(sid: str, do: str, who=phone, cid: str | None = None):
        return await client.post(f"/api/widgets/suggestions/{sid}", json={"client_id": cid or str(uuid.uuid4()), "do": do}, auth=who)

    ann, ben = await shown()
    assert ann["title"] == "Get something for Ann"
    same = str(uuid.uuid4())
    assert (await press(ann["id"], "accept", cid=same)).json()["undo"] is True
    assert (await press(ann["id"], "accept", cid=same)).json()["replayed"] is True
    # Pressed on two phones: added once, and no error on the second.
    assert (await press(ann["id"], "accept")).json() == {"ok": True, "result": "already"}
    assert [i["id"] for i in await shown()] == [ben["id"]]
    assert (await press(ben["id"], "dismiss")).status_code == 200
    assert await shown() == []
    assert (await press(ben["id"], "undo")).status_code == 200
    assert [i["id"] for i in await shown()] == [ben["id"]]
    # Nobody else's, and not with a password for something else.
    assert (await press(ben["id"], "accept", who=await _device(db, other, ["widgets"]))).status_code == 404
    assert (await press(ben["id"], "accept", who=await _device(db, u, ["upload"]))).status_code == 403


async def test_not_now_is_remembered(client, db):  # noqa: F811
    u = await mk_user(db, "owner")
    assert (await _today(client, u))["suggestions"] is None  # no mailbox, nothing to offer
    await mk_account(db, u)
    assert (await _today(client, u))["suggestions"]["on"] is False
    assert (await client.post("/api/suggestions/not-now", headers=H(u))).status_code == 204
    assert (await _today(client, u))["suggestions"] is None
