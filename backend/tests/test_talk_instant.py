"""Timers, alarms and the weather without a model (``app/talk/instant.py``):
what's understood, what's left to the model, what's said, and through Talk's
socket."""
from __future__ import annotations

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from app.talk import instant

from .talk_fakes import Model
from .test_talk_lock import phone_user  # noqa: F401
from .test_talk_turns import finish, open_talk, sidecars, talk_app, use_model  # noqa: F401

BNE = ZoneInfo("Australia/Brisbane")
PHONE = {"device": "android", "caps": ["timer", "alarm", "dial", "message", "open_app"], "tz": "Australia/Brisbane"}


def at(hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 11, 10, hour, minute, tzinfo=BNE)  # a Tuesday


@pytest.mark.parametrize("text, seconds, label", [
    ("Set a timer for 10 minutes.", 600, ""),
    ("Hey Promptly, set a timer for ten minutes please", 600, ""),
    ("Can you set a 10-minute timer?", 600, ""),
    ("Timer 5 minutes", 300, ""),
    ("Ten minute timer", 600, ""),
    ("Set a timer for twenty five minutes", 1500, ""),
    ("Set a timer for an hour and a half", 5400, ""),
    ("Set a timer for one and a half hours", 5400, ""),
    ("Set a timer for 1.5 hours", 5400, ""),
    ("Start a timer for half an hour", 1800, ""),
    ("Set a timer for 1 hour and 30 minutes", 5400, ""),
    ("Set a timer for two minutes thirty seconds", 150, ""),
    ("Set a pasta timer for 9 minutes", 540, "pasta"),
    ("Set a timer for 9 minutes for the pasta", 540, "pasta"),
    ("Set a 9 minute timer called green eggs", 540, "green eggs"),
    ("Set a timer for the oven for 40 minutes", 2400, "oven"),
    ("Set another timer for 3 minutes", 180, ""),
    ("Wake me up in 20 minutes", 1200, ""),
])
def test_timers(text, seconds, label):
    ask = instant.parse(text)
    assert ask is not None and (ask.kind, ask.seconds, ask.label) == ("timer", seconds, label)


@pytest.mark.parametrize("text", [
    "Set a timer", "Set a timer for 10", "Don't set a timer for 10 minutes", "Set a timer for 30 hours",
    "Set a timer for 10 minutes and turn off the lights", "Set a timer for 10 minutes and another for 5 minutes",
    "Remind me in 10 minutes to call Sam", "How long does it take to boil an egg", "Set two timers for 5 minutes",
    "Set an alarm", "Set an alarm for every weekday at 7", "Set an alarm for Friday at 7 am", "Wake me up before you go",
    "Set an alarm for 7 am and 8 am", "Turn off the alarm", "Set an alarm for 25:00", "Set an alarm for 7:75 am",
    "What's the weather in Sydney", "Will it rain at the football on Saturday", "What was the weather yesterday",
    "What's the weather like for my run and what's on today", "Is it hot in the kitchen", "What's the temperature of the oven",
    "Tell Sam it will rain tomorrow", "How cold is the fridge", "Weather next weekend", "Is the washing dry", "",
])
def test_left_to_the_model(text):
    assert instant.parse(text) is None


@pytest.mark.parametrize("text, now, hour, minute, day", [
    ("Set an alarm for 7 am", at(21), 7, 0, 1),
    ("Set an alarm for 6:30 a.m. tomorrow", at(21), 6, 30, 1),
    ("Set an alarm for tomorrow at 7", at(15), 7, 0, 1),
    ("Set an alarm for tomorrow morning at 7", at(15), 7, 0, 1),
    ("Wake me up at half past six", at(22), 6, 30, 1),
    ("Wake me at six thirty", at(22), 6, 30, 1),
    ("Wake me up at quarter to seven in the morning", at(22), 6, 45, 1),
    ("Wake me up tomorrow at 5", at(22), 5, 0, 1),
    ("Set an alarm for 7", at(22), 7, 0, 1),
    ("Set an alarm for 3", at(13), 15, 0, 0),
    ("Set an alarm for 18:45", at(13), 18, 45, 0),
    ("Set an alarm for 07:15", at(5), 7, 15, 0),
    ("Set an alarm for 8 tonight", at(13), 20, 0, 0),
    ("Set an alarm for noon", at(9), 12, 0, 0),
    ("Set an alarm for 12 am", at(20), 0, 0, 1),
    ("Alarm at 5 past 9 pm", at(13), 21, 5, 0),
    ("Set an alarm for 630 am", at(22), 6, 30, 1),
    ("Set an alarm for 7 o'clock in the evening", at(13), 19, 0, 0),
])
def test_alarms(text, now, hour, minute, day):
    ask = instant.parse(text)
    assert ask is not None and ask.kind == "alarm"
    when = instant.alarm_at(ask, now)
    assert isinstance(when, datetime) and (when.hour, when.minute, (when.date() - now.date()).days) == (hour, minute, day)


@pytest.mark.parametrize("text, now", [
    ("Set an alarm for 7", at(15)),  # tonight, or tomorrow morning?
    ("Set an alarm for 7", at(8)),
    ("Set an alarm for 3", at(22)),
    ("Wake me up at 12", at(22)),
    ("Set an alarm for 9 am today", at(15)),
    ("Set an alarm for 3 tonight", at(22)),
])
def test_an_alarm_that_could_be_two_things_is_asked_about(text, now):
    assert instant.alarm_at(instant.parse(text), now) is None


def test_what_a_clock_answer_says():
    caps = ["timer", "alarm"]

    def say(text, now=at(21), caps=caps):
        got = instant.clock_answer(instant.parse(text), caps, now)
        return got and (got.say, got.action)

    assert say("Set a pasta timer for 9 minutes") == ("Done, a timer for 9 minutes called pasta.", {"type": "set_timer", "seconds": 540, "label": "pasta"})
    assert say("Wake me up at 6:30") == ("Done, an alarm for 6:30 AM tomorrow.", {"type": "set_alarm", "hour": 6, "minute": 30})
    assert say("Set an alarm for 5 pm called pick up", at(9)) == ("Done, an alarm for 5 PM today, called pick up.", {"type": "set_alarm", "hour": 17, "minute": 0, "label": "pick up"})
    # The clock app can only do the next time it's 7: not a day later.
    assert say("Set an alarm for tomorrow at 7 am", at(5)) == (instant.TOO_FAR, None)
    for text in ("Cancel the timer", "Stop my pasta timer", "How long is left on the timer", "How long left on my timer", "Cancel my 7 am alarm"):
        assert say(text) == (instant.IN_THE_CLOCK, None), text
    assert say("Set a timer for 5 minutes", caps=["alarm"]) is None
    assert say("Cancel the timer", caps=[]) is None


def forecast(**hours) -> dict:
    """A dry, sunny week from Tuesday 10 November, 18 to 30 degrees, with
    ``d<day>h<hour>=(code, chance)`` changed."""
    start = datetime(2026, 11, 10)
    out = {"time": [], "weather_code": [], "precipitation_probability": [], "temperature_2m": []}
    for n in range(7 * 24):
        t = start + timedelta(hours=n)
        code, chance = hours.get(f"d{t.day}h{t.hour}", (0, 5))
        out["time"].append(f"{t:%Y-%m-%dT%H:%M}")
        out["weather_code"].append(code)
        out["precipitation_probability"].append(chance)
        out["temperature_2m"].append(18 + 12 * max(0.0, 1 - abs(t.hour - 14) / 9))
    return {"timezone": "Australia/Brisbane", "hourly": out}


def said(text: str, now: datetime, **hours) -> str | None:
    ask = instant.parse(text)
    assert ask is not None and ask.kind == "weather", text
    got = instant.weather_words(ask, forecast(**hours), now)
    return got and got[0]


AFTERNOON_RAIN = {"d10h15": (61, 70), "d10h16": (80, 60)}


@pytest.mark.parametrize("text, now, hours, words", [
    ("What's the weather?", at(9), {}, "Sunny, 23 degrees now, going up to 30."),
    ("What's the weather like today", at(9), AFTERNOON_RAIN, "Sunny, 23 degrees now, going up to 30. Rain likely from 3 PM."),
    ("How's the weather looking", at(20), {}, "Clear, 22 degrees now, going down to 18."),
    ("What's the temperature outside", at(14), {}, "It's 30 degrees now, going down to 18."),
    ("How hot is it right now", at(14), {}, "It's 30 degrees now."),
    ("How hot will it get today", at(9), {}, "It's 23 degrees now, going up to 30."),
    ("What's the weather tomorrow", at(9), {}, "Tomorrow: sunny, 18 to 30 degrees."),
    ("What's the forecast for Friday", at(9), {"d13h14": (95, 80)}, "On Friday: stormy, 18 to 30 degrees. A storm likely from 2 PM."),
    ("What will the weather be like tomorrow morning", at(9), {}, "Tomorrow morning: sunny, around 26 degrees."),
    ("What's the weather tonight", at(15), {}, "Tonight: clear, down to 18 degrees."),
    ("How cold will it get tonight", at(15), {}, "Tonight: down to 18 degrees."),
    ("Will it rain today", at(9), AFTERNOON_RAIN, "Yes, rain is likely today from about 3 PM."),
    ("Will it rain", at(9), {}, "No, it looks dry today."),
    ("Is it going to rain tomorrow", at(9), {"d11h10": (61, 38)}, "Maybe. There's a 40 percent chance of rain tomorrow, around 10 AM."),
    ("Do I need an umbrella", at(15, 20), AFTERNOON_RAIN, "Yes, rain is likely now, until about 5 PM."),
    ("Is it raining", at(9), AFTERNOON_RAIN, "It shouldn't be raining right now. Rain likely from 3 PM."),
    ("Is it going to storm this afternoon", at(9), {}, "No storms look likely this afternoon."),
    ("What's the weather this weekend", at(9), {"d15h10": (61, 90)}, "Saturday: sunny, 30 degrees. Sunday: rainy, 30 degrees."),
    ("What's the weather this week", at(9), {}, "It looks dry all week, with highs of 30 degrees."),
    # Rain that isn't likely is cloud, and this morning's storm is over.
    ("What's the weather this week", at(16), {"d10h9": (95, 90), **{f"d14h{h}": (51, 30) for h in range(24)}}, "It looks dry all week, with highs of 30 degrees."),
    ("What's the weather on Saturday", at(9), {f"d14h{h}": (51, 30) for h in range(24)}, "On Saturday: cloudy, 18 to 30 degrees."),
    ("Will it rain this week", at(9), {"d12h10": (61, 90), "d15h10": (61, 90)}, "Yes. Rain is likely on Thursday and on Sunday."),
])
def test_the_weather_in_words(text, now, hours, words):
    assert said(text, now, **hours) == words


def test_a_forecast_that_cant_answer_is_left_to_the_model():
    ask = instant.parse("What's the weather this morning")
    assert instant.weather_words(ask, forecast(), at(15)) is None
    assert instant.weather_words(ask, {"hourly": {}}, at(9)) is None


def test_the_card_beside_it():
    _say, card = instant.weather_words(instant.parse("What's the weather"), forecast(), at(9, 40))
    assert card["meta"]["title"] == "Today at home"
    assert [r["at"] for r in card["meta"]["rows"]] == ["09:00", "12:00", "15:00", "18:00"]
    _say, card = instant.weather_words(instant.parse("weather on friday"), forecast(), at(9))
    assert card["meta"]["title"] == "Friday at home" and card["meta"]["rows"][3] == {"at": "15:00", "day": "", "title": "29\u00b0, sunny"}
    _say, card = instant.weather_words(instant.parse("weather this week"), forecast(), at(9))
    assert [r["day"] for r in card["meta"]["rows"]] == ["Today", "Wed", "Thu", "Fri", "Sat", "Sun", "Mon"]


# ------------------------------------------------------------------ through Talk
@pytest.fixture
def home_weather(monkeypatch):
    from app.today import weather

    asked: list[bool] = []
    data = forecast()
    today = datetime.now(BNE).date()
    data["hourly"]["time"] = [(datetime(today.year, today.month, today.day) + timedelta(hours=n)).isoformat() for n in range(7 * 24)]

    async def held(db, user, *, wait=True):
        asked.append(wait)
        return data

    monkeypatch.setattr(weather, "forecast", held)
    return asked


async def test_a_timer_goes_to_the_phone_without_the_model(user, conversation, sidecars, talk_app, monkeypatch):  # noqa: F811
    model = use_model(monkeypatch, Model(["Unused."]))
    c = await open_talk(talk_app, user, conversation, **PHONE)
    live = await sidecars.live()
    await live.say(1, "Set a timer for ten minutes.")
    assert (await c.expect("action"))["action"] == {"type": "set_timer", "seconds": 600}
    await c.expect("state", state="listening", timeout=15)
    assert "Done, a timer for 10 minutes." in " ".join(sidecars.spoken)
    # A day the clock app can't do: the model answers.
    await live.say(2, "Set an alarm for Friday at 7.")
    await c.expect("state", state="listening", timeout=15)
    assert len(model.calls) == 1
    await finish(c)


async def test_an_alarm_works_on_a_locked_phone(phone_user, sidecars, talk_app, monkeypatch):  # noqa: F811
    model = use_model(monkeypatch, Model(["Unused."]))
    c = await open_talk(talk_app, phone_user, **PHONE, locked=True)
    live = await sidecars.live()
    await live.say(1, "Wake me up at 6:30 am.")
    assert (await c.expect("action"))["action"] == {"type": "set_alarm", "hour": 6, "minute": 30}
    await c.expect("state", state="listening", timeout=15)
    assert model.calls == []
    await finish(c)


async def test_the_weather_is_said_with_a_card_and_fetched_ahead(user, conversation, sidecars, talk_app, monkeypatch, home_weather):  # noqa: F811
    model = use_model(monkeypatch, Model(["From the model."]))
    c = await open_talk(talk_app, user, conversation, **PHONE)
    live = await sidecars.live()
    await live.say(1, "What's the weather tomorrow?")
    card = await c.expect("card", timeout=15)
    assert card["kind"] == "weather" and card["meta"]["title"] == "Tomorrow at home"
    await c.expect("state", state="listening", timeout=15)
    assert "Tomorrow: sunny, 18 to 30 degrees." in " ".join(sidecars.spoken)
    assert model.calls == [] and home_weather == [False, True]
    await finish(c)


@pytest.mark.parametrize("hello", [{"tz": "Europe/London"}, {"device": "car"}])
async def test_away_from_home_the_model_answers(user, conversation, sidecars, talk_app, monkeypatch, home_weather, hello):  # noqa: F811
    model = use_model(monkeypatch, Model(["From the model."]))
    c = await open_talk(talk_app, user, conversation, **{**PHONE, **hello})
    live = await sidecars.live()
    await live.say(1, "What's the weather?")
    await c.expect("state", state="listening", timeout=15)
    assert len(model.calls) == 1
    await finish(c)
