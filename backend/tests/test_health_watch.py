"""Readings from a watch or a phone: the same thing sent twice, corrected late,
taken back, typed by the person as well. And who may send them."""
from __future__ import annotations

import copy
import json
import random
import time
import uuid
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from app.items.kinds.health import SPEC
from app.items.kinds.health import science as S
from app.items.kinds.health import watch as W
from app.items.kinds.health.how import how
from tests.test_habits_circles import act, get, hb, put
from tests.test_notes_core import H, client, mk_user  # noqa: F401 (fixtures)

SYD = ZoneInfo("Australia/Sydney")
NOW = datetime(2026, 12, 29, 9, 0, tzinfo=SYD)
WATCH = {"name": "Pixel Watch 4", "kind": "watch"}
PHONE = {"name": "Pixel 9", "kind": "phone"}


def fresh(**settings) -> dict:
    d = SPEC.validate({})
    d["settings"].update(settings)
    return d


def send(d: dict, *, days=(), records=(), deleted=(), now=NOW) -> dict:
    out = W.merge(d, W.Import(days=list(days), records=list(records), deleted=list(deleted)), now)
    clean = SPEC.validate(d)
    d.clear()
    d.update(clean)
    json.dumps(d)
    return out


def night(id="s1", start="2026-12-28T23:00:00+11:00", end="2026-12-29T06:30:00+11:00", **k) -> dict:
    return {"id": id, "type": "sleep", "start": start, "end": end, "source": WATCH, "changed": "2026-12-29T07:00:00+11:00", **k}


def typed(d: dict, metric: str, at: str, **k) -> None:
    d["readings"].append({"id": f"t{len(d['readings'])}", "metric": metric, "at": at, **k})
    d.update(SPEC.validate(d))


def test_a_night_with_its_phases_counts_the_time_asleep():
    d = fresh()
    out = send(d, records=[night(deep=70, rem=95, light=245, awake=40)])
    assert out["saved"] == 1 and not out["skipped"]
    [s] = d["watch"]["2026-12-29"]["sleep"]
    assert s["h"] == round(410 / 60, 2) and s["deep"] == 70 and s["awake"] == 40
    assert S.daily(d, "sleep") == {"2026-12-29": s["h"]}
    assert d["sources"] == [{"id": s["src"], "name": "Pixel Watch 4", "kind": "watch", "off": False}]
    d2 = fresh()
    send(d2, records=[night(awake=30)])  # no phases: the time in bed, without what it saw awake
    assert S.daily(d2, "sleep") == {"2026-12-29": 7.0}


def test_the_same_thing_twice_is_one_thing():
    d = fresh()
    what = dict(
        days=[{"day": "2026-12-28", "metric": "steps", "value": 8123, "source": WATCH}, {"day": "2026-12-28", "metric": "heart", "value": 71, "low": 48, "high": 141, "source": WATCH}],
        records=[night(), {"id": "w1", "type": "weight", "start": "2026-12-29T06:50:00+11:00", "value": 75.42, "source": {"name": "Scale", "kind": "scale"}},
                 {"id": "b1", "type": "bp", "start": "2026-12-29T07:00:00+11:00", "sys": 124, "dia": 78, "pulse": 61},
                 {"id": "m1", "type": "move", "start": "2026-12-28T17:00:00+11:00", "end": "2026-12-28T17:42:00+11:00", "what": "Walk", "km": 3.4, "source": WATCH}],
    )
    assert send(d, **what)["saved"] == 6
    was = copy.deepcopy(d)
    for _ in range(3):
        assert send(d, **what) == {"saved": 0, "removed": 0, "skipped": [], "heard": [s["id"] for s in d["sources"]]}
        assert d == was
    assert S.daily(d, "exercise") == {"2026-12-28": 42.0}


def test_a_late_correction_wins_and_an_old_copy_doesnt():
    d = fresh()
    send(d, records=[night()])
    better = night(end="2026-12-29T07:10:00+11:00", changed="2026-12-29T07:30:00+11:00")
    assert send(d, records=[better])["saved"] == 1
    assert S.daily(d, "sleep") == {"2026-12-29": round(8 + 10 / 60, 2)}
    assert send(d, records=[night()])["saved"] == 0  # the first one again, late
    assert S.daily(d, "sleep") == {"2026-12-29": round(8 + 10 / 60, 2)}
    # A correction that moves it to another day leaves nothing behind.
    moved = night(start="2026-12-27T23:00:00+11:00", end="2026-12-28T06:00:00+11:00", changed="2026-12-29T08:00:00+11:00")
    assert send(d, records=[moved])["saved"] == 1
    assert list(d["watch"]) == ["2026-12-28"]
    send(d, days=[{"day": "2026-12-28", "metric": "steps", "value": 4000, "source": WATCH, "changed": "2026-12-28T12:00:00+11:00"}])
    send(d, days=[{"day": "2026-12-28", "metric": "steps", "value": 9000, "source": WATCH, "changed": "2026-12-28T23:00:00+11:00"}])
    send(d, days=[{"day": "2026-12-28", "metric": "steps", "value": 4000, "source": WATCH, "changed": "2026-12-28T12:00:00+11:00"}])
    assert S.daily(d, "steps") == {"2026-12-28": 9000}


def test_what_the_source_takes_back_goes():
    d = fresh()
    send(d, records=[night(), {"id": "w1", "type": "weight", "start": "2026-12-29T06:50:00+11:00", "value": 75.4}])
    out = send(d, deleted=["s1", "w1", "never heard of", "s1"])
    assert out["removed"] == 2 and d["watch"] == {} and d["readings"] == []
    assert send(d, deleted=["s1"])["removed"] == 0
    assert send(d, records=[night()])["saved"] == 1  # its own to give again


def test_what_the_person_takes_out_never_comes_back():
    d = fresh()
    what = dict(days=[{"day": "2026-12-28", "metric": "steps", "value": 8123, "source": WATCH}], records=[night(), {"id": "w1", "type": "weight", "start": "2026-12-29T06:50:00+11:00", "value": 75.4}])
    send(d, **what)
    for rid in (d["readings"][0]["id"], d["watch"]["2026-12-29"]["sleep"][0]["id"], "steps:2026-12-28"):
        assert W.take_out(d, rid)
    assert send(d, **what)["saved"] == 0
    assert d["watch"] == {} and d["readings"] == []


def test_what_the_person_corrects_is_theirs():
    d = fresh()
    rec = {"id": "w1", "type": "weight", "start": "2026-12-29T06:50:00+11:00", "value": 75.4, "changed": "2026-12-29T06:51:00+11:00"}
    send(d, records=[rec])
    d["readings"][0].update(value=74.9, src="", rev=0)
    send(d, records=[{**rec, "value": 80, "changed": "2026-12-29T08:00:00+11:00"}], deleted=["w1"])
    assert [r["value"] for r in d["readings"]] == [74.9]


def test_typed_and_measured_is_never_two():
    d = fresh()
    typed(d, "weight", "2026-12-29T07:30:00+11:00", value=75.4)
    typed(d, "bp", "2026-12-29T07:05:00+11:00", sys=124, dia=78)
    typed(d, "steps", "2026-12-28T20:00:00+11:00", value=6000)
    send(d, days=[{"day": "2026-12-28", "metric": "steps", "value": 8123, "source": WATCH}],
         records=[{"id": "w1", "type": "weight", "start": "2026-12-29T06:50:00+11:00", "value": 75.42},
                  {"id": "b1", "type": "bp", "start": "2026-12-29T07:00:00+11:00", "sys": 124, "dia": 78},
                  {"id": "b2", "type": "bp", "start": "2026-12-29T07:02:00+11:00", "sys": 131, "dia": 80}])
    assert len(S.rows(d, "weight")) == 1 and [r["sys"] for r in S.rows(d, "bp")] == [131, 124]
    assert S.daily(d, "steps") == {"2026-12-28": 8123}  # the watch counted more; never the two together
    # typed after it came, too
    d = fresh()
    send(d, records=[{"id": "w1", "type": "weight", "start": "2026-12-29T06:50:00+11:00", "value": 75.42}])
    typed(d, "weight", "2026-12-29T07:30:00+11:00", value=75.4)
    assert len(d["readings"]) == 1 and not d["readings"][0].get("src")


def test_a_night_typed_and_seen_by_the_watch_is_one_night():
    d = fresh()
    typed(d, "sleep", "2026-12-29T06:30:00+11:00", value=7.5, bed="2026-12-28T23:00:00+11:00")
    send(d, records=[night(), night(id="nap", start="2026-12-29T07:30:00+11:00", end="2026-12-29T08:00:00+11:00")])
    assert S.daily(d, "sleep") == {"2026-12-29": 8.0}  # theirs, and the nap they didn't write down
    d = fresh()
    typed(d, "sleep", "2026-12-29T08:00:00+11:00", value=6)  # "slept 6 hours"
    send(d, records=[night()])
    assert S.daily(d, "sleep") == {"2026-12-29": 6.0}


def test_a_phone_and_a_watch_that_saw_the_same():
    d = fresh()
    send(d, records=[night(deep=60, rem=90, light=250), night(id="p1", start="2026-12-28T22:30:00+11:00", end="2026-12-29T07:00:00+11:00", source=PHONE)],
         days=[{"day": "2026-12-28", "metric": "steps", "value": 9000, "source": WATCH}, {"day": "2026-12-28", "metric": "steps", "value": 7000, "source": PHONE}])
    assert S.daily(d, "sleep") == {"2026-12-29": round(400 / 60, 2)}
    assert S.daily(d, "steps") == {"2026-12-28": 9000}


def test_one_bad_thing_never_costs_the_rest():
    d = fresh()
    out = send(d, days=[{"day": "2026-12-28", "metric": "steps", "value": -1}, {"day": "2027-03-01", "metric": "steps", "value": 10}, {"day": "2026-12-28", "metric": "steps", "value": 5000, "source": WATCH}],
               records=[{"id": "x", "type": "ecg", "start": "2026-12-29T06:50:00+11:00"}, {"id": "y", "type": "weight", "start": "2026-12-29T06:50:00+11:00", "value": 7000},
                        {"id": "z", "type": "weight", "start": "2026-12-29T06:50:00", "value": 75}, {"id": "q", "type": "bp", "start": "2026-12-29T06:50:00+11:00", "sys": 70, "dia": 120}, night()])
    assert out["saved"] == 2 and len(out["skipped"]) == 6
    assert "7000" not in json.dumps(out["skipped"])


def test_a_night_abroad_is_on_the_day_it_was_there():
    d = fresh()
    send(d, records=[night(start="2026-12-20T23:00:00+01:00", end="2026-12-21T07:00:00+01:00")])
    assert list(d["watch"]) == ["2026-12-21"]


def test_no_more_from_this_one():
    d = fresh()
    send(d, days=[{"day": "2026-12-28", "metric": "steps", "value": 9000, "source": WATCH}], records=[night(), {"id": "w1", "type": "weight", "start": "2026-12-29T06:50:00+11:00", "value": 75.4, "source": {"name": "Scale", "kind": "scale"}}])
    assert W.forget(d, d["sources"][0]["id"]) == 2
    assert d["watch"] == {} and len(d["readings"]) == 1
    assert send(d, records=[night()])["saved"] == 0


def test_a_watch_can_be_followed_in_the_sentence():
    d = fresh(today_tiles=["sleep", "steps"])
    first = date(2026, 12, 29)
    send(d, records=[night(id=f"n{i}", start=f"{first - timedelta(days=i + 1)}T23:00:00+11:00", end=f"{first - timedelta(days=i)}T0{6 if i < 7 else 7}:00:00+11:00") for i in range(30)],
         days=[{"day": str(first - timedelta(days=i)), "metric": "steps", "value": 8000 + i, "source": WATCH} for i in range(30)])
    assert how(d, NOW, "AU")["text"] == "Sleep has been shorter this week, and steps are steady."


def test_ten_years_are_quick_and_fit():
    d, rnd, first = fresh(today_tiles=["weight", "bp", "sleep", "mood", "steps"]), random.Random(4), date(2026, 12, 29) - timedelta(days=3650)
    days, records = [], []
    for i in range(3651):
        day = first + timedelta(days=i)
        days += [{"day": str(day), "metric": "steps", "value": rnd.randint(2000, 15000), "source": WATCH}, {"day": str(day), "metric": "resting_hr", "value": rnd.randint(52, 64), "source": WATCH},
                 {"day": str(day), "metric": "heart", "value": 70, "low": 47, "high": 150, "source": WATCH}]
        records.append(night(id=f"n{i}", start=f"{day - timedelta(days=1)}T23:00:00+11:00", end=f"{day}T06:{rnd.randint(10, 59)}:00+11:00", deep=60, rem=80, light=250, awake=20))
        d["readings"] += [{"id": f"a{i}", "metric": "weight", "at": f"{day}T07:00:00+11:00", "value": 75 + rnd.random()}, {"id": f"b{i}", "metric": "bp", "at": f"{day}T07:00:00+11:00", "sys": 124, "dia": 78},
                          {"id": f"c{i}", "metric": "mood", "at": f"{day}T20:00:00+11:00", "value": 4}]
        if i % 3 == 0:
            d["doses"] += [{"id": f"d{i}", "med_id": "m", "day": str(day), "slot": "08:00", "status": "taken"}]
    d = SPEC.validate(d)
    for i in range(0, len(days), 4000):
        W.merge(d, W.Import(days=days[i : i + 4000]), NOW)
    W.merge(d, W.Import(records=records), NOW)
    d = SPEC.validate(d)
    size = len(json.dumps(d, separators=(",", ":")))
    assert size < SPEC.max_bytes * 0.75, size
    t = time.perf_counter()
    assert "steady" in how(d, NOW, "AU")["text"]
    assert time.perf_counter() - t < 1.5
    t = time.perf_counter()
    W.merge(d, W.Import(days=days[-60:], records=records[-20:]), NOW)
    assert time.perf_counter() - t < 1.5


# ------------------------------------------------------------ over the wire


async def _phone(db, user, scopes=("health",)) -> tuple[str, str]:
    from app.auth.app_passwords import AppPassword, hint, new_token, token_hash

    token = new_token()
    db.add(AppPassword(user_id=user.id, name="Pixel 9", token_hash=token_hash(token), hint=hint(token), scopes=list(scopes)))
    await db.commit()
    return (user.username, token)


async def test_only_the_persons_own_phone_brings_things_in(db, client):  # noqa: F811
    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    payload = {"records": [{"id": "w1", "type": "weight", "start": "2026-01-02T06:50:00+00:00", "value": 71.3, "source": WATCH}]}
    phone = await _phone(db, ann)
    assert (await client.post("/api/items/k/health/import", auth=phone, json=payload)).status_code == 404  # no Health yet
    await put(db, ann, "health", {})
    await put(db, bob, "health", {})
    for auth, code in ((None, 401), (("ann", "pmt_wrong"), 401), (await _phone(db, ann, ["assistant", "widgets"]), 403)):
        assert (await client.post("/api/items/k/health/import", auth=auth, json=payload)).status_code == code
    r = await client.post("/api/items/k/health/import", auth=phone, json=payload)
    assert r.status_code == 200 and r.json()["saved"] == 1 and "71.3" not in r.text
    first = r.json()["revision"]
    assert (await client.post("/api/items/k/health/import", auth=phone, json=payload)).json()["revision"] == first  # twice changes nothing
    assert len((await get(db, ann, "health"))["readings"]) == 1 and (await get(db, bob, "health"))["readings"] == []
    # Signed in works too; and the phone's password opens nothing else of Health.
    assert (await client.post("/api/items/k/health/import", headers=H(ann), json={"deleted": ["w1"]})).json()["removed"] == 1
    for path in ("/api/items/k/health/around", "/api/items"):
        assert (await client.get(path, auth=phone)).status_code == 401
    assert (await client.post("/api/items/k/health/import", auth=phone, json={"records": [{}] * 4001})).status_code == 422


async def test_new_phones_may_bring_health_things_in():
    from app.auth.app_passwords import SCOPES
    from app.auth.pairing_router import SCOPES as PAIRED

    assert "health" in SCOPES and "health" in PAIRED


async def test_nothing_measured_is_logged(db, client, caplog):  # noqa: F811
    ann = await mk_user(db, "ann")
    await put(db, ann, "health", {})
    with caplog.at_level("DEBUG"):
        await client.post("/api/items/k/health/import", headers=H(ann), json={"records": [
            {"id": "w1", "type": "weight", "start": "2026-01-02T06:50:00+00:00", "value": 71.39}, {"id": "w2", "type": "weight", "start": "2026-01-02T06:50:00+00:00", "value": 7139}]})
    ours = [r.getMessage() for r in caplog.records if r.name.startswith("promptly")]
    assert not any("71.39" in m or "7139" in m for m in ours)


async def test_what_the_other_apps_add_and_switching_a_watch_off(db, client):  # noqa: F811
    ann = await mk_user(db, "ann")
    await put(db, ann, "health", {})
    empty = (await client.get("/api/items/k/health/around", headers=H(ann))).json()
    assert empty == {"lines": [], "water": None, "heard": {}, "macros": False}
    from app.items import service

    today = service.make_context(db, ann, None).today
    day = lambda n: (today - timedelta(days=n)).isoformat()  # noqa: E731
    await put(db, ann, "workout", {"workouts": [{"id": f"w{i}", "name": "Legs", "date": day(i * 2), "started_at": f"{day(i * 2)}T08:00:00+00:00"} for i in range(3)]})
    await put(db, ann, "meals", {"days": {day(i): {"entries": [{"id": f"e{i}", "name": "Soup", "meal": "lunch", "n": {"kcal": 2150}}], "water_ml": 750} for i in range(5)}})
    got = (await client.get("/api/items/k/health/around", headers=H(ann))).json()
    assert [x["text"] for x in got["lines"]] == ["Legs today", "About 2,150 kcal a day"]
    assert "/apps/workout/" in got["lines"][0]["url"]
    assert got["water"]["ml"] == 750 and got["macros"]
    await client.post("/api/items/k/health/import", headers=H(ann), json={"days": [{"day": day(1), "metric": "steps", "value": 9000, "source": WATCH}]})
    [src] = (await get(db, ann, "health"))["sources"]
    assert src["id"] in (await client.get("/api/items/k/health/around", headers=H(ann))).json()["heard"]
    assert (await client.delete(f"/api/items/k/health/sources/{src['id']}", headers=H(ann))).json()["removed"] == 1
    assert (await client.post("/api/items/k/health/import", headers=H(ann), json={"days": [{"day": day(1), "metric": "steps", "value": 9000, "source": WATCH}]})).json()["saved"] == 0
    assert (await client.post(f"/api/items/k/health/sources/{src['id']}/on", headers=H(ann))).status_code == 200
    assert (await client.post("/api/items/k/health/import", headers=H(ann), json={"days": [{"day": day(1), "metric": "steps", "value": 9000, "source": WATCH}]})).json()["saved"] == 1
    bob = await mk_user(db, "bob")
    await put(db, bob, "health", {})
    assert (await client.delete(f"/api/items/k/health/sources/{src['id']}", headers=H(bob))).status_code == 404


# ------------------------------------------------------------ a mood, once


async def test_a_mood_is_entered_once(db):
    ann = await mk_user(db, "ann")
    from app.items import service

    now = service.make_context(db, ann, None).now
    d1, d2 = now.date().isoformat(), (now - timedelta(days=1)).date().isoformat()
    await put(db, ann, "health", {})
    await put(db, ann, "journal", {"entries": [{"id": "a", "date": d2, "time": "08:00", "mood": 2, "body": "private words"}, {"id": "b", "date": d2, "time": "21:00", "mood": 4}]})
    h = await get(db, ann, "health")
    assert [(r["value"], r["src"], r["at"][:16]) for r in h["readings"]] == [(4, "journal", f"{d2}T21:00")]
    assert "private" not in json.dumps(h)
    # Written in Health: today's entry starts with it, and nothing is doubled.
    await act(db, ann, "log_metrics", {"readings": [{"metric": "mood", "value": 5}, {"metric": "mood", "value": 3, "at": f"{d2}T22:00:00"}]}, "health")
    h = await get(db, ann, "health")
    assert S.daily(h, "mood") == {d2: 3, d1: 5}  # theirs stands
    j = await get(db, ann, "journal")
    await put(db, ann, "journal", {"entries": [*j["entries"], {"id": "c", "date": d1, "time": "09:00", "body": "x"}]})
    j = await get(db, ann, "journal")
    assert next(e for e in j["entries"] if e["id"] == "c")["mood"] == 5
    assert S.daily(await get(db, ann, "health"), "mood") == {d2: 3, d1: 5}
    # The entries go: what was typed in Health stays.
    await put(db, ann, "journal", {"entries": []})
    assert S.daily(await get(db, ann, "health"), "mood") == {d2: 3, d1: 5}


async def test_a_weigh_in_ticks_a_habit(db):
    ann = await mk_user(db, "ann")
    await put(db, ann, "habits", {"habits": [hb("scale", source={"rule": "weigh_in"})]})
    await put(db, ann, "health", {})
    await act(db, ann, "log_metrics", {"readings": [{"metric": "weight", "value": 70}]}, "health")
    [h] = (await get(db, ann))["habits"]
    assert [x["src"] for x in h["logs"]] == ["weigh_in"]


# --------------------------------------------- Taken and Skip on the notification


async def test_taken_and_skip_on_the_notification(db):
    from app.notifications import actions as N

    ann = await mk_user(db, "ann")
    fid = await put(db, ann, "health", {})
    await act(db, ann, "add_medication", {"name": "Ramipril", "times": ["08:00", "20:00"], "start": "2026-01-01", "remaining": 30}, "health")
    data = await get(db, ann, "health")
    mid = data["medications"][0]["id"]
    from app.items import service

    day = (service.make_context(db, ann, None).today - timedelta(days=1)).isoformat()
    key = f"dose:{mid}:{day}T20:00"
    taken, skip = N.dose_buttons(ann, fid, key)["actions"]
    assert (taken["title"], skip["title"]) == ("Taken", "Skip")
    assert N.dose_buttons(ann, fid, f"refill:{mid}:2026-W1") is None and N.dose_buttons(ann, fid, "weigh:2026-01-01") is None
    says = await N.perform(db, taken["token"])  # the next morning: still last night's dose
    assert says == "Your 20:00 dose is marked taken" and "Ramipril" not in says
    data = await get(db, ann, "health")
    assert [(x["day"], x["slot"], x["status"]) for x in data["doses"]] == [(day, "20:00", "late")] or data["doses"][0]["status"] == "taken"
    assert data["medications"][0]["remaining"] == 29
    # The second nudge, the other button, the same one again: it stays as it was.
    again = N.dose_buttons(ann, fid, f"{key}:again")["actions"]
    for b in (again[0], again[1], skip, taken):
        assert await N.perform(db, b["token"]) == "Your 20:00 dose was already marked taken"
    after = await get(db, ann, "health")
    assert after["doses"] == data["doses"] and after["medications"][0]["remaining"] == 29
    await act(db, ann, "set_profile", {"discreet_reminders": False}, "health")
    assert (await N.perform(db, N.dose_buttons(ann, fid, f"dose:{mid}:{day}T08:00")["actions"][1]["token"])) == "Ramipril is marked skipped"
    bob = await mk_user(db, "bob")
    with pytest.raises(N.ActionRefused):
        await N.perform(db, N.dose_buttons(bob, fid, f"dose:{mid}:{day}T08:00")["actions"][0]["token"])


async def test_a_dose_is_its_own_day_wherever_they_are(db):
    from app.notifications import actions as N

    ann = await mk_user(db, "ann")
    ann.settings = {**(ann.settings or {}), "timezone": "Pacific/Auckland"}
    await db.commit()
    fid = await put(db, ann, "health", {})
    await act(db, ann, "add_medication", {"name": "Ramipril", "times": ["08:00"], "start": "2026-01-01"}, "health")
    mid = (await get(db, ann, "health"))["medications"][0]["id"]
    from app.items import service

    day = (service.make_context(db, ann, None).today - timedelta(days=1)).isoformat()
    token = N.dose_buttons(ann, fid, f"dose:{mid}:{day}T08:00")["actions"][0]["token"]
    ann.settings = {**ann.settings, "timezone": "America/Los_Angeles"}  # they flew
    await db.commit()
    await N.perform(db, token)
    assert [(x["day"], x["slot"]) for x in (await get(db, ann, "health"))["doses"]] == [(day, "08:00")]


async def test_water_is_logged_in_macros_by_who_has_it(db):
    from app.items.spec import ActionError

    ann = await mk_user(db, "ann")
    await put(db, ann, "health", {})
    await act(db, ann, "log_metrics", {"readings": [{"metric": "water", "value": 250}]}, "health")
    await put(db, ann, "meals", {})
    with pytest.raises(ActionError, match="Macros"):
        await act(db, ann, "log_metrics", {"readings": [{"metric": "water", "value": 250}]}, "health")


async def test_a_result_knows_its_report(db):
    from app.files.models import UserFile

    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    for u in (ann, bob):
        db.add(UserFile(user_id=u.id, filename="bloods.pdf", original_filename="bloods.pdf", mime_type="application/pdf", size_bytes=1, storage_path=f"x/{u.username}"))
    await db.commit()
    await put(db, ann, "health", {})
    await act(db, ann, "add_lab_result", {"results": [{"test": "LDL", "value": 3, "source": "bloods.pdf"}, {"test": "HDL", "value": 1, "source": "other.pdf"}]}, "health")
    a, b = (await get(db, ann, "health"))["labs"]
    f = await db.get(UserFile, uuid.UUID(a["source_file_id"]))
    assert f.user_id == ann.id and b["source_file_id"] is None


def test_the_line_from_workout():
    from app.items.kinds.health.neighbours import from_workout

    today = date(2026, 12, 30)
    one = lambda d, **k: {"id": d, "name": "Push day", "date": d, "duration_s": 3120, "exercises": [], **k}  # noqa: E731
    assert from_workout({"workouts": []}, today) == ""
    assert from_workout({"workouts": [one("2026-12-20")]}, today) == ""
    assert from_workout({"workouts": [one("2026-12-25"), one("2026-12-28")]}, today) == "Trained twice in the last week"
    assert from_workout({"workouts": [one("2026-12-28"), one("2026-12-30")]}, today) == "Push day today, 52 minutes"
    assert from_workout({"workouts": [one("2026-12-30"), one("2026-12-30", name="Run")]}, today) == "Push day and Run today"


async def test_a_dose_in_the_bell_is_taken_there_or_anywhere(db, client):  # noqa: F811
    """Its line has the same two buttons, is there once, says no name when
    their reminders don't, and leaves when the dose is marked anywhere."""
    from app.bell import live
    from app.items import service
    from app.notifications import dispatch as D
    from app.notifications.actions import dose_buttons

    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    fid = await put(db, ann, "health", {})
    today = service.make_context(db, ann, None).today.isoformat()
    # Due since midnight, whatever time it is now.
    await act(db, ann, "add_medication", {"name": "Ramipril", "times": ["00:00"], "start": "2026-01-01"}, "health")
    mid = (await get(db, ann, "health"))["medications"][0]["id"]

    async def remind(day: str, again: str = "") -> None:
        key = f"dose:{mid}:{day}T00:00{again}"
        extra = {**dose_buttons(ann, fid, key), "app": "health"}
        await D._dispatch(user_id=ann.id, category="item_reminder", payload=D.PushPayload(title="Time for your 00:00 dose", body="Take it, or skip it.", url="/x", tag=f"item:{key}", extra=extra))

    async def lines(u=ann) -> list[dict]:
        await live.forget_day(u.id)
        return [x for x in (await client.get("/api/bell", headers=H(u))).json()["lines"] if x["app"] == "health"]

    assert [x["kind"] for x in await lines()] == ["med"]  # without a reminder, the day says it
    await remind(today)
    await remind(today, ":again")
    [line] = await lines()  # once: not twice for two nudges, nor a third time for the day
    assert [b["title"] for b in line["buttons"]] == ["Taken", "Skip"] and "Ramipril" not in str(line)
    assert await lines(bob) == []
    assert (await client.post("/api/bell/do", headers=H(bob), json={"key": line["id"], "action": "dose_taken"})).status_code == 409
    assert (await client.post("/api/bell/do", headers=H(ann), json={"key": line["id"], "action": "dose_taken"})).status_code == 200
    assert await lines() == [] and [d["status"] for d in (await get(db, ann, "health"))["doses"]] in (["taken"], ["late"])

    yesterday = (date.fromisoformat(today) - timedelta(days=1)).isoformat()
    await remind(yesterday)
    assert len(await lines()) == 1
    await act(db, ann, "log_dose", {"doses": [{"med": mid, "day": yesterday, "slot": "00:00", "status": "taken"}]}, "health")
    assert await lines() == []
    # Last week's is history, not a question.
    await remind((date.fromisoformat(today) - timedelta(days=7)).isoformat())
    assert await lines() == []
