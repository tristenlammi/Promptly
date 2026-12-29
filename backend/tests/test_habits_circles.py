"""Habits as circles: one tap wherever the circle is, ticks from other apps,
one habit with the family, reminders with Done and Later, a repeating task that
becomes a habit and back, and "did my vitamins" in a chat."""
from __future__ import annotations

import copy
import uuid
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import select

from app.items import service
from app.items.kinds.habits import engine as E
from app.items.kinds.habits import follow, ideas, swap, together
from app.items.registry import get_spec
from tests.test_notes_core import H, client, mk_user, pushes  # noqa: F401 — fixtures

SPEC = get_spec("habits")
TZ = ZoneInfo("Europe/London")
NOW = datetime(2026, 6, 17, 8, 0, tzinfo=TZ)  # a Wednesday
TODAY = date(2026, 6, 17)


def hb(hid: str, **kw) -> dict:
    return {"id": hid, "name": kw.pop("name", hid.title()), "start_date": "2026-06-01", "logs": [], **kw}


def today_of(user, boundary: int = 0) -> date:
    return E.logical_today(datetime.now(service.zone_for(user)), boundary)


async def put(db, user, kind: str, data: dict):
    row, _made = await service.open_app(db, user, kind)
    row, doc, _a = await service.load(db, user, row.id, need="edit", lock=True)
    await service.save_data(db, user, row, doc, {**copy.deepcopy(doc.data), **data}, base_revision=None)
    await db.commit()
    return row.id


async def fresh(user, kind: str = "habits"):
    """The file as it's stored now."""
    from app.database import SessionLocal

    async with SessionLocal() as s:
        return (await service.primary_file(s, user, kind))[1]


async def get(_db, user, kind: str = "habits") -> dict:
    return (await fresh(user, kind)).data


async def act(db, user, name: str, args: dict, kind: str = "habits"):
    found = await service.primary_file(db, user, kind)
    row, doc, _a = await service.load(db, user, found[0].id, need="edit", lock=True)
    data, spec = copy.deepcopy(doc.data), get_spec(kind)
    out = await service.run_action(service.make_context(db, user, row.id, spec), spec, data, name, args)
    await service.save_data(db, user, row, doc, data, base_revision=None)
    await db.commit()
    return out


# ------------------------------------------------------------------- one tap


async def test_a_tap_ticks_adds_and_is_taken_back(db):
    ann = await mk_user(db, "ann")
    await put(db, ann, "habits", {"habits": [hb("read"), hb("water", type="count", target=3), hb("play", type="duration", target=10)]})
    one = (await act(db, ann, "tap_habit", {"habit": "read"})).result
    assert one["done"] and one["before"] is None
    assert not (await act(db, ann, "tap_habit", {"habit": "read"})).result["done"]
    for n in (1, 2, 3, 4):  # a count only goes up
        got = (await act(db, ann, "tap_habit", {"habit": "water"})).result
        assert got["value"] == n and got["done"] == (n >= 3)
    await act(db, ann, "put_back", {"habit": "water", "day": got["day"], "log": got["before"]})
    assert (await get(db, ann))["habits"][1]["logs"][0]["value"] == 3
    assert (await act(db, ann, "tap_habit", {"habit": "play"})).result["value"] == 10
    # A tap on a resting day: it's on again.
    await act(db, ann, "skip_habit", {"habits": ["read"]})
    again = (await act(db, ann, "tap_habit", {"habit": "read"})).result
    assert again["before"]["skipped"] and not again["done"]
    assert (await get(db, ann))["habits"][0]["logs"] == []


async def test_the_timer_runs_on_and_adds_its_minutes(db, client):
    ann = await mk_user(db, "ann")
    day = today_of(ann).isoformat()
    fid = await put(db, ann, "habits", {"habits": [hb("play", type="duration", target=20, logs=[{"day": day, "value": 5}])]})
    await act(db, ann, "time_habit", {"habit": "play", "do": "start"})
    row = (await client.get("/api/items/k/habits/row", headers=H(ann))).json()
    assert row["file_id"] == str(fid) and row["habits"][0]["timer"] and row["circles"] == []
    got = (await act(db, ann, "time_habit", {"habit": "play", "do": "stop"})).result
    assert got["minutes"] == 1 and got["before"]["value"] == 5
    assert (await get(db, ann))["habits"][0]["logs"][0]["value"] == 6
    # Stopped on another device already: nothing is added twice.
    assert (await act(db, ann, "time_habit", {"habit": "play", "do": "stop"})).result["minutes"] == 0


def test_thirty_days_never_start_again_from_nothing():
    logs = [{"day": (TODAY - timedelta(days=i)).isoformat(), "value": 1} for i in range(1, 41) if i not in (3, 4, 9, 20)]
    h = SPEC.validate({"habits": [hb("read", start_date="2026-05-01", logs=logs)]})["habits"][0]
    assert E.say_hits(h, TODAY) == "26 of the last 30 days"
    # Two misses in a row cost two days, no more; today joins once it's done.
    h["logs"].append({"day": TODAY.isoformat(), "value": 1, "skipped": False})
    assert E.hits(h, TODAY)["done"] == 26  # the 31st day back was done too
    new = SPEC.validate({"habits": [hb("new", start_date="2026-06-14", logs=[{"day": "2026-06-14", "value": 1}, {"day": "2026-06-16", "value": 1}])]})["habits"][0]
    assert E.say_hits(new, TODAY) == "2 of 3 days"


def test_smaller_at_weekends():
    h = SPEC.validate({"habits": [hb("read", type="duration", target=20, day_targets={"5": 10, "6": 10}, logs=[{"day": "2026-06-13", "value": 10}, {"day": "2026-06-12", "value": 10}])]})["habits"][0]
    st = dict(E.day_statuses(h, TODAY))
    assert st[date(2026, 6, 13)] == E.DONE and st[date(2026, 6, 12)] == E.MISSED
    assert "10 at weekends" in E.describe_goal(h)


# --------------------------------------------------------------------- ideas


def test_one_idea_and_it_can_be_made():
    logs = [{"day": d.isoformat(), "value": 20} for d in E.days(date(2026, 5, 18), date(2026, 6, 16)) if d.weekday() < 5]
    data = SPEC.validate({"habits": [hb("read", type="duration", target=20, start_date="2026-05-18", logs=logs), hb("walk", start_date="2026-05-18", logs=[{**x, "value": 1} for x in logs])]})
    got = ideas.idea_for(data["habits"][0], TODAY)
    assert got["button"] == "Make it 10 at weekends" and got["change"]["day_targets"] == {"5": 10, "6": 10}
    assert ideas.idea_for(data["habits"][1], TODAY)["button"] == "Weekdays only"
    sunday = date(2026, 6, 21)
    idea = ideas.sunday_idea(data, sunday)
    assert idea and ideas.sunday_idea(data, TODAY) is None
    data["settings"]["idea_week"] = idea["week"]
    assert ideas.sunday_idea(data, sunday) is None
    fine = SPEC.validate({"habits": [hb("w", start_date="2026-05-18", logs=[{"day": d.isoformat(), "value": 1} for d in E.days(date(2026, 5, 18), date(2026, 6, 16))])]})
    assert ideas.one_idea(fine, TODAY) is None


# ---------------------------------------------------- ticks from other apps


def _workout(day: date, wid: str = "w1") -> dict:
    return {"id": wid, "name": "Push", "date": day.isoformat(), "duration_s": 1800, "exercises": []}


async def test_a_workout_ticks_its_habit_and_a_no_stays_a_no(db):
    ann = await mk_user(db, "ann")
    day = today_of(ann)
    await put(db, ann, "habits", {"habits": [hb("train", start_date=(day - timedelta(days=5)).isoformat(), source={"rule": "workout"})]})
    await put(db, ann, "workout", {"workouts": [_workout(day)]})
    log = (await get(db, ann))["habits"][0]["logs"]
    assert [(x["day"], x["value"], x["src"]) for x in log] == [(day.isoformat(), 1, "workout")]
    rev = (await fresh(ann)).revision
    # The same workouts saved again: not a second tick, not even a save.
    await put(db, ann, "workout", {"workouts": [{**_workout(day), "notes": "good"}]})
    assert (await fresh(ann)).revision == rev
    # Unticked by hand: a change to that day's workouts doesn't tick it again.
    await act(db, ann, "tap_habit", {"habit": "train"})
    await put(db, ann, "workout", {"workouts": [_workout(day), _workout(day, "w2")]})
    h = (await get(db, ann))["habits"][0]
    assert not E.today_status(h, day)["done"] and h["logs"][0]["src"] == "off"


async def test_a_deleted_workout_takes_its_own_tick_only(db):
    ann = await mk_user(db, "ann")
    day = today_of(ann)
    yday = day - timedelta(days=1)
    start = (day - timedelta(days=5)).isoformat()
    await put(db, ann, "habits", {"habits": [hb("train", start_date=start, source={"rule": "workout"}, logs=[{"day": yday.isoformat(), "value": 1}])]})
    await put(db, ann, "workout", {"workouts": [_workout(day), _workout(yday, "w0")]})
    await put(db, ann, "workout", {"workouts": []})
    assert [x["day"] for x in (await get(db, ann))["habits"][0]["logs"]] == [yday.isoformat()]  # that one was theirs


async def test_protein_and_water_reach_their_goal_there(db):
    ann = await mk_user(db, "ann")
    day = today_of(ann)
    start = (day - timedelta(days=5)).isoformat()
    await put(db, ann, "habits", {"habits": [
        hb("protein", type="count", target=1, unit="g protein", start_date=start, source={"rule": "protein"}),
        hb("water", type="count", target=8, unit="glasses", start_date=start, source={"rule": "water"}),
    ]})
    from app.items.kinds.meals.science import targets_for

    meals = SPEC_M().template(service.make_context(db, ann, uuid.uuid4(), SPEC_M()))
    goal = targets_for(meals["targets"], day.isoformat())
    entry = {"id": "e1", "slot": meals["settings"]["meal_slots"][0]["id"], "name": "Chicken", "amount": 1, "unit": "serving", "n": {"kcal": 300, "protein": goal["protein"] - 5}}
    await put(db, ann, "meals", {"days": {day.isoformat(): {"entries": [entry], "water_ml": goal["water_ml"] / 2}}})
    protein, water = (await get(db, ann))["habits"]
    assert protein["target"] == goal["protein"] and protein["logs"][0]["value"] == round(goal["protein"] - 5)
    assert not E.today_status(protein, day)["done"] and water["logs"][0]["value"] == 4
    entry["n"]["protein"] = goal["protein"]
    await put(db, ann, "meals", {"days": {day.isoformat(): {"entries": [entry], "water_ml": goal["water_ml"]}}})
    protein, water = (await get(db, ann))["habits"]
    assert E.today_status(protein, day)["done"] and E.today_status(water, day)["done"]


def SPEC_M():  # noqa: N802
    return get_spec("meals")


async def test_a_journal_entry_steps_and_sleep(db):
    ann = await mk_user(db, "ann")
    day = today_of(ann)
    start = (day - timedelta(days=5)).isoformat()
    await put(db, ann, "habits", {"habits": [
        hb("write", start_date=start, source={"rule": "entry"}),
        hb("steps", type="count", target=8000, unit="steps", start_date=start, source={"rule": "steps"}),
        hb("sleep", start_date=start, source={"rule": "sleep", "target": 8}),
    ]})
    await put(db, ann, "journal", {"entries": [{"id": "e1", "date": day.isoformat(), "time": "09:00", "body": "Private words"}]})
    await put(db, ann, "health", {"readings": [
        {"id": "m1", "metric": "steps", "at": f"{day.isoformat()}T10:00", "value": 6000},
        {"id": "m2", "metric": "sleep", "at": f"{day.isoformat()}T07:00", "value": 7.5},
    ]})
    data = await get(db, ann)
    write, steps, sleep = data["habits"]
    assert E.today_status(write, day)["done"] and "Private" not in str(data)
    assert steps["logs"][0]["value"] == 6000 and sleep["logs"] == []  # 7.5 of 8 hours


async def test_a_lesson_and_bringing_in_what_was_there(db):
    ann = await mk_user(db, "ann")
    day = today_of(ann)
    await put(db, ann, "workout", {"workouts": [_workout(day - timedelta(days=i), f"w{i}") for i in (0, 2, 4, 50)]})
    fid = await put(db, ann, "habits", {"habits": [hb("study", start_date=day.isoformat(), source={"rule": "lesson"}), hb("train", start_date=day.isoformat(), source={"rule": "workout"})]})
    # A new habit picks up today straight away; earlier days only when asked.
    assert [x["day"] for x in (await get(db, ann))["habits"][1]["logs"]] == [day.isoformat()]
    row, doc, _a = await service.load(db, ann, fid, need="edit", lock=True)
    data = copy.deepcopy(doc.data)
    assert await follow.fill(db, ann, data, ["train"], days=30) == 2
    assert E.say_hits(data["habits"][1], day) == "3 of 5 days"
    await db.commit()
    await follow.happened(db, ann.id, "lesson", when=datetime.now(timezone.utc), minutes=12)
    await db.commit()
    assert (await get(db, ann))["habits"][0]["logs"][0]["src"] == "lesson"


async def test_after_midnight_belongs_to_the_evening_before():
    read = follow.day_reader(3, TZ)
    assert read("2026-06-18", "2026-06-18T01:30:00+01:00") == TODAY
    assert read("2026-06-18", "2026-06-18T08:00:00+01:00") == date(2026, 6, 18)
    assert read("2026-06-10", "2026-06-18T01:30:00+01:00") == date(2026, 6, 10)  # typed in later


async def test_nobody_elses_apps_tick_mine(db):
    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    day = today_of(ann)
    await put(db, ann, "habits", {"habits": [hb("train", start_date=day.isoformat(), source={"rule": "workout"})]})
    await put(db, bob, "workout", {"workouts": [_workout(day)]})
    assert (await get(db, ann))["habits"][0]["logs"] == []


# -------------------------------------------------------------- as a family


async def _circle(client, db):  # noqa: F811
    ann, bob, cat = [await mk_user(db, n) for n in ("ann", "bob", "cat")]
    day = today_of(ann)
    fid = await put(db, ann, "habits", {"habits": [hb("walk", name="Family walk", start_date=(day - timedelta(days=9)).isoformat()), hb("secret")]})
    r = await client.post(f"/api/items/k/habits/{fid}/together", headers=H(ann), json={"habit": "walk", "people": [str(bob.id)]})
    assert r.status_code == 200, r.text
    return ann, bob, cat, day, r.json()["circle"]


async def test_one_habit_together_and_nothing_else(client, db, pushes):  # noqa: F811
    ann, bob, cat, day, cid = await _circle(client, db)
    assert any(p["title"] == "Family walk" for p in pushes)
    seen = (await client.get("/api/items/k/habits/around", headers=H(bob))).json()
    assert [i["name"] for i in seen["invites"]] == ["Family walk"] and seen["circles"] == []
    # Before they say yes nothing is shared, and nobody else can walk in.
    assert (await client.post(f"/api/items/k/habits/together/{cid}/join", headers=H(cat), json={})).status_code == 400
    r = await client.post(f"/api/items/k/habits/together/{cid}/join", headers=H(bob), json={})
    assert r.status_code == 200, r.text
    mine = (await get(db, bob))["habits"][0]
    assert mine["name"] == "Family walk" and mine["circle_id"] == cid

    await act(db, bob, "tap_habit", {"habit": mine["id"]})
    around = (await client.get("/api/items/k/habits/around", headers=H(ann))).json()
    circle = around["circles"][0]
    assert [(p["you"], p["today"]) for p in circle["people"]] == [(True, False), (False, True)] and circle["everyone"] == []
    assert "secret" not in str(around).lower()
    await act(db, ann, "tap_habit", {"habit": "walk"})
    circle = (await client.get("/api/items/k/habits/around", headers=H(ann))).json()["circles"][0]
    assert circle["everyone"] == [day.isoformat()] and circle["everyone_30"] == 1
    # Undone is undone for everyone.
    await act(db, bob, "tap_habit", {"habit": mine["id"]})
    circle = (await client.get("/api/items/k/habits/around", headers=H(ann))).json()["circles"][0]
    assert circle["everyone"] == [] and [p["today"] for p in circle["people"]] == [True, False]
    assert (await client.get("/api/items/k/habits/around", headers=H(cat))).json()["circles"] == []


async def test_who_missed_a_day_is_never_said(client, db):  # noqa: F811
    ann, bob, _cat, day, cid = await _circle(client, db)
    bobs = (await client.post(f"/api/items/k/habits/together/{cid}/join", headers=H(bob), json={})).json()["habit"]
    # Bob ticks days before he joined, and a day only Ann did stays unsaid.
    await act(db, bob, "log_habit", {"habit": bobs, "day": (day - timedelta(days=1)).isoformat()})
    await act(db, ann, "log_habit", {"habit": "walk", "day": (day - timedelta(days=1)).isoformat()})
    r = (await client.get("/api/items/k/habits/around", headers=H(ann))).json()["circles"][0]
    yesterday = (day - timedelta(days=1)).isoformat()
    assert yesterday not in str(r)
    assert set(r) == {"id", "name", "mine", "people", "everyone", "everyone_30"}
    assert all(set(p) <= {"id", "username", "name", "avatar_url", "color", "joined", "you", "today"} for p in r["people"])


async def test_leaving_taking_off_and_a_made_up_circle(client, db):  # noqa: F811
    ann, bob, cat, _day, cid = await _circle(client, db)
    bobs = (await client.post(f"/api/items/k/habits/together/{cid}/join", headers=H(bob), json={})).json()["habit"]
    # Writing somebody's circle into your own file gets you nothing.
    await put(db, cat, "habits", {"habits": [hb("walk", circle_id=cid)]})
    assert (await client.get("/api/items/k/habits/around", headers=H(cat))).json()["circles"] == []
    # Bob can't take Ann off; Ann can take Bob off, and he can't come back by himself.
    assert (await client.delete(f"/api/items/k/habits/together/{cid}?who={ann.id}", headers=H(bob))).status_code == 400
    # Stopping the habit leaves the circle; bringing it back joins again.
    await act(db, bob, "archive_habit", {"habit": bobs})
    assert len((await client.get("/api/items/k/habits/around", headers=H(ann))).json()["circles"][0]["people"]) == 1
    await act(db, bob, "archive_habit", {"habit": bobs, "archived": False})
    assert len((await client.get("/api/items/k/habits/around", headers=H(ann))).json()["circles"][0]["people"]) == 2
    assert (await client.delete(f"/api/items/k/habits/together/{cid}?who={bob.id}", headers=H(ann))).status_code == 200
    await act(db, bob, "tap_habit", {"habit": bobs})
    assert len((await client.get("/api/items/k/habits/around", headers=H(ann))).json()["circles"][0]["people"]) == 1
    assert (await client.get("/api/items/k/habits/around", headers=H(bob))).json()["circles"] == []


async def test_together_is_for_who_lives_here(client, db, pushes):  # noqa: F811
    async def lives(user, yes: bool) -> None:
        user.lives_here = yes
        await db.commit()

    async def around(user) -> dict:
        return (await client.get("/api/items/k/habits/around", headers=H(user))).json()

    async def offered(user, q: str = "") -> set[str]:
        got = (await client.get("/api/people/search", params={"q": q, "home": True}, headers=H(user))).json()["people"]
        return {p["user"]["id"] for p in got}

    ann, bob, cat, day, cid = await _circle(client, db)
    gus = await mk_user(db, "gus")
    await lives(gus, False)
    fid = (await service.primary_file(db, ann, "habits"))[0].id
    ask = lambda who, f, people: client.post(f"/api/items/k/habits/{f}/together", headers=H(who), json={"habit": "walk", "people": [str(p.id) for p in people]})  # noqa: E731

    # A guest isn't offered, by name either, and is offered nobody.
    assert await offered(ann) >= {str(bob.id), str(cat.id)} and str(gus.id) not in await offered(ann)
    assert await offered(ann, "gus") == set() and await offered(gus) == set()
    # Asked anyway: no. With somebody who lives here, only they are asked.
    n = len(pushes)
    no = await ask(ann, fid, [gus])
    assert no.status_code == 400 and "lives here" in no.json()["detail"] and len(pushes) == n
    assert (await ask(ann, fid, [gus, cat])).status_code == 200
    assert (await around(gus))["invites"] == [] and len((await around(cat))["invites"]) == 1
    # A guest starts none, and their habit isn't marked as if they had.
    own = await put(db, gus, "habits", {"habits": [hb("walk")]})
    assert (await ask(gus, own, [ann])).status_code == 400
    assert not (await get(db, gus))["habits"][0].get("circle_id") and (await around(gus))["circles"] == []

    # Cat moves out before answering: nothing to say yes to, until they're back.
    await lives(cat, False)
    assert (await around(cat))["invites"] == []
    assert (await client.post(f"/api/items/k/habits/together/{cid}/join", headers=H(cat), json={})).status_code == 400
    await lives(cat, True)
    assert len((await around(cat))["invites"]) == 1

    # Bob is in it and moves out: still in it, their days still count, and they ask nobody.
    bobs = (await client.post(f"/api/items/k/habits/together/{cid}/join", headers=H(bob), json={})).json()["habit"]
    await lives(bob, False)
    await act(db, bob, "tap_habit", {"habit": bobs})
    await act(db, ann, "tap_habit", {"habit": "walk"})
    circle = (await around(ann))["circles"][0]
    assert next(p for p in circle["people"] if p["id"] == str(bob.id))["today"] and (await around(bob))["circles"][0]["everyone"] == [day.isoformat()]
    file = (await service.primary_file(db, bob, "habits"))[0].id
    r = await client.post(f"/api/items/k/habits/{file}/together", headers=H(bob), json={"habit": bobs, "people": [str(cat.id)]})
    assert r.status_code == 400
    # They stop it: the habit stays theirs, and coming back is for who lives here.
    await act(db, bob, "archive_habit", {"habit": bobs})
    await act(db, bob, "archive_habit", {"habit": bobs, "archived": False})
    assert (await around(bob))["circles"] == [] and len((await get(db, bob))["habits"]) == 1


async def test_who_moved_out_can_be_taken_off(client, db):  # noqa: F811
    ann, bob, _cat, _day, cid = await _circle(client, db)
    await client.post(f"/api/items/k/habits/together/{cid}/join", headers=H(bob), json={})
    bob.lives_here = False
    await db.commit()
    assert (await client.delete(f"/api/items/k/habits/together/{cid}?who={bob.id}", headers=H(ann))).status_code == 200
    assert (await client.get("/api/items/k/habits/around", headers=H(bob))).json()["circles"] == []


async def test_joining_with_a_habit_i_already_have(client, db):  # noqa: F811
    _ann, bob, _cat, _day, cid = await _circle(client, db)
    await put(db, bob, "habits", {"habits": [hb("stroll")]})
    r = await client.post(f"/api/items/k/habits/together/{cid}/join", headers=H(bob), json={"habit": "stroll"})
    assert r.json()["habit"] == "stroll" and len((await get(db, bob))["habits"]) == 1


# --------------------------------------------------------- Done and Later


async def test_done_and_later_on_a_reminder(client, db, pushes):  # noqa: F811
    from app.items.loops import send_due
    from app.items.models import ItemReminder

    ann = await mk_user(db, "ann")
    day = today_of(ann)
    fid = await put(db, ann, "habits", {"habits": [hb("water", type="count", target=8, unit="glasses", reminders=["23:59"], start_date=day.isoformat())]})
    rem = (await db.execute(select(ItemReminder).where(ItemReminder.file_id == fid).order_by(ItemReminder.due_at))).scalars().first()
    rem.due_at = datetime.now(timezone.utc) - timedelta(minutes=1)
    await db.commit()
    pushes.clear()
    assert await send_due(db) >= 1
    push = next(p for p in pushes if p["title"] == "Water")
    assert push["body"] == "8 glasses today"
    buttons = push["extra"]["actions"]
    assert [b["title"] for b in buttons] == ["Done", "Later"]
    r = await client.post("/api/notifications/action", json={"token": buttons[1]["token"]})
    assert r.status_code == 200 and "hour" in r.json()["message"]
    r = await client.post("/api/notifications/action", json={"token": buttons[0]["token"]})
    assert r.status_code == 200, r.text
    assert (await get(db, ann))["habits"][0]["logs"][0]["value"] == 1  # one more, not all eight

    # "Later" comes back only while it's still open.
    later = (await db.execute(select(ItemReminder).where(ItemReminder.key.startswith("snooze:")))).scalars().one()
    await act(db, ann, "log_habit", {"habit": "water", "value": 8})
    later = await db.get(ItemReminder, later.id)
    later.due_at = datetime.now(timezone.utc) - timedelta(minutes=1)
    await db.commit()
    pushes.clear()
    await send_due(db)
    assert not [p for p in pushes if p["title"] == "Water"]


# -------------------------------------------------------- a task and a habit


def _task(tid="t1", **kw) -> dict:
    return {"id": tid, "title": "Stretch", "list_id": "inbox", "due": "2026-06-17", "repeat": {"freq": "daily"}, "notes": "On the mat", "steps": [], **kw}


def _done(day: str, tid="t1", due=None) -> dict:
    return {"id": f"d{day}", "task_id": tid, "title": "Stretch", "list_id": "inbox", "at": f"{day}T19:30:00+01:00", "due": due or day}


@pytest.mark.parametrize(
    ("repeat", "schedule"),
    [
        ({"freq": "daily"}, {"kind": "daily"}),
        ({"freq": "daily", "interval": 3}, {"kind": "every_n_days", "every": 3}),
        ({"freq": "weekly", "weekdays": [0, 3]}, {"kind": "weekdays", "days": [0, 3]}),
        ({"freq": "weekly"}, {"kind": "weekdays", "days": [2]}),
        ({"freq": "weekly", "interval": 2}, {"kind": "every_n_days", "every": 14}),
        ({"freq": "monthly"}, {"kind": "per_month", "times": 1}),
    ],
)
def test_the_days_of_a_task_become_the_days_of_a_habit(repeat, schedule):
    task = get_spec("tasks").validate({"tasks": [_task(repeat=repeat)]})["tasks"][0]
    assert swap.schedule_of(task, TODAY)[0] == schedule


def test_a_task_that_repeats_another_way_stays_a_task():
    from app.items.spec import ActionError

    for rep in ({"freq": "yearly"}, {"freq": "weekly", "interval": 2, "weekdays": [0, 3]}, {"freq": "monthly", "interval": 2}):
        task = get_spec("tasks").validate({"tasks": [_task(repeat=rep)]})["tasks"][0]
        with pytest.raises(ActionError, match="stays a task"):
            swap.schedule_of(task, TODAY)


async def test_a_task_becomes_a_habit_and_back_with_its_ticks(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    day = today_of(ann)

    def d(n: int) -> str:
        return (day - timedelta(days=n)).isoformat()

    task = _task(due=d(0), time="19:00", alerts=[0])
    tid = await put(db, ann, "tasks", {"tasks": [task], "log": [_done(d(5)), _done(d(3)), _done(d(1))]})
    before = (await get(db, ann, "tasks"))["tasks"][0]
    r = await client.post("/api/items/k/habits/from-task", headers=H(ann), json={"file_id": str(tid), "task": "t1"})
    assert r.status_code == 200, r.text
    got = r.json()
    assert got["days"] == 3 and (await get(db, ann, "tasks"))["tasks"] == []
    h = next(x for x in (await get(db, ann))["habits"] if x["id"] == got["habit"])
    assert [x["day"] for x in h["logs"]] == [d(5), d(3), d(1)] and h["reminders"] == ["19:00"] and h["time_of_day"] == "evening"
    assert E.say_hits(h, day) == "3 of 5 days"
    # It isn't in the trash as well: the habit is where it went.
    assert (await client.get("/api/trash", headers=H(ann))).json().get("entries", []) == [] or "Stretch" not in (await client.get("/api/trash", headers=H(ann))).text

    await act(db, ann, "tap_habit", {"habit": h["id"]})
    r = await client.post(f"/api/items/k/habits/{got['file_id']}/to-task", headers=H(ann), json={"habit": h["id"]})
    assert r.status_code == 200, r.text
    tasks = await get(db, ann, "tasks")
    back = tasks["tasks"][0]
    same = {k: v for k, v in before.items() if k not in ("due",)}
    assert {k: back[k] for k in same} == same and back["due"] == (day + timedelta(days=1)).isoformat()  # today's was done
    assert sorted(x["due"] for x in tasks["log"]) == [d(5), d(3), d(1), d(0)]
    assert E.active(await get(db, ann)) == []

    # And once more: the same habit wakes up, with every day still there.
    r = await client.post("/api/items/k/habits/from-task", headers=H(ann), json={"file_id": str(tid), "task": "t1"})
    assert r.json()["habit"] == h["id"] and r.json()["days"] == 4
    assert len((await get(db, ann))["habits"]) == 1


async def test_a_habit_becomes_a_task(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    day = today_of(ann)
    fid = await put(db, ann, "habits", {"habits": [
        hb("read", type="duration", target=20, reminders=["20:00"], start_date=day.isoformat(), logs=[]),
        hb("gym", schedule={"kind": "per_week", "times": 3}), hb("smoke", type="avoid"),
    ]})
    r = await client.post(f"/api/items/k/habits/{fid}/to-task", headers=H(ann), json={"habit": "read"})
    assert r.status_code == 200, r.text
    t = (await get(db, ann, "tasks"))["tasks"][0]
    assert t["title"] == "Read, 20 minutes" and t["repeat"]["freq"] == "daily" and t["time"] == "20:00" and t["due"] == day.isoformat()
    for hid in ("gym", "smoke"):
        assert (await client.post(f"/api/items/k/habits/{fid}/to-task", headers=H(ann), json={"habit": hid})).status_code == 400
    # Somebody else's files are never reachable.
    bob = await mk_user(db, "bob")
    assert (await client.post(f"/api/items/k/habits/{fid}/to-task", headers=H(bob), json={"habit": "gym"})).status_code == 404


async def test_a_deleted_habit_is_in_the_trash_and_comes_back(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    await put(db, ann, "habits", {"habits": [hb("read", name="Read a book", logs=[{"day": "2026-06-05", "value": 1}])]})
    await act(db, ann, "delete_habit", {"habit": "read"})
    trash = (await client.get("/api/trash", headers=H(ann))).json()
    rows = [x for v in trash.values() if isinstance(v, list) for x in v if isinstance(x, dict) and x.get("title") == "Read a book"]
    assert rows, trash


# ------------------------------------------------------------- said in a chat


def ctx(db, u, turn=None):  # noqa: ANN001
    from app.chat.tools.base import ToolContext, TurnState

    t = TurnState()
    t.update(turn or {})
    return ToolContext(db=db, user=u, conversation_id=uuid.uuid4(), user_message_id=uuid.uuid4(), turn=t)


async def _four(db):
    ann = await mk_user(db, "ann")
    start = (today_of(ann) - timedelta(days=20)).isoformat()
    await put(db, ann, "habits", {"habits": [
        hb("vit", name="Take vitamins", start_date=start), hb("water", name="Drink water", type="count", target=8, unit="glasses", start_date=start),
        hb("read", name="Read", type="duration", target=20, start_date=start), hb("run", name="Run", start_date=start),
    ]})
    return ann


async def test_did_my_vitamins_and_two_glasses_of_water(db):
    from app.chat.tools.base import HoldForApproval, ToolError
    from app.chat.tools.habits import MyHabitsTool, take_back

    ann = await _four(db)
    tool = MyHabitsTool()
    out = await tool.run(ctx(db, ann), {"do": "done", "habits": [{"habit": "vitamins"}, {"habit": "water", "amount": 2}]})
    assert out.meta["summary"] == "Ticked Take vitamins and Drink water 2 of 8 glasses"
    await tool.run(ctx(db, ann), {"do": "done", "habits": [{"habit": "glasses", "amount": 1}]})
    vit, water, *_ = (await get(db, ann))["habits"]
    assert vit["logs"][0]["value"] == 1 and water["logs"][0]["value"] == 3
    # "Undo": the days as they were.
    await take_back(db, ann, out.meta["take_back"])
    await db.commit()
    vit, water, *_ = (await get(db, ann))["habits"]
    assert vit["logs"] == [] and water["logs"] == []
    # After reading a page or a mail, it asks first.
    with pytest.raises(HoldForApproval):
        await tool.run(ctx(db, ann, {"untrusted": True}), {"do": "done", "habits": [{"habit": "vitamins"}]})
    with pytest.raises(ToolError, match="Take vitamins"):
        await tool.run(ctx(db, ann), {"do": "done", "habits": [{"habit": "piano"}]})
    await tool.run(ctx(db, ann), {"do": "done", "habits": [{"habit": "went running"}], "day": "yesterday"})
    assert (await get(db, ann))["habits"][3]["logs"][0]["day"] == (today_of(ann) - timedelta(days=1)).isoformat()


async def test_rest_and_an_offer_with_a_button(db):
    from app.chat import holds
    from app.chat.tools.base import HoldForApproval
    from app.chat.tools.habits import MyHabitsTool

    ann = await _four(db)
    tool, day = MyHabitsTool(), today_of(ann)
    await tool.run(ctx(db, ann), {"do": "rest", "until": (day + timedelta(days=2)).isoformat(), "why": "sick"})
    assert all(E.is_skipped(E.logs_by_day(h).get(day)) for h in (await get(db, ann))["habits"])
    await tool.run(ctx(db, ann), {"do": "back"})
    assert all(h["logs"] == [] for h in (await get(db, ann))["habits"])

    how = await tool.run(ctx(db, ann), {"do": "how", "habits": [{"habit": "read"}]})
    assert "do=offer" in how.content and "Make it 10" in how.content
    offer = {"do": "offer", "habits": [{"habit": "read"}], "say": "Shall we make it 10 minutes?", "button": "Make it 10", "change": {"target": 10}}
    with pytest.raises(HoldForApproval):
        await tool.run(ctx(db, ann), offer)
    args, problem = await holds.settle(db, ann, "my_habits", offer, {})
    assert problem is None
    asked, problem = await holds.ask(db, ann, "my_habits", args)
    assert asked == "Shall we make it 10 minutes?" and holds.meta_for("my_habits", args, asked, spoken=False, outside=False)["yes"] == "Make it 10"
    await tool.run(ctx(db, ann, {"user_approved": True}), args)
    assert (await get(db, ann))["habits"][2]["target"] == 10


async def test_by_voice_a_tick_is_straight_away_and_the_rest_asks(db):
    from app.talk import lists

    ann = await mk_user(db, "ann")
    assert await lists.quick(ann, {"do": "done"}, "my_habits") and not await lists.quick(ann, {"do": "change"}, "my_habits")
    assert lists.added_line({"summary": "Ticked Read", "take_back": {"habits": "x", "days": []}}) == "Ticked Read. Say undo to take it back."


# ------------------------------------------------------- beside the tasks


async def test_the_circles_beside_the_tasks(db):
    from app.today.core import habits_section

    ann = await _four(db)
    day = today_of(ann)
    data = await get(db, ann)
    data["habits"][3].update(schedule={"kind": "per_week", "days": [], "times": 1, "every": 2}, in_tasks=False)
    sec = habits_section(uuid.uuid4(), data, datetime.now(service.zone_for(ann)))
    by = {h["id"]: h for h in sec["habits"]}
    assert by["run"]["in_tasks"] is False and by["water"]["target"] == 8 and by["vit"]["must"]
    # Once a week with days to spare is there to tap, but isn't "to go".
    if day.weekday() < 6:
        assert not by["run"]["must"] and sec["left"] == 3


def test_together_has_no_ai():
    """What others did is never in anything the assistant reads."""
    import inspect

    from app.chat.tools import habits as tool
    from app.items.kinds.habits import brief, text

    assert not any("together" in inspect.getsource(m).split('"""', 2)[-1].replace("done together", "") for m in (tool, text)) and "can't see the others" in brief.AI_BRIEF
    assert together.Refused
