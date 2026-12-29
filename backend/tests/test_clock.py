"""The Clock on all of a person's devices (``app/clock``).

* later changes win, and stopped wins for good, whatever each device's clock says;
* a device that was offline, or sends twice, does no harm;
* nobody sees anybody else's, administrators included, but a timer shared with a group;
* an alarm's routine is one of the person's own and never anything to do with a door.
"""
from __future__ import annotations

import uuid
from datetime import timedelta

import pytest

from app.clock import live
from tests.test_home import client  # noqa: F401
from tests.test_home_assistant import ALL, _home, _quiet
from tests.test_home_auto import _asked, _chain, _light, _make, _node, _save, _settled
from tests.test_home_pin import PIN, _set, _turn
from tests.test_maps_timeline import _hdr
from tests.test_notes_core import mk_user
from tests.test_widgets_glance import _device

PIXEL, TABLET = "aaaaaaaaaaaa", "bbbbbbbbbbbb"
MIN = 60_000


@pytest.fixture(autouse=True)
def told(monkeypatch):
    """Who was told to ask again, and which phone it came from."""
    out: list[tuple[set, str]] = []

    async def changed(ids, *, but=""):
        out.append((set(ids), but))

    monkeypatch.setattr(live, "changed", changed)
    return out


def T(left=5 * MIN, **more) -> dict:
    return {"id": str(uuid.uuid4()), "label": "Pasta", "total_ms": 10 * MIN, "left_ms": left, "device": PIXEL, **more}


def A(**more) -> dict:
    return {"id": str(uuid.uuid4()), "label": "Swim", "hour": 6, "minute": 30, "days": [1, 3], "device": PIXEL, **more}


async def say(client, who, device=PIXEL, **body) -> dict:  # noqa: F811
    r = await client.post("/api/clock/sync", headers=_hdr(who), json={"device": device, "device_name": {PIXEL: "Pixel", TABLET: "Tablet"}.get(device, ""), **body})
    assert r.status_code == 200, r.text
    return r.json()


async def see(client, who) -> dict:  # noqa: F811
    r = await client.get("/api/clock", headers=_hdr(who))
    assert r.status_code == 200, r.text
    return r.json()


async def test_a_timer_shows_on_every_device_with_the_time_it_has_left(client, db, told):  # noqa: F811
    ann = await mk_user(db, "ann")
    t = T()
    await say(client, ann, timers=[t])
    assert told == [({ann.id}, PIXEL)]
    got = (await say(client, ann, "web"))["timers"][0]
    assert got["label"] == "Pasta" and got["device"] == PIXEL and got["device_name"] == "Pixel" and got["owner"] == ""
    assert 5 * MIN - 5000 < got["left_ms"] <= 5 * MIN and not got["paused"]
    assert len(told) == 1  # only asking changes nothing
    # Paused on the web, 3 minutes left: the phone sees that.
    await say(client, ann, "web", timers=[{**t, "left_ms": 3 * MIN, "paused": True, "rev": got["rev"]}])
    got = (await say(client, ann))["timers"][0]
    assert got["paused"] and got["left_ms"] == 3 * MIN and got["device"] == PIXEL


async def test_stopping_wins_for_good_and_a_late_device_cant_bring_it_back(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    t = T()
    rev = (await say(client, ann, timers=[t]))["timers"][0]["rev"]
    got = await say(client, ann, "web", gone_timers=[{"id": t["id"], "rev": rev}])
    assert got["timers"] == [] and got["gone"] == [t["id"]]
    # The tablet was offline, and added a minute after that.
    got = await say(client, ann, TABLET, timers=[{**t, "left_ms": 6 * MIN, "rev": rev}])
    assert got["timers"] == [] and got["gone"] == [t["id"]]
    # Stopped before this server ever heard of it: the same.
    u = T()
    await say(client, ann, gone_timers=[{"id": u["id"]}])
    assert (await say(client, ann, TABLET, timers=[u]))["timers"] == []


async def test_between_two_changes_the_later_one_wins_not_the_one_that_arrives_last(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    a = A()
    rev = (await say(client, ann, alarms=[a]))["alarms"][0]["rev"]
    await say(client, ann, "web", alarms=[{**a, "hour": 7, "ago_ms": 0, "rev": rev}])
    # Made an hour ago without a connection, sent now.
    got = (await say(client, ann, TABLET, alarms=[{**a, "hour": 9, "ago_ms": 3_600_000, "rev": rev}]))["alarms"][0]
    assert got["hour"] == 7
    # The other way round: the later one, though it was made to an older version.
    got = (await say(client, ann, TABLET, alarms=[{**a, "hour": 9, "ago_ms": 0, "rev": rev}]))["alarms"][0]
    assert got["hour"] == 9


async def test_quick_changes_from_one_device_are_never_taken_in_the_wrong_order(client, db):  # noqa: F811
    """The first was slow to arrive, so it looks younger than the second."""
    ann = await mk_user(db, "ann")
    t = T()
    rev = (await say(client, ann, timers=[t]))["timers"][0]["rev"]
    got = (await say(client, ann, timers=[{**t, "left_ms": 6 * MIN, "ago_ms": 900, "rev": rev}]))["timers"][0]
    assert got["left_ms"] > 5 * MIN and got["rev"] == rev + 1


async def test_sent_twice_is_once_and_what_ran_out_goes(client, db, told):  # noqa: F811
    ann = await mk_user(db, "ann")
    t = T(left=-MIN)
    for _ in range(2):
        got = await say(client, ann, timers=[{**t, "ago_ms": 5000}])
    assert [x["id"] for x in got["timers"]] == [t["id"]] and got["timers"][0]["left_ms"] < -MIN + 1000
    assert (await say(client, ann, timers=[T(left=-20 * MIN)]))["timers"][0]["id"] == t["id"]  # long over: not taken in
    assert len((await see(client, ann))["timers"]) == 1


async def test_a_soft_timer_is_only_told_to_who_knows_it_and_is_over_by_itself(client, db):  # noqa: F811
    from sqlalchemy import select

    from app.clock.models import ClockTimer

    ann = await mk_user(db, "ann")
    t = T(90_000, device="web", soft=True)
    got = (await say(client, ann, "web", soft=True, timers=[t]))["timers"][0]
    assert got["soft"] is True
    # A phone from before would ring it like any other: it isn't told, nor that it's gone.
    old = await say(client, ann, PIXEL)
    assert old["timers"] == [] and old["gone"] == [] and old["devices"][0]["soft"] is False
    new = await say(client, ann, PIXEL, soft=True)
    assert new["timers"][0]["soft"] and new["devices"][0]["soft"] is True
    # A change from a device that says nothing about it leaves it soft.
    await say(client, ann, TABLET, timers=[{**t, "soft": None, "left_ms": 60_000, "rev": got["rev"]}])
    assert (await say(client, ann, "web", soft=True))["timers"][0]["soft"] is True
    # A minute after its sound it's no longer there, and doesn't fill up the list.
    late = T(-2 * MIN, device="web", soft=True)
    assert len((await say(client, ann, "web", soft=True, timers=[late]))["timers"]) == 1
    row = (await db.execute(select(ClockTimer).where(ClockTimer.id == uuid.UUID(late["id"])))).scalar_one()
    row.ends_at -= timedelta(minutes=30)
    await db.commit()
    await say(client, ann, "web", soft=True)
    assert (await db.execute(select(ClockTimer.id).where(ClockTimer.id == uuid.UUID(late["id"])))).first() is None


async def test_an_alarm_rings_on_a_phone_it_knows(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    assert (await say(client, ann, "web", alarms=[A()]))["alarms"] == []  # no such phone yet
    a = A(skip="2027-01-04", sound="birds")
    await say(client, ann)
    got = (await say(client, ann, "web", alarms=[a]))["alarms"][0]
    assert {k: got[k] for k in ("hour", "minute", "days", "on", "skip", "sound", "device_name")} == {
        "hour": 6, "minute": 30, "days": [1, 3], "on": True, "skip": "2027-01-04", "sound": "birds", "device_name": "Pixel"}
    for wrong in ({"hour": 24}, {"days": [0]}, {"device": "web"}, {"sound": "../x"}, {"label": "x" * 61}):
        r = await client.post("/api/clock/sync", headers=_hdr(ann), json={"device": PIXEL, "alarms": [A(**wrong)]})
        assert r.status_code == 422, wrong


async def test_a_page_thats_open_hears_of_a_new_phone(client, db, told):  # noqa: F811
    ann = await mk_user(db, "ann")
    await say(client, ann)
    assert told == [({ann.id}, PIXEL)]
    await say(client, ann)
    assert len(told) == 1  # once


async def test_cities(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    assert (await see(client, ann))["cities"] is None
    got = await say(client, ann, cities={"places": [{"zone": "Europe/London", "name": "London", "who": "Mum"}, {"zone": "Mars/Base", "name": "Base"}]})
    assert got["cities"]["places"] == [{"zone": "Europe/London", "name": "London", "who": "Mum"}]
    got = await say(client, ann, TABLET, cities={"places": [], "ago_ms": 60_000})
    assert len(got["cities"]["places"]) == 1


async def test_nobody_sees_anybody_elses_and_an_administrator_is_nobody(client, db, user):  # noqa: F811
    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    bob.role = "admin"
    await db.commit()
    t, a = T(), A()
    await say(client, ann, timers=[t], alarms=[a])
    empty = await see(client, bob)
    assert empty["timers"] == [] and empty["alarms"] == [] and empty["devices"] == [] and empty["gone"] == []
    # Bob naming Ann's timer makes, or stops, one of his own.
    await say(client, bob, gone_timers=[{"id": t["id"]}], gone_alarms=[{"id": a["id"]}])
    assert len((await see(client, ann))["timers"]) == 1 and len((await see(client, ann))["alarms"]) == 1
    assert (await client.get("/api/clock")).status_code == 401


async def test_the_phones_own_password_is_enough_and_one_for_something_else_isnt(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    assert (await client.post("/api/clock/sync", auth=await _device(db, ann, ["widgets"]), json={"device": PIXEL, "timers": [T()]})).status_code == 200
    assert (await client.get("/api/clock", auth=await _device(db, ann, ["maps"]))).status_code == 403


async def test_what_the_android_app_really_sends_is_understood(client, db):  # noqa: F811
    """Word for word from the app (``clock/ClockSync.kt``)."""
    ann = await mk_user(db, "ann")
    body = (
        '{"device": "2e9aa5880c40", "device_name": "Google sdk_gphone64_x86_64", "timers": [{"id": "65a9485e-9808-445f-8fcc-63413eec966c", "label": "Focus", '
        '"total_ms": 1500000, "left_ms": 848731, "paused": false, "device": "2e9aa5880c40", "group": null, "ago_ms": 651269, "rev": 0}], "alarms": [{"id": '
        '"00175ffb-187f-45c4-9638-3c2ee4548c2b", "label": "Early", "hour": 18, "minute": 41, "days": [], "on": true, "skip": null, "sound": "dawn", "routine": '
        '"33333333-3333-3333-3333-333333333333", "device": "2e9aa5880c40", "ago_ms": 22, "rev": 2}], "gone_timers": [], "gone_alarms": [], '
        '"cities": {"ago_ms": 809217, "rev": 0, "places": [{"zone": "Europe/London", "name": "London", "who": ""}]}}'
    )
    r = await client.post("/api/clock/sync", headers={**_hdr(ann), "Content-Type": "application/json"}, content=body)
    got = r.json()
    assert r.status_code == 200 and got["timers"][0]["left_ms"] <= 848731 and got["cities"]["places"][0]["name"] == "London"
    assert got["alarms"][0]["sound"] == "dawn" and got["alarms"][0]["routine"] == ""  # not one of theirs


async def test_what_the_web_page_really_sends_is_understood(client, db):  # noqa: F811
    """Word for word from the page (``frontend/src/clock/store.ts``): a timer of the browser's, and
    an alarm for the phone that has opened the Clock."""
    ann = await mk_user(db, "ann")
    phone = "aaaaaaaaaaaa"
    await say(client, ann, phone)
    body = (
        '{"device":"web","timers":[{"id":"c25b7634-5fce-4b61-8da7-bd66814f1fe6","label":"Eggs","total_ms":420000,"left_ms":420000,"paused":false,'
        '"device":"web","group":null,"ago_ms":0,"rev":0}],"alarms":[{"id":"bf1990ec-76c4-454d-96a1-db121b0f807a","label":"","hour":6,"minute":15,'
        '"days":[1,2,3,4,5],"on":true,"skip":null,"sound":"","routine":null,"device":"aaaaaaaaaaaa","ago_ms":0,"rev":0}],"gone_timers":[],"gone_alarms":[]}'
    )
    r = await client.post("/api/clock/sync", headers={**_hdr(ann), "Content-Type": "application/json"}, content=body)
    got = r.json()
    assert r.status_code == 200 and [(t["label"], t["device"]) for t in got["timers"]] == [("Eggs", "web")]
    assert [(a["hour"], a["minute"], a["days"], a["device"]) for a in got["alarms"]] == [(6, 15, [1, 2, 3, 4, 5], phone)]
    # And the phone gets both.
    seen = await say(client, ann, phone)
    assert len(seen["timers"]) == 1 and seen["alarms"][0]["device"] == phone


# ------------------------------------------------------------------ shared


async def _family(db, *people, name="Family"):
    from app.porch.models import PorchGroup, PorchGroupMember

    g = PorchGroup(name=name, created_by=people[0].id)
    db.add(g)
    await db.flush()
    db.add_all([PorchGroupMember(group_id=g.id, user_id=p.id) for p in people])
    await db.commit()
    return g


async def test_a_shared_timer_is_seen_by_its_group_with_whose_it_is_and_only_that(client, db, told):  # noqa: F811
    ann, bob, cat = await mk_user(db, "ann"), await mk_user(db, "bob"), await mk_user(db, "cat")
    g = await _family(db, ann, bob)
    assert "Family" in [x["name"] for x in (await see(client, ann))["groups"]]
    dinner = T(left=20 * MIN, label="Dinner", group=str(g.id))
    got = await say(client, ann, timers=[dinner, T(label="Secret")], alarms=[A()])
    assert told[-1] == ({ann.id, bob.id}, PIXEL)
    assert [(t["group_name"], t["owner"]) for t in got["timers"] if t["label"] == "Dinner"] == [("Family", "")]
    theirs = await see(client, bob)
    assert [(t["label"], t["owner"], t["device"], t["device_name"]) for t in theirs["timers"]] == [("Dinner", ann.username, "", "")]
    assert theirs["alarms"] == [] and theirs["devices"] == []
    assert (await see(client, cat))["timers"] == []
    # Bob can't stop it, or take it over.
    await say(client, bob, TABLET, gone_timers=[{"id": dinner["id"]}])
    assert len((await see(client, ann))["timers"]) == 2 and len((await see(client, bob))["timers"]) == 1
    # Ann stops it: gone for Bob, who is told.
    await say(client, ann, gone_timers=[{"id": dinner["id"]}])
    assert told[-1][0] == {ann.id, bob.id} and (await see(client, bob))["timers"] == []


async def test_leaving_the_group_or_a_block_ends_it_and_a_strangers_group_is_refused(client, db):  # noqa: F811
    from app.people import blocks
    from app.porch.models import PorchGroupMember

    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    ours, theirs = await _family(db, ann, bob), await _family(db, bob, name="Bob's")
    got = await say(client, ann, timers=[T(group=str(ours.id)), T(group=str(theirs.id))])
    assert sorted(t["group"] for t in got["timers"]) == ["", str(ours.id)]
    assert len((await see(client, bob))["timers"]) == 1
    await blocks.block(db, bob.id, ann.id)
    await db.commit()
    assert (await see(client, bob))["timers"] == []
    await blocks.unblock(db, bob.id, ann.id)
    await db.commit()
    assert len((await see(client, bob))["timers"]) == 1
    await db.delete(await db.get(PorchGroupMember, (ours.id, ann.id)))
    await db.commit()
    assert (await see(client, bob))["timers"] == []


async def test_deleting_someone_takes_their_clock_with_them(client, db):  # noqa: F811
    from sqlalchemy import func, select

    from app.clock.models import ClockAlarm, ClockPerson, ClockTimer

    ann = await mk_user(db, "ann")
    await say(client, ann, timers=[T()], alarms=[A()])
    await db.delete(ann)
    await db.commit()
    for m in (ClockTimer, ClockAlarm, ClockPerson):
        assert (await db.execute(select(func.count()).select_from(m))).scalar() == 0


# ------------------------------------------------------------------ the push


def test_only_a_phone_that_understands_it_is_sent_the_silent_push():
    assert live.takes_clock("PromptlyAndroid/1.22.1 (Android; Pixel; aaaaaaaaaaaa)")
    assert live.takes_clock("PromptlyAndroid/1.23.0 (Android; Pixel)")
    for old in ("PromptlyAndroid/1.22.0 (Android; Pixel)", "Mozilla/5.0 (Linux; Android 16) Chrome/140 Mobile", "", None):
        assert not live.takes_clock(old)


async def test_the_push_says_nothing_and_skips_the_phone_it_came_from(db, user, monkeypatch):
    from types import SimpleNamespace

    from app.notifications import dispatch

    seen = {}

    async def deliver(_db, uid, payload, *, only=None, vapid=None):
        rows = [SimpleNamespace(user_agent=f"PromptlyAndroid/1.23.0 (Android; Pixel; {i})") for i in (PIXEL, TABLET)]
        seen.update(uid=uid, text=payload.to_json(), to=[only(r) for r in rows])
        return {}

    monkeypatch.setattr(dispatch, "deliver", deliver)
    await live._push(user.id, PIXEL)
    assert seen["uid"] == user.id and seen["to"] == [False, True]
    assert seen["text"] == '{"title": "", "body": "", "category": "clock"}'


# ------------------------------------------------------------------ an alarm and the home


async def test_an_alarm_starts_a_routine_of_your_own_home(user, client, db):  # noqa: F811
    from tests.test_home_pin import _said_yes

    await _turn(client, user)
    prepared, home_id, box = await _home(client, user, ALL)
    made = await _make(client, user, home_id, "Good morning")
    assert (await _save(client, user, home_id, made["id"], graph=_chain(_asked(), _light("a", prepared)))).status_code == 200
    r = await client.get("/api/clock/routines", headers=_hdr(user))
    assert [x["name"] for x in r.json()["routines"]] == ["Good morning"]
    a = A(routine=made["id"])
    got = (await say(client, user, alarms=[a]))["alarms"][0]
    assert got["routine"] == made["id"] and got["routine_name"] == "Good morning"
    r, asked = await _said_yes(box, client.post(f"/api/clock/alarms/{a['id']}/rang", headers=_hdr(user), json={}))
    assert r.json() == {"started": True, "why": ""} and asked[0]["entity"] == "light.lamp"
    assert (await _settled(db, made["id"]))[0].trigger == "alarm"
    # Sent again after a lost answer, or long after: not a second time.
    assert (await client.post(f"/api/clock/alarms/{a['id']}/rang", headers=_hdr(user), json={})).json()["started"] is False
    assert (await client.post(f"/api/clock/alarms/{a['id']}/rang", headers=_hdr(user), json={"ago_ms": 3_600_000})).json()["started"] is False
    # Somebody else can't use it, or ring my alarm.
    bob = await mk_user(db, "bob")
    b = A(routine=made["id"])
    assert (await say(client, bob, alarms=[b]))["alarms"][0]["routine"] == ""
    assert (await client.post(f"/api/clock/alarms/{a['id']}/rang", headers=_hdr(bob), json={})).status_code == 404
    assert (await client.get("/api/clock/routines", headers=_hdr(bob))).json() == {"routines": []}
    assert _quiet(box)
    await box.hang_up()


@pytest.mark.parametrize(("entity", "action"), [("lock.front", "unlock"), ("lock.front", "lock"), ("cover.garage", "open"), ("cover.garage", "close")])
async def test_an_alarm_never_starts_anything_to_do_with_a_door(user, client, db, entity, action):  # noqa: F811
    from sqlalchemy import select

    from app.clock import routines
    from app.clock.models import ClockAlarm

    await _turn(client, user)
    prepared, home_id, box = await _home(client, user, ALL)
    await _set(client, user, home_id)
    made = await _make(client, user, home_id, "Let me in")
    step = _node("d", "home.device", box=prepared["box"]["id"], entity=entity, action=action, name="Front door")
    # Allowed with the home's PIN, as an automation: still not from an alarm.
    assert (await _save(client, user, home_id, made["id"], graph=_chain(_asked(), _light("a", prepared), step), pin=PIN)).status_code == 200
    assert (await client.get("/api/clock/routines", headers=_hdr(user))).json() == {"routines": []}
    a = A(routine=made["id"])
    assert (await say(client, user, alarms=[a]))["alarms"][0]["routine"] == ""
    # The routine gained the door after the alarm was set: looked at again when it rings.
    row = (await db.execute(select(ClockAlarm))).scalar_one()
    row.routine_id = uuid.UUID(made["id"])
    await db.commit()
    got = (await client.post(f"/api/clock/alarms/{a['id']}/rang", headers=_hdr(user), json={})).json()
    assert got["started"] is False and "never starts" in got["why"]
    assert _quiet(box)
    assert routines.WHY  # the words are kept with the rule
    await box.hang_up()


async def test_what_cant_be_checked_doesnt_run(user, client, db):  # noqa: F811
    """Its device is gone from the home, so what it does now can't be known."""
    await _turn(client, user)
    prepared, home_id, box = await _home(client, user, ALL)
    made = await _make(client, user, home_id, "Mornings")
    assert (await _save(client, user, home_id, made["id"], graph=_chain(_asked(), _light("a", prepared)))).status_code == 200
    a = A(routine=made["id"])
    await say(client, user, alarms=[a])
    from app.tasks.models import Task

    task = await db.get(Task, uuid.UUID(made["id"]), populate_existing=True)
    graph = {**task.flow_graph, "nodes": [{**n, "data": {**n["data"], "entity": "light.gone"}} if n["type"] == "home.device" else n for n in task.flow_graph["nodes"]]}
    task.flow_graph = graph
    await db.commit()
    got = (await client.post(f"/api/clock/alarms/{a['id']}/rang", headers=_hdr(user), json={})).json()
    assert got["started"] is False and "can't be checked" in got["why"]
    await box.hang_up()
