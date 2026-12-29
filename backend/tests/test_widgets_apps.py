"""The Habits, Month, Meals and Budget widgets' sections, and ticking a habit.

* someone without the app gets ``state: none``, not somebody else's;
* a habit ticked on the widget is logged on the day it showed, once however
  often it's sent; a counted one goes up by the tap; a deleted one is 404, and
  another person's file is too;
* the month has each day's colours, all-day events on their own dates, and
  only what's still to come as titles.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

from app.widgets import glance
from tests.test_notes_core import mk_user
from tests.test_widgets_glance import _device, client  # noqa: F401 — the fixture

NOW = datetime(2026, 12, 29, 2, 0, tzinfo=timezone.utc)


async def _file(db, user, kind: str, data: dict | None = None):
    from app.items import service

    row, _made = await service.open_app(db, user, kind)
    if data is not None:
        _row, doc = await service.primary_file(db, user, kind)
        doc.data = {**doc.data, **data}
    await db.commit()
    return row.id


def _habit(hid: str, **more) -> dict:
    return {"id": hid, "name": hid.title(), "start_date": "2026-12-01", "logs": [], **more}


async def test_nothing_set_up_says_so(db):
    ann = await mk_user(db, "ann")
    got = await glance.build(db, ann, ["habits", "month", "meals", "budget"], NOW)
    assert got["habits"] == {"state": "none"} and got["meals"] == {"state": "none"} and got["budget"] == {"state": "none"}
    assert got["month"]["days"] == {} and got["month"]["next"] == []


async def test_todays_habits_and_their_runs(db):
    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    day = NOW.astimezone(__import__("app.today.core", fromlist=["x"]).zone_of(ann)).date()
    logs = [{"day": (day - timedelta(days=i)).isoformat(), "value": 1} for i in (3, 2, 1)]
    await _file(db, ann, "habits", {"habits": [_habit("read", logs=logs), _habit("water", type="count", target=8, unit="glasses")]})
    got = (await glance.build(db, ann, ["habits"], NOW))["habits"]
    assert got["state"] == "ok" and got["day"] == day.isoformat() and got["left"] == 2
    read = next(h for h in got["habits"] if h["id"] == "read")
    assert read["icon"] == "book-open", "the phone draws the line picture, also for one that never chose one"
    assert read["said"].startswith("3 of ") and read["streak"] == 0 and not read["done"]
    assert datetime.fromisoformat(got["until"]) > NOW
    assert (await glance.build(db, bob, ["habits"], NOW))["habits"] == {"state": "none"}


async def test_ticking_a_habit_from_the_phone(client, db):  # noqa: F811
    from app.today import core

    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    auth = await _device(db, ann, ["widgets"])
    today = datetime.now(timezone.utc).astimezone(core.zone_of(ann)).date().isoformat()
    fid = str(await _file(db, ann, "habits", {"habits": [_habit("read"), _habit("water", type="count", target=2)]}))

    async def tap(who=auth, cid=None, **body):
        return await client.post("/api/widgets/habits/log", json={"client_id": cid or str(uuid.uuid4()), "file_id": fid, "day": today, **body}, auth=who)

    r = await tap(habit_id="read", done=True)
    assert r.status_code == 200, r.text
    assert r.json()["habit"] == {"id": "read", "day": today, "value": 1.0, "done": True}
    assert not (await tap(habit_id="read", done=False)).json()["habit"]["done"]

    same = str(uuid.uuid4())
    assert (await tap(habit_id="water", add=1, cid=same)).json()["habit"]["value"] == 1
    again = (await tap(habit_id="water", add=1, cid=same)).json()
    assert again["replayed"] and again["habit"]["value"] == 1
    assert (await tap(habit_id="water", add=1)).json()["habit"] == {"id": "water", "day": today, "value": 2.0, "done": True}

    assert (await tap(habit_id="gone", done=True)).status_code == 404
    assert (await tap(habit_id="read")).status_code == 422
    assert (await tap(await _device(db, bob, ["widgets"]), habit_id="read", done=True)).status_code == 404
    assert (await tap(await _device(db, ann, ["upload"]), habit_id="read", done=True)).status_code == 403


async def test_the_month_is_colours_and_the_next_few_things(db, monkeypatch):
    from datetime import date

    from app.today import core

    ann = await mk_user(db, "ann")

    async def found(_db, _user, first, last, tz):
        assert first <= date(2026, 12, 1) and last >= date(2027, 1, 31)
        ev = lambda t, s, e, c, a=False: {"event_id": t, "title": t, "start": s, "end": e, "all_day": a, "color": c}  # noqa: E731
        return [
            (ev("Trip", "2026-12-28", "2026-12-30", "#111111", True), date(2026, 12, 28), date(2026, 12, 30)),
            (ev("Gone", "2026-12-29T00:00:00Z", "2026-12-29T01:00:00Z", "#222222"), date(2026, 12, 29), date(2026, 12, 29)),
            (ev("Lunch", "2026-12-29T03:00:00Z", "2026-12-29T04:00:00Z", "#222222"), date(2026, 12, 29), date(2026, 12, 29)),
        ]

    monkeypatch.setattr(core, "occurrences_between", found)
    got = (await glance.build(db, ann, ["month"], NOW))["month"]
    assert got["days"] == {"2026-12-28": ["#111111"], "2026-12-29": ["#111111", "#222222"], "2026-12-30": ["#111111"]}
    assert [n["title"] for n in got["next"]] == ["Trip", "Lunch"]
    assert got["next"][0]["time"] is None and got["next"][1]["time"]


async def test_the_weeks_meals(db):
    from app.today import core

    ann = await mk_user(db, "ann")
    day = NOW.astimezone(core.zone_of(ann)).date()
    plan = [
        {"id": "a", "date": day.isoformat(), "slot": "dinner", "title": "Tacos"},
        {"id": "b", "date": (day + timedelta(days=2)).isoformat(), "slot": "lunch", "title": "Soup"},
        {"id": "c", "date": (day + timedelta(days=9)).isoformat(), "slot": "lunch", "title": "Later"},
    ]
    await _file(db, ann, "mealplan", {"plan": plan})
    got = (await glance.build(db, ann, ["meals"], NOW))["meals"]
    assert got["state"] == "ok" and len(got["days"]) == 7
    assert got["days"][0]["meals"][0]["title"] == "Tacos" and got["days"][2]["meals"][0]["slot"] == "lunch"
    assert not any(m["title"] == "Later" for d in got["days"] for m in d["meals"])
