"""The Weather widget's section of ``/api/widgets/glance``.

* the caller's own Home, all seven days of hours, and never where that is;
* no Home, or the weather turned off, says so; a provider that doesn't answer
  leaves the section out, so the phone keeps its copy;
* a forecast cached before sunrise and sunset were asked for still works.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import pytest

from app.today import weather
from app.widgets import glance
from tests.test_notes_core import mk_user

NOW = datetime(2026, 12, 29, 5, 30, tzinfo=timezone.utc)


def _answer(lat: float = -27.5, lon: float = 153.0) -> dict:
    start = datetime(2026, 12, 29)
    n = 7 * 24
    return {
        "latitude": lat,
        "longitude": lon,
        "elevation": 31.0,
        "timezone": "Australia/Brisbane",
        "utc_offset_seconds": 36000,
        "hourly": {
            "time": [(start + timedelta(hours=i)).strftime("%Y-%m-%dT%H:%M") for i in range(n)],
            "temperature_2m": [20 + (i % 24) / 3 for i in range(n)],
            "weather_code": [95 if i == 16 else 1 for i in range(n)],
            "precipitation_probability": [80 if i == 16 else None if i > 100 else 5 for i in range(n)],
        },
        "daily": {
            "time": [(start + timedelta(days=i)).date().isoformat() for i in range(7)],
            "weather_code": [95, 1, 1, 1, 1, 1, 1],
            "temperature_2m_max": [31.4] * 7,
            "temperature_2m_min": [20.6] * 7,
            "precipitation_probability_max": [80] + [5] * 6,
            "sunrise": ["2026-12-29T04:53"] * 7,
            "sunset": ["2026-12-29T18:46"] * 7,
        },
    }


async def _home(db, user, lat=-27.4698, lon=153.0251) -> None:
    from app.maps.models import MapPlace

    db.add(MapPlace(user_id=user.id, kind="home", name="Home", lat=lat, lon=lon))
    await db.commit()


@pytest.fixture
def provider(monkeypatch):
    asked: list[tuple[float, float]] = []

    async def held(where):
        asked.append(where)
        return _answer(*where)

    monkeypatch.setattr(weather, "_held", held)
    return asked


async def test_the_week_at_home_without_saying_where(db, provider):
    ann = await mk_user(db, "ann")
    await _home(db, ann)
    got = (await glance.build(db, ann, ["weather"], NOW))["weather"]
    assert got["state"] == "ok" and got["offset"] == 36000
    assert got["hours"]["from"] == "2026-12-29T00:00"
    assert len(got["hours"]["temp"]) == len(got["hours"]["code"]) == len(got["hours"]["rain"]) == 168
    assert got["hours"]["code"][16] == 95 and got["hours"]["rain"][16] == 80 and got["hours"]["rain"][167] is None
    assert got["days"][0] == {"date": "2026-12-29", "code": 95, "high": 31.4, "low": 20.6, "rain": 80, "rise": "2026-12-29T04:53", "set": "2026-12-29T18:46"}
    said = json.dumps(got)
    assert "latitude" not in said and "153" not in said and "27.5" not in said and "elevation" not in said
    # Only the rounded place ever left the server.
    assert provider == [(-27.5, 153.0)]


async def test_somebody_elses_home_is_not_yours(db, provider):
    ann, ben = await mk_user(db, "ann"), await mk_user(db, "ben")
    await _home(db, ben)
    assert (await glance.build(db, ann, ["weather"], NOW))["weather"] == {"state": "no_home"}
    assert provider == []


async def test_turned_off_asks_nobody(db, provider, monkeypatch):
    async def off(_db):
        return False

    monkeypatch.setattr(weather, "enabled", off)
    ann = await mk_user(db, "ann")
    await _home(db, ann)
    assert (await glance.build(db, ann, ["weather"], NOW))["weather"] == {"state": "off"}
    assert provider == []


async def test_no_answer_leaves_the_phones_copy_alone(db, monkeypatch):
    async def nothing(_where):
        return None

    monkeypatch.setattr(weather, "_held", nothing)
    ann = await mk_user(db, "ann")
    await _home(db, ann)
    assert "weather" not in await glance.build(db, ann, ["weather"], NOW)


def test_an_older_cached_forecast_still_reads():
    old = _answer()
    for k in ("sunrise", "sunset", "precipitation_probability_max"):
        del old["daily"][k]
    got = weather.week(old, NOW)
    assert got and got["days"][0] == {"date": "2026-12-29", "code": 95, "high": 31.4, "low": 20.6}
    assert got["at"] == NOW.isoformat()
    assert weather.week({"hourly": {}, "daily": {}}, NOW) is None


def test_the_tile_says_this_hour_and_what_is_coming():
    got = weather.tile(_answer(), datetime(2026, 12, 29, 9, 30))
    assert got == {"temp": 23, "words": weather.sky(1), "high": 31, "low": 21, "later": {"kind": "storm", "hour": 16}}
    # Past it: nothing more is coming, and an hour the forecast hasn't got is no tile.
    assert weather.tile(_answer(), datetime(2026, 12, 29, 17, 5))["later"] is None
    assert weather.tile(_answer(), datetime(2027, 3, 1, 9, 0)) is None
    assert weather.tile({}, datetime(2026, 12, 29, 9, 0)) is None


async def test_the_board_has_the_weather_unless_it_was_taken_off(db, monkeypatch):
    from app.today.router import today

    asked = []

    async def held(_db, _user, *, wait=True):
        asked.append(wait)
        return {"some": "forecast"}

    monkeypatch.setattr(weather, "forecast", held)
    monkeypatch.setattr(weather, "tile", lambda data, now: {"temp": 24})
    ann = await mk_user(db, "ann")
    assert (await today(db=db, user=ann))["weather"] == {"temp": 24}
    # The page doesn't wait for a forecast it hasn't got.
    assert asked and not any(asked[-1:])
    ann.settings = {**(ann.settings or {}), "today_hidden": ["weather", "brief"]}
    await db.commit()
    asked.clear()
    assert (await today(db=db, user=ann))["weather"] is None
    assert asked == []
