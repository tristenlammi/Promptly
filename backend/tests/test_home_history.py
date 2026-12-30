"""What a device said before now (``app/home/history.py``): the graphs on the
Home page.

What this protects: only people in the home get one, only of a device it
shows, and never more than a month; Home Assistant is asked as little as can
be; what's drawn is what was said, with a gap where it wasn't answering."""
from __future__ import annotations

import asyncio
import time
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from app.home import ha, history
from tests.fake_home_assistant import a_house, device, entry, state, until
from tests.test_home import _turn_on, client  # noqa: F401
from tests.test_home_connect import _connected, house  # noqa: F401
from tests.test_maps_timeline import _hdr, _other

FRIDGE = "sensor.fridge_temperature"
H = 3600


@pytest.fixture(autouse=True)
def _nothing_kept():
    history.forget()
    yield
    history.forget()


def _asked(fake, kind="history/history_during_period") -> list[dict]:
    return [m for m in fake.got if m["type"] == kind]


async def _look(client, who, home_id, box_id, entity, span="day"):  # noqa: F811
    return await client.get(f"/api/home/{home_id}/boxes/{box_id}/history/{entity}?range={span}", headers=_hdr(who))


async def test_a_day_is_what_it_said_with_its_lowest_and_highest_and_a_gap(user, client, house):  # noqa: F811
    fake, now = a_house(), time.time()
    fake.past[FRIDGE] = [(now - 30 * H, "4.0"), (now - 20 * H, "3.2"), (now - 12 * H, "unavailable"), (now - 11 * H, "6.5"), (now - 1 * H, "4.0")]
    await _turn_on(client, user)
    home_id, box_id = await _connected(client, user, await house(fake))
    r = await _look(client, user, home_id, box_id, FRIDGE)
    assert r.status_code == 200, r.text
    got = r.json()
    assert (got["kind"], got["range"], got["step"]) == ("line", "day", 0)
    assert got["low"][1] == 3.2 and got["high"][1] == 6.5
    pts = got["points"]
    assert pts[0] == [got["start"], 4.0] and pts[-1] == [got["end"], 4.1]  # …and what it says now
    assert [p for p in pts if p[1] is None] == [[round(now - 12 * H), None]]
    # It was 4.0 until it was 3.2: not a slope of four hours.
    at = pts.index([round(now - 20 * H), 3.2])
    assert pts[at - 1][1] == 4.0 and pts[at][0] - pts[at - 1][0] == history.RAMP_S
    # Asked for that one thing alone, and only what changed.
    assert [m["entity_ids"] for m in _asked(fake)] == [[FRIDGE]] and _asked(fake)[0]["no_attributes"] is True


async def test_two_people_and_two_looks_are_one_question(user, client, house, db):  # noqa: F811
    fake = a_house()
    fake.past[FRIDGE] = [(time.time() - 5 * H, "4.0")]
    await _turn_on(client, user)
    home_id, box_id = await _connected(client, user, await house(fake))
    kim = await _other(db)
    assert (await client.post(f"/api/home/{home_id}/members", headers=_hdr(user), json={"username": kim.username})).status_code == 200
    from app.home import relay

    seen = await asyncio.gather(*(history.look(uuid.UUID(box_id), FRIDGE, "day") for _ in range(4)))
    assert all(s == seen[0] for s in seen) and not history._flying
    assert (await _look(client, kim, home_id, box_id, FRIDGE)).status_code == 200
    assert len(_asked(fake)) == 1
    # A stranger and an administrator get nothing, however fresh it is.
    sam = await _other(db)
    assert (await _look(client, sam, home_id, box_id, FRIDGE)).status_code == 404
    # Disconnected: it's forgotten.
    assert (await client.delete(f"/api/home/{home_id}/boxes/{box_id}", headers=_hdr(user))).status_code == 200
    assert not history._kept and relay.ready(uuid.UUID(box_id)) is None


async def test_a_week_and_a_month_use_the_averages_when_there_are_any(user, client, house):  # noqa: F811
    fake, now = a_house(), time.time()
    hour = now - now % H
    fake.averages[(FRIDGE, "hour")] = [{"start": hour - n * H, "mean": 4 + n / 100, "min": 3.0, "max": 5.5} for n in range(100, 0, -1) if n not in (50, 51, 52, 53)]
    fake.averages[(FRIDGE, "day")] = [{"start": hour - n * 24 * H, "mean": 4.2, "min": 2.0 if n == 9 else 3.0, "max": 5.5} for n in range(20, 0, -1)]
    await _turn_on(client, user)
    home_id, box_id = await _connected(client, user, await house(fake))
    week = (await _look(client, user, home_id, box_id, FRIDGE, "week")).json()
    assert week["step"] == H and week["from"] == round(hour - 100 * H) > week["start"]
    assert [p[1] for p in week["points"]].count(None) == 1  # the hours that are missing are a gap
    month = (await _look(client, user, home_id, box_id, FRIDGE, "month")).json()
    assert month["step"] == 24 * H and month["low"] == [round(hour - 9 * 24 * H), 2.0] and len(month["points"]) == 20
    assert not _asked(fake)


async def test_with_no_averages_a_month_is_what_there_is(user, client, house):  # noqa: F811
    """A sensor with no state_class: ten days of changes at most, asked for a day at a time."""
    fake, now = a_house(), time.time()
    fake.past["sensor.study_a"] = [(now - 3 * 24 * H + n * H, str(20 + n % 4)) for n in range(72)]
    await _turn_on(client, user)
    home_id, box_id = await _connected(client, user, await house(fake))
    got = (await _look(client, user, home_id, box_id, "sensor.study_a", "month")).json()
    assert got["step"] == 4 * H and got["low"][1] == 20 and got["high"][1] == 23
    assert abs(got["from"] - (now - 3 * 24 * H)) <= 4 * H
    assert all(20 <= p[1] <= 23 for p in got["points"])
    assert len(_asked(fake)) <= 5
    # Nothing at all is an answer too.
    none = (await _look(client, user, home_id, box_id, "sensor.study_b", "week")).json()
    assert none["points"] == [] and none["from"] is None


async def test_a_meter_is_how_much_and_a_door_is_when(user, client, house):  # noqa: F811
    fake, now = a_house(), time.time()
    fake.devices.append(device("d_meter", "kitchen"))
    fake.registry += [entry("sensor.meter", "d_meter", "shelly"), entry("binary_sensor.back_door", None, "aqara", area_id="hall")]
    fake.states["sensor.meter"] = state("sensor.meter", "104", "Power meter", device_class="energy", unit_of_measurement="kWh", state_class="total_increasing")
    fake.states["binary_sensor.back_door"] = state("binary_sensor.back_door", "off", "Back door", device_class="door")
    hour = now - now % H
    fake.averages[("sensor.meter", "day")] = [{"start": hour - n * 24 * H, "change": 2.5} for n in range(4, 0, -1)]
    # (No hourly ones: worked out from what it said. It started again from nothing in between.)
    fake.past["sensor.meter"] = [(hour - 5 * H, "100"), (hour - 4 * H + 60, "101"), (hour - 3 * H + 60, "101.5"), (hour - 2 * H + 60, "0.5"), (hour - H + 60, "2.5")]
    fake.past["binary_sensor.back_door"] = [(now - 30 * H, "off"), (now - 6 * H, "on"), (now - 5 * H, "off"), (now - 2 * H, "unavailable"), (now - 1.5 * H, "off"), (now - H, "on"), (now - H + 600, "off")]
    await _turn_on(client, user)
    home_id, box_id = await _connected(client, user, await house(fake))
    month = (await _look(client, user, home_id, box_id, "sensor.meter", "month")).json()
    assert month["kind"] == "bars" and month["sum"] == 10 and month["step"] == 24 * H
    day = (await _look(client, user, home_id, box_id, "sensor.meter")).json()
    assert day["step"] == H and day["sum"] == 4 and [p[1] for p in day["points"] if p[1]] == [1, 0.5, 0.5, 2]

    door = (await _look(client, user, home_id, box_id, "binary_sensor.back_door")).json()
    assert door["kind"] == "steps" and door["times"] == 2 and door["for"] == H + 600
    assert [v for _, v in door["points"]] == [0, 1, 0, None, 0, 1, 0]
    assert (await _look(client, user, home_id, box_id, "binary_sensor.back_door", "week")).status_code == 200
    assert (await _look(client, user, home_id, box_id, "binary_sensor.back_door", "month")).status_code == 400


async def test_what_isnt_here_or_cant_be_drawn(user, client, house):  # noqa: F811
    fake = a_house()
    fake.states["scene.evening"] = state("scene.evening", "unknown", "Evening", entity_id=["light.lamp"])
    fake.registry.append(entry("scene.evening", None, "homeassistant"))
    await _turn_on(client, user)
    home_id, box_id = await _connected(client, user, await house(fake))
    for entity, code in (("sensor.not_here", 404), ("light.down_1", 404), ("person.sam", 404), ("scene.evening", 400)):
        assert (await _look(client, user, home_id, box_id, entity)).status_code == code, entity
    assert (await _look(client, user, home_id, box_id, FRIDGE, "year")).status_code == 422
    assert not _asked(fake)
    # Away: said calmly, and it isn't asked.
    await fake.stop()
    from app.home import relay

    await until(lambda: relay.ready(uuid.UUID(box_id)) is None)
    assert (await _look(client, user, home_id, box_id, FRIDGE)).status_code == 409


async def test_only_that_question_may_be_asked(user, client, house):  # noqa: F811
    fake = a_house()
    await _turn_on(client, user)
    _, box_id = await _connected(client, user, await house(fake))
    from app.home import relay

    there = relay._links[uuid.UUID(box_id)].ask.__self__
    now = datetime.now(timezone.utc)
    ok = {"type": "history/history_during_period", "start_time": (now - timedelta(days=1)).isoformat(), "end_time": now.isoformat(), "entity_ids": [FRIDGE], "minimal_response": True, "no_attributes": True}
    assert await there.ask(ok) == {}
    before = len(fake.got)
    for change in (
        {"entity_ids": [FRIDGE, "light.lamp"]}, {"entity_ids": ["person.sam"]}, {"entity_ids": []}, {"entity_ids": FRIDGE}, {"entity_ids": ["light.down_1"]},
        {"start_time": (now - timedelta(days=40)).isoformat()}, {"start_time": "yesterday"}, {"start_time": "2026-12-29T00:00:00"}, {"statistic_ids": [FRIDGE]}, {"all": True},
        {"type": "recorder/purge"}, {"type": "history/stream"}, {"type": "recorder/clear_statistics"}, {"type": "recorder/statistics_during_period"},
    ):
        with pytest.raises(RuntimeError, match="doesn't change anything"):
            await there.ask({**ok, **change})
    assert len(fake.got) == before and ha.only_entities() is None


# ------------------------------------------------------------------ making it small


def test_a_chatty_sensor_is_thinned_and_keeps_its_peaks():
    rows = [(1_000_000.0 + n * 5, str(100 + (900 if n == 7001 else n % 7))) for n in range(17000)]
    pts = history.line(rows)
    assert len(pts) <= 2 * 24 * 6 + 4 and max(p[1] for p in pts) == 1000 and min(p[1] for p in pts) == 100
    assert [p[0] for p in pts] == sorted(p[0] for p in pts)


def test_a_motion_sensor_that_never_rests_is_thinned():
    rows = [(n * 60.0, "on" if n % 2 else "off") for n in range(10_000)]
    got = history.steps(rows, frozenset({"on"}), 0, 600_000)
    assert len(got["points"]) <= history.MOST_STEPS and got["times"] == 5000 and got["for"] == 300_000


def test_averages_of_our_own_weigh_by_how_long():
    rows = [(0.0, "10"), (900.0, "20"), (3600.0, "unavailable"), (7200.0, "12")]
    assert history.by_step(rows, 0, 10_800, 3600) == [[0, 17.5, 10, 20], [3600, None, None, None], [7200, 12, 12, 12]]
