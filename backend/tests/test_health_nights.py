"""A night and a day's heart rate: what is kept of them, what is said about
them, and above all that nothing is ever said about a night nobody recorded."""
from __future__ import annotations

import copy
import json
import uuid
from datetime import date, datetime, timedelta

import pytest
from sqlalchemy import func, select

from app.items import service
from app.items.kinds.health import SPEC, ai_context, detail, nights, phones
from app.items.kinds.health import actions as A
from app.items.kinds.health import watch as W
from app.items.models import HealthDetail
from app.today import brief, core, day as today_day
from tests.brief_days import WEEK, day, ev
from tests.test_habits_circles import act, get, put
from tests.test_health_watch import NOW, PHONE, SYD, WATCH, fresh, night, send
from tests.test_notes_core import H, client, mk_user  # noqa: F401 (fixtures)

TODAY = NOW.date()
# Eight minutes to fall asleep, up twice for more than a moment.
STAGES = [["awake", 480], ["light", 3600], ["deep", 4200], ["light", 7200], ["awake", 240], ["rem", 5400], ["light", 2000], ["awake", 60], ["light", 1480], ["awake", 420], ["light", 1920]]


def nightly(d: dict, n: int = 20, h: float = 7.0, until: date = TODAY, **more) -> None:
    """``n`` nights before this one, each ``h`` hours from eleven."""
    for i in range(1, n + 1):
        end = datetime.combine(until - timedelta(days=i - 1), datetime.min.time(), tzinfo=SYD) - timedelta(days=1) + timedelta(hours=6, minutes=30)
        start = end - timedelta(hours=h)
        send(d, records=[night(f"n{i}", start.isoformat(), end.isoformat(), deep=70, rem=90, light=round(h * 60) - 160, awake=10)],
             days=[{"day": end.date().isoformat(), "metric": m, "value": v + (i % 3) * s, "source": WATCH} for m, v, s in (("hrv", 48, 3), ("breathing", 14, .3), ("skin", -.1, .1))])


def last(h: float, **k) -> dict:
    end = datetime.combine(TODAY, datetime.min.time(), tzinfo=SYD) + timedelta(hours=6, minutes=30)
    return night("s1", (end - timedelta(hours=h)).isoformat(), end.isoformat(), **k)


def test_a_night_nobody_recorded_is_not_known():
    d = fresh()
    nightly(d)
    assert nights.night(d, TODAY) is None
    assert nights.night(fresh(), TODAY) is None
    # Two hours before the battery went is no bad night either.
    send(d, records=[last(2)])
    n = nights.night(d, TODAY)
    assert n["whole"] is False and n["level"] is None and "may not be the whole night" in n["say"]


def test_a_watch_that_stops_where_the_night_ends_was_probably_off():
    d = fresh()
    nightly(d)
    send(d, records=[last(4.5, deep=60, rem=60, light=150)])
    beats = [0] * 1440
    for m in range(0, 391):
        beats[m] = 52
    eve = [0] * 1440
    got = {"heart": beats, "before": eve, "sleep": {}, "steps": None}
    later = datetime(2026, 12, 29, 12, 0, tzinfo=SYD)
    assert nights.night(d, TODAY, got, later)["whole"] is False
    assert nights.night(d, TODAY, got, NOW.replace(hour=7, minute=0))["whole"] is True  # only just up
    for m in range(391, 500):
        beats[m] = 70
    n = nights.night(d, TODAY, got, later)
    assert n["whole"] and (n["level"], n["why"]) == ("poor", "short")


@pytest.mark.parametrize("h, more, level, says", [
    (8.0, dict(deep=70, rem=100, light=310, awake=20), "good", "A good night. An hour longer than usual."),
    (8.0, dict(deep=100, rem=100, light=280, awake=20), "good", "A good night. An hour longer than usual, with more deep sleep than usual."),
    (7.1, dict(deep=70, rem=95, light=261, awake=12), "good", "A good night. About as long as usual."),
    (5.0, dict(deep=40, rem=60, light=200, awake=12), "poor", "A short night. Two hours less than usual, with less deep sleep than usual."),
    (9.0, dict(deep=70, rem=80, light=250, awake=140), "poor", "A restless night. About as long as usual."),
    (6.6, dict(deep=70, rem=80, light=246, awake=12), "fair", "An ordinary night. About as long as usual."),
])
def test_what_a_night_was(h, more, level, says):
    d = fresh()
    nightly(d)
    send(d, records=[last(h, **more)])
    n = nights.night(d, TODAY)
    assert (n["level"], n["say"]) == (level, says)


def test_usual_is_their_own_and_only_from_seven_nights():
    d = fresh()
    nightly(d, 6)
    send(d, records=[last(7.2)], days=[{"day": "2026-12-29", "metric": "hrv", "value": 20, "source": WATCH}])
    n = nights.night(d, TODAY)
    assert n["usual"] is None and n["say"] == "A good night." and n["beside"][0]["where"] is None
    nightly(d, 20)
    n = nights.night(d, TODAY)
    assert n["usual"]["h"] == 7.0 and n["usual"]["deep"] == 70 and n["beside"][0]["where"] == "low"
    assert n["usual"]["bed"]["low"] < -0.5 < n["usual"]["bed"]["high"]  # half past eleven


def test_a_nap_is_not_the_night():
    d = fresh()
    send(d, records=[night("nap", "2026-12-29T14:00:00+11:00", "2026-12-29T15:10:00+11:00")], now=NOW + timedelta(days=1))
    assert nights.night(d, TODAY) is None
    typed = fresh()
    typed["readings"].append({"id": "t1", "metric": "sleep", "at": "2026-12-29T08:00", "value": 4.0})
    n = nights.night(typed, TODAY)  # what they wrote themselves is never "cut short"
    assert n["whole"] and n["level"] == "poor" and n["through"] is None and n["more"] == ""


def test_the_phases_one_after_the_other():
    d = fresh()
    r = last(7.5, deep=70, rem=90, light=270, awake=20, stages=STAGES)
    got = W.Import(records=[r])
    W.merge(d, got, NOW)
    [row] = detail.taken(d, got)
    assert row["day"] == TODAY and row["what"] == W.our_id("s1")
    n = nights.night(d, TODAY, {"sleep": {row["what"]: row["value"]}, "heart": None, "before": None})
    assert (n["after"], n["ups"], n["longest"]) == (8, 2, 7)
    assert n["more"] == "Asleep after 8 minutes, up twice but never for long."
    assert json.dumps(n)


def test_detail_only_with_what_the_file_has():
    d = fresh()
    day_ = {"day": "2026-12-29", "metric": "heart"}
    got = W.Import(days=[{**day_, "value": 62, "low": 47, "high": 130, "source": WATCH}],
                   details=[{**day_, "values": [0, 61, 300, 5, 62, 0, 0], "source": WATCH}, {**day_, "values": [80], "source": PHONE},
                            {"day": "2026-12-28", "metric": "steps", "values": [1], "source": WATCH}, {"day": "nonsense"}, {**day_, "metric": "steps", "values": [0, 0], "source": WATCH}])
    W.merge(d, got, NOW)
    assert detail.taken(d, got) == [{"day": TODAY, "what": "heart", "value": [0, 61, 0, 0, 62]}]


def test_the_heart_rate_of_a_day():
    d = fresh()
    d["profile"]["birth_date"] = "1986-12-29"  # forty: at most 180
    for i in range(1, 11):
        send(d, days=[{"day": (TODAY - timedelta(days=i)).isoformat(), "metric": "resting_hr", "value": 58, "source": WATCH}])
    send(d, days=[{"day": "2026-12-29", "metric": "resting_hr", "value": 55, "source": WATCH}, {"day": "2026-12-29", "metric": "heart", "value": 70, "low": 46, "high": 134, "source": WATCH}],
         records=[{"id": "m1", "type": "move", "start": "2026-12-29T08:00:00+11:00", "end": "2026-12-29T08:30:00+11:00", "what": "Walk", "source": WATCH}])
    beats = [50] * 480 + [95] * 20 + [131] * 10 + [70] * 30
    h = nights.heart_day(d, TODAY, {"heart": beats})
    assert h["say"] == "Your resting heart rate is 3 lower than usual. The highest was 134, during a walk."
    assert (h["low"], h["high"], h["high_at"], h["last"]) == (46, 134, 500, {"at": 539, "v": 70})
    assert {z["id"]: z["minutes"] for z in h["zones"]} == {"resting": 510, "light": 20, "moderate": 10, "hard": 0}
    d["profile"]["birth_date"] = None
    assert nights.heart_day(d, TODAY, {"heart": beats})["zones"] is None
    assert nights.heart_day(d, date(2026, 11, 1), None) is None


def test_the_new_things_show_themselves_once():
    d = fresh(today_tiles=["sleep", "steps", "resting_hr"])
    send(d, days=[{"day": "2026-12-28", "metric": "steps", "value": 1, "source": WATCH}])
    hrv = {"metric": "hrv", "value": 50, "source": WATCH}
    send(d, days=[{"day": "2026-12-28", **hrv}])
    assert d["settings"]["today_tiles"] == ["sleep", "steps", "resting_hr", "hrv"]
    d["settings"]["today_tiles"].remove("hrv")
    send(d, days=[{"day": "2026-12-29", **hrv}])
    assert "hrv" not in d["settings"]["today_tiles"]
    d = fresh(today_tiles=["weight", "steps"])
    send(d, days=[{"day": "2026-12-28", "metric": "skin", "value": -0.34, "source": WATCH}])
    assert d["settings"]["today_tiles"] == ["weight", "steps"] and d["watch"]["2026-12-28"]["skin"]["v"] == -0.34


def test_what_was_switched_off_stays_off_until_asked_for(ctx):
    d = fresh(today_tiles=["sleep", "steps"])
    d["settings"]["hidden_tiles"] = ["hrv"]
    send(d, days=[{"day": "2026-12-28", "metric": "steps", "value": 1, "source": WATCH}])
    send(d, days=[{"day": "2026-12-28", "metric": "hrv", "value": 50, "source": WATCH}])
    assert d["settings"]["today_tiles"] == ["sleep", "steps"]
    A.set_profile(ctx, d, A.SetProfile(hide_tiles=["steps", "nonsense"]))
    assert (d["settings"]["today_tiles"], d["settings"]["hidden_tiles"]) == (["sleep"], ["hrv", "steps"])
    A.set_profile(ctx, d, A.SetProfile(today_tiles=["hrv", "sleep"]))
    assert (d["settings"]["today_tiles"], d["settings"]["hidden_tiles"]) == (["hrv", "sleep"], ["steps"])


def test_the_assistant_is_told_what_is_known_and_what_isnt(ctx):
    d = fresh()
    assert "Last night" not in ai_context(d, ctx)  # nobody with a watch here
    nightly(d)
    assert "no sleep was recorded. That means not known, never a bad night" in ai_context(d, ctx)
    send(d, records=[last(8, deep=70, rem=100, light=310, awake=20)], days=[{"day": "2026-12-29", "metric": "hrv", "value": 51, "source": WATCH}])
    told = ai_context(d, ctx)
    assert "Last night (recorded): 8 h 00 min. A good night. An hour longer than usual." in told and "hrv 51 ms" in told


@pytest.fixture
def ctx():
    from app.items.spec import ItemContext

    return ItemContext(db=None, user=None, file_id=None, now=NOW, tz=SYD)


# ------------------------------------------------------------------ the brief


SLEPT = {"level": "good", "why": "", "long": "7 hours 40 minutes", "than": None, "awake": None, "url": "/apps/health/f?look=sleep"}


@pytest.mark.parametrize("sleep, words", [
    (SLEPT, "You slept well last night: 7 hours 40 minutes."),
    ({**SLEPT, "than": "an hour longer than usual"}, "You slept well last night: 7 hours 40 minutes, an hour longer than usual."),
    ({**SLEPT, "level": "poor", "why": "short", "long": "5 hours", "than": "two hours less than usual"}, "You didn't sleep well last night: 5 hours, two hours less than usual."),
    ({**SLEPT, "level": "poor", "why": "restless", "awake": "two hours"}, "You didn't sleep well last night: 7 hours 40 minutes, and awake for two hours in between."),
    ({**SLEPT, "level": "fair", "long": "6 hours 40 minutes"}, "You slept 6 hours 40 minutes last night."),
])
def test_the_brief_says_how_they_slept(sleep, words):
    raw = {**day("wed 7:30", ev("Dentist", "10:00")), "sleep": sleep}
    found = brief.facts(raw)
    f = next(f for f in found if f.kind == "sleep")
    assert f.text == words and f.local and f.section == "sleep"
    assert ("sleep" in [x.kind for x in brief.choose(found)])


@pytest.mark.parametrize("when, sleep, asked", [
    ("wed 7:30", None, False), ("wed 7:30", {**SLEPT, "level": None}, False), ("wed 13:30", SLEPT, False), ("wed 2:30", SLEPT, False), ("wed 20:00", SLEPT, True),
])
def test_the_brief_says_nothing_about_a_night_it_doesnt_know(when, sleep, asked):
    raw = {**day(when, ev("Dentist", "21:30")), "sleep": sleep}
    assert not any(f.kind == "sleep" or "sle" in f.text for f in brief.facts(raw, asked=asked))


def test_an_empty_day_still_says_what_is_next():
    raw = {**day("wed 8:00", soon=[(1, "10:00", "event", "Dentist")]), "sleep": SLEPT}
    said = " ".join(f.text for f in brief.choose(brief.facts(raw)))
    assert said == "Nothing on today. You slept well last night: 7 hours 40 minutes. Next is Dentist tomorrow at 10."


# --------------------------------------------------------------- over the wire


async def _bring(client, h, **body):  # noqa: F811
    r = await client.post("/api/items/k/health/import", json=body, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def test_a_day_as_it_went(db, client):  # noqa: F811
    me, other = await mk_user(db, "me"), await mk_user(db, "other")
    fid = await put(db, me, "health", SPEC.validate({"settings": {"today_tiles": []}}))
    now = service.make_context(db, me, fid).now
    today, eve = now.date().isoformat(), (now.date() - timedelta(days=1)).isoformat()
    end = now.replace(hour=0, minute=10, second=0, microsecond=0)
    sleep = night("s1", (end - timedelta(hours=7)).isoformat(), end.isoformat(), deep=60, rem=60, light=290, awake=10, stages=[["light", 9000], ["deep", 3600], ["light", 8400], ["rem", 3600]])
    heart = lambda d, v: ({"day": d, "metric": "heart", "value": 60, "low": 50, "high": 90, "source": WATCH}, {"day": d, "metric": "heart", "values": v, "source": WATCH})  # noqa: E731
    (a, da), (b, dbb) = heart(today, [55] * 10), heart(eve, [60] * 1440)
    await _bring(client, H(me), days=[a, b], details=[da, dbb], records=[sleep])

    got = (await client.get("/api/items/k/health/detail", headers=H(me))).json()
    assert got["day"] == today and got["heart"] == [55] * 10 and got["steps"] is None
    n = got["night"]
    assert len(n["heart"]["values"]) == 420 and n["heart"]["low"] == 55 and n["through"][0] == ["light", 9000] and n["level"]
    assert (await client.get(f"/api/items/k/health/detail?day={eve}", headers=H(me))).json()["night"] is None
    d = await get(db, me, "health")
    assert d["settings"]["today_tiles"] == ["sleep", "heart"]
    assert (await client.get("/api/items/k/health/detail", headers=H(other))).status_code == 404

    # Taken out by the person: there's no trace of it at once, and the next import clears it away.
    gone = copy.deepcopy(d)
    W.take_out(gone, n["id"])
    await put(db, me, "health", gone)
    assert (await client.get("/api/items/k/health/detail", headers=H(me))).json()["night"] is None
    await _bring(client, H(me), days=[a])
    left = (await db.execute(select(HealthDetail.what).where(HealthDetail.file_id == fid))).scalars().all()
    assert sorted(left) == ["heart", "heart"]
    # No more from this watch: all of it goes.
    r = await client.delete(f"/api/items/k/health/sources/{d['sources'][0]['id']}", headers=H(me))
    assert r.status_code == 200
    assert await db.scalar(select(func.count()).select_from(HealthDetail).where(HealthDetail.file_id == fid)) == 0


async def test_the_assistant_reads_a_night_and_a_heart_rate(db, client):  # noqa: F811
    me = await mk_user(db, "me")
    await put(db, me, "health", SPEC.validate({}))
    none = await act(db, me, "night_details", {}, "health")
    assert none.result["recorded"] is False and "don't call it a bad" in none.result["note"]
    assert (await act(db, me, "heart_rate_day", {}, "health")).result["recorded"] is False
    over = (await act(db, me, "today_overview", {}, "health")).result
    assert over["last_night"]["recorded"] is False and over["not_recorded_lately"] == {}


async def test_today_only_knows_a_night_that_was_recorded(db, client, monkeypatch):  # noqa: F811
    asked = []

    async def ask(user_id):
        asked.append(user_id)

    monkeypatch.setattr(phones, "ask", ask)
    me = await mk_user(db, "me")
    fid = await put(db, me, "health", SPEC.validate({"settings": {"today_tiles": []}}))
    at = service.make_context(db, me, fid).now.replace(hour=8, minute=0)
    assert await today_day._slept(db, me, {}, at) is None and asked == []  # no watch: nobody to ask
    d = fresh()
    end = at.replace(hour=6, minute=30)
    W.merge(d, W.Import(records=[night("old", (end - timedelta(days=3, hours=7)).isoformat(), (end - timedelta(days=3)).isoformat())]), at)
    await put(db, me, "health", SPEC.validate(d))
    assert await today_day._slept(db, me, {}, at) is None and asked == [me.id]  # it may still be on the phone
    W.merge(d, W.Import(records=[night("new", (end - timedelta(hours=8)).isoformat(), end.isoformat())]), at)
    await put(db, me, "health", SPEC.validate(d))
    got = await today_day._slept(db, me, {}, at)
    assert got["level"] == "good" and got["long"] == "8 hours" and got["url"].endswith("?look=sleep")
    assert await today_day._slept(db, me, {}, at.replace(hour=20)) is None


async def test_the_board_and_my_day_say_it_only_when_it_was_recorded(db, client):  # noqa: F811
    from app.chat.tools.base import ToolContext
    from app.chat.tools.crossapp import MyDayTool

    me = await mk_user(db, "me")
    fid = await put(db, me, "health", SPEC.validate({"settings": {"today_tiles": ["sleep"]}}))
    now = service.make_context(db, me, fid).now

    async def told() -> tuple:
        ctx = ToolContext(db=db, user=me, conversation_id=uuid.uuid4(), user_message_id=uuid.uuid4(), turn={})
        board = (await client.get("/api/today", headers=H(me))).json()["sections"]["health"]["night"]
        return board, (await MyDayTool().run(ctx, {"start": (now.date() - timedelta(days=1)).isoformat(), "end": now.date().isoformat()})).content

    board, mine = await told()
    assert board is None and "slept" not in mine
    end = now.replace(hour=0, minute=10, second=0, microsecond=0)
    await _bring(client, H(me), records=[night("s1", (end - timedelta(hours=8)).isoformat(), end.isoformat(), deep=80, rem=100, light=300, awake=5)])
    board, mine = await told()
    assert board["h"] == "8 h 00 min" and board["say"] == "A good night." and board["phases"]["deep"] == 80 and board["url"].endswith("?look=sleep")
    assert mine.count("slept") == 1 and "slept 8 h 00 min the night before (recorded). A good night." in mine
