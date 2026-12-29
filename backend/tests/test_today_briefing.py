""""Read me my day" (Talk phase 2, WP-T12): the brief on Today, read out.

What's checked here: your chosen parts, and the car's version without the mail;
the weather line, off and on (a mocked Open-Meteo), and a cache hit; what it
says when a part can't be read; the endpoint; and the phrase in Talk, with no
model. What the brief says itself: test_brief_days.py and test_today_day.py.
"""
from __future__ import annotations

from datetime import datetime, timezone

import pytest

from app.today import briefing, weather

from .brief_days import BNE, day, ev
from .talk_fakes import Model, bearer
from .test_talk_turns import finish, open_talk, sidecars, talk_app, use_model  # noqa: F401

NOW = datetime(2026, 11, 9, 22, 0, tzinfo=timezone.utc)  # 8 AM in Brisbane


def a_day() -> dict:
    return {**day(
        "tue 8:00", ev("Dentist", "9:00"), ev("Call with Sam", "14:00"), leave=("Dentist", "8:35", 20), late=["Renew the rego"],
        bills=[("Rates", "$420.00", 0)], people=[("Mum", 1, {"close": False})],
    ), "waiting": []}


FORECAST = {
    "daily": {"weather_code": [0], "temperature_2m_max": [31.2], "temperature_2m_min": [19.0]},
    "hourly": {
        "time": [f"2026-11-10T{h:02d}:00" for h in range(24)],
        "weather_code": [0] * 15 + [95] * 9,
        "precipitation_probability": [0] * 15 + [70] * 9,
    },
}


@pytest.fixture
def today(monkeypatch):
    """A made-up day, where ``day.gather`` would look around for a real one."""
    from app.today import core
    from app.today import day as d

    state = {"raw": a_day(), "failed": []}

    async def gather(db, user, out):
        out["failed"] = list(state["failed"])
        return state["raw"]

    monkeypatch.setattr(d, "gather", gather)
    monkeypatch.setattr(core, "zone_of", lambda user: BNE)
    return state


@pytest.fixture
def no_weather(monkeypatch):
    async def none(db, user, now):
        return None

    monkeypatch.setattr(weather, "line", none)


async def test_it_reads_the_brief(db, user, today, no_weather):
    got = await briefing.build(db, user, now=NOW)
    assert got["script"] == (
        "Good morning. Dentist at 9, then Call with Sam at 2. Leave by 8:35 am. Rates ($420) is due today. "
        "Renew the rego was due yesterday. Mum's birthday is tomorrow. That's it."
    ).replace("Good morning", got["greeting"])
    assert [s["key"] for s in got["sections"]] == ["events", "events", "bills", "tasks", "birthdays"]


async def test_your_choice_of_parts_is_kept(db, user, today, no_weather):
    user.settings = {"briefing_sections": ["birthdays", "events"]}
    got = await briefing.build(db, user, now=NOW)
    assert {s["key"] for s in got["sections"]} == {"events", "birthdays"}
    assert "Rates" not in got["script"] and "rego" not in got["script"]


async def test_the_car_leaves_out_the_mail(db, user, today, no_weather):
    today["raw"] = day("tue 8:00", ev("Dentist", "10:00"), waiting=[("Kate", 2, True, True)])
    assert "Kate asked you something" in (await briefing.build(db, user, now=NOW))["script"]
    got = await briefing.build(db, user, car=True, now=NOW)
    assert "Kate" not in got["script"] and "Dentist" in got["script"]


async def test_the_weather_comes_first_unless_the_brief_brings_it_up(db, user, today, monkeypatch):
    async def line(db, user, now):
        return "Sunny, 31 degrees."

    monkeypatch.setattr(weather, "line", line)
    got = await briefing.build(db, user, now=NOW)
    assert got["sections"][0] == {"key": "weather", "text": "Sunny, 31 degrees."}
    today["raw"] = day("tue 8:00", ev("Football", "14:00", outing=True), weather={"rain": [13, 14], "storm": []})
    got = await briefing.build(db, user, now=NOW)
    assert "take a coat" in got["script"] and "Sunny" not in got["script"]


async def test_a_part_that_cant_be_read_is_owned_up_to(db, user, today, no_weather):
    today["raw"], today["failed"] = day("tue 8:00", calendar=False), ["events", "mail"]
    got = await briefing.build(db, user, car=True, now=NOW)
    assert got["script"].endswith("I couldn't read your calendar just now. That's it.")


async def test_nothing_at_all(db, user, today, no_weather):
    today["raw"] = day("tue 8:00", calendar=False)
    got = await briefing.build(db, user, now=NOW)
    assert got["sections"] == [] and "There's nothing to tell you about today." in got["script"]


async def test_weather_on_off_and_cached(db, user, monkeypatch):
    from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings
    from app.maps.models import MapPlace
    from app.redis_client import redis

    calls: list = []

    async def fetch(lat, lon):
        calls.append((lat, lon))
        return FORECAST

    monkeypatch.setattr(weather, "_fetch", fetch)
    local = NOW.astimezone(__import__("zoneinfo").ZoneInfo("Australia/Brisbane"))
    # No Home place: no weather.
    assert await weather.line(db, user, local) is None
    db.add(MapPlace(user_id=user.id, kind="home", name="Home", lat=-27.46789, lon=153.02345))
    await db.commit()
    await redis.delete("weather:-27.5,153.0")
    said = await weather.line(db, user, local)
    assert said == "Sunny, 31 degrees. A storm likely after three."
    assert calls == [(-27.5, 153.0)]  # rounded to ~10 km
    assert await weather.line(db, user, local) == said
    assert len(calls) == 1  # from the cache
    row = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
    if row is None:
        row = AppSettings(id=SINGLETON_APP_SETTINGS_ID)
        db.add(row)
    row.weather_enabled = False
    await db.commit()
    assert await weather.line(db, user, local) is None
    await redis.delete("weather:-27.5,153.0")


def test_weather_words():
    now = datetime(2026, 11, 10, 8, 0)
    assert weather.describe({"daily": {"weather_code": [61], "temperature_2m_max": [22]}}, now) == "Rainy, 22 degrees."
    assert weather.describe({}, now) is None
    rain = {**FORECAST, "hourly": {**FORECAST["hourly"], "weather_code": [0] * 13 + [61] * 11, "precipitation_probability": [0] * 13 + [80] * 11}}
    assert weather.describe(rain, now) == "Sunny, 31 degrees. Rain likely after one."


def test_the_phrases():
    for yes in ("Read me my day", "read me my day please", "Brief me.", "Morning briefing", "Hey Promptly, read me my day"):
        assert briefing.asked(yes), yes
    for no in ("read me the news", "what's on tomorrow"):
        assert not briefing.asked(no), no


async def test_the_endpoint(db, user, today, no_weather, talk_app):
    import httpx

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=talk_app), base_url="http://test") as http:
        r = await http.get("/api/today/briefing?car=true", headers=bearer(user))
        assert r.status_code == 200
        body = r.json()
        assert body["script"].endswith(briefing.END) and {s["key"] for s in body["sections"]} >= {"events", "tasks"}


async def test_read_me_my_day_in_talk_needs_no_model(db, user, conversation, today, no_weather, sidecars, talk_app, monkeypatch):
    model = use_model(monkeypatch, Model(["Unused."]))
    c = await open_talk(talk_app, user, conversation)
    live = await sidecars.live()
    await live.say(1, "Read me my day.")
    done = await c.find("reply", done=True)
    assert "Call with Sam at 2." in done["text"]
    await c.expect("state", state="listening", timeout=20)
    assert model.calls == []
    await finish(c)
