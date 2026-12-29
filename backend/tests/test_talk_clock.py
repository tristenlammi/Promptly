"""What's in the phone's own clock, asked and changed by voice (``talk/clock.py``)."""
from __future__ import annotations

from datetime import date, datetime

import pytest

from app.talk import clock, instant, lock, tools

TODAY = date(2026, 12, 29)  # a Tuesday


def now(*timers, alarms=()):
    return clock.parse({
        "timers": [{"id": f"t{i}", "label": label, "left_s": left, **more} for i, (label, left, more) in enumerate(timers)],
        "alarms": [{"id": f"a{i}", "label": label, "hour": h, "minute": m, "days": days, "next": at} for i, (label, h, m, days, at) in enumerate(alarms)],
    })


def ask(text, state):
    got = clock.handle(instant.norm(text), state, TODAY, instant.length)
    return None if got is None else (got.say, got.action)


PASTA = ("pasta", 200, {})
EGGS = ("eggs", 725, {})
WORK = ("", 6, 30, [1, 2, 3, 4, 5], "2026-12-30T06:30")
GYM = ("gym", 7, 0, [], "2026-12-30T07:00")


@pytest.mark.parametrize("text", ["How long is left?", "how much time is left on the timer", "how long's left on my pasta timer", "how much longer", "check the timer", "do I have any timers running"])
def test_how_long_is_left(text):
    assert ask(text, now(PASTA)) == ("3 minutes and 20 seconds left.", None)


def test_several_timers_say_which_is_which():
    assert ask("how long is left", now(PASTA, EGGS)) == ("Pasta, 3 minutes and 20 seconds left; eggs, 12 minutes left.", None)
    assert ask("how long on the egg timer", now(PASTA, EGGS)) == ("There's no egg timer. You have pasta and eggs.", None)
    assert ask("how long on the eggs timer", now(PASTA, EGGS)) == ("Eggs: 12 minutes left.", None)
    assert ask("how long is left on the timer", now()) == ("There's no timer running.", None)


def test_time_goes_by_between_what_the_phone_sent_and_what_is_asked():
    state = now(PASTA)
    state.timers[0].seen -= 60
    assert ask("how long is left", state) == ("2 minutes and 20 seconds left.", None)


@pytest.mark.parametrize("text", ["add five minutes", "add 5 more minutes to the timer", "five more minutes", "give it another 5 minutes", "add five minutes to the pasta timer", "another 5 minutes"])
def test_adding_time(text):
    assert ask(text, now(PASTA)) == ("Added. 8 minutes and 20 seconds left.", {"type": "clock", "do": "add", "id": "t0", "seconds": 300})


@pytest.mark.parametrize("text,do,say", [
    ("cancel the timer", "cancel", "Pasta timer cancelled."),
    ("stop my pasta timer please", "cancel", "Pasta timer cancelled."),
    ("pause the timer", "pause", "Pasta timer paused, with 3 minutes and 20 seconds left."),
])
def test_changing_a_timer(text, do, say):
    assert ask(text, now(PASTA)) == (say, {"type": "clock", "do": do, "id": "t0"})


def test_it_asks_which_one_and_never_guesses():
    assert ask("cancel the timer", now(PASTA, EGGS)) == ("Which one: pasta or eggs?", None)
    assert ask("cancel the eggs timer", now(PASTA, EGGS))[1] == {"type": "clock", "do": "cancel", "id": "t1"}
    assert ask("cancel all my timers", now(PASTA, EGGS)) == ("All 2 timers cancelled.", {"type": "clock", "do": "cancel", "id": "*"})
    assert ask("resume the timer", now(("pasta", 60, {"paused": True}), EGGS))[1] == {"type": "clock", "do": "resume", "id": "t0"}
    assert ask("resume the timer", now(PASTA)) == ("It's not paused.", None)


@pytest.mark.parametrize("text", [
    "how long is left in the movie", "add milk to the shopping list", "how long is the drive to work", "cancel my dentist appointment", "stop", "add ten minutes of stretching to my workout",
    "pause the music", "what time is dinner", "set a timer for five minutes", "how long does pasta take",
])
def test_other_things_go_to_the_model(text):
    assert ask(text, now(PASTA, alarms=[GYM])) is None, text


@pytest.mark.parametrize("text", ["how long is left", "how much longer", "five more minutes", "add ten minutes"])
def test_with_no_timer_it_could_be_about_anything(text):
    assert ask(text, now()) is None


def test_ringing():
    state = now(("pasta", 0, {"ringing": True}))
    assert ask("stop", state) == ("Okay.", {"type": "clock", "do": "stop", "id": "*"})
    assert ask("turn off the alarm", state)[1]["do"] == "stop"
    assert ask("five more minutes", state) == ("5 minutes more.", {"type": "clock", "do": "add", "id": "t0", "seconds": 300})
    alarm = clock.parse({"alarms": [{"id": "a", "hour": 6, "minute": 30, "ringing": True}]})
    assert ask("snooze", alarm) == ("Snoozed for 10 minutes.", {"type": "clock", "do": "snooze", "id": "a", "seconds": 600})
    assert ask("snooze for five minutes", alarm)[1]["seconds"] == 300


@pytest.mark.parametrize("text,say", [
    ("what alarms do I have", "2 alarms: 6:30 AM tomorrow and 7 AM tomorrow, gym."),
    ("when is my next alarm", "6:30 AM tomorrow."),
    ("do I have an alarm for tomorrow", "2 alarms: 6:30 AM tomorrow and 7 AM tomorrow, gym."),
    ("is there an alarm set for tonight", "No, there's no alarm set for tonight."),
])
def test_what_alarms_there_are(text, say):
    assert ask(text, now(alarms=[WORK, GYM])) == (say, None)


def test_turning_alarms_off():
    both = now(alarms=[WORK, GYM])
    assert ask("cancel my alarm", both) == ("Which one: 6:30 AM or 7 AM, gym?", None)
    assert ask("turn off my gym alarm", both) == ("Your gym alarm is off.", {"type": "clock", "do": "off", "id": "a1"})
    assert ask("cancel the 7 am alarm", both)[1]["id"] == "a1"
    assert ask("cancel my alarm for 6:30", both)[1]["id"] == "a0"
    assert ask("cancel all my alarms", both)[1] == {"type": "clock", "do": "off", "id": "*"}
    # One that repeats is only quiet the next time, and it says so.
    assert ask("cancel tomorrow's alarm", now(alarms=[WORK])) == ("Your 6:30 AM alarm won't ring tomorrow. It's still on after that.", {"type": "clock", "do": "skip", "id": "a0"})
    assert ask("cancel my alarm", now()) == ("There's no alarm set.", None)


@pytest.mark.parametrize("text,days,words", [
    ("set an alarm for 6:30 am every weekday", [1, 2, 3, 4, 5], "every weekday"),
    ("wake me up at 6:30 every morning", [1, 2, 3, 4, 5, 6, 7], "every day"),
    ("set an alarm every monday and wednesday at half past six in the morning", [1, 3], "every Monday and Wednesday"),
    ("set an alarm for 6:30 am on weekends", [6, 7], "every weekend"),
])
def test_an_alarm_that_repeats(text, days, words):
    parsed = instant.parse(text)
    at = datetime(2026, 12, 29, 20, 0)
    got = instant.clock_answer(parsed, ["alarm", "clock"], at, own=True)
    assert got.action == {"type": "set_alarm", "hour": 6, "minute": 30, "days": days}
    assert got.say == f"Done, an alarm for 6:30 AM {words}."
    # The phone's own clock app can't be given one from here: the model answers.
    assert instant.clock_answer(parsed, ["alarm"], at) is None


def test_what_the_phone_sends_is_checked():
    state = clock.parse({"timers": [{"id": 1, "left_s": "x"}, {"id": "ok", "label": "  a\nb  ", "left_s": 5}, "no"], "alarms": [{"id": "a", "hour": 30, "minute": 0}]})
    assert [t.label for t in state.timers] == ["a b"] and state.alarms == []
    assert clock.parse("nonsense") is None


def test_the_models_tool():
    state = now(PASTA, EGGS, alarms=[WORK, GYM])
    assert "timer pasta: 3 minutes and 20 seconds left" in clock.listed(state, TODAY)
    assert "alarm 6:30 AM (no name): rings tomorrow, every weekday" in clock.listed(state, TODAY)
    assert clock.change(state, "add", "the pasta timer", 60, TODAY).action == {"type": "clock", "do": "add", "id": "t0", "seconds": 60}
    assert clock.change(state, "skip_alarm", "6:30 am", None, TODAY).action == {"type": "clock", "do": "skip", "id": "a0"}
    assert clock.change(state, "cancel", "", None, TODAY).action is None
    assert "my_clock" in tools.device_tools(["clock"]) and "my_clock" not in tools.device_tools(["timer"])
    assert lock.allows("my_clock")
