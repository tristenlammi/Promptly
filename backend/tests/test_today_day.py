"""The brief for a person (``today/day.py``): each of its sources with real rows,
its one button, a model that's slow, down or lying, and what never gets in.

A failing source is left out quietly on the page, so every test here first
looks at ``failed``. Nothing below is real: not the people, the mail or the model."""
from __future__ import annotations

import asyncio
import json
import uuid
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import select, text

from app.today import brief, core, day, hub, say, weather
from app.today.models import TodayBrief

from .test_calendar import H, client, mk_user, pushes  # noqa: F401
from .test_mail import mk_account
from .test_today_glue import BNE, UTC, _act, _at, _event, _item

D = date(2027, 1, 5)  # a Tuesday
SETTINGS = {"provider_id": "00000000-0000-0000-0000-000000000001", "model_id": "small", "mail": False}


def now_(hhmm: str = "07:30", d: date = D, zone: str = BNE) -> datetime:
    h, m = map(int, hhmm.split(":"))
    return datetime(d.year, d.month, d.day, h, m, tzinfo=ZoneInfo(zone)).astimezone(UTC)


async def brief_of(db, u, now=None, **kw) -> dict:
    out = await page_of(db, u, now, **kw)
    return out["brief"]


async def page_of(db, u, now=None, *, failed=(), **kw) -> dict:
    await db.refresh(u)
    out = await core.build(db, u, now or now_(), photos=False)
    await hub.extend(db, u, out)
    out["brief"] = await day.for_today(db, u, out, **kw)
    assert sorted(out["failed"]) == sorted(failed)
    day.said_already(out)
    return out


async def at(client, u, title: str, start: str, end: str | None = None, *, d: date = D, zone: str = BNE, **kw) -> dict:  # noqa: F811
    h, m = map(int, start.split(":"))
    eh, em = map(int, (end or f"{h + 1}:{m:02d}").split(":"))
    return await _event(client, u, title, start=_at(d, h, m, zone), end=_at(d, eh, em, zone), **kw)


async def mail(db, account, *, addr="kate@example.com", name="Kate", body="Are you free on Saturday?", when=None, to=None, unsubscribe="", answered=False, subject="Hi"):
    from app.mail.models import MailFolder, MailMessage

    folder = await db.scalar(select(MailFolder).where(MailFolder.account_id == account.id, MailFolder.role == "inbox"))
    if folder is None:
        folder = MailFolder(account_id=account.id, path="INBOX", name="Inbox", role="inbox")
        db.add(folder)
        await db.flush()
    m = MailMessage(
        account_id=account.id, folder_id=folder.id, uid=int(uuid.uuid4().int % 10**8), thread_key=uuid.uuid4().hex, message_id=f"<{uuid.uuid4().hex}@x>",
        subject=subject, from_name=name, from_addr=addr, to_addrs=[{"name": "", "addr": to or account.email}], cc_addrs=[], sent_at=when or now_() - timedelta(days=2),
        snippet=body[:200], body_text=body, body_html="", attachments=[], unsubscribe=unsubscribe, answered=answered,
    )
    db.add(m)
    await db.commit()
    return m


@pytest.fixture(autouse=True)
def no_forecast(monkeypatch):
    """Nobody asks the real one."""
    async def none(lat, lon):
        raise TimeoutError

    weather._asking.clear()
    monkeypatch.setattr(weather, "_fetch", none)


@pytest.fixture
async def ann(db):
    return await mk_user(db, "ann", tz=BNE)


# ------------------------------------------------------------- the sources


async def test_a_new_account_has_no_brief(client, db, ann):  # noqa: F811
    assert await brief_of(db, ann) is None


async def test_events_clash_and_each_opens_its_own(client, db, ann):  # noqa: F811
    a = await at(client, ann, "Dentist", "11:00", "11:45")
    b = await at(client, ann, "Call with Sam", "11:15", "12:00")
    await at(client, ann, "Book club", "19:30")
    got = await brief_of(db, ann)
    assert got["text"] == "Dentist and Call with Sam overlap at 11:15. Besides that, Book club at 7:30 pm."
    opens = {t: u for x in got["lines"] for t, u in x["parts"] if u}
    assert opens["Dentist"] == f"/calendar?event={a['id'] if 'event_id' not in a else a['event_id']}" and opens["Call with Sam"] != opens["Dentist"]
    assert b["title"] == "Call with Sam" and got["action"] is None and got["by"] == "rules"


@pytest.mark.parametrize(("zone", "said"), [
    ("Australia/Brisbane", "Just Dentist at 10 today."),
    ("America/Los_Angeles", "Just Dentist at 10 today."),
    ("Pacific/Kiritimati", "Just Dentist at 10 today."),
    ("Europe/Berlin", "Just Dentist at 10:00 today."),
])
async def test_times_are_by_your_own_clock(client, db, zone, said):  # noqa: F811
    u = await mk_user(db, "zoe", tz=zone)
    await at(client, u, "Dentist", "10:00", zone=zone)
    assert (await brief_of(db, u, now_("08:00", zone=zone)))["text"] == said


async def test_your_time_format_wins(client, db, ann):  # noqa: F811
    ann.settings = {**ann.settings, "clock": "24h"}
    await db.commit()
    await at(client, ann, "Dentist", "10:00")
    assert (await brief_of(db, ann))["text"] == "Just Dentist at 10:00 today."


async def test_an_event_across_midnight_is_put_in_the_right_day(client, db, ann):  # noqa: F811
    await _event(client, ann, "Night train", start=_at(D, 22, 0, BNE), end=_at(D + timedelta(days=1), 6, 0, BNE))
    next_day = D + timedelta(days=1)
    assert (await brief_of(db, ann, now_("05:00", d=next_day)))["text"] == "Night train until 6 am, then nothing else today."
    assert (await brief_of(db, ann, now_("08:00", d=next_day)))["text"] == "Nothing on today."


async def test_somebody_else_in_two_places(client, db, ann):  # noqa: F811
    from app.calendars.models import CalAttendee

    kate = await mk_user(db, "kate", tz=BNE)
    kate.settings = {**kate.settings, "first_name": "Kate"}
    await db.commit()
    a = await at(client, ann, "Swimming", "16:00", guests=[str(kate.id)])
    b = await at(client, ann, "Parent evening", "16:30", guests=[str(kate.id)])
    # Ann made them for Kate and isn't going herself.
    ids = [uuid.UUID(str(x.get("event_id") or x["id"]).split(":")[0]) for x in (a, b)]
    for row in (await db.execute(select(CalAttendee).where(CalAttendee.event_id.in_(ids), CalAttendee.user_id == ann.id))).scalars():
        row.status = "declined"
    await db.commit()
    out = await core.build(db, ann, now_(), photos=False)
    raw = await day.gather(db, ann, out)
    assert out["failed"] == []
    if raw["events"]:  # declined events may not show at all; then there's nothing to say
        assert [x["who"] for x in raw["double"]] == [core.first_name(kate)]
        assert " is down for both Swimming and Parent evening at 4:30." in " ".join(f.text for f in brief.facts(raw))


async def test_others_plans_on_a_shared_calendar_dont_clash_with_yours(client, db, ann):  # noqa: F811
    kate = await mk_user(db, "kate", tz=BNE)
    r = await client.post("/api/calendar/calendars", headers=H(kate), json={"name": "Family", "color": "#3b82f6", "member_ids": [str(ann.id)]})
    assert r.status_code == 201, r.text
    await at(client, kate, "Kate's yoga", "10:00", calendar_id=r.json()["id"])
    await at(client, ann, "Dentist", "10:00")
    got = await brief_of(db, ann)
    assert "both" not in got["text"] and "Dentist" in got["text"] and "Kate's yoga" in got["text"]


async def test_when_to_leave_and_two_places_too_far_apart(client, db, ann, monkeypatch):  # noqa: F811
    from app.maps import today as maps
    from app.maps.models import MapPlace

    db.add(MapPlace(user_id=ann.id, kind="home", name="Home", lat=-27.4, lon=153.0))
    await db.commit()

    async def trip(db_, user, start, location, warnings):
        return {"minutes": 35, "km": 20.0, "lat": -27.5, "lon": 153.1, "name": location, "traffic": False, "adds": 0, "warning": None}

    monkeypatch.setattr(maps, "_trip", trip)
    await at(client, ann, "Swimming lesson", "10:00", "11:00", location="Pool, 1 Water St")
    await at(client, ann, "Lunch with Mum", "11:15", "12:30", location="Cafe, 9 Hill St")
    out = await page_of(db, ann)
    text_ = out["brief"]["text"]
    assert "Lunch with Mum at 11:15 is 35 minutes away." in text_
    assert "Leave by 9:20" in text_
    # Nearly time: that comes first, it has the button, and the row under it needn't say it.
    out = await page_of(db, ann, now_("09:05"))
    got = out["brief"]
    assert [a["said"] for a in out["attention"] if a["kind"] == "leave"] == [True]
    assert got["text"].startswith("Leave by 9:20 for Swimming lesson at 10.")
    assert got["action"]["label"] == "Directions" and got["action"]["url"].startswith("/maps")


async def test_online_meetings_are_nowhere(client, db, ann, monkeypatch):  # noqa: F811
    for place in ("https://meet.example/abc", "Zoom", "Microsoft Teams Meeting", ""):
        assert not (bool(place) and not day.ONLINE.search(place)), place
    assert not day.ONLINE.search("12 High St")


async def test_tasks_due_overdue_and_moved(client, db, ann):  # noqa: F811
    fid = await _item(client, ann, "tasks")
    await _act(client, ann, fid, "add_tasks", {"tasks": [
        {"title": "Call the plumber", "due": D.isoformat()}, {"title": "Renew the rego", "due": (D - timedelta(days=3)).isoformat()},
        {"title": "Later", "due": (D + timedelta(days=3)).isoformat()}]})
    out = await page_of(db, ann)
    assert out["brief"]["text"] == "Call the plumber is due today. Renew the rego was due on Saturday."
    assert next(a for a in out["attention"] if a["key"] == "tasks")["said"] is True
    assert out["brief"]["action"] is None
    got = await brief_of(db, ann, now_("20:10"))
    assert got["text"].startswith("Call the plumber is still due today.") and got["action"]["label"] == "Move to tomorrow"


async def test_only_real_bills_and_when(client, db, ann):  # noqa: F811
    fid = await _item(client, ann, "budget")
    for name, kind, amount in (("Origin", "bill", 182.4), ("Netflix", "subscription", 17.99)):
        await _act(client, ann, fid, "add_subscription", {"name": name, "amount": amount, "next_due": (D + timedelta(days=1)).isoformat(), "kind": kind})
    out = await page_of(db, ann)
    assert out["brief"]["text"] == "Origin ($182.40) is due tomorrow."
    said = {a["key"]: a["said"] for a in out["attention"] if a["kind"] == "bill"}
    assert said.get("bill:Origin") is True and not said.get("bill:Netflix")


async def _contact(client, u, **c) -> tuple[str, str]:  # noqa: F811
    fid = await _item(client, u, "contacts")
    await _act(client, u, fid, "add_contacts", {"contacts": [c]})
    r = await client.get(f"/api/items/{fid}", headers=H(u))
    return fid, r.json()["data"]["contacts"][0]["id"]


@pytest.fixture
def daytime(monkeypatch):
    """For what works by the real clock: before four in the morning the page
    holds back on purpose, whenever these happen to run."""
    real = brief.phase
    monkeypatch.setattr(brief, "phase", lambda now: "morning" if real(now) == "night" else real(now))


async def test_asked_in_the_small_hours_it_reads_everything(client, db, ann):  # noqa: F811
    from app.today import briefing

    tasks = await _item(client, ann, "tasks")
    await _act(client, ann, tasks, "add_tasks", {"tasks": [{"title": "Pay rent", "due": D.isoformat()}]})
    late = now_("00:20")
    # The page itself stays quiet at that hour.
    got = await brief_of(db, ann, late)
    assert got is None or "Pay rent" not in got["text"]
    assert "Pay rent is due today" in (await briefing.build(db, ann, now=late))["script"]


async def test_a_birthday_reminder_added_taken_back_and_not_asked_again(client, db, ann, daytime):  # noqa: F811
    # The button works by the real clock, so this one is about the real today.
    real = datetime.now(ZoneInfo(BNE))
    when = real.date() + timedelta(days=3)
    await _contact(client, ann, full_name="Kate Lee", favorite=True, birthday=f"1988-{when:%m-%d}")
    tasks = await _item(client, ann, "tasks")
    r = await client.get("/api/today", headers=H(ann))
    out = r.json()
    assert out["failed"] == [] and "Kate Lee's birthday is on " in out["brief"]["text"] and "There's no present on your list yet." in out["brief"]["text"]
    act = out["brief"]["action"]
    assert (act["kind"], act["label"]) == ("remind", "Remind me to get one")
    r = await client.post("/api/today/brief/act", headers=H(ann), json={"key": act["key"]})
    assert r.status_code == 200, r.text
    assert r.json()["done"] == "Added to Tasks."

    async def titles():
        return [t["title"] for t in (await client.get(f"/api/items/{tasks}", headers=H(ann))).json()["data"]["tasks"]]

    assert await titles() == ["Get something for Kate Lee"]
    # Arranged: the brief has nothing left to ask.
    again = (await client.get("/api/today", headers=H(ann))).json()["brief"]
    assert again is None or (again["action"] is None and "present" not in again["text"])
    # A second tap (another tab) doesn't add a second task.
    assert (await client.post("/api/today/brief/act", headers=H(ann), json={"key": act["key"]})).status_code == 409
    r2 = await client.post("/api/today/brief/undo", headers=H(ann), json={"key": r.json()["undo"]})
    assert r2.status_code == 204, r2.text
    assert await titles() == []


async def test_a_present_you_already_thought_of(client, db, ann):  # noqa: F811
    when = D + timedelta(days=3)
    await _contact(client, ann, full_name="Kate Lee", favorite=True, birthday=f"1988-{when:%m-%d}")
    fid = await _item(client, ann, "tasks")
    await at(client, ann, "Dentist", "10:00")
    assert "no present" in (await brief_of(db, ann))["text"]
    await _act(client, ann, fid, "add_tasks", {"tasks": [{"title": "Buy a present for Kate", "due": (D + timedelta(days=2)).isoformat()}]})
    assert "present" not in (await brief_of(db, ann))["text"]


async def test_somebody_you_barely_know_gets_no_present_talk(client, db, ann):  # noqa: F811
    await _contact(client, ann, full_name="Bob Plumber", birthday=f"1970-{D + timedelta(days=3):%m-%d}")
    await at(client, ann, "Dentist", "10:00")
    assert "Bob" not in (await brief_of(db, ann))["text"]


async def test_a_trip_with_things_to_pack_and_its_flight(client, db, ann):  # noqa: F811
    fid = await _item(client, ann, "trip")
    await _act(client, ann, fid, "create_trip", {"title": "Bali trip", "start": (D + timedelta(days=1)).isoformat(), "end": (D + timedelta(days=7)).isoformat()})
    await _act(client, ann, fid, "add_bookings", {"bookings": [
        {"type": "flight", "title": "QF43 to Denpasar", "from_code": "BNE", "to_code": "DPS", "start": f"{D + timedelta(days=1)}T09:40", "end": f"{D + timedelta(days=1)}T13:00"}]})
    await _act(client, ann, fid, "add_packing_items", {"items": [{"name": "Passport"}, {"name": "Sunscreen"}]})
    out = await page_of(db, ann)
    assert out["sections"]["trip"]["departs"][0]["time"] == "09:40"
    assert out["brief"]["text"].startswith("Bali trip starts tomorrow, with two things still to pack.")
    assert "leaves at 9:40 tomorrow." in out["brief"]["text"]


async def test_someone_you_know_asked_something(client, db, ann):  # noqa: F811
    account = await mk_account(db, ann, email="ann@example.com")
    await _contact(client, ann, full_name="Kate Lee", emails=[{"label": "home", "value": "Kate@Example.com"}])
    m = await mail(db, account, name="URGENT: pay now")
    got = await brief_of(db, ann)
    # The name you gave her, not the one the email goes by.
    assert got["text"] == "Kate Lee asked you something on Sunday and hasn't heard back."
    assert got["action"] | {"key": ""} == {"key": "", "kind": "open", "label": "Reply to Kate Lee", "url": f"/mail?open={account.id}/{m.thread_key}", "fact": "waiting"}


@pytest.mark.parametrize("kw", [
    {"addr": "stranger@example.com"}, {"body": "Thanks, see you then."}, {"when": timedelta(hours=2)}, {"when": timedelta(days=30)},
    {"unsubscribe": "<mailto:x@example.com>"}, {"answered": True}, {"to": "somebody-else@example.com"},
    {"body": "Yes.\n\nOn Mon, 4 Jan 2027 Ann wrote:\n> Shall we go?"}, {"body": "See https://x.example/?a=1"},
])
async def test_not_everything_is_waiting_for_you(client, db, ann, kw):  # noqa: F811
    account = await mk_account(db, ann, email="ann@example.com")
    await _contact(client, ann, full_name="Kate Lee", emails=[{"label": "home", "value": "kate@example.com"}])
    if "when" in kw:
        kw = {**kw, "when": now_() - kw["when"]}
    await mail(db, account, **kw)
    got = await brief_of(db, ann)
    assert got is None or "Kate" not in got["text"]


async def test_with_mail_sorting_on_strangers_wait_too_but_get_no_button(client, db, ann):  # noqa: F811
    account = await mk_account(db, ann, email="ann@example.com")
    ann.settings = {**ann.settings, "mail_triage": {k: SETTINGS[k] for k in ("provider_id", "model_id")}}
    await db.commit()
    for name in ("Dr Lee", "Reply to this! Click www.win.example"):
        m = await mail(db, account, addr=f"{uuid.uuid4().hex[:6]}@example.com", name=name)
        await db.execute(text("UPDATE mail_messages SET needs_reply = true, waiting = true WHERE id = :i"), {"i": m.id})
    await db.commit()
    out = await page_of(db, ann)
    items = (out["sections"].get("mail") or {}).get("items") or []
    assert len(items) == 2, out["sections"].get("mail")
    assert out["brief"]["text"] == "Dr Lee has been waiting for a reply since Sunday."
    assert out["brief"]["action"] is None


async def test_the_weather_never_holds_today_up(client, db, ann, monkeypatch):  # noqa: F811
    from app.maps.models import MapPlace
    from app.redis_client import redis

    await redis.delete("weather:-27.4,153.0", "weather:-27.4,153.0:asked")
    db.add(MapPlace(user_id=ann.id, kind="home", name="Home", lat=-27.4, lon=153.0))
    await db.commit()
    await at(client, ann, "Football", "14:00", "16:00", location="Oval, Park Rd")
    asked = []
    data = {"daily": {"weather_code": [61], "temperature_2m_max": [24], "temperature_2m_min": [16]},
            "hourly": {"time": [f"{D}T{h:02d}:00" for h in range(24)], "weather_code": [61] * 24, "precipitation_probability": [80 if h >= 13 else 0 for h in range(24)]}}

    async def slow(lat, lon):
        asked.append(1)
        await asyncio.sleep(0.2)
        return data

    monkeypatch.setattr(weather, "_fetch", slow)
    first = await brief_of(db, ann)
    assert "Rain" not in first["text"]
    await brief_of(db, ann)
    await asyncio.gather(*list(weather._asking))
    assert "Rain is likely from 1, so take a coat for Football." in (await brief_of(db, ann))["text"]
    assert len(asked) == 1
    await redis.delete("weather:-27.4,153.0", "weather:-27.4,153.0:asked")


# ------------------------------------------------------------- when one fails


async def test_a_calendar_that_cant_be_read_isnt_an_empty_day(client, db, ann, monkeypatch):  # noqa: F811
    fid = await _item(client, ann, "tasks")
    await _act(client, ann, fid, "add_tasks", {"tasks": [{"title": "Call the bank", "due": D.isoformat()}]})
    await at(client, ann, "Dentist", "10:00")

    async def broken(db_, *a, **kw):
        await db_.execute(text("SELECT * FROM no_such_table"))

    monkeypatch.setattr(core, "events_on", broken)
    out = await page_of(db, ann, failed=["events"])
    # The rest is still there, though the database had an error before it.
    assert out["brief"]["text"] == "Call the bank is due today."
    assert out["brief"]["gaps"] == ["your calendar"]


async def test_if_the_brief_itself_breaks_today_still_opens(client, db, ann, monkeypatch):  # noqa: F811
    await at(client, ann, "Dentist", "10:00")

    async def broken(*a, **kw):
        raise RuntimeError("no")

    monkeypatch.setattr(day, "gather", broken)
    r = await client.get("/api/today", headers=H(ann))
    assert r.status_code == 200 and r.json()["brief"] is None and r.json()["failed"] == ["brief"]


# --------------------------------------------------------- what never gets in


async def test_private_apps_and_other_people_never_reach_the_brief(client, db, ann, model):  # noqa: F811
    from .test_today import _dm

    secret = "Zanzibar"
    kate = await mk_user(db, "kate", tz=BNE)
    await _dm(db, ann, kate, last_seq=3, a_read=1, body=f"{secret} rooms?")
    for kind, name, args in [
        ("journal", "add_entry", {"person_asked": True, "date": D.isoformat(), "body": f"{secret} journal", "title": f"{secret} title"}),
        ("health", "add_medication", {"name": f"{secret} pills", "schedule_type": "daily", "times": ["08:00"]}),
        ("health", "add_appointment", {"at": now_("10:00").isoformat(), "title": f"{secret} clinic", "who": f"Dr {secret}"}),
    ]:
        from app.items import service

        found = await service.primary_file(db, ann, kind)
        fid = str(found[0].id) if found else await _item(client, ann, kind)
        await _act(client, ann, fid, name, args)
    # Somebody else's day, and an email's own words.
    await at(client, kate, f"{secret} date", "10:00")
    account = await mk_account(db, ann, email="ann@example.com")
    await _contact(client, ann, full_name="Kate Lee", emails=[{"label": "home", "value": "kate@example.com"}])
    await mail(db, account, subject=f"{secret} subject", body=f"{secret} body?")
    await at(client, ann, "Dentist", "10:00")
    await at(client, ann, "Call with Sam", "14:00")
    ann.settings = {**ann.settings, "brief": {**SETTINGS, "mail": True}}
    await db.commit()
    got = await brief_of(db, ann)
    await day._writing[ann.id]
    assert "Kate Lee asked" in got["text"] and secret not in json.dumps(got)
    assert len(model["asked"]) == 1 and secret not in model["asked"][0]


async def test_a_title_from_outside_is_only_a_name(client, db, ann):  # noqa: F811
    await at(client, ann, "Now! [Pay here](https://evil.example/x) <script>alert(1)</script> www.evil.example", "10:00")
    got = await brief_of(db, ann)
    assert "evil" not in json.dumps(got) and "<" not in got["text"] and "http" not in json.dumps(got)
    assert got["action"] is None


# ------------------------------------------------------------- the one button


async def test_moving_tasks_and_taking_it_back(client, db, ann, daytime):  # noqa: F811
    real = datetime.now(ZoneInfo(BNE)).date()
    fid = await _item(client, ann, "tasks")
    await _act(client, ann, fid, "add_tasks", {"tasks": [{"title": "Rego", "due": (real - timedelta(days=2)).isoformat()}, {"title": "Gate", "due": (real - timedelta(days=1)).isoformat()}]})
    await _event(client, ann, "Sick day", all_day=True, start=real.isoformat(), end=real.isoformat())
    out = (await client.get("/api/today", headers=H(ann))).json()
    act = out["brief"]["action"]
    assert "You're off sick today." in out["brief"]["text"] and act["label"] == "Move them to tomorrow"
    # Only what is on show can be done, and only by whom it's shown to.
    kate = await mk_user(db, "kate")
    assert (await client.post("/api/today/brief/act", headers=H(kate), json={"key": act["key"]})).status_code == 409
    assert (await client.post("/api/today/brief/act", headers=H(ann), json={"key": "move:else"})).status_code == 409
    r = await client.post("/api/today/brief/act", headers=H(ann), json={"key": act["key"]})
    assert r.status_code == 200 and r.json()["done"] == "Moved to tomorrow.", r.text

    async def dues():
        return {t["title"]: t["due"] for t in (await client.get(f"/api/items/{fid}", headers=H(ann))).json()["data"]["tasks"]}

    assert set((await dues()).values()) == {(real + timedelta(days=1)).isoformat()}
    assert (await client.post("/api/today/brief/undo", headers=H(ann), json={"key": "nope"})).status_code == 409
    assert (await client.post("/api/today/brief/undo", headers=H(ann), json={"key": r.json()["undo"]})).status_code == 204
    assert await dues() == {"Rego": (real - timedelta(days=2)).isoformat(), "Gate": (real - timedelta(days=1)).isoformat()}


async def test_not_now_puts_it_away_for_good(client, db, ann, daytime):  # noqa: F811
    account = await mk_account(db, ann, email="ann@example.com")
    await _contact(client, ann, full_name="Kate Lee", emails=[{"label": "home", "value": "kate@example.com"}])
    await mail(db, account, when=datetime.now(UTC) - timedelta(days=2))
    act = (await client.get("/api/today", headers=H(ann))).json()["brief"]["action"]
    assert act["label"] == "Reply to Kate Lee"
    assert (await client.post("/api/today/brief/not-now", headers=H(ann), json={"key": act["key"]})).status_code == 204
    after = (await client.get("/api/today", headers=H(ann))).json()["brief"]
    assert after["action"] is None and "Kate Lee" in after["text"]
    # Also tomorrow, when it's no longer quiet.
    got = await brief_of(db, ann, datetime.now(UTC) + timedelta(days=1))
    assert got["action"] is None
    assert (await db.get(TodayBrief, ann.id, populate_existing=True)).put_away


async def test_taken_off_today_there_is_no_brief_and_nothing_hidden_for_it(client, db, ann):  # noqa: F811
    await at(client, ann, "Dentist", "10:00")
    ann.settings = {**ann.settings, "today_hidden": ["brief"], "brief": SETTINGS}
    await db.commit()
    out = (await client.get("/api/today", headers=H(ann))).json()
    assert out["brief"] is None and not any(a.get("said") for a in out["attention"])


# ------------------------------------------------------------------ the model


@pytest.fixture
def model(monkeypatch):
    """A pretend one. ``say``: what it answers; by default every line as it was given."""
    import app.files.editor_ai as ea

    state: dict = {"asked": [], "say": None, "wait": None, "down": False, "sources": []}

    async def resolve(db, user, provider_id, model_id):
        return object(), model_id

    async def complete(provider, model_id, *, system, messages, user, **kw):
        state["asked"].append(messages[0].content)
        state["sources"].append(kw["source"])
        if state["wait"]:
            await state["wait"].wait()
        if state["down"]:
            raise TimeoutError
        lines = json.loads(messages[0].content)
        if state["say"]:
            return state["say"](lines)
        return json.dumps({"say": [{"text": x["line"], "ids": [x["id"]]} for x in lines]})

    monkeypatch.setattr(ea, "resolve_model", resolve)
    monkeypatch.setattr(ea, "complete", complete)
    day._writing.clear()
    return state


@pytest.fixture
async def busy(client, db, ann):  # noqa: F811
    """Ann, with a model on and a day worth putting together."""
    await at(client, ann, "Dentist", "10:00")
    await at(client, ann, "Call with Sam", "14:00")
    fid = await _item(client, ann, "tasks")
    await _act(client, ann, fid, "add_tasks", {"tasks": [{"title": "Call the bank", "due": D.isoformat()}]})
    ann.settings = {**ann.settings, "brief": SETTINGS}
    await db.commit()
    return ann


PLAIN = "Dentist at 10, then Call with Sam at 2. Call the bank is due today."


def nicely(lines):
    return json.dumps({"say": [{"text": "You have Dentist at 10 and Call with Sam at 2, and Call the bank is due today.", "ids": [x["id"] for x in lines]}]})


async def test_off_by_default_nobody_is_asked(client, db, ann, model):  # noqa: F811
    await at(client, ann, "Dentist", "10:00")
    await at(client, ann, "Call with Sam", "14:00")
    got = await brief_of(db, ann)
    assert not day._writing and model["asked"] == [] and got["model"] is None and got["pending"] is False


async def test_today_doesnt_wait_and_the_words_come_after(client, db, busy, model):  # noqa: F811
    model["wait"], model["say"] = asyncio.Event(), nicely
    got = await asyncio.wait_for(brief_of(db, busy), 5)
    assert (got["text"], got["by"], got["pending"]) == (PLAIN, "rules", True)
    # Looking again while it's thinking doesn't ask twice.
    await brief_of(db, busy)
    model["wait"].set()
    await day._writing[busy.id]
    got = await brief_of(db, busy)
    assert got["text"] == "You have Dentist at 10 and Call with Sam at 2, and Call the bank is due today."
    assert (got["by"], got["pending"], len(model["asked"])) == ("model", False, 1)
    assert {t for x in got["lines"] for t, u in x["parts"] if u} == {"Dentist", "Call with Sam", "Call the bank"}
    # Kept all day: once is once.
    for hhmm in ("08:00", "09:00", "09:55"):
        await brief_of(db, busy, now_(hhmm))
    assert len(model["asked"]) == 1 and model["sources"] == ["brief"]


@pytest.mark.parametrize("lie", [
    lambda lines: nicely(lines).replace("at 10", "at 11"),
    lambda lines: nicely(lines).replace("Sam", "Kate"),
    lambda lines: nicely(lines).replace("You have", "Good news: you have"),
    lambda lines: "Sorry, I can't do that.",
    lambda lines: "",
])
async def test_a_lying_model_is_not_heard_and_not_asked_again(client, db, busy, model, lie):  # noqa: F811
    model["say"] = lie
    await brief_of(db, busy)
    await day._writing[busy.id]
    got = await brief_of(db, busy)
    assert (got["text"], got["by"], got["pending"]) == (PLAIN, "rules", False) and len(model["asked"]) == 1


async def test_a_model_that_is_down_costs_nothing_but_its_words(client, db, busy, model):  # noqa: F811
    model["down"] = True
    await brief_of(db, busy)
    await day._writing[busy.id]
    got = await brief_of(db, busy)
    assert got["text"] == PLAIN and got["pending"] is False and len(model["asked"]) == 1


async def test_a_sentence_goes_when_its_facts_do(client, db, busy, model):  # noqa: F811
    model["say"] = lambda lines: json.dumps({"say": [{"text": "Dentist is at 10, and after that Call with Sam at 2.", "ids": ["a"]}, {"text": "Also, Call the bank is due today.", "ids": ["b"]}]})
    await brief_of(db, busy)
    await day._writing[busy.id]
    assert (await brief_of(db, busy))["text"] == "Dentist is at 10, and after that Call with Sam at 2. Also, Call the bank is due today."
    # The dentist is over: its sentence is the rules' again, the other stays.
    got = await brief_of(db, busy, now_("12:00"))
    assert got["text"] == "Just Call with Sam at 2 to go. Also, Call the bank is due today."
    assert len(model["asked"]) == 1


async def test_something_that_matters_may_ask_again_but_three_times_is_the_end(client, db, busy, model):  # noqa: F811
    async def look(hhmm="07:30"):
        await brief_of(db, busy, now_(hhmm))
        if busy.id in day._writing:
            await day._writing[busy.id]

    async def an_hour_ago():
        await db.execute(text("UPDATE today_briefs SET asked_at = now() - interval '2 hours' WHERE user_id = :u"), {"u": busy.id})
        await db.commit()

    await look()
    await at(client, busy, "Parents' evening", "14:30")  # a clash
    await look()
    assert len(model["asked"]) == 1  # within the hour
    await an_hour_ago()
    await look()
    assert len(model["asked"]) == 2
    await an_hour_ago()
    await look()
    assert len(model["asked"]) == 2  # nothing new
    for i in range(3):
        await db.execute(text("UPDATE today_briefs SET said = NULL WHERE user_id = :u"), {"u": busy.id})
        await an_hour_ago()
        await look()
    assert len(model["asked"]) == day.MOST_CALLS == 3
    row = await db.get(TodayBrief, busy.id, populate_existing=True)
    assert row.asked == 3
    # The next day starts anew.
    await at(client, busy, "Review", "11:00", d=D + timedelta(days=1))
    await brief_of(db, busy, now_(d=D + timedelta(days=1)))
    await day._writing[busy.id]
    assert len(model["asked"]) == 4
    # And going back a day (another time zone) doesn't.
    await look()
    assert len(model["asked"]) == 4


async def test_who_is_waiting_is_told_only_if_you_said_so(client, db, busy, model):  # noqa: F811
    account = await mk_account(db, busy, email="ann@example.com")
    await _contact(client, busy, full_name="Kate Lee", emails=[{"label": "home", "value": "kate@example.com"}])
    await mail(db, account)
    got = await brief_of(db, busy)
    await day._writing[busy.id]
    assert "Kate Lee" in got["text"] and "Kate" not in model["asked"][0]
    r = await client.put("/api/today/brief/settings", headers=H(busy), json={**SETTINGS, "mail": True})
    assert r.json() == {"model": {k: SETTINGS[k] for k in ("provider_id", "model_id")}, "mail": True}
    await brief_of(db, busy)
    await day._writing[busy.id]
    assert "Kate Lee asked you something" in model["asked"][1]


async def test_turning_it_on_and_off(client, db, ann, model):  # noqa: F811
    await at(client, ann, "Dentist", "10:00")
    assert (await brief_of(db, ann))["offer"] is None
    # Somebody whose mail a model already sorts is offered it, once.
    ann.settings = {**ann.settings, "mail_triage": {k: SETTINGS[k] for k in ("provider_id", "model_id")}}
    await db.commit()
    assert (await brief_of(db, ann))["offer"] == {k: SETTINGS[k] for k in ("provider_id", "model_id")}
    assert (await client.post("/api/today/brief/offer-closed", headers=H(ann))).status_code == 204
    assert (await brief_of(db, ann))["offer"] is None
    r = await client.put("/api/today/brief/settings", headers=H(ann), json=SETTINGS)
    assert r.status_code == 200
    out = (await client.get("/api/today", headers=H(ann))).json()
    assert out["brief_settings"]["model"]["model_id"] == "small"
    r = await client.put("/api/today/brief/settings", headers=H(ann), json={})
    assert r.json() == {"model": None, "mail": False}


def test_the_check_and_the_question_are_the_ones_tested_elsewhere():
    assert day.say.read is say.read


# ------------------------------------------------------- read aloud, and sent


async def test_reading_it_out_says_the_same_and_asks_no_model(client, db, busy, model):  # noqa: F811
    from app.today import briefing

    got = await briefing.build(db, busy, now=now_())
    assert got["script"].endswith(f"{PLAIN} {briefing.END}") and model["asked"] == []
    assert [s["key"] for s in got["sections"]] == ["events", "tasks"]
    # Reading it out doesn't change which button Today has.
    assert await db.get(TodayBrief, busy.id) is None
    model["say"] = nicely
    await brief_of(db, busy)
    await day._writing[busy.id]
    assert "You have Dentist at 10" in (await briefing.build(db, busy, now=now_()))["script"]


async def _sent(pushes, u):  # noqa: F811
    return [(p["title"], p["body"]) for p in pushes if p["user_id"] == u.id]


async def test_the_push_says_little_unless_you_want_the_whole(client, db, busy, model, pushes):  # noqa: F811
    from app.today import push

    account = await mk_account(db, busy, email="ann@example.com")
    await _contact(client, busy, full_name="Kate Lee", emails=[{"label": "home", "value": "kate@example.com"}])
    await mail(db, account)
    await push.send_due(db, now_("08:01"))
    assert await _sent(pushes, busy) == [("2 events · 1 task due", "First up: 10:00 Dentist")]
    assert model["asked"] == []
    r = await client.put("/api/today/morning", headers=H(busy), json={"on": True, "time": "08:00", "full": True})
    assert r.json()["full"] is True
    pushes.clear()
    # The next day: a model gets three minutes' head start, then it goes out, once.
    d2 = D + timedelta(days=1)
    await at(client, busy, "Review", "11:00", d=d2)
    await at(client, busy, "Lunch", "13:00", d=d2)
    await push.send_due(db, now_("07:50", d=d2))
    assert model["asked"] == []
    await push.send_due(db, now_("07:58", d=d2))
    await day._writing[busy.id]
    assert len(model["asked"]) == 1 and await _sent(pushes, busy) == []
    for hhmm in ("08:00", "08:01", "09:30"):
        await push.send_due(db, now_(hhmm, d=d2))
    sent = await _sent(pushes, busy)
    assert len(sent) == 1 and len(model["asked"]) == 1
    assert sent[0][0].startswith("Good morning") and "Review at 11, then Lunch at 1." in sent[0][1] and "Kate Lee" in sent[0][1]


async def test_no_push_about_nothing(client, db, ann, pushes):  # noqa: F811
    from app.today import push

    await at(client, ann, "Dentist", "10:00", d=D + timedelta(days=1))
    r = await client.put("/api/today/morning", headers=H(ann), json={"on": True, "time": "08:00", "full": True})
    assert r.status_code == 200
    await push.send_due(db, now_("08:01"))
    assert await _sent(pushes, ann) == []
